// Late check-out and room upgrades (stay upsells): the offers staff keep on /staff/content, the guest's ask from the TV (POST /upsells),
// the front desk's confirm / decline / take back on /staff/rooms, what the guest's TV is told, the room bill (charges.csv, the PMS hook,
// the lines the express check-out bill reads) and the sales report. The pure functions first, on fixed days; then the real server.
//   node tools/verify/upsell-test.mjs <project dir>
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const proj = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  — ' + String(extra).slice(0, 300))); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const Up = await import(path.join(proj, 'server/upsells.mjs'));
const R = await import(path.join(proj, 'server/report.mjs'));
const { createContent } = await import(path.join(proj, 'server/content.mjs'));

// =============================================================== the pure functions, on fixed days
console.log('--- asking (makeUpsell)');
const TODAY = '2026-12-17', NOW = '2026-12-17T03:00:00.000Z';   // 10:00 in Yogyakarta
const OFFERS = { checkout: '12:00', late: [{ id: 'a1', until: '14:00', price: 150000 }, { id: 'a2', until: '18:00', price: 400000 }],
  upgrades: [{ id: 'b1', name: 'Deluxe Suite', nameId: 'Suite Deluxe', text: 'Bigger, with a balcony', textId: 'Lebih besar, dengan balkon', price: 500000 }, { id: 'b2', name: 'Family Room', nameId: '', text: '', textId: '', price: 650000 }] };
const STAY = { id: 'stay0001aaaa', guest: 'Michael Siswanto', depart: '2026-12-20', lang: 'id' };
const ask = (db, o, x = {}) => Up.makeUpsell(db, o, { room: '0516', stay: STAY, guest: '', offers: OFFERS, today: TODAY, nowHm: '10:00', nowIso: NOW, ...x });
let db = { upsells: [] };
let r = ask(db, { id: 'u1', kind: 'late', until: '14:00' });
check('a late check-out is for the departure day, priced from the offer, with a bill line in English and Indonesian',
  r.rec && r.rec.date === '2026-12-20' && r.rec.amount === 150000 && r.rec.label === 'Late check-out until 14:00 (20 Dec)' && r.rec.labelId === 'Check-out lebih lambat hingga pukul 14:00 (20 Des)' && r.rec.status === 'new' && r.rec.stay === STAY.id && r.rec.guest === 'Michael Siswanto', JSON.stringify(r));
check('without a known departure date it is for today before the usual check-out time, and for tomorrow from then on',
  ask(db, { id: 'u2', kind: 'late', until: '14:00' }, { stay: null, nowHm: '11:59' }).rec.date === TODAY && ask(db, { id: 'u2', kind: 'late', until: '14:00' }, { stay: null, nowHm: '12:00' }).rec.date === '2026-12-18'
  && ask(db, { id: 'u2', kind: 'late', until: '14:00' }, { stay: { ...STAY, depart: '' }, nowHm: '20:00' }).rec.date === '2026-12-18');
check('a time that is not offered, an unknown kind and no offers at all are refused (gone, bad, gone)',
  ask(db, { id: 'u2', kind: 'late', until: '15:00' }).code === 'gone' && ask(db, { id: 'u2', kind: 'spa' }).code === 'bad' && ask(db, { id: 'u2', kind: 'late', until: '14:00' }, { offers: null }).code === 'gone');
r = ask(db, { id: 'u3', kind: 'upgrade', name: 'Deluxe Suite' });
check('an upgrade is priced per night for the nights left (17 → 20 Dec: 3 nights), in English and Indonesian',
  r.rec && r.rec.nights === 3 && r.rec.per === 500000 && r.rec.amount === 1500000 && r.rec.label === 'Room upgrade: Deluxe Suite, 3 nights' && r.rec.labelId === 'Upgrade kamar: Suite Deluxe, 3 malam', JSON.stringify(r));
check('an upgrade without an Indonesian name uses the English one; one night is "1 night"',
  ask(db, { id: 'u4', kind: 'upgrade', name: 'Family Room' }, { stay: { ...STAY, depart: '2026-12-18' } }).rec.labelId === 'Upgrade kamar: Family Room, 1 malam' && ask(db, { id: 'u4', kind: 'upgrade', name: 'Family Room' }, { stay: { ...STAY, depart: '2026-12-18' } }).rec.label === 'Room upgrade: Family Room, 1 night');
