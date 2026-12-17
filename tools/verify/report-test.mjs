// Sales report (/staff/report): the numbers (server/report.mjs on fixed data: report-fixture.json), the period rules, then the real
// server with that data: who may read it, the JSON, the spreadsheet file, the staff page's old daily line, and a TV order arriving.
// No check depends on the clock: the data is on fixed past days, and "today" is compared before and after an order.
//   node tools/verify/report-test.mjs <project dir>
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const proj = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  — ' + String(typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 400))); };
const fx = JSON.parse(fs.readFileSync(path.join(proj, 'tools/verify/report-fixture.json'), 'utf8'));
const { parseRange, buildReport, reportCsv, channel } = await import(pathToFileURL(path.join(proj, 'server/report.mjs')).href);
const q = o => new URLSearchParams(o);

console.log('--- the period');
const TODAY = '2026-12-17';
check('no dates: today (what the staff page has always asked for)', JSON.stringify(parseRange(q({}), TODAY)) === '{"from":"2026-12-17","to":"2026-12-17"}');
check('?date= is one day', JSON.stringify(parseRange(q({ date: '2026-12-01' }), TODAY)) === '{"from":"2026-12-01","to":"2026-12-01"}');
check('?from=&to= is the days between, both included', JSON.stringify(parseRange(q({ from: '2026-11-01', to: '2026-11-30' }), TODAY)) === '{"from":"2026-11-01","to":"2026-11-30"}');
check('?last=7 is the 7 days up to today', JSON.stringify(parseRange(q({ last: '7' }), TODAY)) === '{"from":"2026-12-11","to":"2026-12-17"}');
check('?last=1 is today; across a year end too', JSON.stringify(parseRange(q({ last: '1' }), TODAY)) === '{"from":"2026-12-17","to":"2026-12-17"}' && parseRange(q({ last: '20' }), '2027-01-05').from === '2026-12-17');
check('only ?from=: from that day up to today', JSON.stringify(parseRange(q({ from: '2026-12-01' }), TODAY)) === '{"from":"2026-12-01","to":"2026-12-17"}');
check('a date that does not exist (30 Feb) or is written another way is refused with a sentence',
  parseRange(q({ date: '2026-02-30' }), TODAY).error === 'Write the dates like 2026-12-31.' && parseRange(q({ from: '1/12/2026', to: '2026-12-02' }), TODAY).error === 'Write the dates like 2026-12-31.');
check('the first day after the last is refused', parseRange(q({ from: '2026-12-02', to: '2026-12-01' }), TODAY).error === 'The first day is after the last day.');
check('at most 366 days (a leap year is fine, one day more is not)', !parseRange(q({ from: '2028-01-01', to: '2028-12-31' }), TODAY).error && parseRange(q({ from: '2026-01-01', to: '2027-01-02' }), TODAY).error === 'Choose at most 366 days.');
check('?last= must be 1 to 366', parseRange(q({ last: '0' }), TODAY).error && parseRange(q({ last: '367' }), TODAY).error && parseRange(q({ last: 'x' }), TODAY).error);

console.log('--- how an order came in');
check('a TV order (no source) is the TV', channel({ id: 'oabc123' }) === 'tv' && channel({ id: 'tabc123', type: 'transfer' }) === 'tv');
check("a WhatsApp message the TV wrote, entered with the TV's reference, still counts as ordered on the TV", channel({ id: 'omx1a004', source: 'whatsapp' }) === 'tvwa');
check('a WhatsApp message typed in by staff, a phone call and a desk order are not the TV', channel({ id: 'wmx1a009', source: 'whatsapp' }) === 'whatsapp' && channel({ id: 'pmx1', source: 'phone' }) === 'phone' && channel({ id: 'dmx1', source: 'desk' }) === 'desk');

console.log('--- the numbers (1–2 Dec 2026, hotel days)');
const r = buildReport(fx.db, { from: '2026-12-01', to: '2026-12-02', tzOffsetMin: 420, menu: fx.menu, today: TODAY });
const s = r.summary;
check('6 orders counted, Rp 808,550: the cancelled one is left out', s.count === 6 && s.total === 808550, s);
check('the order at 23:59 on 30 Nov (hotel time) is the day before; the one at 00:30 on 1 Dec (17:30 UTC on 30 Nov) is in', r.byDay[0].count === 3 && !r.rooms.some(x => x.room === '0516' && x.food.count > 1), r.byDay);
check('the cancelled or declined order is reported apart: 1, Rp 32,670', s.cancelled.count === 1 && s.cancelled.total === 32670, s.cancelled);
check('3 orders not delivered yet are counted and named: Rp 498,830 (preparing, ready, a transfer still to come)', s.open.count === 3 && s.open.total === 498830, s.open);
check('room service: 4 orders, Rp 308,550 = dishes 255,000 + service charge 25,500 + tax 28,050',
  s.food.count === 4 && s.food.total === 308550 && s.food.dishes === 255000 && JSON.stringify(s.food.charges) === '[{"label":"Service charge","amount":25500},{"label":"Tax","amount":28050}]', s.food);
