// Guest ratings and why they were low (server/ratings.mjs): the rules on their own, then the real server on a free port with a temp
// data folder: My orders telling the TV what to ask, rating an order, "Not now", the reasons, the stay rating's reasons, guest stays,
// what the kitchen board gets (no names) and what the staff page gets, and the TV page's reason codes matching the server's.
//   node tools/verify/ratings-test.mjs <project dir>
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const proj = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  — ' + String(typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 260))); };
const R = await import(pathToFileURL(path.join(proj, 'server/ratings.mjs')).href);

console.log('=== the rules (ratings.mjs) ===');
const T0 = '2026-12-04T12:00:00.000Z', T1 = '2026-12-04T12:05:00.000Z';   // fixed times: nothing here reads the clock
{
  const o = { id: 'o1', type: 'food', status: 'ready', items: [{ name: 'Tofu Salad', qty: 1 }] };
  check('an order that has not been delivered cannot be rated (409)', R.rateOrder(o, { stars: 4 }, T0)[0] === 409 && !o.rating);
  o.status = 'delivered';
  check('stars must be a whole number 0-5', [6, -1, 2.5, '4', null].every(v => R.rateOrder(o, { stars: v }, T0)[0] === 400) && !o.rating);
  check('a transfer or a missing order is not found (404)', R.rateOrder({ type: 'transfer', status: 'delivered' }, { stars: 4 }, T0)[0] === 404 && R.rateOrder(null, { stars: 4 }, T0)[0] === 404);
  const r0 = R.rateOrder(o, { stars: 0 }, T0);
  check('"Not now" is kept as 0 stars (the TV stops asking)', r0[0] === 200 && r0[2] === true && o.rating.stars === 0 && o.rating.at === T0, o.rating);
  check('"Not now" twice changes nothing', R.rateOrder(o, { stars: 0 }, T1)[2] === false && o.rating.at === T0);
  const r4 = R.rateOrder(o, { stars: 4, reasons: ['cold'], note: 'x' }, T1);
  check('after "Not now" the guest can still rate it (My orders); a 4-5 star rating keeps no reasons or note', r4[0] === 200 && o.rating.stars === 4 && o.rating.at === T1 && o.rating.reasons.length === 0 && o.rating.note === '', o.rating);
  check('a rating is not changed afterwards (409, with the stars given)', R.rateOrder(o, { stars: 2 }, T1)[0] === 409 && R.rateOrder(o, { stars: 2 }, T1)[1].stars === 4 && R.rateOrder(o, { stars: 0 }, T1)[0] === 409 && o.rating.stars === 4);
}
{
  const o = { id: 'o2', type: 'food', status: 'delivered', items: [] };
  R.rateOrder(o, { stars: 2 }, T0);
  check('low stars first, without reasons (sent the moment the guest picks them)', o.rating.stars === 2 && o.rating.reasons.length === 0 && o.rating.note === '');
  const r = R.rateOrder(o, { stars: 2, reasons: ['cold', 'slow', 'cold', 'nope', 7, 'clean'], note: '  The soup\nwas   cold  ' }, T1);
  check('then the reasons: known order reasons only, each once, in the guest\'s order; the note on one line', r[0] === 200 && r[2] && JSON.stringify(o.rating.reasons) === '["cold","slow"]' && o.rating.note === 'The soup was cold' && o.rating.whyAt === T1 && o.rating.at === T0, o.rating);
  check('reasons are given once: a retry or a second set changes nothing', R.rateOrder(o, { stars: 2, reasons: ['price'], note: 'again' }, T1)[2] === false && JSON.stringify(o.rating.reasons) === '["cold","slow"]' && o.rating.note === 'The soup was cold');
  const p = { id: 'o3', type: 'food', status: 'delivered' };
  R.rateOrder(p, { stars: 3, note: 'n'.repeat(500) }, T0);
  check('3 stars is still low (reasons kept); the note is cut at 200 characters', p.rating.note.length === 200 && R.LOW === 3);
}
{
  const list = [];
  check('stay rating: bad ids and ratings are refused', R.addFeedback(list, { id: 'x', rating: 4 }, { room: '0516', at: T0 })[0] === 400 && R.addFeedback(list, { id: 'fabcdef1', rating: 0 }, { room: '0516', at: T0 })[0] === 400 && R.addFeedback(list, { id: 'fabcdef1', rating: 6 }, { room: '0516', at: T0 })[0] === 400 && !list.length);
  R.addFeedback(list, { id: 'fabcdef1', rating: 2 }, { room: '0516', guest: 'Michael', stay: 's1', at: T0 });
  check('stay rating stored as before (room, guest, rating) plus the stay', list.length === 1 && list[0].rating === 2 && list[0].room === '0516' && list[0].stay === 's1' && !list[0].reasons, list);
  check('another room cannot add reasons to it', R.addFeedback(list, { id: 'fabcdef1', rating: 2, reasons: ['noise'] }, { room: '0517', at: T1 })[2] === false && !list[0].reasons);
  R.addFeedback(list, { id: 'fabcdef1', rating: 2, reasons: ['noise', 'wifi', 'cold'], note: 'Loud AC' }, { room: '0516', at: T1 });
  check('the same room adds the reasons once: stay reasons only (an order reason is dropped)', JSON.stringify(list[0].reasons) === '["noise","wifi"]' && list[0].note === 'Loud AC' && list.length === 1, list[0]);
  check('... and not twice', R.addFeedback(list, { id: 'fabcdef1', rating: 2, reasons: ['clean'] }, { room: '0516', at: T1 })[2] === false && list[0].reasons.length === 2);
  R.addFeedback(list, { id: 'fabcdef2', rating: 5, reasons: ['noise'], note: 'x' }, { room: '0516', at: T1 });
  check('a 4-5 star stay rating keeps no reasons', !list[1].reasons && !list[1].note);
}
{
  const db = { orders: [
    { id: 'oa', type: 'food', room: '0516', guest: 'Michael', at: '2026-12-04T11:00:00.000Z', items: [{ name: 'Beef Soup', qty: 1, price: 1 }], rating: { stars: 2, at: '2026-12-04T12:00:00.000Z', reasons: ['cold', 'slow'], note: 'Cold soup' } },
    { id: 'ob', type: 'food', room: '0612', guest: 'Ana', at: '2026-12-04T10:00:00.000Z', items: [{ name: 'Fries', qty: 2, price: 1 }], rating: { stars: 5, at: '2026-12-04T11:00:00.000Z', reasons: [], note: '' } },
    { id: 'oc', type: 'food', room: '0612', at: '2026-12-03T10:00:00.000Z', items: [], rating: { stars: 1, at: '2026-12-03T10:30:00.000Z', reasons: ['cold'], note: '' } },   // yesterday (hotel time)
    { id: 'od', type: 'food', room: '0516', at: '2026-12-04T09:00:00.000Z', items: [], rating: { stars: 0, at: '2026-12-04T10:00:00.000Z' } },                         // "Not now": not a rating
    { id: 'oe', type: 'food', room: '0516', at: '2026-11-20T09:00:00.000Z', items: [], rating: { stars: 3, at: '2026-11-20T10:00:00.000Z', reasons: ['taste'], note: '' } } ],   // two weeks ago
  feedback: [{ id: 'fa', at: '2026-12-04T13:00:00.000Z', room: '0516', guest: 'Michael', rating: 2, reasons: ['noise'], note: 'Loud' }, { id: 'fb', at: '2026-12-04T13:30:00.000Z', room: '0612', rating: 4 }] };
  const now = '2026-12-04T14:00:00.000Z';
  const s = R.ratingSummary(db, { from: '2026-12-04', to: '2026-12-04', tzOffsetMin: 420 });
  check('summary for a day: room service and the stay apart, "Not now" not counted, by the hotel day the guest rated', s.orders.count === 2 && s.orders.average === 3.5 && s.orders.low === 1 && s.stay.count === 2 && s.stay.average === 3 && s.stay.low === 1, s);
  check('... with the reasons in words, most often first', JSON.stringify(s.orders.reasons) === '[["Arrived cold",1],["Took too long",1]]' && JSON.stringify(s.stay.reasons) === '[["Noise",1]]', s);
  const w = R.ratingSummary(db, { from: '2026-12-03', to: '2026-12-04', tzOffsetMin: 420 });
  check('... and for two days', w.orders.count === 3 && JSON.stringify(w.orders.reasons[0]) === '["Arrived cold",2]', w.orders);
  const k = R.kitchenRatings(db, { now, tzOffsetMin: 420 });
  check('kitchen: today\'s summary and the last 7 days, newest first (not "Not now", not two weeks ago)', k.today.count === 2 && k.list.map(x => x.id).join() === 'oa,ob,oc' && k.days === 7, k.list.map(x => x.id));
  check('kitchen: room, dishes, stars, reasons in words and the note, and no guest names', k.list[0].room === '0516' && k.list[0].items[0].name === 'Beef Soup' && k.list[0].stars === 2 && k.list[0].reasons.join() === 'Arrived cold,Took too long' && k.list[0].note === 'Cold soup' && !JSON.stringify(k).includes('Michael') && !JSON.stringify(k).includes('Ana'), k.list[0]);
  const st = R.recentRatings(db);
  check('staff page: orders and stay ratings together, newest first, reasons in words', st.map(x => x.kind + ':' + x.id).join() === 'stay:fb,stay:fa,order:oa,order:ob,order:oc,order:oe' && st[1].reasons.join() === 'Noise' && st[1].note === 'Loud' && st[2].guest === 'Michael', st.map(x => x.id));
}

