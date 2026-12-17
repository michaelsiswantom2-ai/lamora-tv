// The room bill and express check-out (server/bill.mjs): what is on a stay's bill and what is not, the front desk's extra charges,
// the guest asking to check out on the TV, the front desk settling the bill and checking the room out, and what each side is told.
// It starts the real server on a free port.   node tools/verify/bill-test.mjs <project dir>
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const proj = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  — ' + String(extra).slice(0, 300))); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const B = await import(path.join(proj, 'server/bill.mjs'));
const St = await import(path.join(proj, 'server/stays.mjs'));
const NOW = '2026-12-20T03:00:00.000Z';   // a fixed clock for the pure functions

// =============================================================== the bill, from its sources
console.log('--- what is on a stay\'s bill');
const food = (id, o = {}) => ({ id, at: '2026-12-19T12:00:00.000Z', room: '0516', stay: 'S1', type: 'food', payment: 'bill', status: 'delivered', items: [{ name: 'Tofu Salad', qty: 2, price: 35000 }], notes: ['Allergy: call me'], guest: 'Budi', total: 84700, ...o });
const mk = () => ({
  staysOn: true, rooms: { '0516': { stay: { id: 'S1', guest: 'Budi Santoso', sal: 'Bapak', arrive: '2026-12-18', depart: '2026-12-20', at: NOW } } }, requests: [],
  orders: [food('a1'), food('a2', { payment: 'cash' }), food('a3', { status: 'cancelled' }), food('a4', { stay: 'S0' }), food('a5', { room: '0517' }), food('a6', { status: 'preparing', at: '2026-12-20T01:00:00.000Z', total: 42350 }),
    { id: 't1', at: '2026-12-19T09:00:00.000Z', room: '0516', stay: 'S1', type: 'transfer', payment: 'bill', status: 'new', dest: 'YIA Airport', date: '2026-12-20', time: '08:00', pax: 2, price: 350000, total: 350000 }],
  charges: [{ id: 'c1', at: '2026-12-19T15:00:00.000Z', room: '0516', stay: 'S1', kind: 'extra', label: 'Minibar', amount: 45000, by: 'staff' },
    { id: 'c2', at: '2026-12-19T15:00:00.000Z', room: '0516', stay: 'S1', kind: 'extra', label: 'Laundry', amount: 30000, by: 'staff', void: { at: NOW, by: 'staff' } },
    { id: 'c3', at: '2026-12-19T15:00:00.000Z', room: '0516', stay: 'S0', kind: 'extra', label: 'Minibar', amount: 99000, by: 'staff' }],
  upsells: [{ id: 'u1', at: '2026-12-19T08:00:00.000Z', room: '0516', stay: 'S1', kind: 'late', label: 'Late check-out until 14:00', labelId: 'Check-out lambat sampai 14:00', amount: 250000, status: 'confirmed', answered: { at: '2026-12-19T10:00:00.000Z', by: 'staff' } },
    { id: 'u2', at: '2026-12-19T08:00:00.000Z', room: '0516', stay: 'S1', kind: 'upgrade', label: 'Room upgrade', amount: 500000, status: 'new', answered: null },
    { id: 'u3', at: '2026-12-19T08:00:00.000Z', room: '0516', stay: 'S1', kind: 'upgrade', label: 'Room upgrade', amount: 500000, status: 'declined', answered: { at: NOW, by: 'staff' } }],
});
let db = mk(), bill = B.roomBill(db, '0516', 'S1');
const ids = bill.lines.map(l => l.id).join(',');
check('charge-to-room orders of this stay are on the bill; cash, cancelled, another stay and another room are not', ids.includes('a1') && ids.includes('a6') && ids.includes('t1') && !/a2|a3|a4|a5/.test(ids), ids);
check('front-desk charges are on it; one taken off (void) and one from the previous stay are not', ids.includes('c1') && !ids.includes('c2') && !ids.includes('c3'), ids);
check('upsells: only the ones the front desk confirmed, dated when they were confirmed, "late" shown as late-checkout', ids.includes('u1') && !ids.includes('u2') && !ids.includes('u3') && bill.lines.find(l => l.id === 'u1').at === '2026-12-19T10:00:00.000Z' && bill.lines.find(l => l.id === 'u1').kind === 'late-checkout' && bill.lines.find(l => l.id === 'u1').labelId === 'Check-out lambat sampai 14:00', JSON.stringify(bill.lines.find(l => l.id === 'u1')));
check('the total is the sum of the lines (84,700 + 42,350 + 350,000 + 45,000 + 250,000)', bill.total === 84700 + 42350 + 350000 + 45000 + 250000, bill.total);
check('lines are oldest first', bill.lines.map(l => l.at).join() === [...bill.lines.map(l => l.at)].sort().join(), bill.lines.map(l => l.at));
const fl = bill.lines.find(l => l.id === 'a1'), tl = bill.lines.find(l => l.id === 't1');
check('a room-service line has the dishes and amount, and no guest name, kitchen notes or prices per dish', fl.kind === 'food' && fl.label === 'Room service' && fl.items.length === 1 && fl.items[0].qty === 2 && fl.items[0].price === undefined && fl.amount === 84700 && !JSON.stringify(fl).includes('Budi') && !JSON.stringify(fl).includes('Allergy'), JSON.stringify(fl));
check('a transfer line has the destination, day and time; orders not finished yet are marked open', tl.kind === 'transfer' && tl.dest === 'YIA Airport' && tl.date === '2026-12-20' && tl.time === '08:00' && tl.open === true && bill.lines.find(l => l.id === 'a6').open === true && !fl.open);
check('no stay, no bill (a vacant room never shows the previous guest\'s charges)', B.roomBill(db, '0516', '').total === 0 && B.roomBill(db, '0516', '').lines.length === 0 && B.roomBill({ orders: [] }, '0516', 'S1').total === 0);