check('the departure date not known: tonight only (1 night)', ask(db, { id: 'u5', kind: 'upgrade', name: 'Deluxe Suite' }, { stay: null }).rec.nights === 1);
check('on the departure day no night is left to upgrade (ends)', ask(db, { id: 'u5', kind: 'upgrade', name: 'Deluxe Suite' }, { stay: { ...STAY, depart: TODAY } }).code === 'ends');
check('a very long stay is billed for 30 nights at most', ask(db, { id: 'u5', kind: 'upgrade', name: 'Deluxe Suite' }, { stay: { ...STAY, depart: '2027-03-01' } }).rec.nights === 30);
check('an upgrade to a room that is not offered is refused (gone)', ask(db, { id: 'u5', kind: 'upgrade', name: 'Presidential' }).code === 'gone');
db.upsells.push(ask(db, { id: 'u1', kind: 'late', until: '14:00' }).rec);
r = ask(db, { id: 'u6', kind: 'late', until: '18:00' });
check('one late check-out per stay: a second ask is refused (asked) and says which one is there', r.code === 'asked' && r.status === 409 && r.upsell.id === 'u1');
check('…an upgrade can still be asked for in the same stay, and another stay of the same room may ask', !!ask(db, { id: 'u7', kind: 'upgrade', name: 'Deluxe Suite' }).rec && !!ask(db, { id: 'u8', kind: 'late', until: '14:00' }, { stay: { ...STAY, id: 'stay0002bbbb' } }).rec);
check('without stays, the last 24 hours of the room count as the stay', !!ask({ upsells: [{ ...db.upsells[0], stay: '', at: '2026-12-15T00:00:00.000Z' }] }, { id: 'u9', kind: 'late', until: '14:00' }, { stay: null }).rec
  && ask({ upsells: [{ ...db.upsells[0], stay: '', at: '2026-12-16T09:00:00.000Z' }] }, { id: 'u9', kind: 'late', until: '14:00' }, { stay: null }).code === 'asked');

console.log('--- the front desk answers (answer, guestMessage)');
const u = { ...db.upsells[0] };
check('a reason is needed to decline (the guest sees it)', Up.answer(u, 'decline', { by: 'staff', reason: '  ', nowIso: NOW }).status === 400 && u.status === 'new');
check('confirm: status, who and when, a short note for the guest', Up.answer(u, 'confirm', { by: 'staff', note: 'Enjoy the pool!', nowIso: NOW }).ok && u.status === 'confirmed' && u.answered.by === 'staff' && u.answered.at === NOW && u.note === 'Enjoy the pool!');
check('confirming twice is refused', Up.answer(u, 'confirm', { by: 'staff', nowIso: NOW }).status === 409);
check('the guest\'s note in English: what, the price on the room bill, the note',
  Up.guestMessage(u, 'en') === 'Your late check-out until 14:00 (20 Dec) is confirmed. Rp150.000 is added to your room bill. Enjoy the pool!', Up.guestMessage(u, 'en'));
check('…and in Indonesian when the front desk set the stay to Indonesian',
  Up.guestMessage(u, 'id') === 'Check-out lebih lambat Anda hingga pukul 14:00 (20 Des) sudah dikonfirmasi. Rp150.000 ditambahkan ke tagihan kamar Anda. Enjoy the pool!', Up.guestMessage(u, 'id'));
