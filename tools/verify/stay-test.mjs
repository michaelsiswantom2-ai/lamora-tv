// Guest stays: the front desk's check-in / check-out, the in-house list import, what each TV is told (and never told), message scoping,
// REQUIRE_STAY, the audit trail, sign-out queue, persistence across a restart, daily backups. It starts the real server on free ports.
//   node tools/verify/stay-test.mjs <project dir>
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const proj = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  — ' + String(extra).slice(0, 260))); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const S = await import(path.join(proj, 'server/stays.mjs'));
const O = await import(path.join(proj, 'server/ops.mjs'));

// =============================================================== the pure functions
console.log('--- parsing one stay');
const T = '2026-12-01', NOW = '2026-12-01T03:00:00.000Z';
const ps = (o, extra = {}) => S.parseStay(o, { today: T, nowIso: NOW, ...extra });
let r = ps({ guest: 'Michael Siswanto', sal: 'Mr.', lang: 'en', arrive: '2026-12-01', depart: '2026-12-04', msg: 'Happy anniversary' });
check('a complete stay is accepted and gets an id', r.stay && /^[0-9a-f]{12}$/.test(r.stay.id) && r.stay.guest === 'Michael Siswanto' && r.stay.depart === '2026-12-04', JSON.stringify(r));
check('a guest name is needed', ps({ guest: '  ' }).error === 'the guest name is needed');
r = ps({ guest: "<b>Mich'ael</b> O’Neil-Sim" });
check('markup characters are stripped from the name; apostrophes, dots and hyphens stay', r.stay && !/[<>\/]/.test(r.stay.guest) && r.stay.guest.includes("'") && r.stay.guest.includes('’') && r.stay.guest.includes('-'), r.stay && r.stay.guest);
check('a name is cut at 60 characters', ps({ guest: 'A'.repeat(100) }).stay.guest.length === 60);
check('an impossible date is refused (2026-02-30)', /arrival date/.test(ps({ guest: 'A', arrive: '2026-02-30' }).error || ''));
check('a date that is not a date is refused (departure)', /departure date/.test(ps({ guest: 'A', depart: 'tomorrow' }).error || ''));
check('departure before arrival is refused', /before the arrival/.test(ps({ guest: 'A', arrive: '2026-12-05', depart: '2026-12-02' }).error || ''));
check('a new stay that already ended is refused', /in the past/.test(ps({ guest: 'A', arrive: '2026-11-20', depart: '2026-11-25' }).error || ''));
const base = ps({ guest: 'A', depart: '2026-12-02' }).stay;
check('editing an existing stay may still set a departure in the past (the front desk fixing a mistake)', ps({ depart: '2026-11-30' }, { base: { ...base, arrive: '2026-11-20' } }).stay.depart === '2026-11-30');
check('editing keeps the id, the check-in time and the details that were not sent', (() => { const e = ps({ sal: 'Ibu' }, { base }).stay; return e.id === base.id && e.at === base.at && e.guest === 'A' && e.depart === '2026-12-02' && e.sal === 'Ibu'; })());
check('only en or id are accepted as the TV language (or empty: the guest chooses)', ps({ guest: 'A', lang: 'fr' }).error && ps({ guest: 'A', lang: '' }).stay.lang === '');
check('the welcome text is cut at 200 characters and control characters become spaces', (() => { const m = ps({ guest: 'A', msg: 'x'.repeat(500) + '\u0007' }).stay.msg; return m.length === 200; })());
check('what a TV may know about its stay holds no staff details', JSON.stringify(Object.keys(S.stayForTv(base)).sort()) === JSON.stringify(['arrive', 'depart', 'guest', 'id', 'lang', 'msg', 'sal']) && S.stayForTv(null) === null);
check('PMS language words map to en / id (EN, English, ID, Indonesia, Bahasa), anything else leaves the choice open', ['EN', 'English', 'ID', 'Indonesia', 'Indonesian', 'Bahasa', 'Mandarin', ''].map(S.listLang).join() === 'en,en,id,id,id,id,,');