console.log('--- adding and taking off charges');
db = mk();
let r = B.addCharge(db, { room: '0516', stay: 'S1', label: '  Minibar <b>x</b>  ', amount: 45000, by: 'staff' }, NOW);
check('a front-desk charge is added as kind "extra", markup characters taken out', r.charge && r.charge.kind === 'extra' && r.charge.label === 'Minibar bx/b' && /^c[0-9a-f]{12}$/.test(r.charge.id) && r.charge.at === NOW, JSON.stringify(r));
check('a charge needs a description', /what the charge is for/.test(B.addCharge(db, { room: '0516', stay: 'S1', label: '  ', amount: 1000 }, NOW).error || ''));
check('the amount must be whole rupiah above 0 and below 100 million', [0, -5, 1.5, '1000', 100_000_001, null].every(a => /whole number/.test(B.addCharge(db, { room: '0516', stay: 'S1', label: 'X', amount: a }, NOW).error || '')));
check('no stay, no charge', /no guest checked in/.test(B.addCharge(db, { room: '0516', stay: '', label: 'X', amount: 1 }, NOW).error || ''));
check('a kind must be a short plain word', B.addCharge(db, { room: '0516', stay: 'S1', kind: 'Bad Kind!', label: 'X', amount: 1 }, NOW).error === 'bad kind');
const a1 = B.addCharge(db, { room: '0516', stay: 'S1', kind: 'late-checkout', ref: 'u9', label: 'Late check-out', labelId: 'Check-out lambat', amount: 250000 }, NOW), a2 = B.addCharge(db, { room: '0516', stay: 'S1', kind: 'late-checkout', ref: 'u9', label: 'Late check-out', amount: 250000 }, NOW);
check('another feature\'s charge with the same kind and ref is added once (a retry never doubles the bill)', a2.same === true && a2.charge.id === a1.charge.id && db.charges.filter(c => c.ref === 'u9').length === 1 && a1.charge.labelId === 'Check-out lambat');
r = B.voidCharge(db, a1.charge.id, 'staff', NOW);
check('taking a charge off keeps it, marked void with who and when, and it leaves the bill', r.charge.void && r.charge.void.by === 'staff' && !B.roomBill(db, '0516', 'S1').lines.some(l => l.id === a1.charge.id) && db.charges.some(c => c.id === a1.charge.id));
check('taking off a charge that does not exist says so', /no longer exists/.test(B.voidCharge(db, 'cnope', 'staff', NOW).error || ''));