r = Up.answer(u, 'decline', { by: 'staff', reason: 'The room is booked from 13:00', nowIso: NOW });
check('declining a confirmed one takes it back (and says so to the guest: not on the bill)', r.ok && r.tookBack && u.status === 'declined' && u.note === '' && /not on your room bill/.test(Up.guestMessage(u, 'en', true)) && /tidak ada di tagihan/.test(Up.guestMessage(u, 'id', true)));
check('declining twice, a missing request and an unknown action are refused', Up.answer(u, 'decline', { by: 'staff', reason: 'x', nowIso: NOW }).status === 409 && Up.answer(null, 'confirm', {}).status === 404 && Up.answer({ status: 'new' }, 'maybe', {}).status === 400);
const up2 = ask({ upsells: [] }, { id: 'u10', kind: 'upgrade', name: 'Deluxe Suite' }).rec;
Up.answer(up2, 'decline', { by: 'staff', reason: 'Fully booked tonight', nowIso: NOW });
check('a declined upgrade tells the guest why, in their language', Up.guestMessage(up2, 'en') === 'We could not confirm your room upgrade to Deluxe Suite: Fully booked tonight' && Up.guestMessage(up2, 'id') === 'Kami tidak dapat mengonfirmasi upgrade kamar ke Suite Deluxe: Fully booked tonight');
check('what the TV sees has no guest name, stay id or staff login; the reason only when declined, the note only when confirmed',
  JSON.stringify(Object.keys(Up.tvView(up2)).sort()) === JSON.stringify(['amount', 'at', 'id', 'kind', 'label', 'labelId', 'reason', 'status']) && !('reason' in Up.tvView({ ...up2, status: 'new' })));

console.log('--- the room bill and the report');
const c1 = ask({ upsells: [] }, { id: 'u11', kind: 'late', until: '18:00' }).rec, c2 = ask({ upsells: [] }, { id: 'u12', kind: 'upgrade', name: 'Deluxe Suite' }).rec, c3 = ask({ upsells: [] }, { id: 'u13', kind: 'late', until: '14:00' }, { room: '0517' }).rec;
Up.answer(c1, 'confirm', { by: 'staff', nowIso: '2026-12-17T16:30:00.000Z' });   // 23:30 hotel time, 17 Dec
Up.answer(c2, 'confirm', { by: 'staff', nowIso: '2026-12-17T17:30:00.000Z' });   // 00:30 hotel time, 18 Dec
Up.answer(c3, 'confirm', { by: 'staff', nowIso: '2026-12-17T05:00:00.000Z' });
const bdb = { upsells: [c1, c2, c3, up2, { ...db.upsells[0] }], orders: [], requests: [], feedback: [] };
check('the stay\'s bill lines (what the express check-out bill reads): confirmed ones of this room and stay only, dated when confirmed',
  JSON.stringify(Up.billLines(bdb, '0516', STAY.id).map(l => [l.id, l.amount, l.at])) === JSON.stringify([['u11', 400000, '2026-12-17T16:30:00.000Z'], ['u12', 1500000, '2026-12-17T17:30:00.000Z']]));
const pc = Up.pmsCharge(c1);
check('the PMS posting is shaped like a charge-to-room order with one line (an adapter written for orders posts it too)',
  pc.type === 'upsell' && pc.total === 400000 && pc.sub === 400000 && pc.items.length === 1 && pc.items[0].price === 400000 && pc.items[0].qty === 1 && pc.room === '0516' && pc.id === 'u11' && pc.description === c1.label);
check('confirmed on a hotel day (UTC+7): 23:30 counts on the 17th, 00:30 on the 18th',
  Up.confirmedIn(bdb, TODAY, TODAY, 420).map(x => x.id).join() === 'u13,u11' && Up.confirmedIn(bdb, '2026-12-18', '2026-12-18', 420).map(x => x.id).join() === 'u12');
let rep = R.buildReport(bdb, { from: TODAY, to: TODAY, tzOffsetMin: 420 });
check('the sales report counts confirmed ones on the day they were confirmed, as charged to the room and ordered on the TV',
  rep.summary.count === 2 && rep.summary.total === 550000 && rep.summary.upsells.count === 2 && rep.summary.upsells.late.count === 2 && rep.summary.upsells.upgrade.count === 0
  && rep.payments.find(p => p.method === 'bill').total === 550000 && rep.channels.find(c => c.channel === 'tv').total === 550000 && rep.summary.tv.total === 550000 && rep.byDay[0].upsells.total === 550000 && rep.revenue === 550000, JSON.stringify(rep.summary));
check('…one line per offer, late check-out first; each room gets its share', JSON.stringify(rep.upsells.map(x => [x.kind, x.until, x.count, x.total])) === JSON.stringify([['late', '18:00', 1, 400000], ['late', '14:00', 1, 150000]])
  && rep.rooms.find(x => x.room === '0516').upsells.total === 400000 && rep.rooms.find(x => x.room === '0517').upsells.total === 150000);