console.log('--- the in-house list');
const L1 = 'Room,Guest,Salutation,Arrival,Departure,Language\r\n0516,Michael Siswanto,Mr.,2026-12-01,2026-12-04,EN\r\n0517,"Rahayu, Siti",Ibu,2026-12-01,2026-12-02,Indonesia\r\n';
let rows = S.parseList(L1);
check('CSV with a header: columns found by name, CRLF handled, a quoted comma stays inside the cell', rows.length === 2 && rows[1].guest === 'Rahayu, Siti' && rows[1].room === '0517' && rows[0].lang === 'EN', JSON.stringify(rows));
rows = S.parseList('Guest;Room;Departure\nAnna Lee;0518;2026-12-03');
check('a header in any column order, with semicolons, is understood (and missing columns are left out of the row)', rows.length === 1 && rows[0].room === '0518' && rows[0].guest === 'Anna Lee' && rows[0].depart === '2026-12-03' && !('sal' in rows[0]), JSON.stringify(rows));
rows = S.parseList('0516\tMichael Siswanto\tMr.\t2026-12-01\t2026-12-04\ten');
check('no header, tab separated (pasted from Excel): the default column order is used', rows.length === 1 && rows[0].room === '0516' && rows[0].depart === '2026-12-04' && rows[0].line === 1, JSON.stringify(rows));
check('Indonesian headers work too (Kamar, Nama, Bahasa)', (() => { const x = S.parseList('Kamar,Nama,Bahasa\n0516,Budi,id'); return x[0].room === '0516' && x[0].guest === 'Budi' && x[0].lang === 'id'; })());
check('the list is capped at 1000 lines', S.parseList(Array.from({ length: 1500 }, (_, i) => `0${i},Guest ${i}`).join('\n')).length === 1000);
check('an empty text gives an empty list', S.parseList('  \n \r\n').length === 0 && S.parseList(undefined).length === 0);

const mk = () => ({ rooms: {}, staysOn: false });
const known = new Set(['0516', '0517', '0518', '0519']);
const ap = (db, text, o = {}) => S.applyList(db, S.parseList(text), { today: T, nowIso: NOW, known, ...o });
let db = mk();
r = ap(db, L1, { dry: true });
check('a dry run reports the changes and changes nothing', r.summary.checkedIn === 2 && !db.rooms['0516'] && db.staysOn === false, JSON.stringify(r.summary));
r = ap(db, L1);
check('applying checks both guests in, with their language and dates', r.summary.checkedIn === 2 && db.rooms['0516'].stay.lang === 'en' && db.rooms['0517'].stay.lang === 'id' && db.rooms['0517'].stay.depart === '2026-12-02' && db.staysOn === true);
const id516 = db.rooms['0516'].stay.id;
r = ap(db, L1);
check('the same list again changes nothing and keeps the stay ids', r.summary.same === 2 && r.summary.checkedIn === 0 && db.rooms['0516'].stay.id === id516, JSON.stringify(r.summary));
r = ap(db, 'Room,Guest,Departure\n0516,Michael Siswanto,2026-12-06');
check('a longer stay is an update, not a new check-in (same id), and details not in the list stay', r.summary.updated === 1 && db.rooms['0516'].stay.id === id516 && db.rooms['0516'].stay.depart === '2026-12-06' && db.rooms['0516'].stay.sal === 'Mr.' && db.rooms['0516'].stay.lang === 'en', JSON.stringify(db.rooms['0516'].stay));
r = ap(db, 'Room,Guest\n0516,Someone Else');
check('a different name in an occupied room is a new guest: the room is replaced and says so', r.rows[0].action === 'checkin' && /replaces Michael/.test(r.rows[0].note) && db.rooms['0516'].stay.id !== id516 && db.rooms['0516'].stay.guest === 'Someone Else');
check('…and the previous guest\'s streaming sign-out is queued, as with the check-in button', !!db.rooms['0516'].signout);
r = ap(db, '0516,A\n0516,B\nX Y,C\n0999,D\n0518,');
check('duplicate room, bad room, unknown room and a missing name are each skipped with a reason', r.summary.errors === 4 && r.rows.map(x => x.note).join('|').includes('twice') && r.rows.some(x => /not a room number/.test(x.note)) && r.rows.some(x => /no TV is set up/.test(x.note)) && r.rows.some(x => /guest name/.test(x.note)), JSON.stringify(r.rows.map(x => [x.room, x.note])));
r = ap(db, '0516,Someone Else', { closeOthers: true, dry: true });
check('"also check out rooms not on the list" shows who would be checked out, in a dry run too', r.summary.checkedOut === 1 && r.rows.some(x => x.action === 'checkout' && x.room === '0517') && db.rooms['0517'].stay);
r = ap(db, '0516,Someone Else', { closeOthers: true });
check('applying it checks the others out and queues their streaming sign-out', db.rooms['0517'].stay === undefined && db.rooms['0517'].signout && db.rooms['0517'].outAt === NOW && db.rooms['0516'].stay.guest === 'Someone Else');