console.log('\n=== the real server ===');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ratings-'));
const PORT = 9100 + Math.floor(Math.random() * 150);
const STAFF = 'staffpass-123', KIT = 'kitchenpass-456';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const TOK = { '0516': 'tv-token-0516-aaaaaaaa', '0517': 'tv-token-0517-bbbbbbbb' };
fs.writeFileSync(path.join(DATA, 'tokens.json'), JSON.stringify({ '0516': sha(TOK['0516']), '0517': sha(TOK['0517']) }));
fs.writeFileSync(path.join(DATA, 'menu.json'), JSON.stringify({ items: [{ name: 'Tofu Salad', price: 35000 }, { name: 'Beef Soup', price: 96000 }], charges: [['Service charge', 0.1, 0], ['Tax', 0.1, 1]] }));
const env = { ...process.env, DATA_DIR: DATA, PORT: String(PORT), STAFF_PASSWORD: STAFF, KITCHEN_PASSWORD: KIT, RATE_PER_MIN: '600' };
let srv;
const BASE = `http://127.0.0.1:${PORT}`;
async function start() {
  srv = spawn('node', [path.join(proj, 'server/server.mjs')], { env, stdio: 'ignore' });
  for (let i = 0; i < 80; i++) { try { await fetch(BASE + '/health'); return; } catch { await new Promise(r => setTimeout(r, 100)); } }
}
process.on('exit', () => srv && srv.kill());
await start();
const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const SA = basic('staff', STAFF), KA = basic('kitchen', KIT);
async function call(method, p, { auth, room, body } = {}) {
  const h = {};
  if (auth) h.Authorization = auth; if (room) h.Authorization = 'Bearer ' + TOK[room];
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (auth && method === 'POST') h['X-Staff'] = '1';
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* not json */ }
  return { s: r.status, j };
}
let n = 0;
const order = async (room, items) => { const id = 'rate' + String(++n).padStart(4, '0') + 'abcdef'; await call('POST', '/orders', { room, body: { id, room, type: 'food', payment: 'cash', items: items.map(([name, qty]) => ({ name, qty, price: 1 })), notes: [] } }); return id; };
const kitchen = (id, status) => call('POST', '/staff/api/kitchen/orders/' + id, { auth: KA, body: { status } });
const myOrder = async (room, id) => (await call('GET', '/my', { room })).j.orders.find(o => o.id === id);