console.log('--- express check-out: the guest asks, the front desk settles');
db = mk(); const total0 = B.roomBill(db, '0516', 'S1').total;
check('no check-out without a stay, or before the front desk uses check-in', B.askCheckout(db, '0517', { id: 'xaaaaaaa', settle: 'desk', leave: '10:00', total: 0 }, { nowIso: NOW }).status === 409 && B.askCheckout({ ...mk(), staysOn: false }, '0516', { id: 'xaaaaaaa', settle: 'desk', leave: '10:00', total: total0 }, { nowIso: NOW }).status === 409);
check('the guest chooses deposit/card or the desk, and a time like 10:30; anything else is refused', B.askCheckout(db, '0516', { id: 'xaaaaaaa', settle: 'cash', leave: '10:00', total: total0 }, { nowIso: NOW }).error === 'bad settle' && B.askCheckout(db, '0516', { id: 'xaaaaaaa', settle: 'desk', leave: '25:00', total: total0 }, { nowIso: NOW }).error === 'bad time' && B.askCheckout(db, '0516', { id: 'X!', settle: 'desk', leave: '10:00', total: total0 }, { nowIso: NOW }).error === 'bad id');
r = B.askCheckout(db, '0516', { id: 'xaaaaaaa', settle: 'deposit', leave: '10:30', total: total0 - 1 }, { nowIso: NOW });
check('the guest confirms the bill as it is now: a different total is refused with the current one', r.status === 409 && r.total === total0 && !db.rooms['0516'].xco, JSON.stringify(r));
r = B.askCheckout(db, '0516', { id: 'xaaaaaaa', settle: 'deposit', leave: '10:30', total: total0 }, { nowIso: NOW });
check('the request is kept on the room with the bill the guest saw', r.xco && db.rooms['0516'].xco.settle === 'deposit' && db.rooms['0516'].xco.leave === '10:30' && db.rooms['0516'].xco.total === total0 && db.rooms['0516'].xco.stay === 'S1');
const rq = db.requests.find(q => q.id === 'xaaaaaaa');
check('…and is listed with the other requests for the front desk (time, how, bill, where to settle it)', rq && rq.title === 'Express check-out' && rq.dept === 'Front desk' && rq.status === 'new' && /Leaving about 10:30/.test(rq.text) && /deposit or the card/.test(rq.text) && rq.text.includes(B.rp(total0)) && /Rooms page/.test(rq.text), rq && rq.text);
check('asking again is answered with the same request (a retry, or a second press)', B.askCheckout(db, '0516', { id: 'xbbbbbbb', settle: 'desk', leave: '11:00', total: total0 }, { nowIso: NOW }).same === true && db.rooms['0516'].xco.id === 'xaaaaaaa' && db.requests.length === 1);
check('what the TV is told: when, how, leaving time; nothing for another stay', JSON.stringify(B.xcoForTv(db.rooms['0516'], db.rooms['0516'].stay)) === JSON.stringify({ at: NOW, settle: 'deposit', leave: '10:30' }) && B.xcoForTv(db.rooms['0516'], { id: 'S2' }) === null);
r = B.cancelCheckout(db, '0516', NOW);
check('the guest can take it back: the request is closed and says so', r.ok && !db.rooms['0516'].xco && rq.status === 'done' && /Cancelled by the guest/.test(rq.text) && B.cancelCheckout(db, '0516', NOW).none === true);
B.askCheckout(db, '0516', { id: 'xccccccc', settle: 'desk', leave: '11:00', total: total0 }, { nowIso: NOW });
check('settling: an unknown way is refused', B.settleCheckout(db, '0516', { settled: 'bitcoin' }, { nowIso: NOW, by: 'staff' }).status === 400);
check('settling: "nothing to pay" is refused while the bill has an amount', /choose how it was settled/.test(B.settleCheckout(db, '0516', { settled: 'none' }, { nowIso: NOW, by: 'staff' }).error || ''));
check('settling: a bill that changed since the front desk looked is refused with the new total', B.settleCheckout(db, '0516', { settled: 'cash', total: 1 }, { nowIso: NOW, by: 'staff' }).status === 409 && !db.checkouts);
r = B.settleCheckout(db, '0516', { settled: 'cash', total: total0 }, { nowIso: NOW, by: 'staff' });
check('settling records the check-out: guest, dates, total, how, express and the guest\'s own choice', r.record && db.checkouts.length === 1 && r.record.guest === 'Budi Santoso' && r.record.total === total0 && r.record.settled === 'cash' && r.record.express === true && r.record.choice === 'desk' && r.record.asked === NOW, JSON.stringify(r.record));
check('…and closes the guest\'s request, saying who checked them out', db.requests.find(q => q.id === 'xccccccc').status === 'done' && /Checked out by staff/.test(db.requests.find(q => q.id === 'xccccccc').text));
St.checkOut(db, '0516', NOW);
check('the check-out itself clears the request from the room', !db.rooms['0516'].xco && !db.rooms['0516'].stay);
db = mk(); B.askCheckout(db, '0516', { id: 'xddddddd', settle: 'desk', leave: '11:00', total: B.roomBill(db, '0516', 'S1').total }, { nowIso: NOW });
St.checkOut(db, '0516', NOW);
check('a check-out done another way (in-house list, a new check-in over it) also answers the guest\'s request', db.requests.find(q => q.id === 'xddddddd').status === 'done' && !db.rooms['0516'].xco);
db = mk(); db.rooms['0516'].xco = { stay: 'S0', req: 'zz' }; St.checkIn(db, '0516', { id: 'S9', guest: 'New', at: NOW });
check('a new check-in never carries an old request', !db.rooms['0516'].xco);

