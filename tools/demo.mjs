// Laptop demo: the whole system on one computer, for testing without a TV.
//   npm run demo                 start (keeps the demo data from last time)
//   npm run demo -- --reset      start from scratch (new menu, new room tokens, no orders)
//   npm run demo -- --lan        also reachable from phones and tablets on the same Wi-Fi (random passwords)
//   npm run demo -- --printer 192.168.1.50   also print each new food order on a real kitchen printer (KITCHEN-PRINTER.md);
//                                            add --printer-cols 32 for 58 mm paper
//   other options: --port 8787 (TV page on port+1), --data <folder> (default .demo-data in the project folder)
// It starts the reference server (server/server.mjs) with demo logins, a sample menu, a sample train timetable and
// sample departures, makes TV tokens for rooms 0516-0518, serves the TV page, and prints every address.
// Nothing here is used on the real TVs or the real server. Stop it with Ctrl+C.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt; };
const RESET = argv.includes('--reset'), LAN = argv.includes('--lan');
if (argv.includes('--help') || argv.includes('-h')) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport')[0].replace(/^\/\/ ?/gm, '')); process.exit(0); }
const PORT = +opt('--port', 8787), PAGE_PORT = PORT + 1;
const DATA = path.resolve(opt('--data', path.join(ROOT, '.demo-data')));
const HOST = LAN ? '0.0.0.0' : '127.0.0.1';
const ROOMS = ['0516', '0517', '0518'];
const PRINTER = opt('--printer', ''), PRINTER_COLS = opt('--printer-cols', '');   // a real kitchen printer (server/printer.mjs)
const TZ_OFFSET_MIN = 420;                                    // Yogyakarta, UTC+7

// ---- logins: easy to type on a laptop that nobody else can reach; random when the demo is open to the network ----
const pw = fixed => (LAN ? crypto.randomBytes(6).toString('base64url') + '-' + fixed.split('-')[1] : fixed);
const LOGINS = { staff: pw('demo-staff-2026'), kitchen: pw('demo-kitchen-2026'), fnb: pw('demo-fnb-2026') };

// ---- data folder ----
if (RESET) fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(DATA, { recursive: true });
const hotelNow = () => new Date(Date.now() + TZ_OFFSET_MIN * 60000);          // read with getUTC* = hotel clock
const hhmm = d => d.toISOString().slice(11, 16);
const isoHotel = d => d.toISOString().slice(0, 19) + '+07:00';

// room tokens: the server keeps only their hashes; the demo keeps the tokens themselves in demo-rooms.csv so it can print the TV links again
const csvFile = path.join(DATA, 'demo-rooms.csv');
let tokens = {};
try { for (const l of fs.readFileSync(csvFile, 'utf8').split(/\r?\n/)) { const [r, t] = l.split(','); if (ROOMS.includes(r) && t) tokens[r] = t; } } catch { /* first run */ }
if (ROOMS.some(r => !tokens[r]) || !fs.existsSync(path.join(DATA, 'tokens.json'))) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'server/make-tokens.mjs'), ...ROOMS], { env: { ...process.env, DATA_DIR: DATA }, encoding: 'utf8' });
  if (r.status !== 0) { console.error(r.stderr || 'could not make the room tokens'); process.exit(1); }
  tokens = Object.fromEntries(r.stdout.trim().split(/\r?\n/).map(l => l.split(',')));
  fs.writeFileSync(csvFile, Object.entries(tokens).map(([k, v]) => `${k},${v}`).join('\n') + '\n', { mode: 0o600 });
}

// sample train timetable: the server refuses a timetable whose "updated" date is old, so the demo copy is dated today
const trains = JSON.parse(fs.readFileSync(path.join(ROOT, 'server/trains.example.json'), 'utf8'));
trains._note = 'DEMO COPY of server/trains.example.json, dated today by tools/demo.mjs. Not checked against KAI.';
trains.updated = hotelNow().toISOString().slice(0, 10);
fs.writeFileSync(path.join(DATA, 'trains.json'), JSON.stringify(trains, null, 1));

// sample departures from YIA, a few hours ahead of now (the server ignores a departures file older than 6 hours, so it is rewritten every hour)
function writeFlights() {
  const base = hotelNow(); base.setUTCMinutes(Math.ceil(base.getUTCMinutes() / 5) * 5, 0, 0);
  const rows = [['Garuda Indonesia', 'GA 205', 'Jakarta', 35, 'On time'], ['Citilink', 'QG 141', 'Jakarta', 70, 'On time'],
    ['Lion Air', 'JT 557', 'Jakarta', 110, 'Delayed'], ['Batik Air', 'ID 6371', 'Jakarta', 150, 'On time'],
    ['AirAsia', 'QZ 7559', 'Denpasar', 195, 'On time'], ['Super Air Jet', 'IU 761', 'Balikpapan', 240, 'Scheduled']]
    .map(([a, f, to, m, st]) => [a, f, to, hhmm(new Date(base.getTime() + m * 60000)), st]);
  fs.writeFileSync(path.join(DATA, 'flights.json'), JSON.stringify({ _note: 'DEMO departures made up by tools/demo.mjs', updated: isoHotel(hotelNow()), airport: 'YIA', rows }, null, 1));
}
writeFlights();

// ---- the TV page: the built copy the APK carries (rebuilt first when the source is newer and esbuild is installed) ----
const PAGE = path.join(ROOT, 'app/src/main/assets/index.html'), SRC = path.join(ROOT, 'web/index.html');
if (!fs.existsSync(PAGE) || fs.statSync(SRC).mtimeMs > fs.statSync(PAGE).mtimeMs) {
  const b = spawnSync(process.execPath, [path.join(ROOT, 'tools/build.mjs'), '--dev'], { cwd: ROOT, encoding: 'utf8' });
  if (b.status === 0) console.log('Rebuilt the TV page from web/index.html (test build).');
  else if (!fs.existsSync(PAGE)) { console.error('The TV page is not built and could not be built. Run "npm install" first.\n' + (b.stderr || '')); process.exit(1); }
  else console.log('Note: web/index.html is newer than the built page, and the rebuild failed (run "npm install"). Showing the older build.');
}