check('transfers: 2 bookings, 5 guests, Rp 500,000', s.transfers.count === 2 && s.transfers.pax === 5 && s.transfers.total === 500000, s.transfers);
check('ordered on the TVs: 5 orders, Rp 775,880 (the TV\'s WhatsApp message included, the staff-typed one not)', s.tv.count === 5 && s.tv.total === 775880, s.tv);
check('by day: 1 Dec Rp 583,530 (room service 233,530 + a transfer 350,000), 2 Dec Rp 225,020',
  JSON.stringify(r.byDay.map(d => [d.day, d.count, d.total, d.food.total, d.transfers.total])) === '[["2026-12-01",3,583530,233530,350000],["2026-12-02",3,225020,75020,150000]]', r.byDay);
check('by month: December, the same total', r.byMonth.length === 1 && r.byMonth[0].month === '2026-12' && r.byMonth[0].total === 808550 && r.byMonth[0].food.count === 4, r.byMonth);
check('dishes, best seller first, with the Indonesian name from the menu: Tofu Salad 3 sold in 2 orders Rp 105,000; Beef Soup 96,000; Fries 2 sold Rp 54,000',
  JSON.stringify(r.dishes.map(d => [d.name, d.nameId, d.qty, d.count, d.total])) === '[["Tofu Salad","Salad Tahu",3,2,105000],["Beef Soup","Sup Daging",1,1,96000],["Fries","Kentang Goreng",2,2,54000]]', r.dishes);
check('the dishes add up to the dish sales', r.dishes.reduce((a, d) => a + d.total, 0) === s.food.dishes);
check('rooms, the biggest spender first: 0516 Rp 467,370 (with a transfer), 0517 Rp 298,830, 0518 Rp 42,350',
  JSON.stringify(r.rooms.map(x => [x.room, x.count, x.total, x.transfers.total])) === '[["0516",2,467370,350000],["0517",3,298830,150000],["0518",1,42350,0]]', r.rooms);
check('transfers by destination: YIA Airport 1 booking 2 guests Rp 350,000; Tugu Station 3 guests Rp 150,000',
  JSON.stringify(r.destinations) === '[{"dest":"YIA Airport","count":1,"pax":2,"total":350000},{"dest":"Tugu Station","count":1,"pax":3,"total":150000}]', r.destinations);
check('how guests paid uses what the runner collected (cash chosen, card paid) : charge to room 466,160, cash 182,670, card 117,370, QRIS 42,350',
  JSON.stringify(r.payments.map(p => [p.method, p.count, p.total])) === '[["bill",2,466160],["cash",2,182670],["credit",1,117370],["qris",1,42350]]', r.payments);
check('how the orders came in: TV 733,530; the TV\'s WhatsApp message 42,350; a WhatsApp message staff typed 32,670',
  JSON.stringify(r.channels.map(c => [c.channel, c.count, c.total])) === '[["tv",4,733530],["tvwa",1,42350],["whatsapp",1,32670]]', r.channels);
check('the 2 days before (29–30 Nov): 1 order, Rp 65,340, for the up/down figure', JSON.stringify(r.previous) === '{"from":"2026-11-29","to":"2026-11-30","count":1,"total":65340}', r.previous);
check('requests and ratings of the period only: 3 requests, 2 ratings averaging 4.5', r.requests === 3 && r.feedback.count === 2 && r.feedback.average === 4.5, [r.requests, r.feedback]);
check("the staff page's old daily fields are still there and agree", r.date === '2026-12-01' && r.orders.count === 4 && r.orders.revenue === 308550 && r.transfers.count === 2 && r.transfers.revenue === 500000 && r.revenue === 808550
  && JSON.stringify(r.byPayment) === '{"bill":466160,"cash":300040,"qris":42350}', r);
const r30 = buildReport(fx.db, { from: '2026-11-03', to: '2026-12-02', tzOffsetMin: 420, menu: null });
check('30 days: every day is listed, the empty ones as 0, in two months; the desk order on 25 Nov is in',
  r30.byDay.length === 30 && r30.byDay.filter(d => d.total).length === 4 && r30.byMonth.map(m => m.month).join() === '2026-11,2026-12' && r30.byMonth[0].total === 65340 + 116160 && r30.summary.total === 808550 + 65340 + 116160, r30.byMonth);
