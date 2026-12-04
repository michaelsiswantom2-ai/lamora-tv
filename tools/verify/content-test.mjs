// End-to-end test of the hotel content editor's server side (/staff/content): logins, starting, saving each section, refusing bad
// values and conflicting saves, history and restore, what the TVs get, and transfer pricing following the editor.
// It starts the real server on a free port with a temp data folder.   node tools/verify/content-test.mjs <project dir>
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const proj = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  — ' + String(extra).slice(0, 300))); };
const clone = x => JSON.parse(JSON.stringify(x));

// ---------- the module on its own ----------
const { createContent } = await import(pathToFileURL(path.join(proj, 'server/content.mjs')).href);
const sample = JSON.parse(fs.readFileSync(path.join(proj, 'server/content.example.json'), 'utf8'));
{
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'content-mod-'));
  let t = 0; const c = createContent({ dataDir: d, samplePath: path.join(proj, 'server/content.example.json'), now: () => new Date(Date.UTC(2026, 11, 4, 3, 0, t++)).toISOString() });
  check('no content.json: the TVs are told nothing (they keep their built-in content)', c.tvView() === null && c.transferPrices() === null);
  check('the starting file is valid and is the same content the TV page has built in', c.apply({ op: 'start' }).ok && c.current().promos.length === 4 && c.current().tabs.length === 6 && c.current().transfers.length === 4);
  const v = c.tvView();
  check('the TV view has the facts, both promotion lists, the tabs (with the train tab marked) and the transfers', v.hotel.wa === '6281200000000' && v.promo.length === 2 && v.promoEve.length === 2 && v.promoEve[1][3] === '@transfer' && v.tabs.find(x => x[0] === 'Getting Around')[2] === 1 && v.transfer[0][0] === 'YIA Airport', JSON.stringify(v).slice(0, 300));
  check('the TV view carries the Indonesian texts that the editor has', v.id['Malioboro Street'] === 'Jalan Malioboro' && v.id['Hotel Facility'] !== undefined, JSON.stringify(v.id).slice(0, 200));
  check('a second start is refused', c.apply({ op: 'start' }).status === 409);
  check('the module refuses reserved names that would break the TV\'s translation table', c.apply({ op: 'save', section: 'promos', was: c.current().promos, value: [{ title: '__proto__', dept: 'Front desk' }] }).status === 400);
  check('a hidden destination is not offered and not priced', (() => { const tr = clone(c.current().transfers); tr[1].hidden = true; c.apply({ op: 'save', section: 'transfers', was: c.current().transfers, value: tr }); return !('Adisutjipto Airport (JOG)' in c.transferPrices()) && c.tvView().transfer.length === 3; })());
}

