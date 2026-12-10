// Server side of room-service order taking (/staff/orders): logins, orders entered by phone / WhatsApp / at the desk (priced from the
// menu, stamped with the stay, refused when a dish is unknown or sold out), confirming with a waiting time, declining with a reason,
// delivery with the payment collected, and what the kitchen board, the guest's TV, the room charges and the report then show.
// It starts the real server on a free port with a temp data folder.   node tools/verify/orders-test.mjs <project dir>
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const proj = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  — ' + String(typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 300))); };

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'orders-'));
const PORT = 9100 + Math.floor(Math.random() * 150);
const STAFF = 'staffpass-123', KIT = 'kitchenpass-456', FNB = 'fnbpass-789';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const TOK = { '0516': 'tv-token-0516-aaaaaaaa', '0517': 'tv-token-0517-bbbbbbbb' };
fs.writeFileSync(path.join(DATA, 'tokens.json'), JSON.stringify(Object.fromEntries(Object.entries(TOK).map(([r, t]) => [r, sha(t)]))));
fs.writeFileSync(path.join(DATA, 'menu.json'), JSON.stringify({ cats: [{ n: 'Appetizer', i: 'Pembuka' }, { n: 'Soup', i: 'Sup' }, { n: 'Western', i: 'Barat' }],
  items: [{ name: 'Tofu Salad', cat: 'Appetizer', price: 35000, nameId: 'Salad Tahu' }, { name: 'Beef Soup', cat: 'Soup', price: 96000 }, { name: 'Fries', cat: 'Western', price: 27000 },
    { name: 'Secret Dish', cat: 'Western', price: 10000, hidden: true }], charges: [['Service charge', 0.1, 0], ['Tax', 0.1, 1]] }));

