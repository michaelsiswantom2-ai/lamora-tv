// Unit tests for server/feeds.mjs with a fake clock and a fake fetch (no network).
// The AeroDataBox answer below follows that API's public documentation; it is a fixture, not a recording.
//   node tools/verify/feeds-test.mjs <project dir>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const proj = path.resolve(process.argv[2] || '.');
const { createFeeds } = await import(pathToFileURL(path.join(proj, 'server', 'feeds.mjs')).href);
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  — ' + String(extra).slice(0, 200))); };

// 2026-11-25 07:05 UTC = 14:05 in Yogyakarta
const T0 = Date.UTC(2026, 10, 25, 7, 5, 0);
let clock = T0;
const now = () => clock;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feeds-'));

// ---- MET Norway fixture: hourly from 14:00 local (07:00Z) for 24 h
const sym = { 0: 'partlycloudy_day', 1: 'cloudy', 3: 'lightrainshowers_day', 6: 'clearsky_night', 9: 'heavyrainandthunder' };
const metBody = () => JSON.stringify({ properties: { timeseries: Array.from({ length: 24 }, (_, i) => ({
  time: new Date(Date.UTC(2026, 10, 25, 7, 0, 0) + i * 3600e3).toISOString().replace('.000', ''),
  data: { instant: { details: { air_temperature: 30.4 - i * 0.5 } }, next_1_hours: { summary: { symbol_code: sym[i] || 'cloudy' } } } })) } });

let metCalls = [], metMode = 'ok';
const metFetch = async (url, opts) => {
  metCalls.push({ url, h: opts.headers });
  if (metMode === 'down') throw new Error('network down');
  if (metMode === 'ban') return new Response('forbidden', { status: 403 });
  if (opts.headers['If-Modified-Since'] === 'Tue, 25 Nov 2026 07:00:00 GMT') return new Response(null, { status: 304, headers: { Expires: new Date(clock + 30 * 60e3).toUTCString() } });
  return new Response(metBody(), { status: 200, headers: { 'Content-Type': 'application/json', Expires: new Date(clock + 30 * 60e3).toUTCString(), 'Last-Modified': 'Tue, 25 Nov 2026 07:00:00 GMT' } });
};

console.log('--- weather');
let f = createFeeds({ env: {}, dataDir, fetchImpl: metFetch, now });
check('weather refuses to run without an identifying User-Agent', (await f.weather()).error?.includes('MET_UA') && metCalls.length === 0);
f = createFeeds({ env: { MET_UA: 'nonsense' }, dataDir, fetchImpl: metFetch, now });
check('a User-Agent without a contact address is refused', !!(await f.weather()).error && metCalls.length === 0);

f = createFeeds({ env: { MET_UA: 'LamoraSaganTV/1.2 ops@lamorasagan.com', HOTEL_LAT: '-7.78263333', HOTEL_LON: '110.38686' }, dataDir, fetchImpl: metFetch, now });
let w = await f.weather();
check('weather answers with rows and the credit', w.src === 'MET Norway' && Array.isArray(w.rows) && w.rows.length === 4, JSON.stringify(w));
check('rows start with Now, then 3-hour steps in hotel time', w.rows.map(r => r[0]).join() === 'Now,17:00,20:00,23:00', w.rows.map(r => r[0]).join());
check('temperatures are whole degrees and match the forecast', w.rows.map(r => r[2]).join() === '30,29,27,26', JSON.stringify(w.rows));
check('symbols map to emoji (day cloud, rain, clear night, thunder)', w.rows.map(r => r[1]).join(' ') === '⛅ 🌧️ 🌙 ⛈️', w.rows.map(r => r[1]).join(' '));
check('request carries the identifying User-Agent', metCalls[0].h['User-Agent'] === 'LamoraSaganTV/1.2 ops@lamorasagan.com');
check('coordinates are limited to 4 decimals (MET rule)', /lat=-7\.7826&lon=110\.3869$/.test(metCalls[0].url), metCalls[0].url);

await f.weather(); clock += 5 * 60e3; await f.weather();
check('no new request before Expires (3 calls inside 5 minutes -> 1 request)', metCalls.length === 1, metCalls.length);
clock = T0 + 31 * 60e3; w = await f.weather();
check('after Expires it asks again, with If-Modified-Since', metCalls.length === 2 && metCalls[1].h['If-Modified-Since'] === 'Tue, 25 Nov 2026 07:00:00 GMT');
check('a 304 keeps the forecast and moves the clock rows on', w.rows?.[0]?.[0] === 'Now' && w.rows.length >= 3, JSON.stringify(w));

// concurrent TVs share one request
metCalls = []; clock = T0 + 90 * 60e3;
await Promise.all(Array.from({ length: 20 }, () => f.weather()));
check('20 TVs asking at once cause 1 provider request', metCalls.length === 1, metCalls.length);

