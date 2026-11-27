// End-to-end test of the kitchen board server side: roles, status flow, sold-out list, PowerPro posting hook,
// charge-to-room CSV, train timetable endpoint. It starts the real server on a free port with a temp data folder.
//   node tools/verify/kitchen-test.mjs <project dir>
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const proj = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  — ' + String(extra).slice(0, 220))); };

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'kitchen-'));
const PORT = 8800 + Math.floor(Math.random() * 150);
const STAFF = 'staffpass-123', KIT = 'kitchenpass-456';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const TOK = { 516: 'tv-token-0516-aaaaaaaa', 517: 'tv-token-0517-bbbbbbbb' };
fs.writeFileSync(path.join(DATA, 'tokens.json'), JSON.stringify({ '0516': sha(TOK[516]), '0517': sha(TOK[517]) }));
fs.writeFileSync(path.join(DATA, 'menu.json'), JSON.stringify({ items: [{ name: 'Tofu Salad', price: 35000 }, { name: 'Beef Soup', price: 96000 }, { name: 'Fries', price: 27000 }], charges: [['Service charge', 0.1, 0], ['Tax', 0.1, 1]] }));
fs.writeFileSync(path.join(DATA, 'transfer.json'), JSON.stringify({ 'YIA Airport': 350000, 'Tugu Railway Station': 90000 }));
// a stand-in for the PowerPro adapter: records every call, fails once for the order whose room is 0517
fs.writeFileSync(path.join(DATA, 'pms.mjs'), `
import fs from 'node:fs';
const log = new URL('./pms-calls.json', import.meta.url);
let failedOnce = false;
export async function postCharge(o) {
  const a = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : [];
  a.push({ id: o.id, room: o.room, total: o.total, charges: o.charges, type: o.type }); fs.writeFileSync(log, JSON.stringify(a));
  if (o.room === '0517' && !failedOnce) { failedOnce = true; throw new Error('PMS offline'); }
  return { ref: 'FOLIO-' + o.id.slice(0, 6) };
}`);
const hhmm = ms => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Jakarta' }).format(new Date(ms));
const NOW = Date.now();
fs.writeFileSync(path.join(DATA, 'trains.json'), JSON.stringify({ updated: new Date(NOW).toISOString().slice(0, 10), stations: {
  Tugu: { dep: [[hhmm(NOW + 20 * 60e3), 'Taksaka', 'Gambir'], [hhmm(NOW + 90 * 60e3), 'Commuter Line', 'Palur']], arr: [[hhmm(NOW + 30 * 60e3), 'Argo Lawu', 'Solo Balapan']] },
  Lempuyangan: { dep: [[hhmm(NOW + 40 * 60e3), 'Gaya Baru Malam', 'Jakarta']], arr: [] } } }));

const env = { ...process.env, DATA_DIR: DATA, PORT: String(PORT), STAFF_PASSWORD: STAFF, KITCHEN_PASSWORD: KIT, RATE_PER_MIN: '600' };
const bad = spawnSync('node', [path.join(proj, 'server/server.mjs')], { env: { ...env, KITCHEN_PASSWORD: STAFF }, encoding: 'utf8', timeout: 5000 });
check('the kitchen password must differ from the staff password (server refuses to start)', bad.status === 1 && /KITCHEN_PASSWORD/.test(bad.stderr), bad.stderr);
const short = spawnSync('node', [path.join(proj, 'server/server.mjs')], { env: { ...env, KITCHEN_PASSWORD: 'short' }, encoding: 'utf8', timeout: 5000 });
check('a short kitchen password is refused too', short.status === 1, short.stderr);