const env = { ...process.env, DATA_DIR: DATA, PORT: String(PORT), STAFF_PASSWORD: STAFF, KITCHEN_PASSWORD: KIT, FNB_PASSWORD: FNB, RATE_PER_MIN: '600' };
const srv = spawn('node', [path.join(proj, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; srv.stdout.on('data', d => out += d); srv.stderr.on('data', d => out += d);
process.on('exit', () => srv.kill());
const BASE = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 60; i++) { try { await fetch(BASE + '/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const SA = basic('staff', STAFF), KA = basic('kitchen', KIT), FA = basic('fnb', FNB);
async function call(method, p, { auth, token, body, noHeader } = {}) {
  const h = {};
  if (auth) h.Authorization = auth; if (token) h.Authorization = 'Bearer ' + token;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (auth && method === 'POST' && !noHeader) h['X-Staff'] = '1';
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* html */ }
  return { s: r.status, j, t, h: r.headers };
}
const id = () => 'p' + crypto.randomBytes(7).toString('hex');
const take = (o, auth = FA) => call('POST', '/staff/api/orders/new', { auth, body: { id: id(), source: 'phone', payment: 'cash', ...o } });
const mins = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 60000);
// the day's report counts one hotel day (UTC+7): never let the orders below straddle the hotel's midnight
const toMidnight = 864e5 - (Date.now() + 7 * 3600e3) % 864e5;
if (toMidnight < 30e3) await new Promise(r => setTimeout(r, toMidnight + 1000));
const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);

// a guest checked in to 0516 (the front desk), nobody in 0517
await call('POST', '/staff/api/rooms/0516/checkin', { auth: SA, body: { guest: 'Michael Siswanto', sal: 'Mr.', lang: 'id', arrive: today } });

console.log('--- logins');
check('the startup line names the new page', /room-service orders: \/staff\/orders/.test(out), out.slice(0, 300));
check('no login: 401', (await call('GET', '/staff/orders')).s === 401);
let r = await call('GET', '/staff/orders', { auth: FA });
check('the F&B login opens the page (HTML, no-store, the same strict page policy)', r.s === 200 && /<title>Room service orders/.test(r.t) && r.h.get('cache-control') === 'no-store' && /default-src 'none'/.test(r.h.get('content-security-policy')), r.s + ' ' + r.t.slice(0, 80));
check('the staff login opens it too', (await call('GET', '/staff/orders', { auth: SA })).s === 200);
check('the kitchen login opens it (for the delivery list)', (await call('GET', '/staff/orders', { auth: KA })).s === 200);
let st = (await call('GET', '/staff/api/orders', { auth: FA })).j;
check('F&B and staff get the menu (only dishes guests can order), the charges and the rooms with the checked-in guest',
  st.role === 'fnb' && st.menu.items.map(i => i.name).join() === 'Tofu Salad,Beef Soup,Fries' && st.menu.items[0].nameId === 'Salad Tahu' && st.menu.charges.length === 2
  && st.rooms.find(x => x.room === '0516').guest === 'Michael Siswanto' && st.rooms.find(x => x.room === '0516').lang === 'id' && st.rooms.find(x => x.room === '0517').guest === '', st);
const kst = (await call('GET', '/staff/api/orders', { auth: KA })).j;
check('the kitchen login gets the orders only: no menu, no rooms list, no guest names', kst.role === 'kitchen' && !('menu' in kst) && !('rooms' in kst), kst);
check('the kitchen login cannot enter an order', (await take({ room: '0516', items: [{ name: 'Fries', qty: 1 }] }, KA)).s === 403);
check('a change without the X-Staff header is refused (a web page on another site cannot send it)',
  (await call('POST', '/staff/api/orders/new', { auth: FA, noHeader: true, body: { id: id(), room: '0516', source: 'phone', payment: 'cash', items: [{ name: 'Fries', qty: 1 }] } })).s === 400);

console.log('--- entering an order');
r = await take({ room: '0516', items: [{ name: 'Tofu Salad', qty: 2, price: 1 }, { name: 'Beef Soup', qty: 1 }], notes: ['No spice'], note: 'Extra sambal on the side', eta: 30 });
const phone = r.j;
check('a phone order is priced from the menu (the price sent is ignored), with service 10% and tax 10% on top: 166,000 → 200,860',
  r.s === 200 && phone.sub === 166000 && phone.charges.map(c => c.amount).join() === '16600,18260' && phone.total === 200860, r.j);
check('it takes the name of the guest checked in to the room', phone.guest === 'Michael Siswanto');
st = (await call('GET', '/staff/api/orders', { auth: SA })).j;
let rec = st.orders.find(o => o.id === phone.id);
check('it is stored as a phone order by the F&B login, confirmed with 30 minutes, with the kitchen notes and the free note',
  rec && rec.source === 'phone' && rec.by === 'fnb' && rec.ack && rec.ack.eta === 30 && mins(rec.at, rec.due) === 30 && rec.notes.join('|') === 'No spice|Extra sambal on the side' && rec.status === 'new', rec);
let k = (await call('GET', '/staff/api/kitchen', { auth: KA })).j.orders.find(o => o.id === phone.id);
check('the kitchen board shows it, marked as a phone order with the time promised to the guest', k && k.source === 'phone' && mins(k.at, k.due) === 30, k);
let my = (await call('GET', '/my', { token: TOK['0516'] })).j.orders.find(o => o.id === phone.id);
check("the guest's TV lists it under My orders with the arrival time", my && my.status === 'new' && mins(rec.at, my.due) === 30 && !('reason' in my), my);
check("room 0517's TV does not see it", !(await call('GET', '/my', { token: TOK['0517'] })).j.orders.some(o => o.id === phone.id));
r = await call('POST', '/staff/api/orders/new', { auth: SA, body: { id: phone.id, room: '0516', source: 'phone', payment: 'cash', items: [{ name: 'Fries', qty: 1 }] } });
check('the same order sent again is not added twice: the answer says who entered it and when', r.s === 200 && r.j.duplicate === true && r.j.by === 'fnb' && r.j.total === 200860 && st.orders.filter(o => o.id === phone.id).length === 1, r.j);

const wref = 'omjx2k9abq';                     // the reference the TV wrote in its WhatsApp message (Ref OMJX2K9ABQ) is used as the order id
r = await call('POST', '/staff/api/orders/new', { auth: FA, body: { id: wref, room: '0517', source: 'whatsapp', payment: 'bill', guest: 'Ms. Tan', items: [{ name: 'Fries', qty: 3 }] } });
check('a WhatsApp order keeps the reference from the message; with nobody checked in, the name typed by the order taker is kept',
  r.s === 200 && r.j.id === wref && r.j.guest === 'Ms. Tan' && r.j.total === 27000 * 3 + 8100 + 8910 && !r.j.due, r.j);
r = await call('POST', '/staff/api/orders/new', { auth: SA, body: { id: wref, room: '0517', source: 'whatsapp', payment: 'bill', items: [{ name: 'Fries', qty: 3 }] } });
check('the same WhatsApp message entered a second time is caught (who entered it and when)', r.s === 200 && r.j.duplicate === true && r.j.source === 'whatsapp' && r.j.by === 'fnb', r.j);

const bad = async (o, code, test = () => true) => { const x = await take(o); return x.s === code && test(x.j) ? true : x; };
check('no room number: refused', await bad({ room: '', items: [{ name: 'Fries', qty: 1 }] }, 400, j => /room number/.test(j.error)));
check('how the guest ordered must be phone, WhatsApp or desk', await bad({ room: '0516', source: 'email', items: [{ name: 'Fries', qty: 1 }] }, 400));
check('an online payment (OVO) cannot be chosen by the order taker; cash, cards, room bill and QRIS at the door can',
  await bad({ room: '0516', payment: 'ovo', items: [{ name: 'Fries', qty: 1 }] }, 400) === true && (await take({ room: '0516', payment: 'qris', items: [{ name: 'Fries', qty: 1 }] })).s === 200);
check('no dishes: refused with a plain message', await bad({ room: '0516', items: [] }, 400, j => j.error === 'Add at least one dish.'));
check('a dish that is not on the menu, or hidden from guests, is refused and named', await bad({ room: '0516', items: [{ name: 'Pizza', qty: 1 }, { name: 'Secret Dish', qty: 1 }] }, 409, j => j.soldOut.join() === 'Pizza,Secret Dish'));
await call('POST', '/staff/api/kitchen/soldout', { auth: KA, body: { name: 'Beef Soup', out: true } });
check('a dish the kitchen switched to sold out is refused and named', await bad({ room: '0516', items: [{ name: 'Beef Soup', qty: 1 }, { name: 'Fries', qty: 1 }] }, 409, j => j.soldOut.join() === 'Beef Soup'));
await call('POST', '/staff/api/kitchen/soldout', { auth: KA, body: { name: 'Beef Soup', out: false } });
check('quantities must be 1 to 50', await bad({ room: '0516', items: [{ name: 'Fries', qty: 0 }] }, 400) === true && await bad({ room: '0516', items: [{ name: 'Fries', qty: 51 }] }, 400) === true);
check('the waiting time must be 5 to 240 minutes', await bad({ room: '0516', eta: 3, items: [{ name: 'Fries', qty: 1 }] }, 400) === true && await bad({ room: '0516', eta: 300, items: [{ name: 'Fries', qty: 1 }] }, 400) === true);
r = await take({ room: '0516', items: [{ name: 'Fries', qty: 1 }] });
const later = r.j.id;
check('without a waiting time the order is not confirmed yet', r.s === 200 && !r.j.due && !(await call('GET', '/staff/api/orders', { auth: FA })).j.orders.find(o => o.id === later).ack);

console.log('--- confirming and declining');
const tv = (n) => ({ id: 'tv' + n + crypto.randomBytes(5).toString('hex'), room: '0516', type: 'food', payment: 'cash', items: [{ name: 'Tofu Salad', qty: 1, price: 35000 }], notes: [] });
const t1 = tv(1), t2 = tv(2);
await call('POST', '/orders', { token: TOK['0516'], body: t1 }); await call('POST', '/orders', { token: TOK['0516'], body: t2 });
rec = (await call('GET', '/staff/api/orders', { auth: FA })).j.orders.find(o => o.id === t1.id);
check('an order from the TV is listed as a TV order, not yet confirmed, with the name of the guest checked in (the TV sent none)', rec && rec.source === 'tv' && rec.ack === null && rec.guest === 'Michael Siswanto', rec);
r = await call('POST', `/staff/api/orders/${t1.id}/accept`, { auth: FA, body: { eta: 25 } });
my = (await call('GET', '/my', { token: TOK['0516'] })).j.orders.find(o => o.id === t1.id);
check('confirming it with 25 minutes: the TV gets the arrival time', r.s === 200 && my && mins(my.at, my.due) >= 25 && mins(my.at, my.due) <= 26, { r: r.j, my });
check('a waiting time under 5 minutes is refused', (await call('POST', `/staff/api/orders/${t1.id}/accept`, { auth: FA, body: { eta: 2 } })).s === 400);
check('declining needs a reason (the guest sees it)', (await call('POST', `/staff/api/orders/${t2.id}/decline`, { auth: FA, body: { reason: ' ' } })).s === 400);
r = await call('POST', `/staff/api/orders/${t2.id}/decline`, { auth: FA, body: { reason: 'An item is sold out' } });
my = (await call('GET', '/my', { token: TOK['0516'] })).j.orders.find(o => o.id === t2.id);
check('declining it with a reason cancels it, and the TV shows the reason', r.s === 200 && my.status === 'cancelled' && my.reason === 'An item is sold out' && !('due' in my), my);
k = (await call('GET', '/staff/api/kitchen', { auth: KA })).j.orders.find(o => o.id === t2.id);
check('the kitchen board moves it out of its columns (cancelled)', k && k.status === 'cancelled');
check('a cancelled order cannot be confirmed or declined again', (await call('POST', `/staff/api/orders/${t2.id}/accept`, { auth: FA, body: { eta: 20 } })).s === 409
  && (await call('POST', `/staff/api/orders/${t2.id}/decline`, { auth: FA, body: { reason: 'x' } })).s === 409);
check('the kitchen login can neither confirm nor decline', (await call('POST', `/staff/api/orders/${t1.id}/accept`, { auth: KA, body: { eta: 20 } })).s === 403
  && (await call('POST', `/staff/api/orders/${t1.id}/decline`, { auth: KA, body: { reason: 'x' } })).s === 403);
check('an unknown order: 404 with a plain message', (await call('POST', '/staff/api/orders/zzzzzz1234/accept', { auth: FA, body: { eta: 20 } })).j.error === 'This order no longer exists.');

console.log("--- one promised time: the order taker's and the kitchen's");
const dueOf = async oid => (await call('GET', '/my', { token: TOK['0516'] })).j.orders.find(o => o.id === oid).due;
const near = (iso, m) => Math.abs(Date.parse(iso) - Date.now() - m * 60000) < 5000;
const ackDue = await dueOf(t1.id);                                   // the order taker's: 25 minutes after confirming
r = await call('POST', `/staff/api/kitchen/orders/${t1.id}`, { auth: KA, body: { status: 'preparing' } });
k = (await call('GET', '/staff/api/kitchen', { auth: KA })).j.orders.find(o => o.id === t1.id);
check("the kitchen's START without a new time ('START · keep') keeps the order taker's time, on the TV and on the board", r.s === 200 && await dueOf(t1.id) === ackDue && k.due === ackDue && k.status === 'preparing', k);
r = await call('POST', `/staff/api/kitchen/orders/${t1.id}`, { auth: KA, body: { status: 'preparing', later: 10 } });
check("+10 min adds to the order taker's time", r.s === 200 && mins(ackDue, await dueOf(t1.id)) === 10);
r = await call('POST', `/staff/api/kitchen/orders/${t1.id}`, { auth: KA, body: { status: 'new' } });
check("the kitchen putting it back to NEW forgets the kitchen's time: the order taker's time stands again", r.s === 200 && await dueOf(t1.id) === ackDue);
r = await call('POST', `/staff/api/kitchen/orders/${t1.id}`, { auth: KA, body: { status: 'preparing', readyIn: 45 } });
const kd = await dueOf(t1.id);
check('START with a new time (45 min) replaces it on the TV and on the order page', r.s === 200 && near(kd, 45)
  && (await call('GET', '/staff/api/orders', { auth: FA })).j.orders.find(o => o.id === t1.id).due === kd, { kd, ackDue });
r = await call('POST', `/staff/api/orders/${t1.id}/accept`, { auth: FA, body: { eta: 20 } });
const ad = await dueOf(t1.id);
check("'Change time' on the order page after that wins again: the last time given is the one the guest has", r.s === 200 && r.j.due === ad && near(ad, 20)
  && (await call('GET', '/staff/api/kitchen', { auth: KA })).j.orders.find(o => o.id === t1.id).due === ad, { r: r.j, ad });
const t3 = tv(3);
await call('POST', '/orders', { token: TOK['0516'], body: t3 });
r = await call('POST', `/staff/api/kitchen/orders/${t3.id}`, { auth: KA, body: { status: 'preparing', readyIn: 15 } });
rec = (await call('GET', '/staff/api/orders', { auth: FA })).j.orders.find(o => o.id === t3.id);
check("a TV order the kitchen starts with a time has the kitchen's time on the order page (so nobody needs to confirm it), with no confirmation recorded", r.s === 200 && rec.ack === null && near(rec.due, 15) && await dueOf(t3.id) === rec.due, rec);

console.log('--- delivery');
await call('POST', `/staff/api/kitchen/orders/${phone.id}`, { auth: KA, body: { status: 'ready' } });
r = await call('POST', `/staff/api/orders/${phone.id}/delivered`, { auth: KA, body: { collected: 'cash' } });
rec = (await call('GET', '/staff/api/orders', { auth: SA })).j.orders.find(o => o.id === phone.id);
check('a runner (kitchen login) marks it delivered and records the cash collected', r.s === 200 && rec.status === 'delivered' && rec.paymentStatus === 'paid' && rec.collected.method === 'cash' && rec.collected.by === 'kitchen' && rec.times.delivered, rec);
my = (await call('GET', '/my', { token: TOK['0516'] })).j.orders.find(o => o.id === phone.id);
check('the TV shows it delivered, without an arrival time any more', my.status === 'delivered' && !('due' in my), my);
r = await call('POST', `/staff/api/orders/${phone.id}/delivered`, { auth: FA, body: { collected: 'debit' } });
rec = (await call('GET', '/staff/api/orders', { auth: SA })).j.orders.find(o => o.id === phone.id);
check('marking it delivered again changes nothing (the first record of the payment stays)', r.s === 200 && rec.collected.method === 'cash' && rec.collected.by === 'kitchen', rec.collected);
check('a cancelled order cannot be delivered', (await call('POST', `/staff/api/orders/${t2.id}/delivered`, { auth: KA, body: {} })).s === 409);
check('only the payment methods of the page are accepted', (await call('POST', `/staff/api/orders/${later}/delivered`, { auth: KA, body: { collected: 'ovo' } })).s === 400);
r = await call('POST', `/staff/api/orders/${wref}/delivered`, { auth: KA, body: { collected: 'bill' } });
rec = (await call('GET', '/staff/api/orders', { auth: SA })).j.orders.find(o => o.id === wref);
check('a charge-to-room order delivered: nothing to collect, it stays for the room bill', r.s === 200 && rec.status === 'delivered' && rec.paymentStatus === 'n/a' && rec.collected.method === 'bill', rec);
const csv = (await call('GET', '/staff/api/charges.csv', { auth: SA })).t;
check('it is on the room-charges list for the front desk (WhatsApp order, room 0517, 3x Fries, 98,010)', /0517,OMJX2K9ABQ,food,3x Fries,81000,8100,8910,98010,delivered/.test(csv), csv);
const rep = (await call('GET', '/staff/api/report', { auth: SA })).j;
check("the day's report counts the orders taken by phone and WhatsApp, not the cancelled one (6 orders: cash 200,860 + 32,670 + 42,350 + 42,350, room bill 98,010, QRIS 32,670)",
  rep.orders.count === 6 && rep.byPayment.cash === 318230 && rep.byPayment.bill === 98010 && rep.byPayment.qris === 32670, rep);

console.log('--- privacy');
const kt = (await call('GET', '/staff/api/orders', { auth: KA })).t;
check('nothing the kitchen login receives contains a guest name', !/Michael|Siswanto|Tan/.test(kt), kt.slice(0, 200));
check('the staff page still lists every order (staff only)', (await call('GET', '/staff/api/state', { auth: SA })).j.orders.some(o => o.id === wref) && (await call('GET', '/staff/api/state', { auth: FA })).s === 403);

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
