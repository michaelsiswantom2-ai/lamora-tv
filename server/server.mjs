// Reference order server for the Lamora TV launcher. No dependencies (Node 18+).
//   STAFF_PASSWORD=... node server/server.mjs
// It receives room-service orders, airport-transfer bookings, service requests, late check-out and upgrade requests, feedback, Do-Not-Disturb and
// heartbeats from the TVs, gives staff a page to work them (/staff), and sends the TV its messages.
// It is a starting point for a small hotel, NOT a payment system: see README.md ("Payments").
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createFeeds } from './feeds.mjs';
import { createMenu } from './menu.mjs';
import { createContent, PAY_METHODS } from './content.mjs';
import { createBackups, pruneDb } from './ops.mjs';
import { makePrinter, parseAddr } from './printer.mjs';
import { ROOM_RE, parseStay, parseList, applyList, checkIn, checkOut, stayForTv, messageCut } from './stays.mjs';
import { parseRange, buildReport, reportCsv } from './report.mjs';
import * as Up from './upsells.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = +process.env.PORT || 8787;
const HOST = process.env.HOST || '127.0.0.1';                 // put https in front (reverse proxy) and keep this on localhost
const DATA = path.resolve(process.env.DATA_DIR || path.join(HERE, 'data'));
const STAFF_PASSWORD = process.env.STAFF_PASSWORD || '';
const KITCHEN_PASSWORD = process.env.KITCHEN_PASSWORD || '';  // optional: a second login (user 'kitchen') that can only open the kitchen board
const FNB_PASSWORD = process.env.FNB_PASSWORD || '';          // optional: a login (user 'fnb') for the F&B team: the menu editor and the kitchen board, nothing else
const TZ_OFFSET_MIN = +(process.env.TZ_OFFSET_MIN ?? 420);    // hotel time = UTC+7 (Yogyakarta) for the daily report
const RATE_PER_MIN = +process.env.RATE_PER_MIN || 60;         // per TV token
const REQUIRE_STAY = process.env.REQUIRE_STAY === '1';        // orders and requests are refused from a room that has no guest checked in (only once the front desk uses /staff/rooms)
const MAX_BODY = 16 * 1024;
const KITCHEN_PRINTER = process.env.KITCHEN_PRINTER || '';    // optional: a network receipt printer (ESC/POS, port 9100) that prints each new room-service order: 192.168.1.50 or host:port

if (!STAFF_PASSWORD || STAFF_PASSWORD.length < 8) {
  console.error('Set STAFF_PASSWORD (at least 8 characters). The staff page is never served without a password.');
  process.exit(1);
}
if (KITCHEN_PASSWORD && (KITCHEN_PASSWORD.length < 8 || KITCHEN_PASSWORD === STAFF_PASSWORD)) {
  console.error('KITCHEN_PASSWORD needs at least 8 characters and must differ from STAFF_PASSWORD.');
  process.exit(1);
}
if (FNB_PASSWORD && (FNB_PASSWORD.length < 8 || FNB_PASSWORD === STAFF_PASSWORD || FNB_PASSWORD === KITCHEN_PASSWORD)) {
  console.error('FNB_PASSWORD needs at least 8 characters and must differ from STAFF_PASSWORD and KITCHEN_PASSWORD.');
  process.exit(1);
}
if (KITCHEN_PRINTER && !parseAddr(KITCHEN_PRINTER)) {
  console.error('KITCHEN_PRINTER must be the printer address, such as 192.168.1.50 or 192.168.1.50:9100.');
  process.exit(1);
}
fs.mkdirSync(DATA, { recursive: true });

// ---------- storage: one JSON file, written atomically ----------
const DB_FILE = path.join(DATA, 'db.json');
let db = { seq: 0, orders: [], requests: [], upsells: [], feedback: [], messages: [], rooms: {}, tvs: {}, soldout: [], staysOn: false, audit: [] };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; } catch { /* first run */ }
let dirty = false, timer = null, tvDirty = false;
function save() {
  dirty = true;
  if (timer) return;
  timer = setTimeout(flush, 200);
}
function flush() {
  timer = null;
  if (tvDirty) { tvDirty = false; dirty = true; }      // heartbeats waiting for the once-a-minute write are written now too (stop, backup)
  if (!dirty) return;
  dirty = false;
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_FILE);
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { flush(); process.exit(0); });
process.on('exit', flush);
// TV heartbeats arrive every few minutes from every room: they are kept in memory and written once a minute, not on every beat
setInterval(() => { if (tvDirty) { tvDirty = false; save(); } }, 60000).unref();
// a copy of the data once a day (14 days kept) and old messages removed; BACKUP_DAYS=0 turns the copies off
const BACKUP_DAYS = +(process.env.BACKUP_DAYS ?? 14);
const backups = createBackups({ dataDir: DATA, keepDays: Math.max(1, BACKUP_DAYS), flush, now: () => new Date(Date.now() + TZ_OFFSET_MIN * 60000) });   // folders are named by the hotel's date, not UTC
function housekeeping() {
  try { if (pruneDb(db)) save(); if (BACKUP_DAYS > 0) backups.run(); } catch (e) { console.error('housekeeping failed:', e.message); }
}
setInterval(housekeeping, 3600e3).unref();

// ---------- TV tokens: tokens.json maps room -> sha256(token). make-tokens.mjs creates it. ----------
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
function loadTokens() {
  try {
    const t = JSON.parse(fs.readFileSync(path.join(DATA, 'tokens.json'), 'utf8'));
    return new Map(Object.entries(t).map(([room, h]) => [h, room]));
  } catch { return new Map(); }
}
let tokens = loadTokens();
fs.watchFile(path.join(DATA, 'tokens.json'), { interval: 5000 }, () => { tokens = loadTokens(); });
if (!tokens.size) console.warn('No data/tokens.json yet: no TV can connect. Run: node server/make-tokens.mjs 0101 0102 ...');

// ---------- optional files in DATA ----------
//  menu.json     the room-service menu, kept by the menu page (/staff/menu); see menu.mjs. A hand-written {"items":[{"name":"Tofu Salad","price":35000}], "charges":[...]} works too.
//                When present, prices and totals are recomputed here and the TV's numbers are ignored; dishes that are hidden or missing cannot be ordered.
//  transfer.json {"YIA Airport":350000, ...}   same idea for airport transfers
//  gateway.mjs   export async function createCharge(order){ return {value:'<QRIS string>'} }   see README
//  pms.mjs       export async function postCharge(order){ return {ref:'<folio posting id>'} }   charge-to-room orders, posted when delivered; see README
const readJSON = f => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch { return null; } };
const menuStore = createMenu({ dataDir: DATA, samplePath: path.join(HERE, 'menu.example.json') });
const contentStore = createContent({ dataDir: DATA, samplePath: path.join(HERE, 'content.example.json'), transferFile: path.join(DATA, 'transfer.json') });
let gateway = null;
if (fs.existsSync(path.join(DATA, 'gateway.mjs'))) gateway = await import(pathToFileURL(path.join(DATA, 'gateway.mjs')).href);
let pms = null;
if (fs.existsSync(path.join(DATA, 'pms.mjs'))) pms = await import(pathToFileURL(path.join(DATA, 'pms.mjs')).href);

// ---------- kitchen ticket printer (printer.mjs): each new food order prints once; the board's Print button reprints ----------
const hotelWhen = iso => { const d = new Date(Date.parse(iso) + TZ_OFFSET_MIN * 60000).toISOString(); return d.slice(8, 10) + '/' + d.slice(5, 7) + ' ' + d.slice(11, 16); };
const printer = KITCHEN_PRINTER ? makePrinter(KITCHEN_PRINTER, { when: hotelWhen, cols: +process.env.KITCHEN_PRINTER_COLS || 42 }) : null;
async function printOrder(rec, reprint = false) {
  if (!printer) return { ok: false, error: 'no printer set' };
  const r = await printer.print(rec, { reprint });
  rec.print = { status: r.ok ? 'printed' : 'failed', at: now(), ...(r.ok ? {} : { error: r.error }) }; save();
  if (!r.ok) console.error('kitchen ticket for', rec.id, 'did not print:', r.error);
  return r;
}