const a = await order('0516', [['Beef Soup', 1], ['Tofu Salad', 2]]);
let m = await myOrder('0516', a);
check('My orders: an order on its way has no rating fields yet', m && !('doneAt' in m) && !('rated' in m), m);
check('the TV cannot rate it before it is delivered (409)', (await call('POST', `/orders/${a}/rating`, { room: '0516', body: { stars: 4 } })).s === 409);
await kitchen(a, 'delivered');
m = await myOrder('0516', a);
check('once delivered, My orders gives the delivery time and no rating yet (the TV asks later)', m.status === 'delivered' && Math.abs(Date.parse(m.doneAt) - Date.now()) < 60000 && !('rated' in m), m);
check('another room\'s TV cannot rate it (404)', (await call('POST', `/orders/${a}/rating`, { room: '0517', body: { stars: 1 } })).s === 404);
check('a TV with no token cannot rate (401)', (await fetch(`${BASE}/orders/${a}/rating`, { method: 'POST', body: '{"stars":1}' })).status === 401);
let r = await call('POST', `/orders/${a}/rating`, { room: '0516', body: { stars: 2 } });
check('the guest gives 2 stars', r.s === 200 && r.j.stars === 2, r);
r = await call('POST', `/orders/${a}/rating`, { room: '0516', body: { stars: 2, reasons: ['cold', 'slow'], note: 'The soup was cold <b>' } });
m = await myOrder('0516', a);
check('then why: My orders now says it was rated (2)', r.s === 200 && m.rated === 2, m);
check('a changed rating is refused (409)', (await call('POST', `/orders/${a}/rating`, { room: '0516', body: { stars: 5 } })).s === 409);