// provider failure: stale data is served for a while, then dropped
metCalls = []; metMode = 'down'; clock += 40 * 60e3;
w = await f.weather();
check('provider down: the last forecast is still served (under 6 h old)', !w.error && w.rows.length > 0, JSON.stringify(w));
const n1 = metCalls.length; await f.weather(); await f.weather();
check('provider down: it retries at most every 5 minutes', metCalls.length === n1, `${n1} -> ${metCalls.length}`);
clock += 7 * 3600e3; w = await f.weather();
check('forecast older than 6 hours is never shown', !!w.error, JSON.stringify(w));
metMode = 'ban'; clock += 10 * 60e3; w = await f.weather();
check('a 403 from MET gives an error, not a crash', !!w.error);

console.log('--- symbols');
const e = f._emoji;
check('symbol mapping', e('clearsky_day') === '☀️' && e('fair_night') === '🌙' && e('fog') === '🌫️' && e('rain') === '🌧️' && e('lightsleet') === '🌧️' && e('cloudy') === '☁️' && e('') === '⛅');

console.log('--- flights (AeroDataBox fixture)');
const dep = (num, airline, city, schedUtc, schedLocal, revUtc, revLocal, status) => ({ number: num, status, airline: { name: airline }, movement: { airport: { iata: 'XXX', name: city + ' Airport', municipalityName: city }, scheduledTime: { utc: schedUtc, local: schedLocal }, revisedTime: { utc: revUtc || schedUtc, local: revLocal || schedLocal } } });
const adb = { departures: [
  dep('GA 207', 'Garuda Indonesia', 'Jakarta', '2026-11-25 09:30Z', '2026-11-25 16:30+07:00', null, null, 'Expected'),
  dep('ID 6369', 'Batik Air', 'Jakarta', '2026-11-25 08:00Z', '2026-11-25 15:00+07:00', '2026-11-25 08:35Z', '2026-11-25 15:35+07:00', 'Expected'),
  dep('IU 123', 'Super Air Jet', 'Denpasar', '2026-11-25 08:20Z', '2026-11-25 15:20+07:00', null, null, 'Boarding'),
  dep('QG 786', 'Citilink', 'Batam', '2026-11-25 07:40Z', '2026-11-25 14:40+07:00', null, null, 'Canceled'),
  dep('JT 669', 'Lion Air', 'Balikpapan', '2026-11-25 07:30Z', '2026-11-25 14:30+07:00', null, null, 'Departed'),
  dep('AK 347', 'AirAsia', 'Kuala Lumpur', '2026-11-25 10:00Z', '2026-11-25 17:00+07:00', null, null, 'Expected'),
  dep('8B 5533', 'TransNusa', 'Jakarta', '2026-11-25 11:00Z', '2026-11-25 18:00+07:00', null, null, 'Expected'),
  { status: 'Expected', airline: { name: 'No number' }, movement: { scheduledTime: {} } },
] };
let adbCalls = [], adbMode = 'ok';
const adbFetch = async (url, opts) => { adbCalls.push({ url, h: opts.headers }); if (adbMode === 'quota') return new Response('{}', { status: 429 }); return new Response(JSON.stringify(adb), { status: 200 }); };
clock = T0;
f = createFeeds({ env: {}, dataDir, fetchImpl: adbFetch, now });
check('flights not configured -> clear error, no request', (await f.flights()).error?.includes('AERODATABOX_KEY') && adbCalls.length === 0);

f = createFeeds({ env: { AERODATABOX_KEY: 'k123', FLIGHTS_AIRPORT: 'yia' }, dataDir, fetchImpl: adbFetch, now });
let fl = await f.flights();
check('flights answer: airport, source and at most 6 rows of 5 cells', fl.airport === 'YIA' && fl.src === 'AeroDataBox' && fl.rows.length === 6 && fl.rows.every(r => r.length === 5), JSON.stringify(fl.rows));
check('rows are sorted by scheduled time and incomplete entries dropped', fl.rows.map(r => r[1]).join() === 'JT 669,QG 786,ID 6369,IU 123,GA 207,AK 347', fl.rows.map(r => r[1]).join());
const by = Object.fromEntries(fl.rows.map(r => [r[1], r]));
check('status words: Departed, Cancelled, Delayed (+35 min, shows the new time), Boarding, On time',
  by['JT 669'][4] === 'Departed' && by['QG 786'][4] === 'Cancelled' && by['ID 6369'][4] === 'Delayed' && by['ID 6369'][3] === '15:35' && by['IU 123'][4] === 'Boarding' && by['GA 207'][4] === 'On time', JSON.stringify(fl.rows));