const srv = spawn('node', [path.join(proj, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; srv.stdout.on('data', d => out += d); srv.stderr.on('data', d => out += d);
process.on('exit', () => srv.kill());
const BASE = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 60; i++) { try { await fetch(BASE + '/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const KA = basic('kitchen', KIT), SA = basic('staff', STAFF);
async function call(method, p, { auth, token, body, hdr } = {}) {
  const h = { ...(hdr || {}) };
  if (auth) h.Authorization = auth; if (token) h.Authorization = 'Bearer ' + token;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (auth && method === 'POST') h['X-Staff'] = '1';
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* html or csv */ }
  return { s: r.status, j, t, h: r.headers };
}
const id = () => crypto.randomBytes(8).toString('hex');
const order = (room, items, extra = {}) => ({ id: id(), room, type: 'food', payment: 'cash', items, notes: [], ...extra });

console.log('--- logins and roles');
check('startup log tells how the kitchen login and PMS posting are set', /kitchen login: user 'kitchen'/.test(out) && /PMS posting: data\/pms\.mjs/.test(out), out);
check('no login: 401 on the kitchen board', (await call('GET', '/staff/kitchen')).s === 401);
check('wrong kitchen password: 401', (await call('GET', '/staff/kitchen', { auth: basic('kitchen', 'nope-nope-nope') })).s === 401);
let r = await call('GET', '/staff/kitchen', { auth: KA });
check('kitchen login opens the board (HTML, no-store, CSP)', r.s === 200 && /<title>Kitchen/.test(r.t) && r.h.get('cache-control') === 'no-store' && /default-src 'none'/.test(r.h.get('content-security-policy')), r.s);
check('staff login opens the board too', (await call('GET', '/staff/kitchen', { auth: SA })).s === 200);
check('kitchen login cannot open the staff page', (await call('GET', '/staff', { auth: KA })).s === 403);
check('kitchen login cannot read staff data (guests, messages, rooms)', (await call('GET', '/staff/api/state', { auth: KA })).s === 403);
check('kitchen login cannot read the report or the room-charge CSV', (await call('GET', '/staff/api/report', { auth: KA })).s === 403 && (await call('GET', '/staff/api/charges.csv', { auth: KA })).s === 403);
check('kitchen login cannot mark payments or send messages', (await call('POST', '/staff/api/messages', { auth: KA, body: { room: '*', text: 'hi' } })).s === 403);

console.log('--- orders on the board');
const o1 = order('0516', [{ name: 'Tofu Salad', qty: 2, price: 1 }, { name: 'Beef Soup', qty: 1, price: 1 }], { notes: ['No spice', 'Allergy: call me'], guest: 'Michael Siswanto' });
r = await call('POST', '/orders', { token: TOK[516], body: o1 });
check('a TV order is accepted', r.s === 200 && r.j.status === 'new', r.t);
const tr = order('0516', [], { type: 'transfer', dest: 'YIA Airport', pax: 2, date: '2026-12-01', time: '10:30', payment: 'bill' });
delete tr.items; delete tr.notes;
check('a transfer booking is accepted', (await call('POST', '/orders', { token: TOK[516], body: tr })).s === 200);
r = await call('GET', '/staff/api/kitchen', { auth: KA });
const k1 = r.j.orders.find(o => o.id === o1.id);
check('the board shows the food order with items and kitchen notes', k1 && k1.status === 'new' && k1.items.length === 2 && k1.notes.includes('Allergy: call me') && k1.room === '0516', JSON.stringify(r.j.orders));
check('the guest name is not sent to the kitchen screen', !JSON.stringify(r.j).includes('Michael'));
check('transfers are not on the kitchen board', !r.j.orders.some(o => o.id === tr.id));
check('the server prices the order itself: 2x35,000 + 96,000 = 166,000 + 10% + 10% on the total = 200,860', k1.total === 200860, k1.total);
check('menu names are offered for the sold-out panel', Array.isArray(r.j.menu) && r.j.menu.includes('Fries'), r.j.menu);

console.log('--- status flow');
const set = (oid, st, who = KA) => call('POST', `/staff/api/kitchen/orders/${oid}`, { auth: who, body: { status: st } });
check('start preparing', (await set(o1.id, 'preparing')).s === 200);
check('mark ready', (await set(o1.id, 'ready')).s === 200);
r = await call('GET', '/staff/api/kitchen', { auth: KA });
const k2 = r.j.orders.find(o => o.id === o1.id);
check('each step is time-stamped; avg time to ready is reported', k2.status === 'ready' && k2.times.preparing && k2.times.ready && r.j.stats.avgPrepMin !== null && r.j.stats.today === 1, JSON.stringify([k2.times, r.j.stats]));
check('the TV sees the new status when it asks', (await call('GET', `/orders/${o1.id}`, { token: TOK[516] })).j.status === 'ready');
check('an unknown status is refused', (await set(o1.id, 'flying')).s === 400);
check('a transfer cannot be changed from the kitchen board', (await set(tr.id, 'delivered')).s === 404);
check('a plain request without the X-Staff header is refused (cross-site safety)', (await fetch(`${BASE}/staff/api/kitchen/orders/${o1.id}`, { method: 'POST', headers: { Authorization: KA, 'Content-Type': 'application/json' }, body: '{"status":"delivered"}' })).status === 400);
check('deliver', (await set(o1.id, 'delivered')).s === 200);
r = await call('GET', '/staff/api/kitchen', { auth: KA });
check('a delivered order moves to the history list with its status', r.j.orders.find(o => o.id === o1.id)?.status === 'delivered' && r.j.stats.delivered === 1);
const cn = order('0516', [{ name: 'Fries', qty: 1, price: 1 }]); await call('POST', '/orders', { token: TOK[516], body: cn });
check('cancel works and is counted', (await set(cn.id, 'cancelled')).s === 200 && (await call('GET', '/staff/api/kitchen', { auth: KA })).j.stats.cancelled === 1);

console.log('--- sold-out list');
const so = (name, out, who = KA) => call('POST', '/staff/api/kitchen/soldout', { auth: who, body: { name, out } });
check('mark an item sold out', (await so('Tofu Salad', true)).j?.soldout?.includes('Tofu Salad'));
check('the TV can read the list', (await call('GET', '/soldout', { token: TOK[516] })).j.out.includes('Tofu Salad'));
check('the TV list needs the room token', (await call('GET', '/soldout')).s === 401);
r = await call('POST', '/orders', { token: TOK[516], body: order('0516', [{ name: 'Tofu Salad', qty: 1, price: 1 }, { name: 'Fries', qty: 1, price: 1 }]) });
check('an order containing a sold-out item is refused with 409 and the item names', r.s === 409 && r.j.soldOut?.[0] === 'Tofu Salad', r.t);
check('an item that is not on the menu cannot be switched off', (await so('Moon Cake', true)).s === 400);
const keep = order('0516', [{ name: 'Fries', qty: 1, price: 1 }]);
check('other items are still accepted', (await call('POST', '/orders', { token: TOK[516], body: keep })).s === 200);
check('an order that was placed before the item ran out is not touched (retry is idempotent)', (await call('POST', '/orders', { token: TOK[516], body: o1 })).s === 200);
check('switch it back on', (await so('Tofu Salad', false)).j?.soldout?.length === 0);
check('and the TV can order it again', (await call('POST', '/orders', { token: TOK[516], body: order('0516', [{ name: 'Tofu Salad', qty: 1, price: 1 }]) })).s === 200);

console.log('--- PowerPro posting hook (charge to room)');
const calls = () => { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'pms-calls.json'), 'utf8')); } catch { return []; } };
const b1 = order('0516', [{ name: 'Beef Soup', qty: 1, price: 1 }], { payment: 'bill' });
await call('POST', '/orders', { token: TOK[516], body: b1 });
await set(b1.id, 'preparing'); await set(b1.id, 'ready');
check('nothing is posted before delivery', calls().length === 0);
await set(b1.id, 'delivered');
let c = calls();
check('delivery posts the charge once, with the order id as the reference, total and charge lines', c.length === 1 && c[0].id === b1.id && c[0].total === 116160 && c[0].charges.length === 2 && c[0].room === '0516', JSON.stringify(c));
r = await call('GET', '/staff/api/state', { auth: SA });
check('the staff page sees "posted" and the folio reference', r.j.orders.find(o => o.id === b1.id)?.pms?.status === 'posted' && /^FOLIO-/.test(r.j.orders.find(o => o.id === b1.id).pms.ref) && r.j.pms === true);
await set(b1.id, 'ready'); await set(b1.id, 'delivered');
check('delivering the same order again never posts twice', calls().length === 1, calls().length);
const cash = order('0516', [{ name: 'Fries', qty: 1, price: 1 }], { payment: 'cash' });
await call('POST', '/orders', { token: TOK[516], body: cash }); await set(cash.id, 'delivered');
check('cash orders are not posted to the room folio', calls().length === 1);
const cx = order('0516', [{ name: 'Fries', qty: 1, price: 1 }], { payment: 'bill' });
await call('POST', '/orders', { token: TOK[516], body: cx }); await set(cx.id, 'cancelled');
check('a cancelled charge-to-room order is not posted', calls().length === 1);
const b2 = order('0517', [{ name: 'Fries', qty: 2, price: 1 }], { payment: 'bill' });
await call('POST', '/orders', { token: TOK[517], body: b2 }); await set(b2.id, 'delivered');
r = await call('GET', '/staff/api/state', { auth: SA });
check('when the PMS is down the order is flagged failed with the reason, and still delivered', r.j.orders.find(o => o.id === b2.id)?.pms?.status === 'failed' && /PMS offline/.test(r.j.orders.find(o => o.id === b2.id).pms.error) && r.j.orders.find(o => o.id === b2.id).status === 'delivered');
r = await call('POST', `/staff/api/orders/${b2.id}`, { auth: SA, body: { pms: 'retry' } });
check('staff can retry; it posts on the second try', r.j?.pms?.status === 'posted' && calls().filter(x => x.id === b2.id).length === 2, r.t);
const tb = order('0516', [], { type: 'transfer', dest: 'Tugu Railway Station', pax: 1, date: '2026-12-01', time: '08:00', payment: 'bill' }); delete tb.items; delete tb.notes;
await call('POST', '/orders', { token: TOK[516], body: tb }); await call('POST', `/staff/api/orders/${tb.id}`, { auth: SA, body: { status: 'delivered' } });
check('a charge-to-room transfer is posted too (staff page)', calls().some(x => x.id === tb.id && x.type === 'transfer' && x.total === 90000), JSON.stringify(calls().map(x => x.type)));