const b = await order('0516', [['Tofu Salad', 1]]);
await kitchen(b, 'delivered');
await call('POST', `/orders/${b}/rating`, { room: '0516', body: { stars: 0 } });
check('"Not now" shows on My orders as rated 0 (the TV does not ask again)', (await myOrder('0516', b)).rated === 0);
const c = await order('0517', [['Beef Soup', 2]]);
await kitchen(c, 'delivered');
await call('POST', `/orders/${c}/rating`, { room: '0517', body: { stars: 5 } });

await call('POST', '/feedback', { room: '0517', body: { id: 'fstay0001', rating: 1, guest: 'Ana' } });
r = await call('POST', '/feedback', { room: '0517', body: { id: 'fstay0001', rating: 1, reasons: ['noise', 'bath'], note: 'No hot water' } });
check('Rate your stay: a low rating, then its reasons under the same id', r.s === 200);
check('feedback with a bad rating is still refused (400)', (await call('POST', '/feedback', { room: '0517', body: { id: 'fstay0002', rating: 9 } })).s === 400);

const k = (await call('GET', '/staff/api/kitchen', { auth: KA })).j;
check('kitchen board (kitchen login): today\'s room-service ratings, "Not now" not counted', k.ratings && k.ratings.today.count === 2 && k.ratings.today.average === 3.5 && k.ratings.today.low === 1, k.ratings && k.ratings.today);
const ka = k.ratings.list.find(x => x.id === a);
check('... the low one with room, dishes, reasons in words and the note', ka && ka.room === '0516' && ka.stars === 2 && ka.reasons.join() === 'Arrived cold,Took too long' && ka.note === 'The soup was cold <b>' && ka.items.length === 2, ka);
check('... and no guest names anywhere in it, nor the stay ratings', !JSON.stringify(k.ratings).includes('Ana') && !JSON.stringify(k.ratings).includes('No hot water'));
const hist = k.orders.find(o => o.id === a);
check('the delivered ticket (History) carries the rating too', hist && hist.rating && hist.rating.stars === 2 && hist.rating.reasons[0] === 'Arrived cold', hist && hist.rating);
const s = (await call('GET', '/staff/api/state', { auth: SA })).j;
check('staff page: room service and stay ratings together, with the reasons in words', s.ratings.length === 3 && s.ratings[0].kind === 'stay' && s.ratings[0].reasons.join() === 'Noise,Bathroom or hot water' && s.ratings[0].note === 'No hot water' && s.ratings.some(x => x.id === a && x.reasons.length === 2), s.ratings);
check('staff page: the reason words come with the state (for the order list)', s.reasons && s.reasons.order.cold === 'Arrived cold' && s.reasons.stay.noise === 'Noise');
check('the kitchen login cannot open the staff state', (await call('GET', '/staff/api/state', { auth: KA })).s === 403);

srv.kill(); await new Promise(r => srv.on('exit', r)); await start();
check('ratings and reasons survive a restart', (await myOrder('0516', a)).rated === 2 && (await call('GET', '/staff/api/state', { auth: SA })).j.ratings[0].note === 'No hot water');

console.log('\n=== guest stays: only this stay\'s orders ===');
r = await call('POST', '/staff/api/rooms/0516/checkin', { auth: SA, body: { guest: 'Next Guest', depart: '2099-01-02' } });
const prev = await order('0517', [['Tofu Salad', 1]]);   // 0517 has no guest checked in (REQUIRE_STAY is off, so the order itself is taken)
const d = await order('0516', [['Tofu Salad', 1]]);
await kitchen(d, 'delivered'); await kitchen(prev, 'delivered');
check('with stays in use: the guest checked in can rate their own order', r.s === 200 && (await call('POST', `/orders/${d}/rating`, { room: '0516', body: { stars: 4 } })).s === 200, r);
check('... but not the previous guest\'s order from before check-in (404)', (await call('POST', `/orders/${b}/rating`, { room: '0516', body: { stars: 1 } })).s === 404);
check('... and a room with no guest checked in rates nothing (404)', (await call('POST', `/orders/${prev}/rating`, { room: '0517', body: { stars: 1 } })).s === 404);

console.log('\n=== the TV page and the server use the same reasons ===');
const page = fs.readFileSync(path.join(proj, 'web/index.html'), 'utf8');
const mm = /WHY=\{o:(\[\[.*?\]\]),\s*s:(\[\[.*?\]\])\}/s.exec(page);
const tv = mm ? { order: JSON.parse(mm[1].replace(/'/g, '"')), stay: JSON.parse(mm[2].replace(/'/g, '"')) } : null;
check('the TV page has its reason lists', !!tv);
for (const kind of ['order', 'stay']) check(`${kind} reasons: same codes and words, same order, on the TV page and the server`, tv && JSON.stringify(tv[kind]) === JSON.stringify(Object.entries(R.REASONS[kind])), tv && tv[kind]);

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