rep = R.buildReport(bdb, { from: '2026-12-18', to: '2026-12-18', tzOffsetMin: 420 });
check('an upgrade adds its nights; the day before is the "previous" period', rep.summary.upsells.upgrade.count === 1 && rep.summary.upsells.upgrade.nights === 3 && rep.upsells[0].name === 'Deluxe Suite' && rep.upsells[0].nights === 3 && rep.previous.total === 550000, JSON.stringify(rep.summary.upsells));
const csv = R.reportCsv(bdb, { from: TODAY, to: '2026-12-18', tzOffsetMin: 420 });
check('the report CSV lists them on their own lines, in time order, charged to the room', /0516,U11,late check-out,TV,Late check-out until 18:00 \(20 Dec\),bill,,0,0,400000,confirmed/.test(csv) && csv.indexOf('U13') < csv.indexOf('U11') && csv.indexOf('U11') < csv.indexOf('U12'), csv);
check('waiting and declined ones are never counted', R.buildReport({ upsells: [up2, { ...c1, status: 'new', answered: null }] }, { from: TODAY, to: TODAY, tzOffsetMin: 420 }).summary.count === 0);

console.log('--- the offers staff keep (content.mjs)');
const CD = fs.mkdtempSync(path.join(os.tmpdir(), 'upc-'));
fs.copyFileSync(path.join(proj, 'server/content.example.json'), path.join(CD, 'content.example.json'));
const cs = createContent({ dataDir: CD, samplePath: path.join(CD, 'content.example.json') });
const norm = up => cs.normalize({ ...JSON.parse(fs.readFileSync(path.join(proj, 'server/content.example.json'), 'utf8')), upsells: up }, { strict: true });
let n = norm({ checkout: '12:00', late: [{ until: '18:00', price: 400000 }, { until: '14:00', price: 150000 }], upgrades: [{ name: 'Deluxe Suite', price: 500000 }] });
check('a good list is kept, with late check-out sorted by time', !n.problems.length && n.doc.upsells.late.map(l => l.until).join() === '14:00,18:00' && n.doc.upsells.upgrades[0].name === 'Deluxe Suite', JSON.stringify(n.problems));
const prob = up => norm(up).problems.join(' ');
check('a time before the usual check-out, twice the same time, a bad time or a bad price are refused with a plain reason',
  /not later than the usual check-out time \(12:00\)/.test(prob({ checkout: '12:00', late: [{ until: '11:00', price: 1000 }], upgrades: [] }))
  && /listed twice/.test(prob({ checkout: '12:00', late: [{ until: '14:00', price: 1000 }, { until: '14:00', price: 2000 }], upgrades: [] }))
  && /like 14:00/.test(prob({ checkout: '12:00', late: [{ until: '2pm', price: 1000 }], upgrades: [] }))
  && /whole number of rupiah/.test(prob({ checkout: '12:00', late: [{ until: '14:00', price: 500 }], upgrades: [] }))
  && /like 12:00/.test(prob({ checkout: 'noon', late: [], upgrades: [] })));
check('an upgrade needs a name, a unique name and a price per night',
  /name of the room/.test(prob({ late: [], upgrades: [{ name: ' ', price: 1000 }] })) && /two room upgrades called/.test(prob({ late: [], upgrades: [{ name: 'Suite', price: 1000 }, { name: 'suite', price: 2000 }] }))
  && /price per night/.test(prob({ late: [], upgrades: [{ name: 'Suite', price: 1.5 }] })));
check('content without upsells keeps them null (nothing offered: the TV tiles send a plain request)', norm(undefined).doc.upsells === null && norm(null).doc.upsells === null);