// ---------- weather and departures for the TV's Home screen: see feeds.mjs and README ----------
const feeds = createFeeds({ env: process.env, dataDir: DATA });

// ---------- helpers ----------
const str = (v, max = 200) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
const validId = v => typeof v === 'string' && /^[a-z0-9]{6,40}$/.test(v);
const now = () => new Date().toISOString();
const json = (res, code, body, extra = {}) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(JSON.stringify(body));
};
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, Idempotency-Key', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Max-Age': '600' };
// TV calls carry a bearer token and no cookies, so "*" is safe for them. Staff routes never send CORS headers.

function body(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let n = 0, over = false; const chunks = [];
    // an oversized body is thrown away unread, the client still gets a proper 413 and the connection is closed afterwards
    req.on('data', c => { n += c.length; if (over) return; if (n > max) { over = true; chunks.length = 0; reject(Object.assign(new Error('too large'), { code: 413 })); } else chunks.push(c); });
    req.on('end', () => { if (over) return; try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(Object.assign(new Error('bad json'), { code: 400 })); } });
    req.on('error', reject);
  });
}

// per-key sliding window (TV token, or client address for failed staff logins)
const hits = new Map();
function limited(key, max, windowMs = 60000) {
  const t = Date.now(), a = (hits.get(key) || []).filter(x => t - x < windowMs);
  a.push(t); hits.set(key, a);
  return a.length > max;
}
setInterval(() => { const t = Date.now(); for (const [k, a] of hits) if (!a.some(x => t - x < 60000)) hits.delete(k); }, 60000).unref();

function tvRoom(req) {
  const m = /^Bearer (.{8,200})$/.exec(req.headers.authorization || '');
  return m ? tokens.get(sha(m[1])) || null : null;
}
// 'staff' (everything), 'fnb' (menu editor + kitchen board, when FNB_PASSWORD is set), 'kitchen' (the kitchen board only, when KITCHEN_PASSWORD is set); null when the login is wrong
function staffRole(req) {
  const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
  if (!m) return null;
  const [u, ...p] = Buffer.from(m[1], 'base64').toString('utf8').split(':');
  const h = Buffer.from(sha(p.join(':')));
  const same = pw => crypto.timingSafeEqual(h, Buffer.from(sha(pw)));
  if (u === 'staff' && same(STAFF_PASSWORD)) return 'staff';
  if (u === 'kitchen' && KITCHEN_PASSWORD && same(KITCHEN_PASSWORD)) return 'kitchen';
  if (u === 'fnb' && FNB_PASSWORD && same(FNB_PASSWORD)) return 'fnb';
  return null;
}
const staffOK = req => staffRole(req) !== null;

// ---------- pricing (only when menu.json / transfer.json exist) ----------
function priceFood(o) {
  const menu = menuStore.current();
  const items = Array.isArray(o.items) ? o.items.slice(0, 40) : [];
  if (!items.length) return { error: 'no items' };
  const out = [], gone = [];
  for (const it of items) {
    const name = str(it.name, 80), qty = int(it.qty, 1, 50);
    if (!name || qty === null) return { error: 'bad item' };
    let price = int(it.price, 0, 100_000_000);
    if (menu) {
      const m = menu.items.find(x => x.name === name);
      if (!m || m.hidden) { gone.push(name); continue; }                        // removed or hidden since the guest filled the cart: the TV tells the guest
      price = m.price;
    }
    if (price === null) return { error: 'bad price' };
    out.push({ name, qty, price });
  }
  if (gone.length) return { error: 'sold out', soldOut: gone.slice(0, 10), status: 409 };
  const sub = out.reduce((a, i) => a + i.qty * i.price, 0);
  let charges, total;
  if (menu && Array.isArray(menu.charges)) {
    let run = sub; charges = menu.charges.map(c => { const amount = Math.round((c[2] ? run : sub) * c[1]); run += amount; return { label: c[0], amount }; }); total = run;
  } else {
    charges = (Array.isArray(o.charges) ? o.charges.slice(0, 5) : []).map(c => ({ label: str(c.label, 40), amount: int(c.amount, 0, 100_000_000) ?? 0 }));
    total = sub + charges.reduce((a, c) => a + c.amount, 0);
  }
  return { items: out, sub, charges, total };
}
function priceTransfer(o) {
  const dest = str(o.dest, 80), tbl = contentStore.transferPrices() || readJSON('transfer.json');   // the prices staff keep on /staff/content, once they do
  let price = int(o.price, 0, 100_000_000);
  if (tbl) { if (!(dest in tbl)) return { error: 'unknown destination' }; price = tbl[dest]; }
  return price === null || !dest ? { error: 'bad destination' } : { dest, price };
}

const PAY = new Set(PAY_METHODS.map(m => m[0]));                               // cash credit debit bill qris ovo shopeepay gopay dana
const ONLINE = new Set(PAY_METHODS.filter(m => m[1] === 'online').map(m => m[0]));