check('without a menu there are no Indonesian names, and nothing breaks', r30.dishes.every(d => !('nameId' in d)));
const empty = buildReport({ orders: [] }, { from: '2026-12-01', to: '2026-12-07' });
check('a week with no orders: zeros, 7 empty days, no average rating', empty.summary.count === 0 && empty.summary.total === 0 && empty.byDay.length === 7 && empty.feedback.average === null && empty.dishes.length === 0);
const odd = buildReport({ orders: [{ id: 'oz1', at: 'not a date', status: 'new', type: 'food', total: 5 }, { id: 'oz2', at: '2026-12-01T03:00:00Z', status: 'new', type: 'food', items: [{ name: 'X', qty: 1, price: 10 }], total: 10 }] }, { from: '2026-12-01', to: '2026-12-01' });
check('an order without a readable time is skipped, not a crash; one without charges still counts', odd.summary.count === 1 && odd.summary.food.charges.length === 0 && odd.dishes[0].total === 10);

console.log('--- the spreadsheet file');
const csv = reportCsv(fx.db, { from: '2026-12-01', to: '2026-12-02', tzOffsetMin: 420 }).split('\r\n');
check('a header and one line per counted order, in time order (hotel time), no cancelled order',
  csv[0] === 'date,time,room,order,type,ordered_on,description,paid_with,dishes,service_charge,tax,total,status' && csv.length === 8 && csv[7] === '' && !csv.some(l => /OMX1A005/.test(l)), csv);
check('a food line: date, hotel time, room, reference, how it came in, dishes, paid with, and the money',
  csv[1] === '2026-12-01,00:30,0517,OMX1A002,food,TV,1x Beef Soup,bill,96000,9600,10560,116160,preparing' && csv[2] === '2026-12-01,10:00,0516,OMX1A001,food,TV,2x Tofu Salad; 1x Fries,credit,97000,9700,10670,117370,delivered', csv.slice(1, 3));
check('a transfer line and the TV\'s WhatsApp order (commas quoted)', csv[3] === '2026-12-01,15:00,0516,TMX1A006,transfer,TV,"Transfer to YIA Airport 2026-12-05 09:00, 2 pax",bill,,0,0,350000,new'
  && csv[5] === '2026-12-02,12:00,0518,OMX1A004,food,"TV, sent by WhatsApp",1x Tofu Salad,qris,35000,3500,3850,42350,delivered', [csv[3], csv[5]]);
const evil = reportCsv({ orders: [{ id: 'oev1', at: '2026-12-01T03:00:00Z', room: '=SUM(A1)', status: 'new', type: 'food', payment: 'cash', items: [{ name: 'Tea, hot', qty: 1, price: 1 }], sub: 1, charges: [], total: 1 }] }, { from: '2026-12-01', to: '2026-12-01' });
check('a cell that starts like a formula is not run by the spreadsheet; a comma is quoted', evil.includes(",'=SUM(A1),OEV1,") && evil.includes(',"1x Tea, hot",'), evil);