// =============================================================== the real server
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'upsell-'));
const PORT = 8700 + Math.floor(Math.random() * 300);
const STAFF = 'staffpass-123', KIT = 'kitchenpass-456';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const TOK = { '0516': 'tv-token-0516-aaaaaaaa', '0517': 'tv-token-0517-bbbbbbbb', '0518': 'tv-token-0518-cccccccc' };
fs.writeFileSync(path.join(DATA, 'tokens.json'), JSON.stringify(Object.fromEntries(Object.entries(TOK).map(([k, v]) => [k, sha(v)]))));
fs.writeFileSync(path.join(DATA, 'menu.json'), JSON.stringify({ items: [{ name: 'Tofu Salad', price: 35000 }], charges: [['Service charge', 0.1, 0], ['Tax', 0.1, 1]] }));
fs.writeFileSync(path.join(DATA, 'pms.mjs'), `
import fs from 'node:fs';
const log = new URL('./pms-calls.json', import.meta.url);
export async function postCharge(o) {
  const a = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : [];
  a.push(o); fs.writeFileSync(log, JSON.stringify(a));
  return { ref: 'FOLIO-' + o.id.slice(0, 6) };
}`);
const pmsCalls = () => { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'pms-calls.json'), 'utf8')); } catch { return []; } };
const env = { ...process.env, DATA_DIR: DATA, PORT: String(PORT), STAFF_PASSWORD: STAFF, KITCHEN_PASSWORD: KIT, RATE_PER_MIN: '1000' };
const procs = [];
const start = async (port, e) => {
  const p = spawn('node', [path.join(proj, 'server/server.mjs')], { env: e, stdio: ['ignore', 'pipe', 'pipe'] }); p.out = '';
  p.stdout.on('data', d => p.out += d); p.stderr.on('data', d => p.out += d); procs.push(p);
  for (let i = 0; i < 80; i++) { try { await fetch(`http://127.0.0.1:${port}/health`); break; } catch { await sleep(100); } }
  return p;
};
process.on('exit', () => procs.forEach(p => p.kill()));
let srv = await start(PORT, env);
const BASE = `http://127.0.0.1:${PORT}`;
const basic = (user, pw) => 'Basic ' + Buffer.from(`${user}:${pw}`).toString('base64');
const SA = basic('staff', STAFF), KA = basic('kitchen', KIT);
async function call(method, p, { auth, token, body, hdr } = {}) {
  const h = { ...(hdr || {}) };
  if (auth) h.Authorization = auth; if (token) h.Authorization = 'Bearer ' + token;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (auth && method === 'POST' && !('X-Staff' in h)) h['X-Staff'] = '1';
  const x = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await x.text(); let j = null; try { j = JSON.parse(t); } catch { /* html or csv */ }
  return { s: x.status, j, t };
}
const tv = (room, p, body) => call(body === undefined ? 'GET' : 'POST', p, { token: TOK[room], body });
const staff = (p, body, o = {}) => call(body === undefined ? 'GET' : 'POST', p, { auth: SA, body, ...o });
const rid = () => 'u' + crypto.randomBytes(7).toString('hex');
const today = (await tv('0516', '/guest')).j.today;
const plus = k => new Date(Date.parse(today + 'T00:00:00Z') + k * 864e5).toISOString().slice(0, 10);
const short = (d, lang = 'en') => Up.dayShort(d, lang);

console.log('--- nothing offered yet');
r = await tv('0516', '/upsells', { id: rid(), room: '0516', kind: 'late', until: '14:00' });
check('before staff keep offers, an ask is refused (gone): the TV tile sends a plain request instead', r.s === 409 && r.j.code === 'gone', r.t);
let rooms = (await staff('/staff/api/rooms')).j;
check('the Rooms page says nothing is offered and nothing waits', rooms.offers === false && rooms.upsells.waiting.length === 0 && rooms.pms === true);

console.log('--- staff set the offers on /staff/content');
let c = await staff('/staff/api/content', { op: 'start' });
check('started content has no offers (null), so nothing changes on the TVs until staff add them', c.s === 200 && c.j.content.upsells === null && !('upsells' in (await tv('0516', '/content')).j));
const doc = JSON.parse(JSON.stringify(c.j.content));
doc.upsells = { checkout: '12:00', late: [{ until: '14:00', price: 150000 }, { until: '16:00', price: 250000, hidden: true }, { until: '18:00', price: 400000 }],
  upgrades: [{ name: 'Deluxe Suite', nameId: 'Suite Deluxe', text: 'Bigger, with a balcony', textId: 'Lebih besar, dengan balkon', price: 500000 }, { name: 'Family Room', price: 650000, hidden: true }] };