// ---------- TV endpoints ----------
async function tvRoute(req, res, url) {
  const room = tvRoom(req);
  if (!room) return json(res, 401, { error: 'unauthorized' }, CORS);
  if (limited('tv:' + room, RATE_PER_MIN)) return json(res, 429, { error: 'slow down' }, { ...CORS, 'Retry-After': '30' });
  const send = (code, b) => json(res, code, b, CORS);
  const p = url.pathname;

  const vacant = () => REQUIRE_STAY && db.staysOn && !(db.rooms[room] && db.rooms[room].stay);
  const stayId = () => (db.rooms[room] && db.rooms[room].stay ? db.rooms[room].stay.id : '');
  if (req.method === 'POST' && p === '/orders') {
    const o = await body(req);
    if (!validId(o.id)) return send(400, { error: 'bad id' });
    const old = db.orders.find(x => x.id === o.id);
    if (old) return send(200, { id: old.id, status: old.status, ...(old.pay ? { pay: old.pay } : {}) });   // idempotent retry
    if (str(o.room, 20) !== room) return send(403, { error: 'room does not match this TV' });
    if (vacant()) return send(403, { error: 'this room has no guest checked in' });
    const pay = str(o.payment, 20);
    if (!(contentStore.payMethods() || PAY).has(pay)) return send(400, { error: 'bad payment method' });   // once staff keep the payment methods on /staff/content, a hidden one is refused
    const rec = { id: o.id, at: now(), room, stay: stayId(), guest: str(o.guest, 60), type: o.type === 'transfer' ? 'transfer' : 'food', payment: pay, online: ONLINE.has(pay), status: 'new', paymentStatus: ONLINE.has(pay) ? 'pending' : 'n/a' };
    if (rec.type === 'food') {
      const r = priceFood(o); if (r.error) return send(r.status || 400, r.soldOut ? { error: r.error, soldOut: r.soldOut } : { error: r.error });
      const out = r.items.filter(i => db.soldout.includes(i.name)).map(i => i.name);
      if (out.length) return send(409, { error: 'sold out', soldOut: out });
      Object.assign(rec, { items: r.items, notes: (Array.isArray(o.notes) ? o.notes : []).slice(0, 6).map(x => str(x, 40)), sub: r.sub, charges: r.charges, total: r.total });
    } else {
      const r = priceTransfer(o); if (r.error) return send(400, { error: r.error });
      const pax = int(o.pax, 1, 12), date = /^\d{4}-\d{2}-\d{2}$/.test(o.date || '') ? o.date : null, time = /^\d{2}:\d{2}$/.test(o.time || '') ? o.time : null;
      if (!pax || !date || !time) return send(400, { error: 'bad booking' });
      Object.assign(rec, { dest: r.dest, price: r.price, total: r.price, pax, date, time, flight: str(o.flight, 20) });
    }
    if (rec.online && gateway) { try { rec.pay = await gateway.createCharge({ ...rec }); } catch (e) { console.error('gateway error:', e.message); } }
    db.orders.push(rec); save();
    if (rec.type === 'food') printOrder(rec);      // not awaited: the guest's TV does not wait for the paper
    return send(200, { id: rec.id, status: rec.status, ...(rec.pay ? { pay: rec.pay } : {}) });
  }
  if (req.method === 'GET' && (p === '/weather' || p === '/flights' || p === '/trains')) {
    const r = await (p === '/weather' ? feeds.weather() : p === '/flights' ? feeds.flights() : feeds.trains());
    return r.error ? send(503, { error: r.error }) : send(200, r);
  }
  if (req.method === 'GET' && p === '/soldout') return send(200, { out: db.soldout });
  if (req.method === 'GET' && p === '/menu') {
    const r = menuStore.tvView(url.searchParams.get('rev') ?? undefined);
    return r ? send(200, r) : send(404, { error: 'no menu' });
  }
  if (req.method === 'GET' && p === '/content') {                               // hotel content kept on /staff/content; 404 = the TV keeps its built-in text
    const r = contentStore.tvView(url.searchParams.get('rev') ?? undefined);
    return r ? send(200, r) : send(404, { error: 'no content' });
  }
  let m;
  if (req.method === 'GET' && (m = /^\/orders\/([a-z0-9]{6,40})$/.exec(p))) {
    const o = db.orders.find(x => x.id === m[1] && x.room === room);
    return o ? send(200, { id: o.id, status: o.status, payment: o.paymentStatus }) : send(404, { error: 'not found' });
  }
  if (req.method === 'POST' && p === '/requests') {
    const o = await body(req);
    if (!validId(o.id)) return send(400, { error: 'bad id' });
    if (!db.requests.some(x => x.id === o.id)) {
      if (str(o.room, 20) !== room) return send(403, { error: 'room does not match this TV' });
      if (vacant()) return send(403, { error: 'this room has no guest checked in' });
      const title = str(o.title, 80); if (!title) return send(400, { error: 'no title' });
      const price = contentStore.requestPrice(title);   // the price staff put on this request type (the TV's own figure is not trusted); not billed
      db.requests.push({ id: o.id, at: now(), room, stay: stayId(), guest: str(o.guest, 60), title, dept: str(o.dept, 40), text: str(o.text, 200), ...(price ? { price } : {}), status: 'new' }); save();
    }
    return send(200, { id: o.id });
  }
  if (req.method === 'POST' && p === '/upsells') {         // a late check-out or a room upgrade the guest asks for; priced here from /staff/content, confirmed by the front desk
    const o = await body(req);
    if (!validId(o.id)) return send(400, { error: 'bad id' });
    const old = db.upsells.find(x => x.id === o.id);
    if (old) return send(old.room === room ? 200 : 409, old.room === room ? Up.tvView(old) : { error: 'bad id' });   // idempotent retry
    if (str(o.room, 20) !== room) return send(403, { error: 'room does not match this TV' });
    const stay = (db.rooms[room] || {}).stay || null;
    if (db.staysOn && !stay) return send(403, { error: 'this room has no guest checked in', code: 'nostay' });   // a late check-out or upgrade belongs to a stay
    const r = Up.makeUpsell(db, { id: o.id, kind: o.kind, until: str(o.until, 5), name: str(o.name, 40) }, { room, stay, guest: str(o.guest, 60), offers: contentStore.upsellOffers(), today: hotelDay(now()), nowHm: hotelTime(now()), nowIso: now() });
    if (!r.rec) return send(r.status, { error: r.error, code: r.code, ...(r.upsell ? { upsell: Up.tvView(r.upsell) } : {}) });
    db.upsells.push(r.rec); if (db.upsells.length > 2000) db.upsells = db.upsells.slice(-2000); save();
    return send(200, Up.tvView(r.rec));
  }
  if (req.method === 'POST' && p === '/feedback') {
    const o = await body(req), rating = int(o.rating, 1, 5);
    if (!validId(o.id) || rating === null) return send(400, { error: 'bad feedback' });
    if (!db.feedback.some(x => x.id === o.id)) { db.feedback.push({ id: o.id, at: now(), room, guest: str(o.guest, 60), rating }); save(); }
    return send(200, { id: o.id });
  }
  if (req.method === 'GET' && p === '/ping') return send(200, { ok: true, room, now: now() });
  if (req.method === 'GET' && p === '/my') {                // what this room ordered during the current stay, and where each order is now (no names, no staff details)
    // With stays in use, a room that has no guest checked in shows nothing (the previous guest's orders are not for the next person to see).
    // Without stays there is no check-out signal, so only the last 12 hours are shown: this screen is for following an order, not for history.
    const r = db.rooms[room] || {}, sid = r.stay ? r.stay.id : '', since = Date.now() - 12 * 3600e3;
    if (db.staysOn && !sid) return send(200, { orders: [], requests: [], upsells: [] });
    const mine = x => x.room === room && (sid ? x.stay === sid : Date.parse(x.at) >= since);
    const orders = db.orders.filter(mine).slice(-8).reverse().map(o => ({ id: o.id, at: o.at, type: o.type, status: o.status, total: o.total, pay: o.paymentStatus,
      ...(due(o) && ['new', 'preparing', 'ready'].includes(o.status) ? { due: due(o) } : {}),   // the time the guest was promised (the kitchen's, else the order taker's)
      ...(o.status === 'cancelled' && o.reason ? { reason: o.reason } : {}),
      ...(o.type === 'food' ? { items: o.items.map(i => ({ name: i.name, qty: i.qty })) } : { dest: o.dest, date: o.date, time: o.time, pax: o.pax }) }));
    const requests = db.requests.filter(mine).slice(-8).reverse().map(q => ({ id: q.id, at: q.at, title: q.title, text: q.text, status: q.status, ...(q.price ? { price: q.price } : {}) }));
    const upsells = db.upsells.filter(u => Up.sameStay(u, room, sid, Date.now())).slice(-6).reverse().map(Up.tvView);   // late check-out and upgrades: waiting, confirmed or declined
    return send(200, { orders, requests, upsells });
  }
  if (req.method === 'GET' && p === '/guest') {            // who is in this room: the TV shows the name, language, welcome text and departure-day offers, and forgets the guest at check-out
    const r = db.rooms[room] || {};
    return send(200, { managed: !!db.staysOn, stay: stayForTv(r.stay), room: r.info || {}, reload: r.reload || 0, now: now(), today: hotelDay(now()) });
  }
  if (req.method === 'POST' && p === '/heartbeat') {
    const o = await body(req), prev = db.tvs[room] || {};
    db.tvs[room] = { ...prev, firstSeen: prev.firstSeen || now(), lastSeen: now(), version: str(o.version, 20), scr: str(o.scr, 10), lang: str(o.lang, 4), errs: int(o.errs, 0, 1e6) ?? 0, lastErr: str(o.lastErr, 120), mrev: int(o.mrev, 0, 1e9) ?? 0, crev: int(o.crev, 0, 1e9) ?? 0, up: int(o.up, 0, 1e9) ?? 0 };
    tvDirty = true;
    return send(200, { ok: true, now: now() });
  }
  if (req.method === 'POST' && (m = /^\/rooms\/([A-Za-z0-9._-]{1,20})\/dnd$/.exec(p))) {
    if (m[1] !== room) return send(403, { error: 'room does not match this TV' });
    const o = await body(req);
    if (typeof o.enabled !== 'boolean') return send(400, { error: 'enabled must be true or false' });
    db.rooms[room] = { ...(db.rooms[room] || {}), dnd: o.enabled, dndAt: now() }; save();
    return send(200, { ok: true });
  }
  if (req.method === 'GET' && (m = /^\/rooms\/([A-Za-z0-9._-]{1,20})\/messages$/.exec(p))) {
    if (m[1] !== room) return send(403, { error: 'room does not match this TV' });
    const cut = messageCut(db.rooms[room]), week = Date.now() - 7 * 864e5;           // a new guest never sees the previous guest's messages
    const list = db.messages.filter(x => (x.room === room || (x.room === '*' && Date.parse(x.at) >= week)) && x.at >= cut).sort((a, b) => b.id - a.id).slice(0, 20).map(x => ({ id: x.id, text: x.text, at: x.at }));
    return send(200, { messages: list });
  }
  return send(404, { error: 'not found' });
}

