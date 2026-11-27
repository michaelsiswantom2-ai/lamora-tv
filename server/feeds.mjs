// Weather and flight departures for the TV's Home screen. The TVs never call these providers themselves:
// this server does, caches the answer, and hands every TV the same small JSON.
//
//   GET /weather  -> { src, updated, rows: [["Now","⛅",31], ["15:00","🌧️",29], ...] }
//   GET /flights  -> { src, updated, airport, rows: [["Garuda Indonesia","GA 207","Jakarta","15:30","On time"], ...] }
//
// Weather: MET Norway Locationforecast 2.0. Free, including commercial use, under CC BY 4.0 / NLOD: the TV shows the
//   credit. Their rules, which this file follows: a User-Agent that identifies you (MET_UA), coordinates with at most
//   4 decimals, no new request before the Expires header, If-Modified-Since on repeats.
// Flights: there is no open feed of airport departures that may be used commercially (OpenSky is research only).
//   Two providers are supported: AERODATABOX_KEY (a paid / freemium API) or a file you or your staff keep up to date.
//   The AeroDataBox call follows its public documentation and has NOT been run against the live service here.
import fs from 'node:fs';
import path from 'node:path';

const MIN = 60000, HOUR = 3600000;

export function createFeeds({ env = process.env, dataDir, fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  const TZ = env.HOTEL_TZ || 'Asia/Jakarta';
  const hhmm = ms => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TZ }).format(new Date(ms));
  const localStamp = ms => {   // YYYY-MM-DDTHH:mm in hotel time, the form AeroDataBox wants
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TZ }).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  };
  const warn = (...a) => console.warn('[feeds]', ...a);

  // ---------------- weather ----------------
  const MET_UA = env.MET_UA || '';
  const lat = Number(env.HOTEL_LAT ?? -7.7826), lon = Number(env.HOTEL_LON ?? 110.3868);   // central Yogyakarta unless you set the hotel's own
  const MET_BASE = (env.MET_BASE || 'https://api.met.no').replace(/\/$/, '');
  const wx = { raw: null, at: 0, nextAt: 0, lastModified: '', busy: null };

  // MET symbol codes look like clearsky_day, partlycloudy_night, lightrainshowers_day, heavyrainandthunder
  function emoji(code = '') {
    const night = /_night$/.test(code);
    if (/thunder/.test(code)) return '⛈️';
    if (/snow|sleet|rain|drizzle|shower/.test(code)) return '🌧️';
    if (/fog/.test(code)) return '🌫️';
    if (/^clearsky|^fair/.test(code)) return night ? '🌙' : '☀️';
    if (/^partlycloudy/.test(code)) return night ? '🌙' : '⛅';
    if (/cloudy/.test(code)) return '☁️';
    return '⛅';
  }

  function weatherRows(j, t) {
    const ts = j?.properties?.timeseries;
    if (!Array.isArray(ts) || !ts.length) throw new Error('no timeseries');
    const times = ts.map(x => Date.parse(x.time));
    let i0 = 0; for (let i = 0; i < ts.length; i++) if (times[i] <= t) i0 = i;      // the hour we are in
    const rows = [];
    for (const k of [0, 3, 6, 9]) {
      const want = times[i0] + k * HOUR;
      let best = -1, d = Infinity;
      times.forEach((x, i) => { if (Math.abs(x - want) < d) { d = Math.abs(x - want); best = i; } });
      if (best < 0 || d > 90 * MIN) continue;
      const e = ts[best], temp = e?.data?.instant?.details?.air_temperature;
      if (typeof temp !== 'number') continue;
      const code = e.data.next_1_hours?.summary?.symbol_code || e.data.next_6_hours?.summary?.symbol_code || e.data.next_12_hours?.summary?.symbol_code || '';
      rows.push([k === 0 ? 'Now' : hhmm(times[best]), emoji(code), Math.round(temp)]);
    }
    if (!rows.length) throw new Error('no usable rows');
    return rows;
  }

  async function refreshWeather() {
    const t = now();
    const headers = { 'User-Agent': MET_UA, Accept: 'application/json' };
    if (wx.lastModified) headers['If-Modified-Since'] = wx.lastModified;
    const r = await fetchImpl(`${MET_BASE}/weatherapi/locationforecast/2.0/compact?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`, { headers, signal: AbortSignal.timeout(10000) });
    const exp = Date.parse(r.headers.get('expires') || '');
    wx.nextAt = Math.max(Number.isFinite(exp) ? exp : 0, t + 10 * MIN);                    // never earlier than Expires, never more often than every 10 min
    if (r.status === 304 && wx.raw) { wx.at = t; return; }
    if (!r.ok) throw new Error('MET Norway answered ' + r.status);
    const j = await r.json();
    wx.lastModified = r.headers.get('last-modified') || '';
    wx.raw = j; wx.at = t;
  }

  async function weather() {
    if (!MET_UA || !/[@.]/.test(MET_UA)) return { error: 'weather not configured: set MET_UA to your app name and a contact address' };
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { error: 'weather not configured: HOTEL_LAT / HOTEL_LON are not numbers' };
    const t = now();
    if (!wx.raw || t >= wx.nextAt) {
      wx.busy ??= refreshWeather().catch(e => { wx.nextAt = t + 5 * MIN; warn('weather:', e.message); }).finally(() => { wx.busy = null; });
      await wx.busy;
    }
    if (!wx.raw || t - wx.at > 6 * HOUR) return { error: 'weather unavailable' };           // never show a forecast older than 6 hours
    try { return { src: 'MET Norway', updated: new Date(wx.at).toISOString(), rows: weatherRows(wx.raw, t) }; }
    catch (e) { warn('weather rows:', e.message); return { error: 'weather unavailable' }; }
  }

  // ---------------- flights ----------------
  const PROVIDER = (env.FLIGHTS_PROVIDER || (env.AERODATABOX_KEY ? 'aerodatabox' : '')).toLowerCase();
  const AIRPORT = (env.FLIGHTS_AIRPORT || 'YIA').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
  const TTL = Math.max(10, +env.FLIGHTS_TTL_MIN || 30) * MIN;
  const ADB_HOST = env.AERODATABOX_HOST || 'aerodatabox.p.rapidapi.com';
  const ADB_BASE = (env.AERODATABOX_BASE || 'https://' + ADB_HOST).replace(/\/$/, '');
  const fl = { raw: null, at: 0, nextAt: 0, busy: null };

  const clock = s => (/(\d{2}):(\d{2})/.exec(String(s || '').split(/[ T]/)[1] || '') || [])[0] || '';
  const utcMs = s => Date.parse(String(s || '').replace(' ', 'T'));
  function status(d) {
    const st = String(d.status || '');
    if (/^cancel/i.test(st)) return 'Cancelled';
    if (/^boarding/i.test(st)) return 'Boarding';
    if (/^gateclosed/i.test(st)) return 'Gate closed';
    if (/^(departed|enroute)/i.test(st)) return 'Departed';
    const sch = utcMs(d.movement?.scheduledTime?.utc), rev = utcMs(d.movement?.revisedTime?.utc);
    if (/^delayed/i.test(st) || (Number.isFinite(sch) && Number.isFinite(rev) && rev - sch >= 10 * MIN)) return 'Delayed';
    return 'On time';
  }
  function departureRows(j) {
    const list = Array.isArray(j?.departures) ? j.departures : [];
    return list.map(d => {
      const m = d.movement || {}, st = status(d);
      const sched = m.scheduledTime?.local, rev = m.revisedTime?.local;
      const where = m.airport?.municipalityName || m.airport?.name || m.airport?.iata || '';
      return { key: utcMs(m.scheduledTime?.utc) || 0, row: [String(d.airline?.name || '').slice(0, 24), String(d.number || '').slice(0, 10), String(where).slice(0, 24), clock(st === 'Delayed' && rev ? rev : sched), st] };
    }).filter(x => x.row[1] && x.row[3]).sort((a, b) => a.key - b.key).slice(0, 6).map(x => x.row);
  }

  async function refreshFlights() {
    const t = now();
    const url = `${ADB_BASE}/flights/airports/iata/${AIRPORT}/${localStamp(t)}/${localStamp(t + 11 * HOUR)}?direction=Departure&withLeg=false&withCancelled=true&withCodeshared=false&withCargo=false&withPrivate=false&withLocation=false`;
    const r = await fetchImpl(url, { headers: { 'X-RapidAPI-Key': env.AERODATABOX_KEY, 'X-RapidAPI-Host': ADB_HOST, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    fl.nextAt = t + TTL;
    if (!r.ok) throw new Error('flight provider answered ' + r.status);
    fl.raw = await r.json(); fl.at = t;
  }

  function fileFlights() {
    const f = path.join(dataDir, 'flights.json');
    let j, mtime;
    try { j = JSON.parse(fs.readFileSync(f, 'utf8')); mtime = fs.statSync(f).mtimeMs; } catch { return { error: 'flights unavailable' }; }
    const at = Date.parse(j.updated || '') || mtime;
    if (now() - at > 6 * HOUR) return { error: 'flights file is older than 6 hours' };  // stale departures are worse than none
    const rows = (Array.isArray(j.rows) ? j.rows : []).filter(r => Array.isArray(r) && r.length >= 5).slice(0, 6).map(r => r.slice(0, 5).map(x => String(x).slice(0, 24)));
    return { src: 'hotel', updated: new Date(at).toISOString(), airport: String(j.airport || AIRPORT), rows };
  }

  async function flights() {
    if (PROVIDER === 'file') return fileFlights();
    if (PROVIDER !== 'aerodatabox' || !env.AERODATABOX_KEY) return { error: 'flights not configured: set AERODATABOX_KEY, or FLIGHTS_PROVIDER=file and data/flights.json' };
    const t = now();
    if (!fl.raw || t >= fl.nextAt) {
      fl.busy ??= refreshFlights().catch(e => { fl.nextAt = t + 5 * MIN; warn('flights:', e.message); }).finally(() => { fl.busy = null; });
      await fl.busy;
    }
    if (!fl.raw || t - fl.at > 3 * HOUR) return { error: 'flights unavailable' };
    try { return { src: 'AeroDataBox', updated: new Date(fl.at).toISOString(), airport: AIRPORT, rows: departureRows(fl.raw) }; }
    catch (e) { warn('flight rows:', e.message); return { error: 'flights unavailable' }; }
  }

  // ---------------- trains: a timetable the hotel keeps, shown as the next departures and arrivals ----------------
  // data/trains.json: {"updated":"2026-11-25","stations":{"Tugu":{"dep":[["05:05","KRL Commuter Line","Palur"],["06:30","Taksaka","Gambir","1234567"]],"arr":[["06:12","KRL Commuter Line","Palur"]]},"Lempuyangan":{…}}}
  // Rows are [HH:MM, train, destination (dep) or origin (arr), optional ISO weekdays it runs: 1 = Monday … 7 = Sunday, default every day].
  // The answer gives [HH:MM, train, place] for what is left today, then the same with a 4th item 1 for tomorrow's first trains.
  // KAI publishes no open feed, so this is the published timetable (Gapeka), not live running. No fares are carried or shown.
  const TRAIN_MAX_AGE_DAYS = +env.TRAINS_MAX_AGE_DAYS || 120;
  const wdayOf = ms => ({ Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 })[new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: TZ }).format(new Date(ms))];
  function trains() {
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(dataDir, 'trains.json'), 'utf8')); } catch { return { error: 'trains unavailable' }; }
    const upd = Date.parse(j.updated || '');
    if (!Number.isFinite(upd)) return { error: 'trains.json needs an "updated" date' };
    if (now() - upd > TRAIN_MAX_AGE_DAYS * 24 * HOUR) return { error: `trains.json is older than ${TRAIN_MAX_AGE_DAYS} days: check the new timetable and update it` };
    const nowMin = (h => +h.slice(0, 2) * 60 + +h.slice(3, 5))(hhmm(now()));
    const today = wdayOf(now()), tomorrow = wdayOf(now() + 24 * HOUR);
    const pick = list => {
      const rows = (Array.isArray(list) ? list : []).filter(r => Array.isArray(r) && /^([01]\d|2[0-3]):[0-5]\d$/.test(r[0]) && r[1] && r[2]);
      const on = (r, d) => !r[3] || String(r[3]).includes(String(d));
      const mins = r => +r[0].slice(0, 2) * 60 + +r[0].slice(3, 5);
      const a = rows.filter(r => on(r, today) && mins(r) >= nowMin).sort((x, y) => mins(x) - mins(y));
      const b = rows.filter(r => on(r, tomorrow)).sort((x, y) => mins(x) - mins(y));
      const row = (r, next) => [r[0], String(r[1]).slice(0, 28), String(r[2]).slice(0, 24), ...(next ? [1] : [])];   // a 4th item of 1 = tomorrow
      return a.map(r => row(r, 0)).concat(b.map(r => row(r, 1))).slice(0, 6);
    };
    const out = {};
    for (const [name, st] of Object.entries(j.stations || {}).slice(0, 4)) {
      const dep = pick(st && st.dep), arr = pick(st && st.arr);
      if (dep.length || arr.length) out[String(name).slice(0, 30)] = { dep, arr };
    }
    return Object.keys(out).length ? { src: 'hotel', updated: j.updated, stations: out } : { error: 'trains unavailable' };
  }

  const summary = () => [
    MET_UA ? `weather: MET Norway at ${lat.toFixed(4)},${lon.toFixed(4)}` : 'weather: off (set MET_UA to enable)',
    fs.existsSync(path.join(dataDir, 'trains.json')) ? 'trains: from data/trains.json' : 'trains: off (put the timetable in data/trains.json)',
    PROVIDER === 'file' ? 'flights: from data/flights.json' : (PROVIDER === 'aerodatabox' && env.AERODATABOX_KEY ? `flights: AeroDataBox, ${AIRPORT}, every ${TTL / MIN} min` : 'flights: off (set AERODATABOX_KEY or FLIGHTS_PROVIDER=file)'),
  ];
  return { weather, flights, trains, summary, _weatherRows: weatherRows, _departureRows: departureRows, _emoji: emoji };
}