console.log('--- room-charge CSV for the front desk');
r = await call('GET', '/staff/api/charges.csv', { auth: SA });
const lines = r.t.trim().split('\r\n');
check('CSV: header, one row per charge-to-room order, none for cash or cancelled', r.s === 200 && /text\/csv/.test(r.h.get('content-type')) && lines[0].startsWith('date,time,room,order') && lines.length === 1 + 4 && !r.t.includes(cash.id.toUpperCase()) && !r.t.includes(cx.id.toUpperCase()), r.t);
check('CSV: service charge, tax and total columns are filled for food orders and the PMS state is shown', lines.some(l => l.includes(b1.id.toUpperCase()) && l.includes(',9600,10560,116160,') && l.includes('posted')), lines.join('\n'));

console.log('--- train timetable endpoint');
r = await call('GET', '/trains', { token: TOK[516] });
check('/trains needs the room token', (await call('GET', '/trains')).s === 401);
const tug = r.j?.stations?.Tugu;
check('next departures and arrivals per station, trains as [time, train, place]', r.s === 200 && tug && tug.dep.length >= 1 && tug.arr.length >= 1 && tug.dep[0].length === 3 && r.j.stations.Lempuyangan.dep.length >= 1 && !r.j.stations.Lempuyangan.arr.length, r.t);
check('no fares, no prices in the answer', !/fare|price|tarif|Rp/i.test(r.t), r.t);
fs.writeFileSync(path.join(DATA, 'trains.json'), JSON.stringify({ updated: '2020-01-01', stations: { Tugu: { dep: [['10:00', 'X', 'Y']], arr: [] } } }));
check('an out-of-date timetable file is not shown (503 with the reason)', (await call('GET', '/trains', { token: TOK[516] })).s === 503);
fs.rmSync(path.join(DATA, 'trains.json'));
check('no timetable file: 503, the TV hides the entries', (await call('GET', '/trains', { token: TOK[516] })).s === 503);

srv.kill();
console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