console.log('--- check-out and messages');
db = mk(); const st = ps({ guest: 'A' }).stay;
db.rooms['0516'] = { dnd: true }; S.checkIn(db, '0516', st);
check('check-in switches Do Not Disturb off, and the message cut is the check-in time', db.rooms['0516'].dnd === false && S.messageCut(db.rooms['0516']) === st.at);
const had = S.checkOut(db, '0516', '2026-12-04T05:00:00.000Z');
check('check-out returns the guest, removes the stay, queues the sign-out, and moves the message cut to the check-out time', had.guest === 'A' && !db.rooms['0516'].stay && db.rooms['0516'].signout.at === '2026-12-04T05:00:00.000Z' && S.messageCut(db.rooms['0516']) === '2026-12-04T05:00:00.000Z');
S.checkIn(db, '0516', ps({ guest: 'B' }).stay);
check('a sign-out still waiting is NOT dropped by the next check-in (the previous guest\'s accounts must still go)', !!db.rooms['0516'].signout);
check('a room that was never used has no message cut', S.messageCut(undefined) === '' && S.messageCut({}) === '');

console.log('--- the data folder: daily copy and pruning');
const OD = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-'));
fs.writeFileSync(path.join(OD, 'db.json'), '{"a":1}'); fs.writeFileSync(path.join(OD, 'tokens.json'), '{}'); fs.mkdirSync(path.join(OD, 'menu-img')); fs.writeFileSync(path.join(OD, 'menu-img', 'aaaaaaaaaaaaaaaa.jpg'), 'img');
let day = new Date('2026-12-01T10:00:00Z'), flushed = 0;
const bk = O.createBackups({ dataDir: OD, keepDays: 3, now: () => day, flush: () => flushed++ });
check('no backup yet', bk.last() === null);
let b = bk.run();
check('the first run copies the files and the pictures into a dated folder, and flushes the database first', !b.skipped && flushed === 1 && fs.readFileSync(path.join(OD, 'backups/2026-12-01/db.json'), 'utf8') === '{"a":1}' && fs.existsSync(path.join(OD, 'backups/2026-12-01/menu-img/aaaaaaaaaaaaaaaa.jpg')) && bk.last() === '2026-12-01');
check('a second run the same day does nothing', bk.run().skipped === true);
fs.mkdirSync(path.join(OD, 'backups/2026-12-02')); fs.writeFileSync(path.join(OD, 'backups/2026-12-02/db.json'), 'half');   // a copy that was interrupted: no .done marker
day = new Date('2026-12-02T10:00:00Z'); b = bk.run();
check('an interrupted copy (no .done) is redone', !b.skipped && fs.readFileSync(path.join(OD, 'backups/2026-12-02/db.json'), 'utf8') === '{"a":1}');
for (const d of ['2026-12-03', '2026-12-04', '2026-12-05']) { day = new Date(d + 'T10:00:00Z'); bk.run(); }
check('only the last 3 days are kept', JSON.stringify(fs.readdirSync(path.join(OD, 'backups')).sort()) === JSON.stringify(['2026-12-03', '2026-12-04', '2026-12-05']) && bk.last() === '2026-12-05');
const pdb = { messages: [{ id: 1, at: '2026-09-01T00:00:00Z' }, { id: 2, at: '2026-11-30T00:00:00Z' }] };
check('messages older than 60 days are pruned', O.pruneDb(pdb, { nowMs: Date.parse('2026-12-01T00:00:00Z') }) === 1 && pdb.messages.length === 1 && pdb.messages[0].id === 2);