console.log('--- the server');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'report-'));
const PORT = 9300 + Math.floor(Math.random() * 150);
const STAFF = 'staffpass-123', KIT = 'kitchenpass-456', FNB = 'fnbpass-789';
const sha = x => crypto.createHash('sha256').update(x).digest('hex');
const TOK = 'tv-token-0516-aaaaaaaa';
fs.writeFileSync(path.join(DATA, 'tokens.json'), JSON.stringify({ '0516': sha(TOK) }));
fs.writeFileSync(path.join(DATA, 'db.json'), JSON.stringify(fx.db));
fs.writeFileSync(path.join(DATA, 'menu.json'), JSON.stringify(fx.menu));
const srv = spawn('node', [path.join(proj, 'server/server.mjs')], { env: { ...process.env, DATA_DIR: DATA, PORT: String(PORT), STAFF_PASSWORD: STAFF, KITCHEN_PASSWORD: KIT, FNB_PASSWORD: FNB, RATE_PER_MIN: '600', BACKUP_DAYS: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; srv.stdout.on('data', d => out += d); srv.stderr.on('data', d => out += d);
process.on('exit', () => srv.kill());
const BASE = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 60; i++) { try { await fetch(BASE + '/health'); break; } catch { await new Promise(res => setTimeout(res, 100)); } }
const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const SA = basic('staff', STAFF), KA = basic('kitchen', KIT), FA = basic('fnb', FNB);
async function call(p, { auth, token, method = 'GET', body } = {}) {
  const h = {}; if (auth) h.Authorization = auth; if (token) h.Authorization = 'Bearer ' + token; if (body) h['Content-Type'] = 'application/json';
  const res = await fetch(BASE + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text(); let j = null; try { j = JSON.parse(t); } catch { /* html or csv */ }
  return { s: res.status, j, t, h: res.headers };
}
check('the startup line names the report page', /sales report: \/staff\/report/.test(out), out.slice(0, 300));
check('no login: 401 for the page, the figures and the file', (await call('/staff/report')).s === 401 && (await call('/staff/api/report?last=7')).s === 401 && (await call('/staff/api/report.csv')).s === 401);
check('the kitchen and F&B logins cannot read it (staff only)', (await call('/staff/report', { auth: KA })).s === 403 && (await call('/staff/api/report?last=7', { auth: FA })).s === 403 && (await call('/staff/api/report.csv', { auth: FA })).s === 403);
check('a TV token cannot read it', (await call('/staff/api/report', { token: TOK })).s === 401);
let x = await call('/staff/report', { auth: SA });
check('the staff login opens the page: HTML, not cached, the strict page policy of the other staff pages',
  x.s === 200 && /<title>Sales report/.test(x.t) && x.h.get('cache-control') === 'no-store' && /default-src 'none'/.test(x.h.get('content-security-policy')), x.s + ' ' + x.t.slice(0, 80));
x = await call('/staff/api/report?from=2026-12-01&to=2026-12-02', { auth: SA });
check('the figures from the server are the ones above, with the menu\'s Indonesian names', x.s === 200 && x.j.summary.total === 808550 && x.j.summary.tv.total === 775880 && x.j.dishes[0].nameId === 'Salad Tahu' && /^\d{4}-\d{2}-\d{2}$/.test(x.j.today) && x.j.tz === 420, x.j);
x = await call('/staff/api/report?from=2026-12-02&to=2026-12-01', { auth: SA });
check('a wrong period answers 400 with the sentence the page shows', x.s === 400 && x.j.error === 'The first day is after the last day.', x.t);
check('a period of more than 366 days is refused', (await call('/staff/api/report?from=2025-01-01&to=2026-12-01', { auth: SA })).s === 400);
x = await call('/staff/api/report.csv?from=2026-12-01&to=2026-12-02', { auth: SA });
check('the spreadsheet file: CSV, downloaded with the period in its name, not cached, 6 orders',
  x.s === 200 && /^text\/csv/.test(x.h.get('content-type')) && /filename="sales-2026-12-01-to-2026-12-02\.csv"/.test(x.h.get('content-disposition')) && x.h.get('cache-control') === 'no-store' && x.t.trim().split('\r\n').length === 7, x.h.get('content-disposition'));
check('one day gets a one-day file name', /filename="sales-2026-12-01\.csv"/.test((await call('/staff/api/report.csv?date=2026-12-01', { auth: SA })).h.get('content-disposition')));
x = await call('/staff/api/report?date=2026-12-01', { auth: SA });
check("?date= gives the old daily fields the staff page reads (1 Dec: 2 room-service orders, 1 transfer, Rp 583,530)", x.j.date === '2026-12-01' && x.j.orders.count === 2 && x.j.transfers.count === 1 && x.j.revenue === 583530, x.j);
const toMidnight = 864e5 - (Date.now() + 7 * 3600e3) % 864e5;          // the before/after below must be the same hotel day
if (toMidnight < 30e3) await new Promise(res => setTimeout(res, toMidnight + 1000));
const before = (await call('/staff/api/report', { auth: SA })).j;
check('no dates: today, by the server\'s hotel day', before.from === before.today && before.to === before.today && before.days === 1, before);
x = await call('/orders', { token: TOK, method: 'POST', body: { id: 'o' + crypto.randomBytes(6).toString('hex'), room: '0516', type: 'food', payment: 'cash', items: [{ name: 'Fries', qty: 2, price: 1 }] } });
const after = (await call('/staff/api/report', { auth: SA })).j;
check("a TV order placed now is in today's report at once, priced by the server: +1 order, +Rp 65,340, ordered on the TV, not delivered yet",
  x.s === 200 && after.summary.count === before.summary.count + 1 && after.summary.total === before.summary.total + 65340 && after.summary.tv.total === before.summary.tv.total + 65340
  && after.summary.open.count === before.summary.open.count + 1 && after.dishes.find(d => d.name === 'Fries').qty >= 2, [before.summary, after.summary]);
check("the staff page's header line still reads today's report", (await call('/staff', { auth: SA })).t.includes("call('/staff/api/report')") && after.orders.count === before.orders.count + 1);
check('the staff page links to the report', /href="\/staff\/report"/.test((await call('/staff', { auth: SA })).t));

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