r = await staff('/staff/api/content', { op: 'save', base: c.j.content.rev, content: { ...doc, upsells: { ...doc.upsells, late: [{ until: '11:30', price: 100000 }] } } });
check('a late check-out earlier than the usual check-out time is refused with a plain reason', r.s === 400 && /not later than the usual check-out time/.test(r.j.error), r.t);
c = await staff('/staff/api/content', { op: 'save', base: c.j.content.rev, content: doc });
check('saving offers: the history says they are now offered', c.s === 200 && /late check-out and upgrades now offered/.test(c.j.history[0].summary), c.t);
let tc = (await tv('0516', '/content')).j;
check('the TVs get the visible offers only, without editor ids or hidden flags',
  JSON.stringify(tc.upsells) === JSON.stringify({ checkout: '12:00', late: [{ until: '14:00', price: 150000 }, { until: '18:00', price: 400000 }], upgrades: [{ name: 'Deluxe Suite', nameId: 'Suite Deluxe', text: 'Bigger, with a balcony', textId: 'Lebih besar, dengan balkon', price: 500000 }] }), JSON.stringify(tc.upsells));
const d2 = JSON.parse(JSON.stringify(c.j.content)); d2.upsells.late[0].price = 175000;
c = await staff('/staff/api/content', { op: 'save', base: c.j.content.rev, content: d2 });
check('a price change is written in the history', c.s === 200 && /late check-out 14:00 Rp 150\.000 → Rp 175\.000/.test(c.j.history[0].summary), c.j.history[0].summary);

console.log('--- guests ask on the TV');
await staff('/staff/api/rooms/0516/checkin', { guest: 'Michael Siswanto', sal: 'Mr.', lang: 'id', arrive: today, depart: plus(2) });
await staff('/staff/api/rooms/0517/checkin', { guest: 'Siti Rahayu', lang: 'en', arrive: plus(-2), depart: today });
r = await tv('0518', '/upsells', { id: rid(), room: '0518', kind: 'late', until: '14:00' });
check('once stays are in use, a room with no guest checked in cannot ask (nostay)', r.s === 403 && r.j.code === 'nostay', r.t);
const L1 = rid();
r = await tv('0516', '/upsells', { id: L1, room: '0516', kind: 'late', until: '14:00', amount: 1 });
check('a late check-out: priced on the server (the TV\'s figure is ignored), for the departure day, waiting for the front desk',
  r.s === 200 && r.j.id === L1 && r.j.amount === 175000 && r.j.status === 'new' && r.j.label === `Late check-out until 14:00 (${short(plus(2))})` && r.j.labelId === `Check-out lebih lambat hingga pukul 14:00 (${short(plus(2), 'id')})`, r.t);
check('a retry with the same id gets the same answer (no second request)', JSON.stringify((await tv('0516', '/upsells', { id: L1, room: '0516', kind: 'late', until: '18:00' })).j) === JSON.stringify(r.j));
check('the same id from another room\'s TV is refused', (await tv('0517', '/upsells', { id: L1, room: '0517', kind: 'late', until: '14:00' })).s === 409);
r = await tv('0516', '/upsells', { id: rid(), room: '0516', kind: 'late', until: '18:00' });
check('a second late check-out in the same stay is refused, with the first one for the TV to show', r.s === 409 && r.j.code === 'asked' && r.j.upsell.id === L1 && !('guest' in r.j.upsell), r.t);
check('a hidden time cannot be asked for (gone); a TV cannot ask for another room', (await tv('0518', '/upsells', { id: rid(), room: '0516', kind: 'late', until: '16:00' })).s === 403
  && (await (async () => { await staff('/staff/api/rooms/0518/checkin', { guest: 'Anna Lee', arrive: today, depart: plus(1) }); return (await tv('0518', '/upsells', { id: rid(), room: '0518', kind: 'late', until: '16:00' })).j.code; })()) === 'gone');