// ---- start the server ----
const env = { ...process.env, DATA_DIR: DATA, PORT: String(PORT), HOST, STAFF_PASSWORD: LOGINS.staff, KITCHEN_PASSWORD: LOGINS.kitchen,
  FNB_PASSWORD: LOGINS.fnb, TZ_OFFSET_MIN: String(TZ_OFFSET_MIN), FLIGHTS_PROVIDER: 'file',
  ...(PRINTER ? { KITCHEN_PRINTER: PRINTER } : {}), ...(PRINTER_COLS ? { KITCHEN_PRINTER_COLS: PRINTER_COLS } : {}) };
const server = spawn(process.execPath, [path.join(ROOT, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', d => { serverLog += d; });
server.stderr.on('data', d => { serverLog += d; if (ready) process.stderr.write(d); });
server.on('exit', code => { if (!stopping) { console.error(`\nThe server stopped (exit ${code}).\n` + serverLog.slice(-1500)); process.exit(1); } });

const api = (method, p, body, user = 'staff') => new Promise((resolve, reject) => {
  const data = body ? JSON.stringify(body) : null;
  const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: {
    Authorization: 'Basic ' + Buffer.from(`${user}:${LOGINS[user]}`).toString('base64'), 'X-Staff': '1',
    ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, res => {
    let s = ''; res.on('data', c => s += c); res.on('end', () => resolve({ status: res.statusCode, body: s }));
  });
  req.on('error', reject); if (data) req.write(data); req.end();
});
async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    try { const r = await new Promise((ok, no) => http.get({ host: '127.0.0.1', port: PORT, path: '/health' }, res => { res.resume(); ok(res.statusCode); }).on('error', no)); if (r === 200) return; } catch { /* not yet */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('the server did not start:\n' + serverLog.slice(-1500));
}

// ---- serve the TV page (same file the APK shows) ----
const pageServer = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname !== '/' && u.pathname !== '/index.html') { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(fs.readFileSync(PAGE));
});

let ready = false, stopping = false;
const stop = () => { if (stopping) return; stopping = true; server.kill(); pageServer.close(); console.log('\nDemo stopped. Its data stays in ' + DATA + ' (start again with "npm run demo", or "npm run demo -- --reset" for a clean start).'); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);

try {
  await waitForServer();
  const st = await api('GET', '/staff/api/menu');
  if (st.status === 200 && !JSON.parse(st.body).hasMenu) {
    const m = await api('POST', '/staff/api/menu', { op: 'start', from: 'sample' });
    if (m.status !== 200) throw new Error('could not load the sample menu: ' + m.body);
  }
  await new Promise((ok, no) => pageServer.once('error', no).listen(PAGE_PORT, HOST, ok));
} catch (e) { console.error('Demo could not start: ' + e.message); server.kill(); process.exit(1); }
setInterval(writeFlights, 60 * 60000).unref();

const lanIp = Object.values(os.networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal)?.address;
const shown = LAN && lanIp ? lanIp : 'localhost';
const srv = `http://${shown}:${PORT}`, apiForTv = `http://localhost:${PORT}`;
// the TV page only talks to https or localhost, so it is opened on this computer even when the staff pages are open to the network
const tvUrl = (room, guest) => `http://localhost:${PAGE_PORT}/?api=${encodeURIComponent(apiForTv)}&token=${tokens[room]}&room=${room}${guest ? '&guest=' + encodeURIComponent(guest) + '&sal=Mr.' : ''}`;
const line = '-'.repeat(78);
console.log(`
${line}
 LAMORA TV DEMO is running. Sample menu, sample trains, made-up departures. Not for guests.
${line}
 TV screen (open in Chrome; set the window to 1366 x 768, or use the device toolbar, F12):
   Room 0516   ${tvUrl('0516', 'Demo Guest')}
   Room 0517   ${tvUrl('0517')}
 Remote control = keyboard: arrow keys move, Enter = OK, Backspace or Esc = Back.
   Diagnostics (IT service code): on Home press Up Up Down Down Left Right.

 Staff pages                                   user       password
   Orders, requests, messages  ${srv}/staff          staff      ${LOGINS.staff}
   Front desk: Rooms           ${srv}/staff/rooms    staff      (same)
   Kitchen board               ${srv}/staff/kitchen  kitchen    ${LOGINS.kitchen}
   Menu editor (F&B)           ${srv}/staff/menu     fnb        ${LOGINS.fnb}
   Room service orders         ${srv}/staff/orders   fnb        (same)    phone and WhatsApp orders, confirming, delivery
     ...for runners            ${srv}/staff/orders   kitchen    (as the kitchen board: the delivery list only)
   Hotel content (admin)       ${srv}/staff/content  staff      (same as staff)

${PRINTER ? ` Kitchen printer: ${PRINTER}${PRINTER_COLS ? ` (${PRINTER_COLS} characters per line)` : ''}. New food orders print there.
` : ''} Data folder: ${DATA}
 Room tokens: ${csvFile}${LAN ? `
 Open to the network: phones and tablets on this Wi-Fi can use the staff addresses above.
 A real TV only accepts https or localhost: connect it with  adb reverse tcp:${PORT} tcp:${PORT}  and use api=${apiForTv}` : ''}
 Weather stays hidden unless MET_UA is set (see server/README.md). Stop with Ctrl+C.
${line}
DEMO READY`);
ready = true;