// =============================================================== the real server
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bill-'));
const PORT = 8600 + Math.floor(Math.random() * 300);
const STAFF = 'staffpass-123', KIT = 'kitchenpass-456';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const TOK = { '0516': 'tv-token-0516-aaaaaaaa', '0517': 'tv-token-0517-bbbbbbbb' };
fs.writeFileSync(path.join(DATA, 'tokens.json'), JSON.stringify(Object.fromEntries(Object.entries(TOK).map(([k, v]) => [k, sha(v)]))));
fs.writeFileSync(path.join(DATA, 'menu.json'), JSON.stringify({ items: [{ name: 'Tofu Salad', price: 35000 }, { name: 'Coffee', price: 25000 }], charges: [['Service charge', 0.1, 0], ['Tax', 0.1, 1]] }));
fs.writeFileSync(path.join(DATA, 'transfer.json'), JSON.stringify({ 'YIA Airport': 350000 }));
const env = { ...process.env, DATA_DIR: DATA, PORT: String(PORT), STAFF_PASSWORD: STAFF, KITCHEN_PASSWORD: KIT, RATE_PER_MIN: '1000' };
const srv = spawn('node', [path.join(proj, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] }); let out = '';
srv.stdout.on('data', d => out += d); srv.stderr.on('data', d => out += d);
process.on('exit', () => srv.kill());
for (let i = 0; i < 80; i++) { try { await fetch(`http://127.0.0.1:${PORT}/health`); break; } catch { await sleep(100); } }
const BASE = `http://127.0.0.1:${PORT}`;
const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
async function call(method, p, { auth, token, body } = {}) {
  const h = {};
  if (auth) h.Authorization = auth; if (token) h.Authorization = 'Bearer ' + token;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (auth && method === 'POST') h['X-Staff'] = '1';
  const x = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await x.text(); let j = null; try { j = JSON.parse(t); } catch { /* html */ }
  return { s: x.status, j, t };
}
const tv = (room, p, body) => call(body === undefined ? 'GET' : 'POST', p, { token: TOK[room], body });
const staff = (p, body, auth = basic('staff', STAFF)) => call(body === undefined ? 'GET' : 'POST', p, { auth, body });
const rid = () => crypto.randomBytes(8).toString('hex');
const today = (await tv('0516', '/guest')).j.today;
const plus = n => new Date(Date.parse(today + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const order = (room, pay, items = [{ name: 'Tofu Salad', qty: 2, price: 1 }]) => ({ id: rid(), room, type: 'food', payment: pay, items });

console.log('--- before the front desk uses check-in');
let b = await tv('0516', '/bill');
check('GET /bill: no stay, no bill (the TV hides express check-out)', b.s === 200 && b.j.stay === false && b.j.total === 0 && b.j.lines.length === 0 && b.j.xco === null, b.t);
b = await tv('0516', '/checkout', { id: rid(), settle: 'desk', leave: '10:00', total: 0 });
check('POST /checkout without a stay is refused (409)', b.s === 409 && /no guest checked in/.test(b.j.error), b.t);
check('the bill needs the TV token', (await call('GET', '/bill')).s === 401 && (await call('POST', '/checkout', { body: {} })).s === 401);

console.log('--- a stay with charges');
await staff('/staff/api/rooms/0516/checkin', { guest: 'Budi Santoso', sal: 'Bapak', lang: 'id', arrive: today, depart: plus(1) });
await staff('/staff/api/rooms/0517/checkin', { guest: 'Anna Lee', arrive: today, depart: plus(2) });
const g0 = await tv('0516', '/guest');
check('/guest tells the TV there is no express check-out yet', g0.j.xco === null && g0.j.stay && g0.j.stay.guest === 'Budi Santoso', g0.t);
const o1 = order('0516', 'bill'), o2 = order('0516', 'cash'), o3 = order('0516', 'bill', [{ name: 'Coffee', qty: 1, price: 1 }]);
for (const o of [o1, o2, o3]) await tv('0516', '/orders', o);
const tr = { id: rid(), room: '0516', type: 'transfer', payment: 'bill', dest: 'YIA Airport', date: plus(1), time: '08:00', pax: 2, price: 1 };
await tv('0516', '/orders', tr);
await staff('/staff/api/orders/' + o3.id, { status: 'cancelled' });
await tv('0517', '/orders', order('0517', 'bill'));
let c = await staff('/staff/api/rooms/0516/charge', { label: 'Minibar', amount: 45000 });
check('the front desk adds a minibar charge to the room', c.s === 200 && c.j.room.bill.total === 84700 + 350000 + 45000 && c.j.room.bill.count === 3, c.t);
check('a charge needs a description and an amount; a vacant or unknown room has no bill', (await staff('/staff/api/rooms/0516/charge', { label: '', amount: 5 })).s === 400 && (await staff('/staff/api/rooms/0516/charge', { label: 'X', amount: 0 })).s === 400 && (await staff('/staff/api/rooms/0999/charge', { label: 'X', amount: 5 })).s === 404);
c = await staff('/staff/api/rooms/0516/charge', { label: 'Laundry', amount: 30000 });
const lid = (await staff('/staff/api/rooms/0516/bill')).j.bill.lines.find(l => l.label === 'Laundry').id;
check('a charge cannot be taken off through another room', (await staff('/staff/api/rooms/0517/void', { id: lid })).s === 400);
c = await staff('/staff/api/rooms/0516/void', { id: lid });
check('…and is taken off on its own room', c.s === 200 && c.j.room.bill.total === 84700 + 350000 + 45000, c.t);
const KA = basic('kitchen', KIT);
check('the kitchen login cannot see or change a bill', (await staff('/staff/api/rooms/0516/bill', undefined, KA)).s === 403 && (await staff('/staff/api/rooms/0516/charge', { label: 'X', amount: 5 }, KA)).s === 403);
b = await tv('0516', '/bill');
const T0 = 84700 + 350000 + 45000;
check('the TV gets its bill: room service on the room bill, the transfer, the minibar; not the cash order, the cancelled one, the void laundry', b.s === 200 && b.j.stay === true && b.j.total === T0 && b.j.lines.length === 3 && b.j.count === 3 && b.j.lines.map(l => l.kind).sort().join() === 'extra,food,transfer', b.t);
check('the TV\'s bill holds no names, notes, logins or other rooms', !/Budi|Anna|"by"|notes|0517/.test(b.t), b.t);
check('the other room sees only its own bill', (await tv('0517', '/bill')).j.total === 84700 && (await tv('0517', '/bill')).j.lines.length === 1);

console.log('--- the guest asks to check out on the TV');
let x = await tv('0516', '/checkout', { id: rid(), settle: 'deposit', leave: '10:30', total: T0 - 100 });
check('an old total is refused with the current one, so the TV can show the bill again', x.s === 409 && x.j.total === T0, x.t);
const xid = rid();
x = await tv('0516', '/checkout', { id: xid, settle: 'deposit', leave: '10:30', total: T0 });
check('the request is accepted and the TV gets back what it asked', x.s === 200 && x.j.xco && x.j.xco.settle === 'deposit' && x.j.xco.leave === '10:30' && x.j.total === T0, x.t);
check('pressing again is answered with the same request', (await tv('0516', '/checkout', { id: rid(), settle: 'desk', leave: '11:00', total: T0 })).j.xco.leave === '10:30');
check('/guest and /bill tell the TV about the request', (await tv('0516', '/guest')).j.xco.leave === '10:30' && (await tv('0516', '/bill')).j.xco.settle === 'deposit');
let rv = await staff('/staff/api/rooms'), row = rv.j.rooms.find(z => z.room === '0516');
check('the Rooms view shows the request and the bill on the room', row.xco && row.xco.leave === '10:30' && row.bill.total === T0 && rv.j.rooms.find(z => z.room === '0517').xco === null, JSON.stringify(row));
let st = await staff('/staff/api/state'), q = st.j.requests.find(z => z.id === xid);
check('the staff page lists it as a front-desk request', q && q.title === 'Express check-out' && q.status === 'new' && q.dept === 'Front desk', JSON.stringify(q));
check('the audit trail says the TV asked', rv.j.audit.some(a => /asked for express check-out/.test(a.what) && a.by === 'TV 0516'));
const my = await tv('0516', '/my');
check('the guest sees the request in My orders', my.j.requests.some(z => z.id === xid && z.title === 'Express check-out'));
x = await tv('0516', '/checkout', { cancel: true });
check('the guest can cancel it', x.s === 200 && (await tv('0516', '/guest')).j.xco === null && (await staff('/staff/api/state')).j.requests.find(z => z.id === xid).status === 'done');
const xid2 = rid();
x = await tv('0516', '/checkout', { id: xid2, settle: 'desk', leave: '11:00', total: T0 });
check('…and ask again later', x.s === 200 && x.j.xco.settle === 'desk');

console.log('--- the front desk settles and checks the room out');
let bl = await staff('/staff/api/rooms/0516/bill');
check('the front desk\'s bill: every line, the guest\'s request and the ways to settle', bl.s === 200 && bl.j.bill.total === T0 && bl.j.bill.lines.length === 3 && bl.j.xco.settle === 'desk' && bl.j.settled.length === 6 && bl.j.stay.guest === 'Budi Santoso', bl.t);
await tv('0516', '/orders', order('0516', 'bill', [{ name: 'Coffee', qty: 1, price: 1 }]));
const T1 = T0 + 30250;
let co = await staff('/staff/api/rooms/0516/checkout', { settled: 'card', total: T0 });
check('an order that came in meanwhile: the old total is refused and the room is not checked out', co.s === 409 && /changed/.test(co.j.error) && co.j.total === T1 && (await tv('0516', '/guest')).j.stay !== null, co.t);
co = await staff('/staff/api/rooms/0516/checkout', { settled: 'none', total: T1 });
check('"nothing to pay" is refused while there is a bill', co.s === 400, co.t);
co = await staff('/staff/api/rooms/0516/checkout', { settled: 'card', total: T1 });
check('with the bill as it is now, the room is checked out', co.s === 200 && co.j.room.stay === null && co.j.room.xco === null, co.t);
const g1 = await tv('0516', '/guest');
check('the TV is told the stay ended (it forgets the guest) and there is no request any more', g1.j.stay === null && g1.j.xco === null);
check('the bill is gone with the stay', (await tv('0516', '/bill')).j.stay === false);
st = await staff('/staff/api/state');
check('the guest\'s request is closed, saying who checked them out', /Checked out by staff/.test(st.j.requests.find(z => z.id === xid2).text) && st.j.requests.find(z => z.id === xid2).status === 'done');
rv = await staff('/staff/api/rooms');
check('the audit trail has the check-out with the bill and how it was settled', rv.j.audit.some(a => a.what === 'check-out room 0516: Budi Santoso (express, bill ' + B.rp(T1) + ', settled: Card at the desk)'), rv.j.audit.map(a => a.what).join(' | '));
co = await staff('/staff/api/rooms/0517/checkout', {});
check('a plain check-out (no settlement given) still works as before', co.s === 200 && co.j.room.stay === null, co.t);
await sleep(400);
const saved = JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8'));
check('both check-outs are kept on file with the bill (for the records and the report)', saved.checkouts.length === 2 && saved.checkouts[0].total === T1 && saved.checkouts[0].settled === 'card' && saved.checkouts[0].express === true && saved.checkouts[1].settled === '' && saved.checkouts[1].total === 84700, JSON.stringify(saved.checkouts));
await staff('/staff/api/rooms/0516/checkin', { guest: 'Next Guest', arrive: today, depart: plus(2) });
b = await tv('0516', '/bill');
check('the next guest starts with an empty bill', b.j.stay === true && b.j.total === 0 && b.j.lines.length === 0 && b.j.xco === null, b.t);
check('the server logged no errors', !/Error|TypeError/.test(out), out);

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