const G1 = rid();
r = await tv('0516', '/upsells', { id: G1, room: '0516', kind: 'upgrade', name: 'Deluxe Suite' });
check('an upgrade for the 2 nights left: 2 × Rp500.000', r.s === 200 && r.j.amount === 1000000 && r.j.label === 'Room upgrade: Deluxe Suite, 2 nights' && r.j.labelId === 'Upgrade kamar: Suite Deluxe, 2 malam', r.t);
r = await tv('0517', '/upsells', { id: rid(), room: '0517', kind: 'upgrade', name: 'Deluxe Suite' });
check('on the departure day an upgrade is refused (ends); a hidden room is not offered (gone)', r.s === 409 && r.j.code === 'ends' && (await tv('0518', '/upsells', { id: rid(), room: '0518', kind: 'upgrade', name: 'Family Room' })).j.code === 'gone', r.t);
let my = (await tv('0516', '/my')).j;
check('My orders on the TV lists both, newest first, waiting', my.upsells.map(x => [x.id, x.status].join()).join('|') === `${G1},new|${L1},new` && !(await tv('0517', '/my')).j.upsells.length, JSON.stringify(my.upsells));

console.log('--- the front desk answers on /staff/rooms');
rooms = (await staff('/staff/api/rooms')).j;
check('the Rooms page lists what waits (room, guest, what, price) and tags the room', rooms.offers === true && rooms.upsells.waiting.length === 2 && rooms.upsells.waiting.every(x => x.room === '0516' && x.guest === 'Michael Siswanto')
  && rooms.rooms.find(x => x.room === '0516').upsells.length === 2 && rooms.upsells.waiting.find(x => x.id === G1).nights === 2 && rooms.upsells.waiting.find(x => x.id === L1).until === '14:00', JSON.stringify(rooms.upsells));
check('the kitchen login cannot answer; a change without the X-Staff header is refused', (await call('POST', `/staff/api/upsells/${L1}/confirm`, { auth: KA, body: {} })).s === 403
  && (await staff(`/staff/api/upsells/${L1}/confirm`, {}, { hdr: { 'X-Staff': '0' } })).s === 400);
check('an unknown request is a 404', (await staff('/staff/api/upsells/uaaaaaaaaaaaa/confirm', {})).s === 404);
r = await staff(`/staff/api/upsells/${L1}/confirm`, { note: 'Housekeeping will come at 14:30.' });
await sleep(150);
check('confirm: answered, posted to the PMS folio once (one line, the order shape), and the page list moves it to answered',
  r.s === 200 && r.j.pms && r.j.pms.status === 'posted' && r.j.upsells.waiting.length === 1 && r.j.upsells.answered[0].id === L1 && r.j.upsells.answered[0].pms === 'posted'
  && pmsCalls().length === 1 && pmsCalls()[0].type === 'upsell' && pmsCalls()[0].total === 175000 && pmsCalls()[0].items[0].name === `Late check-out until 14:00 (${short(plus(2))})`, r.t);
let msgs = (await tv('0516', '/rooms/0516/messages')).j.messages;
check('the guest gets a note under Notifications, in Indonesian (the stay\'s language), with the price and the front desk\'s note',
  msgs[0].text === `Check-out lebih lambat Anda hingga pukul 14:00 (${short(plus(2), 'id')}) sudah dikonfirmasi. Rp175.000 ditambahkan ke tagihan kamar Anda. Housekeeping will come at 14:30.`, msgs[0] && msgs[0].text);
my = (await tv('0516', '/my')).j;
check('My orders shows it confirmed, with the note', my.upsells.find(x => x.id === L1).status === 'confirmed' && my.upsells.find(x => x.id === L1).note === 'Housekeeping will come at 14:30.');
check('confirming again is refused (409)', (await staff(`/staff/api/upsells/${L1}/confirm`, {})).s === 409);
r = await staff(`/staff/api/upsells/${G1}/decline`, { reason: '' });
check('declining needs a reason', r.s === 400 && /reason/.test(r.j.error));
r = await staff(`/staff/api/upsells/${G1}/decline`, { reason: 'The suites are full tonight' });
msgs = (await tv('0516', '/rooms/0516/messages')).j.messages;
check('decline: the guest is told why, nothing is posted, and the upgrade can be asked for again', r.s === 200 && !r.j.pms && msgs[0].text === 'Kami tidak dapat mengonfirmasi upgrade kamar ke Suite Deluxe: The suites are full tonight' && pmsCalls().length === 1
  && (await tv('0516', '/my')).j.upsells.find(x => x.id === G1).reason === 'The suites are full tonight' && (await tv('0516', '/upsells', { id: rid(), room: '0516', kind: 'upgrade', name: 'Deluxe Suite' })).s === 200);