// ---------- the server ----------
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'content-'));
const PORT = 8950 + Math.floor(Math.random() * 40);
const STAFF = 'staffpass-123', KIT = 'kitchenpass-456', FNB = 'fnbpass-789012';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const TOK = 'tv-token-0516-aaaaaaaa';
fs.writeFileSync(path.join(DATA, 'tokens.json'), JSON.stringify({ '0516': sha(TOK) }));
fs.writeFileSync(path.join(DATA, 'transfer.json'), JSON.stringify({ 'YIA Airport': 300000 }));
const env = { ...process.env, DATA_DIR: DATA, PORT: String(PORT), STAFF_PASSWORD: STAFF, KITCHEN_PASSWORD: KIT, FNB_PASSWORD: FNB, RATE_PER_MIN: '600' };
const srv = spawn('node', [path.join(proj, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; srv.stdout.on('data', d => out += d); srv.stderr.on('data', d => out += d);
process.on('exit', () => srv.kill());
const BASE = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 60; i++) { try { await fetch(BASE + '/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const SA = basic('staff', STAFF), FA = basic('fnb', FNB), KA = basic('kitchen', KIT);
async function call(method, p, { auth, token, body, hdr } = {}) {
  const h = { ...(hdr || {}) };
  if (auth) h.Authorization = auth; if (token) h.Authorization = 'Bearer ' + token;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (auth && method === 'POST' && !(hdr && 'X-Staff' in hdr)) h['X-Staff'] = '1';
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch { /* html */ }
  return { s: r.status, j, txt };
}
const edit = (body, auth = SA) => call('POST', '/staff/api/content', { auth, body });
const state = async () => (await call('GET', '/staff/api/content', { auth: SA })).j;
const tv = q => call('GET', '/content' + (q || ''), { token: TOK });
const order = (o) => call('POST', '/orders', { token: TOK, body: { type: 'transfer', room: '0516', payment: 'cash', pax: 2, date: '2026-12-05', time: '09:00', ...o } });

// ----- logins and the page -----
check('the content page needs a login', (await call('GET', '/staff/content')).s === 401);
check('the kitchen and F&B logins cannot open it or change it', (await call('GET', '/staff/content', { auth: KA })).s === 403 && (await call('GET', '/staff/api/content', { auth: FA })).s === 403 && (await edit({ op: 'start' }, FA)).s === 403);
const pg = await call('GET', '/staff/content', { auth: SA });
check('staff get the page', pg.s === 200 && /<title>Hotel content/.test(pg.txt));
check('the staff, rooms pages link to it', /href="\/staff\/content"/.test((await call('GET', '/staff', { auth: SA })).txt) && /href="\/staff\/content"/.test((await call('GET', '/staff/rooms', { auth: SA })).txt));
check('a change without the staff header is refused (another web site cannot post it)', (await call('POST', '/staff/api/content', { auth: SA, body: { op: 'start' }, hdr: { 'X-Staff': '0' } })).s === 400);
check('a TV without a token gets nothing', (await call('GET', '/content')).s === 401);

// ----- before anything is started -----
let st = await state();
check('before starting: not started, and TVs are told 404 (they keep their built-in content)', st.started === false && st.content === null && (await tv()).s === 404);
const db = () => JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8'));
const o0 = await order({ id: 'tr00000001', dest: 'YIA Airport', price: 1 });
await new Promise(res => setTimeout(res, 400));
check('before starting: transfer prices still come from transfer.json', o0.s === 200 && db().orders.find(x => x.id === 'tr00000001').total === 300000, JSON.stringify(o0.j));
check('saving before starting is refused', (await edit({ op: 'save', section: 'facts', was: {}, value: {} })).s === 409);

// ----- start -----
const s0 = await edit({ op: 'start' });
check('start copies the built-in content to the server', s0.s === 200 && s0.j.started && s0.j.content.rev === 1 && s0.j.history[0].summary.startsWith('Started'));
let r = await tv();
check('the TVs now get the content (rev 1)', r.s === 200 && r.j.rev === 1 && r.j.promo.length === 2);
check('a TV that already has rev 1 is told "same" and no body', (await tv('?rev=1')).j?.same === true);

// ----- facts -----
st = await state();
let f = clone(st.content.facts);
f.wa = '+62 812-3456-7890'; f.portalPass = 'newpass26'; f.kitchenOpen = '07:00'; f.hospital = 'RS Panti Rapih';
let s1 = await edit({ op: 'save', section: 'facts', was: st.content.facts, value: f });
check('facts: saved; the WhatsApp number is cleaned to digits', s1.s === 200 && s1.j.content.facts.wa === '6281234567890' && s1.j.content.rev === 2, JSON.stringify(s1.j).slice(0, 200));
check('facts: the history line names what changed and hides the Wi-Fi password', /WhatsApp \(reception\) "6281200000000" → "6281234567890"/.test(s1.j.history[0].summary) && /Wi-Fi sign-in password changed/.test(s1.j.history[0].summary) && !s1.j.history[0].summary.includes('newpass26'), s1.j.history[0].summary);
r = await tv('?rev=1');
check('facts reach the TV', r.j.rev === 2 && r.j.hotel.wa === '6281234567890' && r.j.hotel.portal.pass === 'newpass26' && r.j.kitchen.open === '07:00' && r.j.hotel.hospital === 'RS Panti Rapih');
for (const [what, k, v, re] of [['a WhatsApp number starting with 0', 'wa', '081234567890', /country code/], ['an empty reception WhatsApp', 'wa', '', /reception WhatsApp/], ['a kitchen time like 7.00', 'kitchenOpen', '7.00', /24-hour/], ['an http review link', 'reviewUrl', 'http://g.page/x', /https/], ['a text extension', 'ext', 'front', /digits/]]) {
  const cur = (await state()).content.facts, bad = { ...cur, [k]: v };
  const e = await edit({ op: 'save', section: 'facts', was: cur, value: bad });
  check(`facts: ${what} is refused with a plain message`, e.s === 400 && re.test(e.j.error), JSON.stringify(e.j));
}
const same = await edit({ op: 'save', section: 'facts', was: (await state()).content.facts, value: (await state()).content.facts });
check('saving without a change makes no new version', same.j.unchanged === true && same.j.content.rev === 2);

// ----- conflicting saves -----
st = await state();
const pA = clone(st.content.promos), pB = clone(st.content.promos);
pA[0].text = 'Buffet 06:00–10:30 · Restaurant Sagan'; pB[0].hidden = true;
const a = await edit({ op: 'save', section: 'promos', was: st.content.promos, value: pA });
const b = await edit({ op: 'save', section: 'promos', was: st.content.promos, value: pB });
check('two people editing promotions: the second save is refused instead of overwriting the first', a.s === 200 && b.s === 409 && /reload/i.test(b.j.error) && (await state()).content.promos[0].text === pA[0].text);
const t1 = clone((await state()).content.transfers); t1[0].price = 375000;
check('…but a save to another section still works', (await edit({ op: 'save', section: 'transfers', was: st.content.transfers, value: t1 })).s === 200);

// ----- promotions -----
st = await state();
let P = clone(st.content.promos);
P.push({ title: 'Sunset Rooftop Happy Hour', titleId: 'Happy Hour Rooftop', text: 'Two for one, 17:00–19:00', textId: 'Beli satu gratis satu, 17.00–19.00', dept: 'Food & drink', action: 'request', req: '', when: 'always', hidden: false });
P[1].hidden = true;                                        // Alaya Spa off the TV
[P[0], P[2]] = [P[2], P[0]];
let s2 = await edit({ op: 'save', section: 'promos', was: st.content.promos, value: P });
r = await tv();
check('promotions: a new one is added with an id, the request name defaults to the title', s2.s === 200 && /^[0-9a-f]{8}$/.test(s2.j.content.promos[4].id) && s2.j.content.promos[4].req === 'Sunset Rooftop Happy Hour');
check('promotions: hidden ones are not sent, "before departure" ones go in their own list', r.j.promo.map(p => p[0]).join('|') === 'Jogja Heritage Breakfast|Sunset Rooftop Happy Hour' && r.j.promoEve.map(p => p[0]).join('|') === 'Late check-out|Airport & station transfer', JSON.stringify(r.j.promo));
check('promotions: the Indonesian title and text travel with them', r.j.id['Sunset Rooftop Happy Hour'] === 'Happy Hour Rooftop' && r.j.id['Two for one, 17:00–19:00'] === 'Beli satu gratis satu, 17.00–19.00');
check('promotions: the history line says what happened', /added promotion "Sunset Rooftop Happy Hour"/.test(s2.j.history[0].summary) && /"Alaya Spa": hidden/.test(s2.j.history[0].summary), s2.j.history[0].summary);
const bp = clone(s2.j.content.promos); bp[0].title = '';
check('promotions: one without a title is refused', (await edit({ op: 'save', section: 'promos', was: s2.j.content.promos, value: bp })).s === 400);

// ----- Hotel Info tabs -----
st = await state();
let TB = clone(st.content.tabs);
TB[0].items.push({ title: 'Business Centre', titleId: 'Pusat Bisnis', text: 'Lobby level, 24 hours. Printing at the front desk.', textId: '', map: false });
TB[5].name = 'Transport'; TB[5].nameId = 'Transportasi';      // the train tab renamed: it still lists trains (flag, not the name)
let s3 = await edit({ op: 'save', section: 'tabs', was: st.content.tabs, value: TB });
r = await tv();
check('Hotel Info: an entry is added and a renamed tab keeps the train times', s3.s === 200 && r.j.tabs[0][1].some(x => x[0] === 'Business Centre') && r.j.tabs[5][0] === 'Transport' && r.j.tabs[5][2] === 1 && r.j.id.Transport === 'Transportasi');
const tb2 = clone(s3.j.content.tabs); tb2[1].trains = true;
check('Hotel Info: two train tabs are refused', (await edit({ op: 'save', section: 'tabs', was: s3.j.content.tabs, value: tb2 })).s === 400);
check('Hotel Info: an empty list of tabs is refused', (await edit({ op: 'save', section: 'tabs', was: s3.j.content.tabs, value: [] })).s === 400);

// ----- transfers and pricing -----
st = await state();
let TR = clone(st.content.transfers);
TR.push({ dest: 'Borobudur Temple', destId: 'Candi Borobudur', price: 650000, hidden: false });
TR[3].hidden = true;                                        // Lempuyangan off
let s4 = await edit({ op: 'save', section: 'transfers', was: st.content.transfers, value: TR });
check('transfers: saved, the history shows the price change made earlier', s4.s === 200 && (await state()).history.some(h => /"YIA Airport": Rp 350\.000 → Rp 375\.000/.test(h.summary)));
let o = await order({ id: 'tr00000002', dest: 'YIA Airport', price: 1000 });
await new Promise(res => setTimeout(res, 400));
check('a transfer is billed at the editor\'s price, not the TV\'s and not transfer.json', o.s === 200 && db().orders.find(x => x.id === 'tr00000002').total === 375000);
check('a new destination can be booked at its price', (await order({ id: 'tr00000003', dest: 'Borobudur Temple', price: 1 })).s === 200);
check('a hidden destination cannot be booked', (await order({ id: 'tr00000004', dest: 'Lempuyangan Railway Station', price: 90000 })).s === 400);
const tr3 = clone(s4.j.content.transfers); tr3[0].price = 500;
check('a price under Rp 1.000 is refused (prices are in rupiah)', (await edit({ op: 'save', section: 'transfers', was: s4.j.content.transfers, value: tr3 })).s === 400);

// ----- history and restore -----
st = await state();
const revNow = st.content.rev, v2 = st.history.find(h => h.rev === 2);
const rs = await edit({ op: 'restore', rev: 2 });
r = await tv();
check('restore puts everything back as it was in that version, as a new version', rs.s === 200 && rs.j.content.rev === revNow + 1 && r.j.promo.length === 2 && r.j.promo.every(p => p[0] !== 'Sunset Rooftop Happy Hour') && r.j.hotel.wa === '6281234567890' && !r.j.transfer.some(x => x[0] === 'Borobudur Temple') && /Restored version 2/.test(rs.j.history[0].summary), JSON.stringify(r.j.promo));
check('later versions stay in the history, so the restore can be undone too', rs.j.history.some(h => h.rev === revNow) && !!v2);
check('a version that is not stored is refused', (await edit({ op: 'restore', rev: 999 })).s === 404);

// ----- the TV's own version, the front desk audit trail, a restart -----
await call('POST', '/heartbeat', { token: TOK, body: { room: '0516', crev: rs.j.content.rev } });
await new Promise(res => setTimeout(res, 300));
check('the content page shows which version each TV has (from the heartbeat)', (await state()).tvs['0516'] === rs.j.content.rev);
const rooms = (await call('GET', '/staff/api/rooms', { auth: SA })).j;
check('content changes appear in the front desk audit trail', rooms.audit.some(a => /^hotel content: /.test(a.what)));
srv.kill(); await new Promise(res => setTimeout(res, 400));
const srv2 = spawn('node', [path.join(proj, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let out2 = ''; srv2.stdout.on('data', d => out2 += d);
process.on('exit', () => srv2.kill());
for (let i = 0; i < 60; i++) { try { await fetch(BASE + '/health'); break; } catch { await new Promise(res => setTimeout(res, 100)); } }
await new Promise(res => setTimeout(res, 200));
check('after a restart the content and its history are still there, and the start-up line says so', (await tv()).j?.rev === rs.j.content.rev && (await state()).history.length >= 7 && /hotel content: data\/content\.json/.test(out2), out2);
srv2.kill();

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