check('city comes from the municipality, time is hotel local time', by['GA 207'][2] === 'Jakarta' && by['GA 207'][3] === '16:30' && by['GA 207'][0] === 'Garuda Indonesia');
check('request: IATA path, local 11-hour window, key headers', /\/flights\/airports\/iata\/YIA\/2026-11-25T14:05\/2026-11-26T01:05\?direction=Departure/.test(adbCalls[0].url) && adbCalls[0].h['X-RapidAPI-Key'] === 'k123' && adbCalls[0].h['X-RapidAPI-Host'] === 'aerodatabox.p.rapidapi.com', adbCalls[0].url);
await f.flights(); clock += 20 * 60e3; await f.flights();
check('30-minute cache: repeated asks inside it make no new request', adbCalls.length === 1, adbCalls.length);
clock += 15 * 60e3; adbMode = 'quota'; await f.flights();
check('provider quota error: previous rows still served (under 3 h old)', !(await f.flights()).error);
clock += 4 * 3600e3; check('departures older than 3 hours are dropped', !!(await f.flights()).error);

console.log('--- flights from a file');
const ff = path.join(dataDir, 'flights.json');
fs.writeFileSync(ff, JSON.stringify({ airport: 'YIA', updated: new Date(T0 - 60e3).toISOString(), rows: [['Garuda Indonesia', 'GA 207', 'Jakarta', '16:30', 'On time'], ['bad row']] }));
clock = T0;
f = createFeeds({ env: { FLIGHTS_PROVIDER: 'file' }, dataDir, fetchImpl: adbFetch, now });
fl = await f.flights();
check('file provider serves valid rows and skips malformed ones', fl.src === 'hotel' && fl.rows.length === 1 && fl.rows[0][1] === 'GA 207', JSON.stringify(fl));
clock = T0 + 7 * 3600e3;
check('a flights file older than 6 hours is refused', !!(await f.flights()).error);
fs.unlinkSync(ff); clock = T0;
check('missing flights file -> error', !!(await f.flights()).error);

console.log('--- trains (timetable the hotel keeps)');
const tf = path.join(dataDir, 'trains.json');   // clock is Wed 2026-11-25 14:05 in Yogyakarta
const writeTrains = (o) => fs.writeFileSync(tf, JSON.stringify(o));
const TRAINS = { updated: '2026-11-20', stations: {
  Tugu: {
    dep: [['13:00', 'Morning train', 'Gone'], ['14:10', 'Taksaka', 'Gambir'], ['15:00', 'Argo Lawu', 'Solo Balapan'], ['15:30', 'Weekend only', 'Beach', '67'], ['16:00', 'Thursday only', 'Somewhere', '4'], ['25:99', 'Bad time', 'X'], ['17:00', '', 'No name']],
    arr: [['14:05', 'Right now', 'Palur'], ['18:20', 'Bima', 'Surabaya', '1234567']] },
  Lempuyangan: { dep: [], arr: [] } } };
writeTrains(TRAINS);
f = createFeeds({ env: {}, dataDir, now });
let tr = await f.trains();
const tdep = tr.stations?.Tugu?.dep || [];
check('trains: later departures today in time order, then tomorrow\'s first trains marked with a 4th item 1', JSON.stringify(tdep.map(r => r[0] + (r[3] ? '+1' : ''))) === JSON.stringify(['14:10', '15:00', '13:00+1', '14:10+1', '15:00+1', '16:00+1']), JSON.stringify(tdep));
check('trains: a weekend-only train is left out on a Wednesday and Thursday', !tdep.some(r => r[1] === 'Weekend only'));
check('trains: bad times and rows without a train name are dropped', !tdep.some(r => r[1] === 'Bad time' || r[2] === 'No name'));
check('trains: a train due right now still shows (time equal to now)', (tr.stations.Tugu.arr[0] || [])[0] === '14:05');
check('trains: a station with nothing in it is left out', !('Lempuyangan' in tr.stations));
check('trains: rows are [time, train, place] (+ 1 for tomorrow), never fares', tdep.every(r => r.length === 3 || (r.length === 4 && r[3] === 1)) && !JSON.stringify(tr).match(/fare|price|Rp/i));
clock = T0 + 10 * 3600e3;   // 00:05 the next day, Thursday
tr = await f.trains();
check('trains: after midnight the new day\'s list starts from the first train', (tr.stations.Tugu.dep[0] || [])[0] === '13:00', JSON.stringify(tr.stations.Tugu.dep));
clock = T0 + 130 * 24 * 3600e3;
check('trains: a timetable not updated for 120+ days is refused (it names the rule)', /older than 120 days/.test((await f.trains()).error || ''));
clock = T0;
writeTrains({ stations: TRAINS.stations });
check('trains: a file without an "updated" date is refused', /updated/.test((await f.trains()).error || ''));
fs.writeFileSync(tf, '{ nope');
check('trains: a broken file gives an error, not a crash', !!(await f.trains()).error);
fs.unlinkSync(tf);
check('trains: no file -> error (the TV then hides the entries)', !!(await f.trains()).error);
check('trains: the startup summary mentions the trains source', f.summary().some(l => l.startsWith('trains:')));

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