// ---------- staff and kitchen ----------
const hotelDay = iso => new Date(Date.parse(iso) + TZ_OFFSET_MIN * 60000).toISOString().slice(0, 10);
const hotelTime = iso => new Date(Date.parse(iso) + TZ_OFFSET_MIN * 60000).toISOString().slice(11, 16);
const STATUSES = ['new', 'preparing', 'ready', 'delivered', 'cancelled'];
const PAGE_HEADERS = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'" };
const csvCell = v => { let x = String(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = "'" + x; return /[",\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };   // a spreadsheet must not run a guest's note as a formula

// Charge-to-room orders are posted to the PMS folio once, when they are delivered (data/pms.mjs). Without that file nothing is posted:
// the list is in /staff/api/charges.csv for the front desk. The order id is the external reference, so a retry must not double-post.
async function pmsPost(rec) {
  if (!pms || typeof pms.postCharge !== 'function' || rec.payment !== 'bill' || rec.status !== 'delivered' || rec.pms?.status === 'posted') return;
  return pmsSend(rec, { id: rec.id, room: rec.room, type: rec.type, at: rec.at, items: rec.items, charges: rec.charges, sub: rec.sub, total: rec.total, dest: rec.dest, pax: rec.pax, date: rec.date, time: rec.time });
}
// a late check-out or upgrade the front desk confirmed goes on the folio the same way (one line; its id is the external reference)
async function pmsPostUpsell(u) {
  if (!pms || typeof pms.postCharge !== 'function' || u.status !== 'confirmed' || u.pms?.status === 'posted') return;
  return pmsSend(u, Up.pmsCharge(u));
}
async function pmsSend(rec, charge) {
  try {
    const r = await Promise.race([pms.postCharge(structuredClone(charge)), new Promise((_, no) => setTimeout(() => no(new Error('PMS did not answer in 10 s')), 10000))]);
    rec.pms = { status: 'posted', ref: str(r && r.ref, 60), at: now() };
  } catch (e) { rec.pms = { status: 'failed', error: str(e && e.message, 140), at: now() }; console.error('PMS post failed for', rec.id, e && e.message); }
  save();
}
function setStatus(r, status) {
  r.status = status; r.updated = now(); (r.times ||= {})[status] = r.updated;
}
function kitchenState() {
  const t = Date.now(), day = hotelDay(now());
  const food = db.orders.filter(o => o.type === 'food');
  const view = o => ({ id: o.id, at: o.at, room: o.room, items: o.items, notes: o.notes || [], status: o.status, payment: o.payment, paymentStatus: o.paymentStatus, total: o.total, times: o.times || {},
    source: o.source || 'tv', due: due(o) || null, print: o.print ? o.print.status : null });
  const active = food.filter(o => ['new', 'preparing', 'ready'].includes(o.status));
  const recent = food.filter(o => ['delivered', 'cancelled'].includes(o.status) && t - Date.parse(o.updated || o.at) < 3 * 3600e3).slice(-30);
  const today = food.filter(o => hotelDay(o.at) === day);
  const prep = today.filter(o => o.times && o.times.ready).map(o => (Date.parse(o.times.ready) - Date.parse(o.at)) / 60000);
  const menu = menuStore.current();
  return {
    now: now(), orders: active.concat(recent).map(view), soldout: db.soldout, printer: printer ? { addr: printer.state.addr, ok: printer.state.last ? printer.state.last.ok : null, error: printer.state.last && !printer.state.last.ok ? printer.state.last.error : '' } : null,
    menu: menu ? menu.items.filter(i => !i.hidden).map(i => i.name).slice(0, 300) : null,
    stats: { today: today.filter(o => o.status !== 'cancelled').length, delivered: today.filter(o => o.status === 'delivered').length, cancelled: today.filter(o => o.status === 'cancelled').length, avgPrepMin: prep.length ? Math.round(prep.reduce((a, b) => a + b, 0) / prep.length) : null },
  };
}

const knownRooms = () => new Set([...tokens.values(), ...Object.keys(db.rooms), ...Object.keys(db.tvs)]);

// ---------- room-service order taking (/staff/orders) ----------
// Orders a guest gives by phone, WhatsApp or at the desk are typed in by the order taker and become ordinary orders: priced from the
// server's menu with the same service charge and tax, shown on the kitchen board, the room charges and the report, and in the guest's
// "My orders" on the TV (stamped with the stay). The order taker confirms each order with a waiting time (the TV shows "arriving around
// 13:25") or declines it with a reason (shown on the TV). Runners mark it delivered and record the payment collected at the door.
const STAFF_PAY = new Set(['cash', 'credit', 'debit', 'bill', 'qris']);      // paid at the room or on the bill (QRIS: the runner brings the QR stand)
const SOURCES = new Set(['phone', 'whatsapp', 'desk']);
// The time the guest was promised. The kitchen's (START with a time, +10 min: o.due) when it set one, else the order taker's confirmation
// (o.ack). Confirming again on /staff/orders replaces the kitchen's time; the kitchen moving a ticket back to NEW brings the order taker's back.
const due = o => o.due || (o.ack ? new Date(Date.parse(o.ack.at) + o.ack.eta * 60000).toISOString() : '');
function takingState(role) {
  const t = Date.now(), names = role !== 'kitchen';                         // the kitchen login (runners) sees room numbers, never guest names
  const food = db.orders.filter(o => o.type === 'food');
  const open = food.filter(o => ['new', 'preparing', 'ready'].includes(o.status));
  const done = food.filter(o => ['delivered', 'cancelled'].includes(o.status) && t - Date.parse(o.updated || o.at) < 3 * 3600e3).slice(-40);
  const stayGuest = o => { const st = (db.rooms[o.room] || {}).stay; return st && o.stay && st.id === o.stay ? st.guest : ''; };   // a TV that did not know the name
  const view = o => ({ id: o.id, at: o.at, room: o.room, ...(names ? { guest: o.guest || stayGuest(o) } : {}), source: o.source || 'tv', by: o.by || '', items: o.items, notes: o.notes || [],
    status: o.status, payment: o.payment, paymentStatus: o.paymentStatus, online: !!o.online, sub: o.sub, charges: o.charges || [], total: o.total, times: o.times || {},
    ack: o.ack || null, due: due(o), reason: o.reason || '', collected: o.collected || null, updated: o.updated || o.at });
  const st = { role, now: now(), orders: open.concat(done).map(view) };
  if (!names) return st;
  const menu = menuStore.current();
  return { ...st, soldout: db.soldout, staysOn: !!db.staysOn,
    menu: menu ? { rev: menu.rev, cats: menu.cats.filter(c => menu.items.some(i => i.cat === c.n && !i.hidden)), charges: menu.charges,
      items: menu.items.filter(i => !i.hidden).map(i => ({ name: i.name, nameId: i.nameId, cat: i.cat, price: i.price, icon: i.icon })) } : null,
    rooms: [...knownRooms()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(room => {
      const r = db.rooms[room] || {}; return { room, guest: r.stay ? r.stay.guest : '', sal: r.stay ? r.stay.sal || '' : '', lang: r.stay ? r.stay.lang || '' : '', dnd: !!r.dnd };
    }) };
}
// an order typed in by the order taker; answers [http code, body]
function staffOrder(o, role) {
  if (!validId(o.id)) return [400, { error: 'bad id' }];
  const old = db.orders.find(x => x.id === o.id);                           // a retry, or the same WhatsApp message entered twice (its reference is the id)
  if (old) return [200, { id: old.id, duplicate: true, at: old.at, by: old.by || 'TV', source: old.source || 'tv', room: old.room, guest: old.guest || '', status: old.status, total: old.total, due: due(old) }];
  const room = str(o.room, 20);
  if (!/^[A-Za-z0-9._-]{1,20}$/.test(room)) return [400, { error: 'Enter the room number.' }];
  if (!SOURCES.has(o.source)) return [400, { error: 'Say how the guest ordered: phone, WhatsApp or at the desk.' }];
  const pay = str(o.payment, 20);
  if (!STAFF_PAY.has(pay)) return [400, { error: 'Choose how the guest pays.' }];
  if (!menuStore.current()) return [409, { error: 'There is no menu on the server yet. Start one in the menu editor.' }];
  const items = Array.isArray(o.items) ? o.items.map(i => ({ name: i && i.name, qty: i && i.qty })) : [];
  const pr = priceFood({ items });
  if (pr.error) return [pr.status || 400, pr.soldOut ? { error: 'not on the menu', soldOut: pr.soldOut } : { error: pr.error === 'no items' ? 'Add at least one dish.' : pr.error }];
  const out = pr.items.filter(i => db.soldout.includes(i.name)).map(i => i.name);
  if (out.length) return [409, { error: 'sold out', soldOut: out }];
  let eta = null;
  if (o.eta !== undefined && o.eta !== null) { eta = int(o.eta, 5, 240); if (eta === null) return [400, { error: 'The waiting time must be 5 to 240 minutes.' }]; }
  const stay = (db.rooms[room] || {}).stay || null;
  const notes = (Array.isArray(o.notes) ? o.notes : []).slice(0, 6).map(x => str(x, 40)).filter(Boolean);
  const note = str(o.note, 120); if (note) notes.push(note);
  const at = now();
  const rec = { id: o.id, at, room, stay: stay ? stay.id : '', guest: stay ? stay.guest : str(o.guest, 60), type: 'food', payment: pay, online: false, status: 'new', paymentStatus: 'n/a',
    source: o.source, by: role, items: pr.items, notes, sub: pr.sub, charges: pr.charges, total: pr.total, ...(eta ? { ack: { at, by: role, eta } } : {}) };
  db.orders.push(rec); save();
  printOrder(rec);                                   // the kitchen printer, as for a TV order (not awaited)
  return [200, { id: rec.id, status: rec.status, items: rec.items, sub: rec.sub, charges: rec.charges, total: rec.total, due: due(rec), guest: rec.guest }];
}
const audit = (by, what) => { db.audit.push({ at: now(), by, what: str(what, 200) }); if (db.audit.length > 500) db.audit = db.audit.slice(-500); };
function roomsView() {
  const t = Date.now(), openO = {}, openR = {};
  for (const o of db.orders) if (['new', 'preparing', 'ready'].includes(o.status)) openO[o.room] = (openO[o.room] || 0) + 1;
  for (const r of db.requests) if (['new', 'doing'].includes(r.status)) openR[r.room] = (openR[r.room] || 0) + 1;
  const ups = {}; for (const u of db.upsells) if (u.status !== 'declined' && Up.sameStay(u, u.room, (db.rooms[u.room] || {}).stay?.id || '', t)) (ups[u.room] ||= []).push({ id: u.id, kind: u.kind, status: u.status, until: u.until || '', name: u.name || '', label: u.label });
  return [...knownRooms()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(room => {
    const r = db.rooms[room] || {}, tv = db.tvs[room] || null;
    return { room, stay: r.stay || null, info: r.info || {}, dnd: !!r.dnd, outAt: r.outAt || '', outDay: r.outAt ? hotelDay(r.outAt) : '', signout: !!r.signout, openOrders: openO[room] || 0, openRequests: openR[room] || 0, upsells: ups[room] || [],
      tv: tv ? { ...tv, ageSec: Math.max(0, Math.round((t - Date.parse(tv.lastSeen)) / 1000)) } : null };
  });
}

// late check-out and upgrades on the Rooms page: what waits for the front desk, and what was answered, for the guests in the rooms now
// (a request from a stay that has ended is dropped from the page: that guest has gone)
function upsellDesk() {
  const t = Date.now(), cur = u => Up.sameStay(u, u.room, (db.rooms[u.room] || {}).stay?.id || '', t);
  const view = u => ({ id: u.id, at: u.at, room: u.room, guest: u.guest, kind: u.kind, label: u.label, amount: u.amount, status: u.status, answered: u.answered, reason: u.reason, note: u.note,
    until: u.until || '', date: u.date || '', name: u.name || '', nights: u.nights || 0, per: u.per || 0, pms: u.pms ? u.pms.status : null });
  return { waiting: db.upsells.filter(u => u.status === 'new' && cur(u)).map(view), answered: db.upsells.filter(u => u.status !== 'new' && cur(u)).slice(-30).reverse().map(view) };
}

async function staffRoute(req, res, url) {
  const ip = req.socket.remoteAddress || '?';
  const role = staffRole(req);
  if (limited('fail:' + ip, 10, 60000) && !role) return json(res, 429, { error: 'too many attempts' }, { 'Retry-After': '60' });
  if (!role) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Lamora TV staff"', 'Cache-Control': 'no-store' }); return res.end('Login required'); }
  hits.delete('fail:' + ip);
  const p = url.pathname;

  // ----- the kitchen board: open to the kitchen login and to staff -----
  if (req.method === 'GET' && (p === '/staff/kitchen' || p === '/staff/kitchen/')) {
    res.writeHead(200, PAGE_HEADERS);
    return res.end(fs.readFileSync(path.join(HERE, 'kitchen.html')));
  }
  if (req.method === 'GET' && p === '/staff/api/kitchen') return json(res, 200, kitchenState());
  let m;
  if (req.method === 'POST' && p.startsWith('/staff/api/kitchen/')) {
    if (req.headers['x-staff'] !== '1' || !/^application\/json/.test(req.headers['content-type'] || '')) return json(res, 400, { error: 'bad request' });
    const o = await body(req);
    if ((m = /^\/staff\/api\/kitchen\/orders\/([a-z0-9]{6,40})$/.exec(p))) {
      const r = db.orders.find(x => x.id === m[1] && x.type === 'food'); if (!r) return json(res, 404, { error: 'not found' });
      if (!STATUSES.includes(o.status)) return json(res, 400, { error: 'bad status' });
      // The cook promises a time when they start (readyIn, minutes from now) and can push it back (later, minutes added);
      // the guest's TV shows it as "arriving about 19:40". Back to NEW forgets the kitchen's time (an order taker's confirmed time, if any, stands again).
      const readyIn = o.readyIn === undefined ? null : int(o.readyIn, 5, 120), later = o.later === undefined ? null : int(o.later, 5, 60);
      if ((o.readyIn !== undefined && readyIn === null) || (o.later !== undefined && later === null)) return json(res, 400, { error: 'bad time' });
      if ((readyIn || later) && o.status !== 'preparing') return json(res, 400, { error: 'a time goes with preparing' });
      if (r.status !== o.status) setStatus(r, o.status);
      if (o.status === 'new') delete r.due;
      if (readyIn) r.due = new Date(Date.now() + readyIn * 60000).toISOString();
      if (later) r.due = new Date(Math.max(Date.now(), Date.parse(due(r) || 0) || 0) + later * 60000).toISOString();
      save(); await pmsPost(r);
      return json(res, 200, { ok: true });
    }
    if ((m = /^\/staff\/api\/kitchen\/print\/([a-z0-9]{6,40})$/.exec(p))) {
      const r = db.orders.find(x => x.id === m[1] && x.type === 'food'); if (!r) return json(res, 404, { error: 'not found' });
      if (!printer) return json(res, 409, { error: 'no printer set' });
      const x = await printOrder(r, true);
      return x.ok ? json(res, 200, { ok: true }) : json(res, 502, { error: x.error });
    }
    if (p === '/staff/api/kitchen/soldout') {
      const name = str(o.name, 80), menu = menuStore.current();
      if (!name || typeof o.out !== 'boolean') return json(res, 400, { error: 'name and out needed' });
      if (menu && !menu.items.some(i => i.name === name)) return json(res, 400, { error: 'not on the menu' });
      db.soldout = db.soldout.filter(x => x !== name);
      if (o.out) db.soldout.push(name);
      db.soldout = db.soldout.slice(-200); save();
      return json(res, 200, { ok: true, soldout: db.soldout });
    }
    return json(res, 404, { error: 'not found' });
  }
  // ----- the menu editor: staff and the F&B login -----
  if (p === '/staff/menu' || p === '/staff/menu/' || p.startsWith('/staff/api/menu')) {
    if (role === 'kitchen') return json(res, 403, { error: 'the kitchen login only opens the kitchen board' });
    const state = () => ({ role, hasMenu: menuStore.hasMenu(), menu: menuStore.current(), soldout: db.soldout, history: menuStore.history() });
    if (req.method === 'GET' && (p === '/staff/menu' || p === '/staff/menu/')) {
      res.writeHead(200, { ...PAGE_HEADERS, 'Content-Security-Policy': PAGE_HEADERS['Content-Security-Policy'].replace("connect-src 'self';", "connect-src 'self'; img-src 'self' data: blob:;") });
      return res.end(fs.readFileSync(path.join(HERE, 'menu.html')));
    }
    if (req.method === 'GET' && p === '/staff/api/menu') return json(res, 200, state());
    if (req.method === 'POST' && (p === '/staff/api/menu' || p === '/staff/api/menu/photo')) {
      if (req.headers['x-staff'] !== '1' || !/^application\/json/.test(req.headers['content-type'] || '')) return json(res, 400, { error: 'bad request' });
      const o = await body(req, p.endsWith('/photo') ? 300 * 1024 : MAX_BODY);
      if (p.endsWith('/photo')) { const r = menuStore.savePhoto(o.data); return r.ok ? json(res, 200, { img: r.img }) : json(res, r.status, { error: r.error }); }
      const r = menuStore.apply(o, role);
      if (!r.ok) return json(res, r.status, { error: r.error });
      if (r.renamed.length || r.removed.length) {                                // the sold-out list follows a dish that was renamed, and forgets one that was deleted
        db.soldout = db.soldout.filter(n => !r.removed.includes(n)).map(n => { const k = r.renamed.find(x => x[0] === n); return k ? k[1] : n; }); save();
      }
      return json(res, 200, { ...state(), ...(r.unchanged ? { unchanged: true } : {}) });
    }
    return json(res, 404, { error: 'not found' });
  }
  // ----- room-service order taking: staff and F&B take, confirm and decline orders; the kitchen login opens the delivery list only -----
  if (p === '/staff/orders' || p === '/staff/orders/' || p === '/staff/api/orders' || p === '/staff/api/orders/new' || /^\/staff\/api\/orders\/[a-z0-9]{6,40}\/(accept|decline|delivered)$/.test(p)) {
    const taker = role === 'staff' || role === 'fnb';
    if (req.method === 'GET' && (p === '/staff/orders' || p === '/staff/orders/')) { res.writeHead(200, PAGE_HEADERS); return res.end(fs.readFileSync(path.join(HERE, 'orders.html'))); }
    if (req.method === 'GET' && p === '/staff/api/orders') return json(res, 200, takingState(role));
    if (req.method !== 'POST') return json(res, 404, { error: 'not found' });
    if (req.headers['x-staff'] !== '1' || !/^application\/json/.test(req.headers['content-type'] || '')) return json(res, 400, { error: 'bad request' });
    const o = await body(req);
    if (p === '/staff/api/orders/new') {
      if (!taker) return json(res, 403, { error: 'the kitchen login can only mark orders delivered' });
      const [code, b] = staffOrder(o, role); return json(res, code, b);
    }
    const [, id, act] = /^\/staff\/api\/orders\/([a-z0-9]{6,40})\/(accept|decline|delivered)$/.exec(p);
    const r = db.orders.find(x => x.id === id && x.type === 'food'); if (!r) return json(res, 404, { error: 'This order no longer exists.' });
    if (act !== 'delivered' && !taker) return json(res, 403, { error: 'the kitchen login can only mark orders delivered' });
    if (act === 'accept') {
      if (r.status === 'cancelled' || r.status === 'delivered') return json(res, 409, { error: 'This order is already ' + r.status + '.' });
      const eta = int(o.eta, 5, 240); if (eta === null) return json(res, 400, { error: 'The waiting time must be 5 to 240 minutes.' });
      r.ack = { at: now(), by: role, eta }; delete r.due; r.updated = now(); save();
      return json(res, 200, { ok: true, due: due(r) });
    }
    if (act === 'decline') {
      if (r.status === 'cancelled' || r.status === 'delivered') return json(res, 409, { error: 'This order is already ' + r.status + '.' });
      const reason = str(o.reason, 120); if (!reason) return json(res, 400, { error: 'Give a reason: the guest sees it on the TV.' });
      setStatus(r, 'cancelled'); r.reason = reason; r.declinedBy = role; save();
      return json(res, 200, { ok: true });
    }
    if (r.status === 'cancelled') return json(res, 409, { error: 'This order was cancelled.' });   // delivered: runners, the kitchen login included
    const m = o.collected === undefined || o.collected === null || o.collected === '' ? '' : str(o.collected, 20);
    if (m && !STAFF_PAY.has(m)) return json(res, 400, { error: 'bad payment method' });
    if (r.status !== 'delivered') {
      setStatus(r, 'delivered');
      if (m) { r.collected = { at: now(), by: role, method: m }; if (m !== 'bill') r.paymentStatus = 'paid'; }
      save(); await pmsPost(r);
    }
    return json(res, 200, { ok: true });
  }
  if (role !== 'staff') return json(res, 403, { error: 'the kitchen login only opens the kitchen board' });

  // ----- everything else: staff only -----
  // the hotel content editor: name, logo, contacts, Wi-Fi, welcome, hours, promotions, Hotel Info, transfer prices (the server bills them),
  // Request Service tiles (with prices written on the request), Home app tiles, payment methods (a hidden one is refused)
  if (p === '/staff/content' || p === '/staff/content/' || p.startsWith('/staff/api/content')) {
    const state = () => { const c = contentStore.current(), tvs = Object.values(db.tvs); return { has: !!c, content: c, start: c ? null : contentStore.sample(), transferStart: c && !c.transfers ? contentStore.transferStart() : null, starts: contentStore.starts(), history: contentStore.history(), tvs: tvs.length, tvsLatest: c ? tvs.filter(t => t.crev === c.rev).length : 0 }; };
    if (req.method === 'GET' && (p === '/staff/content' || p === '/staff/content/')) {
      res.writeHead(200, { ...PAGE_HEADERS, 'Content-Security-Policy': PAGE_HEADERS['Content-Security-Policy'].replace("connect-src 'self';", "connect-src 'self'; img-src 'self' data: blob:;") });
      return res.end(fs.readFileSync(path.join(HERE, 'content.html')));
    }
    if (req.method === 'GET' && p === '/staff/api/content') return json(res, 200, state());
    if (req.method === 'POST' && (p === '/staff/api/content' || p === '/staff/api/content/logo')) {
      if (req.headers['x-staff'] !== '1' || !/^application\/json/.test(req.headers['content-type'] || '')) return json(res, 400, { error: 'bad request' });
      const logo = p.endsWith('/logo'), o = await body(req, logo ? 300 * 1024 : 192 * 1024);
      if (logo) { const r = contentStore.saveLogo(o.data); return r.ok ? json(res, 200, { img: r.img }) : json(res, r.status, { error: r.error }); }
      const r = contentStore.apply(o, role);
      if (!r.ok) return json(res, r.status, { error: r.error });
      if (!r.unchanged) audit(role, 'hotel content: ' + contentStore.history()[0].summary);
      return json(res, 200, { ...state(), ...(r.unchanged ? { unchanged: true } : {}) });
    }
    return json(res, 404, { error: 'not found' });
  }
  if (req.method === 'GET' && (p === '/staff' || p === '/staff/')) {
    res.writeHead(200, PAGE_HEADERS);
    return res.end(fs.readFileSync(path.join(HERE, 'staff.html')));
  }
  if (req.method === 'GET' && p === '/staff/api/state') {
    const recent = a => a.slice(-300).reverse();
    return json(res, 200, { orders: recent(db.orders), requests: recent(db.requests), feedback: recent(db.feedback), messages: recent(db.messages).slice(0, 30), rooms: db.rooms, tvs: db.tvs, now: now(), pms: !!pms, backup: backups.last() });
  }
  if (req.method === 'GET' && p === '/staff/api/charges.csv') {
    const day = url.searchParams.get('date') || hotelDay(now());
    const head = ['date', 'time', 'room', 'order', 'type', 'description', 'subtotal', 'service_charge', 'tax', 'total', 'status', 'pms', 'pms_ref'];
    const rows = db.orders.filter(o => o.payment === 'bill' && o.status !== 'cancelled' && hotelDay(o.at) === day).map(o => {
      const svc = (o.charges || []).find(c => /service/i.test(c.label)), tax = (o.charges || []).find(c => /tax/i.test(c.label));
      const desc = o.type === 'food' ? o.items.map(i => i.qty + 'x ' + i.name).join('; ') : 'Transfer to ' + o.dest + ' ' + o.date + ' ' + o.time;
      const t = new Date(Date.parse(o.at) + TZ_OFFSET_MIN * 60000).toISOString();
      return [t.slice(0, 10), t.slice(11, 16), o.room, o.id.toUpperCase(), o.type, desc, o.sub ?? o.total, svc ? svc.amount : 0, tax ? tax.amount : 0, o.total, o.status, o.pms ? o.pms.status : 'not posted', o.pms ? o.pms.ref || '' : ''];
    }).concat(Up.confirmedIn(db, day, day, TZ_OFFSET_MIN).map(u => {   // late check-out and upgrades the front desk confirmed that day (the price already includes service and tax)
      const t = new Date(Date.parse(u.answered.at) + TZ_OFFSET_MIN * 60000).toISOString();
      return [t.slice(0, 10), t.slice(11, 16), u.room, u.id.toUpperCase(), u.kind === 'late' ? 'late check-out' : 'room upgrade', u.label, u.amount, 0, 0, u.amount, 'confirmed', u.pms ? u.pms.status : 'not posted', u.pms ? u.pms.ref || '' : ''];
    }));
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="room-charges-${day}.csv"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end([head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n');
  }
  // the sales report (report.mjs): room service and transfers over a period, by day, dish, room, destination, payment and how they came in.
  // /staff/api/report with no dates is today, as the staff page's header line has always read it.
  if (req.method === 'GET' && (p === '/staff/report' || p === '/staff/report/')) {
    res.writeHead(200, PAGE_HEADERS);
    return res.end(fs.readFileSync(path.join(HERE, 'report.html')));
  }
  if (req.method === 'GET' && (p === '/staff/api/report' || p === '/staff/api/report.csv')) {
    const today = hotelDay(now()), r = parseRange(url.searchParams, today);
    if (r.error) return json(res, 400, { error: r.error });
    if (p.endsWith('.csv')) {
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="sales-${r.from}${r.to === r.from ? '' : '-to-' + r.to}.csv"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(reportCsv(db, { ...r, tzOffsetMin: TZ_OFFSET_MIN }));
    }
    return json(res, 200, buildReport(db, { ...r, tzOffsetMin: TZ_OFFSET_MIN, today, menu: menuStore.current() }));
  }
  // ----- rooms and guest stays (front desk) -----
  if (req.method === 'GET' && (p === '/staff/rooms' || p === '/staff/rooms/')) {
    res.writeHead(200, PAGE_HEADERS);
    return res.end(fs.readFileSync(path.join(HERE, 'rooms.html')));
  }
  if (req.method === 'GET' && p === '/staff/api/rooms') return json(res, 200, { now: now(), today: hotelDay(now()), staysOn: !!db.staysOn, rooms: roomsView(), upsells: upsellDesk(), offers: !!contentStore.upsellOffers(), pms: !!pms, backup: backups.last(), audit: db.audit.slice(-30).reverse() });
  if (req.method === 'GET' && p === '/staff/api/signouts') return json(res, 200, { rooms: Object.entries(db.rooms).filter(([, r]) => r.signout).map(([room, r]) => ({ room, at: r.signout.at, occupied: !!r.stay })) });
  // everything below changes data: needs JSON and a custom header, which a web page on another site cannot send
  if (req.method !== 'POST') return json(res, 404, { error: 'not found' });
  if (req.headers['x-staff'] !== '1' || !/^application\/json/.test(req.headers['content-type'] || '')) return json(res, 400, { error: 'bad request' });
  if (p === '/staff/api/rooms/import') {                     // the in-house list from the PMS, pasted as CSV: check-ins, changes and (optionally) check-outs in one go
    const o = await body(req, 120 * 1024);
    const rows = parseList(o.text);
    if (!rows.length) return json(res, 400, { error: 'the list is empty' });
    const r = applyList(db, rows, { today: hotelDay(now()), nowIso: now(), known: knownRooms(), closeOthers: o.closeOthers === true, dry: o.dry !== false, by: role });
    if (o.dry === false) { audit(role, `imported the in-house list: ${r.summary.checkedIn} in, ${r.summary.updated} changed, ${r.summary.checkedOut} out`); save(); }
    return json(res, 200, r);
  }
  const o = await body(req);
  if ((m = /^\/staff\/api\/orders\/([a-z0-9]{6,40})$/.exec(p))) {
    const r = db.orders.find(x => x.id === m[1]); if (!r) return json(res, 404, { error: 'not found' });
    if (o.status !== undefined) { if (!STATUSES.includes(o.status)) return json(res, 400, { error: 'bad status' }); if (r.status !== o.status) setStatus(r, o.status); }
    if (o.payment !== undefined) { if (!['pending', 'paid', 'failed', 'expired'].includes(o.payment)) return json(res, 400, { error: 'bad payment status' }); r.paymentStatus = o.payment; }
    if (o.pms === 'retry' && r.pms?.status === 'failed') delete r.pms;
    r.updated = now(); save(); await pmsPost(r); return json(res, 200, { ok: true, pms: r.pms || null });
  }
  if ((m = /^\/staff\/api\/upsells\/([a-z0-9]{6,40})\/(confirm|decline)$/.exec(p))) {   // the front desk answers a late check-out or upgrade; the guest's TV is told
    const u = db.upsells.find(x => x.id === m[1]), act = m[2];
    const st = u ? (db.rooms[u.room] || {}).stay : null, live = !!u && Up.sameStay(u, u.room, st ? st.id : '', Date.now());
    // The guest has checked out (a page left open): nothing new goes on a closed bill, and the room's next guest is never told about it.
    if (u && !live && act === 'confirm' && u.status === 'new') return json(res, 409, { error: 'This guest has checked out. Decline it to close it.' });
    const r = Up.answer(u, act, { by: role, reason: o.reason, note: o.note, nowIso: now() });
    if (!r.ok) return json(res, r.status, { error: r.error });
    if (live) db.messages.push({ id: ++db.seq, room: u.room, text: str(Up.guestMessage(u, st && st.id === u.stay ? st.lang : '', r.tookBack), 400), at: now() });
    audit(role, `${act === 'confirm' ? 'confirmed' : r.tookBack ? 'took back' : 'declined'} room ${u.room}: ${u.label}${act === 'confirm' ? ', ' + Up.rp(u.amount) + ' on the room bill' : ''}`);
    save(); if (act === 'confirm') await pmsPostUpsell(u);
    return json(res, 200, { ok: true, upsells: upsellDesk(), pms: u.pms || null, ...(r.tookBack && u.pms?.status === 'posted' ? { warn: 'It was already posted to the PMS: take it off the guest folio there too.' } : {}) });
  }
  if ((m = /^\/staff\/api\/requests\/([a-z0-9]{6,40})$/.exec(p))) {
    const r = db.requests.find(x => x.id === m[1]); if (!r) return json(res, 404, { error: 'not found' });
    if (!['new', 'doing', 'done'].includes(o.status)) return json(res, 400, { error: 'bad status' });
    r.status = o.status; r.updated = now(); save(); return json(res, 200, { ok: true });
  }
  if (p === '/staff/api/messages') {
    const text = str(o.text, 300), room = o.room === '*' ? '*' : str(o.room, 20);
    if (!text || !room) return json(res, 400, { error: 'room and text needed' });
    db.messages.push({ id: ++db.seq, room, text, at: now() }); audit(role, `message to ${room === '*' ? 'all rooms' : 'room ' + room}`); save(); return json(res, 200, { ok: true });
  }
  if ((m = /^\/staff\/api\/rooms\/([A-Za-z0-9._-]{1,20})\/(checkin|stay|checkout|reload|info)$/.exec(p))) {
    const room = m[1], act = m[2], today = hotelDay(now());
    if (!knownRooms().has(room)) return json(res, 404, { error: 'no TV is set up for room ' + room });
    const r = db.rooms[room] || {};
    if (act === 'checkin') {
      if (r.stay && o.replace !== true) return json(res, 409, { error: 'room ' + room + ' is occupied by ' + r.stay.guest, occupied: true });
      const x = parseStay(o, { today, nowIso: now(), by: role }); if (x.error) return json(res, 400, { error: x.error });
      if (r.stay) checkOut(db, room, now());
      checkIn(db, room, x.stay); audit(role, `check-in room ${room}: ${x.stay.guest}`);
    } else if (act === 'stay') {
      if (!r.stay) return json(res, 409, { error: 'room ' + room + ' has no guest checked in' });
      const x = parseStay(o, { today, base: r.stay, nowIso: now(), by: role }); if (x.error) return json(res, 400, { error: x.error });
      db.rooms[room].stay = x.stay; audit(role, `changed the stay in room ${room}`);
    } else if (act === 'checkout') {
      if (!r.stay) return json(res, 200, { ok: true, already: true });
      const had = checkOut(db, room, now()); audit(role, `check-out room ${room}: ${had.guest}`);
    } else if (act === 'info') {                              // facts about the room itself, shown on its TV: the type and the smoking policy
      const type = str(o.type, 30).replace(/[<>&"]/g, ''), smoke = str(o.smoke, 20);
      if (smoke && !['Non-Smoking', 'Smoking'].includes(smoke)) return json(res, 400, { error: 'smoking must be empty, Non-Smoking or Smoking' });
      (db.rooms[room] ||= {}).info = { type, smoke }; audit(role, `room ${room} details: ${type || '-'}, ${smoke || '-'}`);
    } else {
      (db.rooms[room] ||= {}).reload = ((r.reload || 0) % 1e6) + 1; audit(role, `asked room ${room}'s TV to reload`);
    }
    save();
    return json(res, 200, { ok: true, room: roomsView().find(x => x.room === room) });
  }
  if (p === '/staff/api/signouts/ack') {                      // tools/signout-worker.sh confirms the streaming apps were signed out
    const room = str(o.room, 20);
    if (db.rooms[room] && db.rooms[room].signout) { delete db.rooms[room].signout; save(); }
    return json(res, 200, { ok: true });
  }
  return json(res, 404, { error: 'not found' });
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) url.pathname = url.pathname.slice(4);   // the TV's api address may end in /api
    if (url.pathname === '/health') return json(res, 200, { ok: true });
    const im = req.method === 'GET' && /^\/menu-img\/([0-9a-f]{16}\.jpg)$/.exec(url.pathname);   // dish pictures: public (an <img> cannot send the TV's token), unguessable names, never change
    if (im) {
      const f = menuStore.imgFile(im[1]); if (!f) return json(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
      return fs.createReadStream(f).pipe(res);
    }
    const ci = req.method === 'GET' && /^\/content-img\/([0-9a-f]{16}\.(png|jpg))$/.exec(url.pathname);   // the hotel logo: public like the dish pictures
    if (ci) {
      const f = contentStore.imgFile(ci[1]); if (!f) return json(res, 404, { error: 'not found' });
      res.writeHead(200, { 'Content-Type': ci[2] === 'png' ? 'image/png' : 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
      return fs.createReadStream(f).pipe(res);
    }
    if (url.pathname.startsWith('/staff')) return await staffRoute(req, res, url);
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    return await tvRoute(req, res, url);
  } catch (e) {
    const code = e.code === 413 || e.code === 400 ? e.code : 500;
    if (code === 500) console.error(e);
    if (!res.headersSent) json(res, code, { error: code === 500 ? 'server error' : e.message }, code === 413 ? { ...CORS, Connection: 'close' } : CORS);
  }
});
server.requestTimeout = 15000;
server.listen(PORT, HOST, () => {
  housekeeping();
  console.log(`Lamora TV server on http://${HOST}:${PORT}  (staff page: /staff, room-service orders: /staff/orders, rooms: /staff/rooms, kitchen board: /staff/kitchen, menu editor: /staff/menu, hotel content: /staff/content, sales report: /staff/report, data in ${DATA})`);
  console.log('  ' + (KITCHEN_PASSWORD ? "kitchen login: user 'kitchen' (board only)" : 'kitchen login: off (set KITCHEN_PASSWORD for a separate kitchen password)') + ' · ' + (pms ? 'PMS posting: data/pms.mjs' : 'PMS posting: off (charge-to-room list in /staff/api/charges.csv)') + ' · ' + (printer ? 'kitchen printer: ' + printer.state.addr : 'kitchen printer: off (set KITCHEN_PRINTER to print each order)'));
  console.log('  ' + (FNB_PASSWORD ? "F&B login: user 'fnb' (menu editor at /staff/menu + kitchen board)" : 'F&B login: off (set FNB_PASSWORD so the F&B team can edit the menu without the staff password)') + ' · menu: ' + (menuStore.hasMenu() ? 'data/menu.json (rev ' + menuStore.current().rev + ')' : 'none yet (start one at /staff/menu)'));
  for (const l of feeds.summary()) console.log('  ' + l);
});