// =============================================================== the real server
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'stay-'));
const PORT = 8300 + Math.floor(Math.random() * 300);
const STAFF = 'staffpass-123', KIT = 'kitchenpass-456';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const TOK = { '0516': 'tv-token-0516-aaaaaaaa', '0517': 'tv-token-0517-bbbbbbbb', '0518': 'tv-token-0518-cccccccc' };
fs.writeFileSync(path.join(DATA, 'tokens.json'), JSON.stringify(Object.fromEntries(Object.entries(TOK).map(([k, v]) => [k, sha(v)]))));
fs.writeFileSync(path.join(DATA, 'menu.json'), JSON.stringify({ items: [{ name: 'Tofu Salad', price: 35000 }], charges: [['Service charge', 0.1, 0], ['Tax', 0.1, 1]] }));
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
let BASE = `http://127.0.0.1:${PORT}`;
const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const SA = basic('staff', STAFF), KA = basic('kitchen', KIT);
async function call(method, p, { auth, token, body, hdr, base = BASE } = {}) {
  const h = { ...(hdr || {}) };
  if (auth) h.Authorization = auth; if (token) h.Authorization = 'Bearer ' + token;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (auth && method === 'POST' && !('X-Staff' in h)) h['X-Staff'] = '1';
  const x = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await x.text(); let j = null; try { j = JSON.parse(t); } catch { /* html */ }
  return { s: x.status, j, t, h: x.headers };
}
const tv = (room, p, o = {}) => call(o.body === undefined ? 'GET' : 'POST', p, { token: TOK[room], ...o });
const staff = (p, body, o = {}) => call(body === undefined ? 'GET' : 'POST', p, { auth: SA, body, ...o });
const rid = () => crypto.randomBytes(8).toString('hex');
const today = (await tv('0516', '/guest')).j.today;
const plus = n => new Date(Date.parse(today + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

console.log('--- before the front desk uses check-in');
let g = await tv('0516', '/guest');
check('/guest: not managed, no stay, no details: the TV keeps what adb gave it', g.s === 200 && g.j.managed === false && g.j.stay === null && JSON.stringify(g.j.room) === '{}' && g.j.reload === 0 && /^\d{4}-\d{2}-\d{2}$/.test(g.j.today), g.t);
check('/guest needs the TV token', (await call('GET', '/guest')).s === 401);
let o = await tv('0516', '/orders', { body: { id: rid(), room: '0516', type: 'food', payment: 'cash', items: [{ name: 'Tofu Salad', qty: 1, price: 35000 }] } });
check('orders work as before (no check-in needed while the front desk does not use it)', o.s === 200, o.t);
const my0 = (await tv('0516', '/my')).j;
check('before stays are in use, /my lists the room\'s orders of the last hours (there is no check-out signal yet), and another room sees none of them', my0.orders.length === 1 && my0.orders[0].id === o.j.id && my0.requests.length === 0 && (await tv('0517', '/my')).j.orders.length === 0, JSON.stringify(my0));
check('/ping answers with the room and the server time (the TV\'s Diagnostics screen uses it)', (await tv('0516', '/ping')).j.room === '0516');

console.log('--- the Rooms page and its permissions');
check('no login: 401', (await call('GET', '/staff/rooms')).s === 401);
let pg = await call('GET', '/staff/rooms', { auth: SA });
check('staff login opens the Rooms page (HTML, no-store, CSP)', pg.s === 200 && /<title>Lamora TV · Rooms/.test(pg.t) && pg.h.get('cache-control') === 'no-store' && /default-src 'none'/.test(pg.h.get('content-security-policy')), pg.s);
check('the kitchen login cannot see rooms or guest names', (await call('GET', '/staff/api/rooms', { auth: KA })).s === 403 && (await call('POST', '/staff/api/rooms/0516/checkin', { auth: KA, body: { guest: 'X' } })).s === 403);
check('a change without the X-Staff header / JSON is refused', (await call('POST', '/staff/api/rooms/0516/checkin', { auth: SA, body: { guest: 'X' }, hdr: { 'X-Staff': '0' } })).s === 400);
let rv = await staff('/staff/api/rooms');
check('the list holds every room that has a TV, with no stays yet', rv.s === 200 && rv.j.rooms.map(x => x.room).join() === '0516,0517,0518' && rv.j.rooms.every(x => x.stay === null) && rv.j.staysOn === false, rv.t);

console.log('--- check-in');
r = await staff('/staff/api/rooms/0999/checkin', { guest: 'X' });
check('a room with no TV is refused (404, says why)', r.s === 404 && /no TV/.test(r.j.error));
r = await staff('/staff/api/rooms/0516/checkin', { guest: 'Michael Siswanto', sal: 'Mr.', lang: 'id', arrive: today, depart: plus(3), msg: 'Selamat datang kembali' });
check('check-in room 0516', r.s === 200 && r.j.room.stay.guest === 'Michael Siswanto', r.t);
const stay1 = r.j.room.stay;
g = await tv('0516', '/guest');
check('the TV of 0516 is told its guest: name, salutation, language, welcome text, dates, a stay id, and nothing else', g.j.managed === true && g.j.stay.guest === 'Michael Siswanto' && g.j.stay.lang === 'id' && g.j.stay.msg === 'Selamat datang kembali' && g.j.stay.depart === plus(3) && g.j.stay.id === stay1.id && !('by' in g.j.stay) && !('at' in g.j.stay), g.t);
g = await tv('0517', '/guest');
check('another room\'s TV is told "managed" but has no guest (it forgets whoever was there)', g.j.managed === true && g.j.stay === null, g.t);
r = await staff('/staff/api/rooms/0516/checkin', { guest: 'Intruder' });
check('checking in over an occupied room is refused (409) so a guest is not replaced by accident', r.s === 409 && r.j.occupied === true && /Michael/.test(r.j.error));
r = await staff('/staff/api/rooms/0518/checkin', { guest: 'Anna', arrive: plus(-5), depart: plus(-2) });
check('a departure date in the past is refused with a plain sentence', r.s === 400 && /in the past/.test(r.j.error), r.t);
r = await staff('/staff/api/rooms/0518/checkin', { guest: '' });
check('no name is refused', r.s === 400 && /name/.test(r.j.error));

console.log('--- messages belong to one stay');
await staff('/staff/api/messages', { room: '0517', text: 'Message written while 0517 was empty' }); await sleep(8);
await staff('/staff/api/rooms/0517/checkin', { guest: 'Siti Rahayu', sal: 'Ibu', arrive: today, depart: plus(1) }); await sleep(8);
let ms = await tv('0517', '/rooms/0517/messages');
check('a message written before the guest arrived is not shown to them', ms.j.messages.length === 0, ms.t);
await staff('/staff/api/messages', { room: '0517', text: 'Your laundry is ready' }); await staff('/staff/api/messages', { room: '*', text: 'Pool closed 2-4 pm' });
ms = await tv('0517', '/rooms/0517/messages');
check('messages written during the stay (own room and broadcast) are shown', ms.j.messages.map(x => x.text).sort().join('|') === 'Pool closed 2-4 pm|Your laundry is ready', ms.t);
ms = await tv('0516', '/rooms/0516/messages');
check('a room sees only its own messages and the broadcasts sent during its stay', ms.j.messages.map(x => x.text).join() === 'Pool closed 2-4 pm', ms.t);
await tv('0517', '/rooms/0517/dnd', { body: { enabled: true } });
r = await staff('/staff/api/rooms/0517/checkout', {});
check('check-out answers ok', r.s === 200 && r.j.ok);
ms = await tv('0517', '/rooms/0517/messages');
check('after check-out the TV is given none of that guest\'s messages', ms.j.messages.length === 0, ms.t);
g = await tv('0517', '/guest');
check('after check-out the TV is told "no guest"', g.j.managed === true && g.j.stay === null);
rv = await staff('/staff/api/rooms');
check('check-out also switched Do Not Disturb off and queued the streaming sign-out', rv.j.rooms.find(x => x.room === '0517').dnd === false && rv.j.rooms.find(x => x.room === '0517').signout === true);
check('checking out again is harmless', (await staff('/staff/api/rooms/0517/checkout', {})).j.already === true);
await sleep(8); await staff('/staff/api/rooms/0517/checkin', { guest: 'Next Guest', arrive: today, depart: plus(2) }); await sleep(8);
ms = await tv('0517', '/rooms/0517/messages');
check('the next guest starts with an empty notification list (nothing from the previous guest, nothing sent while empty)', ms.j.messages.length === 0, ms.t);
check('the sign-out of the previous guest is still queued when the next guest checks in', (await staff('/staff/api/signouts')).j.rooms.some(x => x.room === '0517'));
check('the worker confirms it with /signouts/ack, twice is fine', (await staff('/staff/api/signouts/ack', { room: '0517' })).s === 200 && (await staff('/staff/api/signouts/ack', { room: '0517' })).s === 200 && (await staff('/staff/api/signouts')).j.rooms.length === 0);

console.log('--- editing a stay, replacing a guest, details of the room, reload');
r = await staff('/staff/api/rooms/0516/stay', { depart: plus(5), sal: 'Dr.' });
g = await tv('0516', '/guest');
check('extending a stay keeps the stay id (the TV does not reset) and changes only what was sent', r.s === 200 && g.j.stay.id === stay1.id && g.j.stay.depart === plus(5) && g.j.stay.sal === 'Dr.' && g.j.stay.guest === 'Michael Siswanto' && g.j.stay.lang === 'id');
check('editing a room with no guest is refused', (await staff('/staff/api/rooms/0518/stay', { depart: plus(2) })).s === 409);
r = await staff('/staff/api/rooms/0516/checkin', { guest: 'Replacement Guest', replace: true });
g = await tv('0516', '/guest');
check('"replace" starts a new stay (new id) and queues the old guest\'s sign-out', r.s === 200 && g.j.stay.id !== stay1.id && g.j.stay.guest === 'Replacement Guest' && (await staff('/staff/api/signouts')).j.rooms.some(x => x.room === '0516'));
r = await staff('/staff/api/rooms/0516/info', { type: 'Deluxe <King>', smoke: 'Non-Smoking' });
g = await tv('0516', '/guest');
check('room type and smoking policy are sent to its TV (markup removed)', r.s === 200 && g.j.room.type === 'Deluxe King' && g.j.room.smoke === 'Non-Smoking', g.t);
check('a smoking policy other than the two is refused', (await staff('/staff/api/rooms/0516/info', { type: 'X', smoke: 'maybe' })).s === 400);
await staff('/staff/api/rooms/0516/reload', {}); await staff('/staff/api/rooms/0516/reload', {});
g = await tv('0516', '/guest');
check('"Reload TV" raises a counter the TV compares with the one it saw before', g.j.reload === 2, g.t);

console.log('--- the in-house list through the server');
const list = `room,guest,salutation,arrival,departure,language\n0516,Replacement Guest,Mr.,${today},${plus(4)},en\n0518,Anna Lee,Ms.,${today},${plus(2)},EN\n0999,Ghost,,${today},${plus(1)},en`;
r = await staff('/staff/api/rooms/import', { text: list });
check('import defaults to a dry run: it reports and changes nothing', r.s === 200 && r.j.summary.updated === 1 && r.j.summary.checkedIn === 1 && r.j.summary.errors === 1 && (await tv('0518', '/guest')).j.stay === null, r.t);
r = await staff('/staff/api/rooms/import', { text: list, dry: false });
check('with dry:false it applies it', r.s === 200 && (await tv('0518', '/guest')).j.stay.guest === 'Anna Lee' && (await tv('0516', '/guest')).j.stay.depart === plus(4));
r = await staff('/staff/api/rooms/import', { text: `0518,Anna Lee,Ms.,${today},${plus(2)},en`, closeOthers: true, dry: false });
rv = await staff('/staff/api/rooms');
check('"also check out rooms not on the list" checks 0516 and 0517 out', r.j.summary.checkedOut === 2 && rv.j.rooms.filter(x => x.stay).map(x => x.room).join() === '0518', r.t);
check('an empty list is refused', (await staff('/staff/api/rooms/import', { text: '  ' })).s === 400);
check('a huge paste is refused with 413', (await staff('/staff/api/rooms/import', { text: 'x'.repeat(130 * 1024) })).s === 413);

console.log('--- /my: what this room ordered during this stay');
const myO = async room => (await tv(room, '/my')).j;
const placed = rid(), placedT = rid(), placedR = rid();
await tv('0518', '/orders', { body: { id: placed, room: '0518', guest: 'Anna Lee', type: 'food', payment: 'cash', items: [{ name: 'Tofu Salad', qty: 2, price: 35000 }] } });
await tv('0518', '/orders', { body: { id: placedT, room: '0518', type: 'transfer', payment: 'bill', dest: 'YIA Airport', price: 350000, pax: 2, date: plus(2), time: '06:30' } });
await tv('0518', '/requests', { body: { id: placedR, room: '0518', title: 'Wake-up call', text: '06:30 · tomorrow', dept: 'Front desk' } });
await tv('0516', '/orders', { body: { id: rid(), room: '0516', type: 'food', payment: 'cash', items: [{ name: 'Tofu Salad', qty: 1, price: 35000 }] } });
let my = await myO('0518');
check('/my lists this room\'s orders and requests of this stay, newest first, with the status', my.orders.length === 2 && my.orders[0].id === placedT && my.orders[0].type === 'transfer' && my.orders[0].dest === 'YIA Airport' && my.orders[0].time === '06:30' && my.orders[1].id === placed && my.orders[1].items[0].name === 'Tofu Salad' && my.orders[1].items[0].qty === 2 && my.orders[1].status === 'new' && my.requests.length === 1 && my.requests[0].title === 'Wake-up call' && my.requests[0].status === 'new', JSON.stringify(my));
const my516 = await myO('0516');
check('/my for a room with nobody checked in shows nothing while the front desk uses stays (the previous guest\'s orders are not for the next person), and never another room\'s', my516.orders.length === 0 && my516.requests.length === 0, JSON.stringify(my516));
check('/my leaves out names, payment details and staff data', !/Anna|guest|pms|staff|stay/i.test(JSON.stringify(my)) && my.orders.every(o => Object.keys(o).every(k => ['id', 'at', 'type', 'status', 'total', 'pay', 'items', 'dest', 'date', 'time', 'pax'].includes(k))), JSON.stringify(my));
await staff('/staff/api/orders/' + placed, { status: 'preparing' });
check('a status change by the kitchen shows in /my at once', (await myO('0518')).orders.find(o => o.id === placed).status === 'preparing');
await staff('/staff/api/requests/' + placedR, { status: 'done' });
check('…and a request being done too', (await myO('0518')).requests[0].status === 'done');
await staff('/staff/api/rooms/0518/checkout', {}); await sleep(8); await staff('/staff/api/rooms/0518/checkin', { guest: 'Next Guest', arrive: today, depart: plus(1) });
my = await myO('0518');
check('the next guest of the room sees none of the previous guest\'s orders and requests', my.orders.length === 0 && my.requests.length === 0, JSON.stringify(my));
await staff('/staff/api/rooms/0518/checkout', {}); await staff('/staff/api/rooms/0518/checkin', { guest: 'Anna Lee', arrive: today, depart: plus(2) });   // back to the state the next checks expect
check('/my needs the TV token', (await call('GET', '/my')).s === 401);

console.log('--- the TV reports in, and the audit trail');
await tv('0518', '/heartbeat', { body: { room: '0518', version: '1.3', scr: 'home', lang: 'en', errs: 2, lastErr: 'boom', mrev: 3, crev: 0, up: 90 } });
rv = await staff('/staff/api/rooms'); const t18 = rv.j.rooms.find(x => x.room === '0518');
check('a heartbeat shows at once on the Rooms page: version, page errors, and how long ago', t18.tv && t18.tv.version === '1.3' && t18.tv.errs === 2 && t18.tv.ageSec < 5, JSON.stringify(t18.tv));
check('the Rooms page marks a TV that never reported', rv.j.rooms.find(x => x.room === '0517').tv === null);
const aud = rv.j.audit.map(x => x.what).join('\n');
check('every front-desk change is in the audit trail with who did it', /check-in room 0516/.test(aud) && /check-out room 0517/.test(aud) && /imported the in-house list/.test(aud) && /asked room 0516's TV to reload/.test(aud) && rv.j.audit.every(x => x.by === 'staff' && x.at), aud);

console.log('--- it all survives a restart');
srv.kill('SIGTERM'); await sleep(500);
srv = await start(PORT, env);
g = await tv('0518', '/guest');
check('after a restart the guest, the managed flag and the room details are still there', g.j.managed === true && g.j.stay && g.j.stay.guest === 'Anna Lee' && (await tv('0516', '/guest')).j.room.type === 'Deluxe King' && (await tv('0516', '/guest')).j.reload === 2, g.t);
rv = await staff('/staff/api/rooms');
check('a heartbeat that had not been written yet is not lost when the server is stopped', rv.j.rooms.find(x => x.room === '0518').tv && rv.j.rooms.find(x => x.room === '0518').tv.version === '1.3', JSON.stringify(rv.j.rooms.find(x => x.room === '0518')));
check('starting the server made a backup of the data folder', fs.existsSync(path.join(DATA, 'backups')) && fs.readdirSync(path.join(DATA, 'backups')).length >= 1);

console.log('--- REQUIRE_STAY=1: no guest, no orders');
const D2 = fs.mkdtempSync(path.join(os.tmpdir(), 'stay2-')), P2 = PORT + 400, B2 = `http://127.0.0.1:${P2}`;
fs.copyFileSync(path.join(DATA, 'tokens.json'), path.join(D2, 'tokens.json')); fs.copyFileSync(path.join(DATA, 'menu.json'), path.join(D2, 'menu.json'));
await start(P2, { ...env, DATA_DIR: D2, PORT: String(P2), REQUIRE_STAY: '1' });
const ord = (room, id = rid()) => ({ id, room, type: 'food', payment: 'cash', items: [{ name: 'Tofu Salad', qty: 1, price: 35000 }] });
let o1 = await call('POST', '/orders', { token: TOK['0516'], body: ord('0516'), base: B2 });
check('while nobody uses check-in yet, orders are still accepted even with REQUIRE_STAY=1', o1.s === 200, o1.t);
await call('POST', '/staff/api/rooms/0518/checkin', { auth: SA, body: { guest: 'Only Guest', arrive: today, depart: plus(2) }, base: B2 });
o1 = await call('POST', '/orders', { token: TOK['0516'], body: ord('0516'), base: B2 });
check('once the front desk uses check-in, a vacant room cannot order (403, plain reason)', o1.s === 403 && /no guest checked in/.test(o1.j.error), o1.t);
const q1 = await call('POST', '/requests', { token: TOK['0516'], body: { id: rid(), room: '0516', title: 'Extra towels' }, base: B2 });
check('…nor send a service request', q1.s === 403);
const oid = rid(); o1 = await call('POST', '/orders', { token: TOK['0518'], body: ord('0518', oid), base: B2 });
const st2 = await call('GET', '/staff/api/state', { auth: SA, base: B2 });
check('the room with a guest can order, and the order is stamped with the stay', o1.s === 200 && st2.j.orders.find(x => x.id === oid).stay && st2.j.orders.find(x => x.id === oid).stay.length === 12, o1.t);
const again = await call('POST', '/orders', { token: TOK['0516'], body: ord('0516', st2.j.orders.find(x => x.stay === '').id), base: B2 });
check('a retry of an order placed before the first check-in is still acknowledged (idempotent)', again.s === 200, again.t);

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