console.log('--- on the room bill and in the report');
let ch = await staff(`/staff/api/charges.csv?date=${today}`);
check('the day\'s room-charges list has the confirmed late check-out on its own line, posted', ch.s === 200 && new RegExp(`0516,${L1.toUpperCase()},late check-out,Late check-out until 14:00 \\(${short(plus(2))}\\),175000,0,0,175000,confirmed,posted,FOLIO-`).test(ch.t), ch.t);
let rp = (await staff(`/staff/api/report?date=${today}`)).j;
check('the sales report counts it today, on the room bill, ordered on the TV; waiting and declined ones are not counted',
  rp.summary.upsells.count === 1 && rp.summary.upsells.total === 175000 && rp.summary.total === 175000 && rp.payments.find(p => p.method === 'bill').total === 175000 && rp.summary.tv.total === 175000 && rp.upsells[0].until === '14:00', JSON.stringify(rp.summary));
check('the report CSV has it', /late check-out,TV,Late check-out until 14:00/.test((await staff(`/staff/api/report.csv?date=${today}`)).t));
const audit = (await staff('/staff/api/rooms')).j.audit.map(a => a.what || a.action || JSON.stringify(a)).join('|');
check('the audit trail records who confirmed and declined', /confirmed room 0516: Late check-out until 14:00.*Rp175\.000 on the room bill/.test(audit) && /declined room 0516: Room upgrade: Deluxe Suite/.test(audit), audit);

console.log('--- taking back a confirmed one');
r = await staff(`/staff/api/upsells/${L1}/decline`, { reason: 'The next guest arrives early' });
msgs = (await tv('0516', '/rooms/0516/messages')).j.messages;
check('declining a confirmed one takes it back: the guest is told it is not on the bill, and staff are warned it was already posted to the PMS',
  r.s === 200 && /tidak ada di tagihan kamar Anda/.test(msgs[0].text) && /already posted to the PMS/.test(r.j.warn || ''), r.t);
rp = (await staff(`/staff/api/report?date=${today}`)).j;
check('…and it leaves the report and the room-charges list', rp.summary.upsells.count === 0 && !new RegExp(L1.toUpperCase()).test((await staff(`/staff/api/charges.csv?date=${today}`)).t));
const L3 = rid();
check('a guest whose late check-out was taken back may ask again', (await tv('0516', '/upsells', { id: L3, room: '0516', kind: 'late', until: '18:00' })).s === 200);

console.log('--- check-out and a restart');
await staff('/staff/api/rooms/0516/checkout', {});
rooms = (await staff('/staff/api/rooms')).j;
check('after check-out the guest\'s requests leave the Rooms page, and the room cannot ask any more', rooms.upsells.waiting.every(x => x.room !== '0516') && rooms.upsells.answered.every(x => x.room !== '0516')
  && (await tv('0516', '/upsells', { id: rid(), room: '0516', kind: 'late', until: '14:00' })).j.code === 'nostay' && (await tv('0516', '/my')).j.upsells.length === 0);
await staff('/staff/api/rooms/0516/checkin', { guest: 'Budi Santoso', lang: 'id', arrive: today, depart: plus(1) });
r = await staff(`/staff/api/upsells/${L3}/confirm`, {});
const r2 = await staff(`/staff/api/upsells/${L3}/decline`, { reason: 'Checked out' });
msgs = (await tv('0516', '/rooms/0516/messages')).j.messages;
check('a request left waiting at check-out cannot be confirmed from a page left open (nothing on a closed bill); declining closes it, and the next guest is told nothing',
  r.s === 409 && /checked out/.test(r.j.error) && r2.s === 200 && msgs.every(x => !/check-out|Check-out/i.test(x.text)) && !new RegExp(L3.toUpperCase()).test((await staff(`/staff/api/charges.csv?date=${today}`)).t), r.t + ' ' + r2.t + ' ' + JSON.stringify(msgs));
srv.kill(); await sleep(300); srv = await start(PORT, env);
const all = JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8')).upsells;
check('requests are kept across a restart', all.length === 4 && all.find(x => x.id === L3).status === 'declined' && all.find(x => x.id === L1).status === 'declined' && all.find(x => x.id === L1).pms.status === 'posted', JSON.stringify(all.map(x => [x.id, x.status])));

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
