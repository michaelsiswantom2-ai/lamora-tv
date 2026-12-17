// The kitchen's promised time and the kitchen ticket printer, end to end against the real server with a stand-in printer
// (a TCP server on a free port that records what it receives, as a network receipt printer on port 9100 would).
//   node tools/verify/printer-test.mjs <project dir>
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const proj = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  — ' + String(extra).slice(0, 220))); };
const { ticketBytes, parseAddr } = await import(pathToFileURL(path.join(proj, 'server/printer.mjs')).href);

console.log('--- the ticket itself');
const sample = { id: 'abcdef123456', room: '0516', at: '2026-11-26T12:05:00Z', payment: 'cash', total: 200860,
  items: [{ name: 'Tofu Salad', qty: 2 }, { name: 'Nasi Goreng Kampung Spesial dengan Telur Mata Sapi dan Kerupuk Udang', qty: 1 }, { name: 'Crème brûlée', qty: 1 }], notes: ['No nuts', 'Allergy: call me'] };
const when = iso => '26/11 19:05';
const tk = ticketBytes(sample, { when });
const txt = tk.toString('latin1');
const lines = txt.split('\n').map(l => l.replace(/[\x00-\x1f]./g, '').replace(/[\x00-\x1f]/g, ''));
check('starts with the printer reset and ends with feed and cut', tk[0] === 0x1b && tk[1] === 0x40 && tk.subarray(-4).equals(Buffer.from([0x1d, 0x56, 66, 0])), [...tk.subarray(-4)]);
check('room number in large print, then the time in hotel time and the short reference', /\x1d!\x11ROOM 0516\n/.test(txt) && txt.includes('26/11 19:05   #3456'), JSON.stringify(txt.slice(0, 80)));
check('each item on its own line with the quantity', txt.includes('2 x Tofu Salad\n'));
check('a long dish name wraps inside 42 columns, continuation indented', lines.every(l => l.length <= 42) && lines.some(l => l.startsWith('1 x Nasi Goreng')) && lines.some(l => /^ {4}\S/.test(l)), lines.join('|'));
check('accents are printed without them (the printer has no such letters)', txt.includes('1 x Creme brulee') && !/[^\x00-\x7f]/.test(txt));
check('kitchen notes stand out (bold, white on black) with !!', /\x1dB\x01!! No nuts, Allergy: call me\n\x1dB\x00/.test(txt), JSON.stringify(txt.slice(-120)));
check('cash: the runner sees the amount to collect', txt.includes('COLLECT Rp200.860 - Cash'));
check('charge to room: no "collect"', ticketBytes({ ...sample, payment: 'bill' }, { when }).toString('latin1').includes('Charge to room - Rp200.860') && !ticketBytes({ ...sample, payment: 'bill' }, { when }).toString('latin1').includes('COLLECT'));
check('a reprint says so', ticketBytes(sample, { when, reprint: true }).toString('latin1').includes('ROOM SERVICE (REPRINT)'));
const via = src => ticketBytes({ ...sample, source: src }, { when }).toString('latin1');
check('an order typed in by staff says how the guest ordered (phone, WhatsApp, desk); a TV order says nothing', via('phone').includes('ROOM SERVICE\nORDER BY PHONE\n') && via('whatsapp').includes('ORDER BY WHATSAPP')
  && via('desk').includes('ORDERED AT THE DESK') && !/ORDER(ED)? (BY|AT)/.test(via('tv') + txt), via('phone').slice(0, 80));
check('58 mm paper: 32 columns when asked', ticketBytes(sample, { when, cols: 32 }).toString('latin1').split('\n').map(l => l.replace(/[\x00-\x1f]./g, '')).every(l => l.length <= 32));
check('printer address: host, host:port, port 9100 by default; junk refused', parseAddr('192.168.1.50')?.port === 9100 && parseAddr('printer.local:9101')?.port === 9101 && parseAddr('a b') === null && parseAddr('1.2.3.4:99999') === null && parseAddr('') === null);

// ---------- stand-in printer ----------
let printed = [];
const fake = net.createServer(s => { const parts = []; s.on('data', d => parts.push(d)); s.on('end', () => { printed.push(Buffer.concat(parts)); s.end(); }); });
await new Promise(r => fake.listen(0, '127.0.0.1', r));
const PPORT = fake.address().port;

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'printer-'));
const PORT = 8960 + Math.floor(Math.random() * 30);
const STAFF = 'staffpass-123', KIT = 'kitchenpass-456';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const TOK = 'tv-token-0516-aaaaaaaa';
fs.writeFileSync(path.join(DATA, 'tokens.json'), JSON.stringify({ '0516': sha(TOK) }));
fs.writeFileSync(path.join(DATA, 'menu.json'), JSON.stringify({ items: [{ name: 'Tofu Salad', price: 35000 }, { name: 'Fries', price: 27000 }], charges: [['Service charge', 0.1, 0], ['Tax', 0.1, 1]] }));
const env = { ...process.env, DATA_DIR: DATA, PORT: String(PORT), STAFF_PASSWORD: STAFF, KITCHEN_PASSWORD: KIT, RATE_PER_MIN: '600', KITCHEN_PRINTER: '127.0.0.1:' + PPORT };

console.log('--- server set-up');
const bad = spawnSync('node', [path.join(proj, 'server/server.mjs')], { env: { ...env, KITCHEN_PRINTER: 'not a printer' }, encoding: 'utf8', timeout: 5000 });
check('a printer address that makes no sense stops the server with a plain message', bad.status === 1 && /KITCHEN_PRINTER/.test(bad.stderr), bad.stderr);

const srv = spawn('node', [path.join(proj, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; srv.stdout.on('data', d => out += d); srv.stderr.on('data', d => out += d);
process.on('exit', () => srv.kill());
const BASE = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 60; i++) { try { await fetch(BASE + '/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
check('the start-up log names the printer', out.includes('kitchen printer: 127.0.0.1:' + PPORT), out);

const KA = 'Basic ' + Buffer.from(`kitchen:${KIT}`).toString('base64');
async function call(method, p, { auth, token, body } = {}) {
  const h = {};
  if (auth) h.Authorization = auth; if (token) h.Authorization = 'Bearer ' + token;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (auth && method === 'POST') h['X-Staff'] = '1';
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* not json */ }
  return { s: r.status, j, t };
}
const id = () => crypto.randomBytes(8).toString('hex');
const order = (items, extra = {}) => ({ id: id(), room: '0516', type: 'food', payment: 'cash', items, notes: [], ...extra });
const wait = async (f, ms = 3000) => { for (let i = 0; i < ms / 50; i++) { if (f()) return true; await new Promise(r => setTimeout(r, 50)); } return false; };
const board = async () => (await call('GET', '/staff/api/kitchen', { auth: KA })).j;

console.log('--- each new order prints');
const o1 = order([{ name: 'Tofu Salad', qty: 2, price: 1 }], { notes: ['No spice'] });
let r = await call('POST', '/orders', { token: TOK, body: o1 });
check('the TV gets its answer (it does not wait for the paper)', r.s === 200 && r.j.status === 'new', r.t);
check('the ticket reaches the printer', await wait(() => printed.length === 1));
const p1 = printed[0]?.toString('latin1') || '';
check('...with the room, the items, the note and the amount to collect (server prices)', p1.includes('ROOM 0516') && p1.includes('2 x Tofu Salad') && p1.includes('!! No spice') && p1.includes('COLLECT Rp84.700'), JSON.stringify(p1));
check('...the time is hotel time (UTC+7)', p1.includes(new Date(Date.now() + 7 * 3600e3).toISOString().slice(11, 16).slice(0, 2)), p1);
let k = await board();
check('the board knows the printer works and the ticket printed', k.printer?.ok === true && k.orders.find(o => o.id === o1.id)?.print === 'printed', JSON.stringify(k.printer));
await call('POST', '/orders', { token: TOK, body: o1 });
await new Promise(r => setTimeout(r, 400));
check('a TV retry of the same order does not print it twice', printed.length === 1, printed.length);
const t1 = { id: id(), room: '0516', type: 'transfer', payment: 'cash', dest: 'YIA Airport', price: 350000, pax: 1, date: '2026-12-01', time: '10:00' };
await call('POST', '/orders', { token: TOK, body: t1 });
await new Promise(r => setTimeout(r, 400));
check('an airport transfer is not printed in the kitchen', printed.length === 1, printed.length);

console.log('--- two orders at once');
const a = order([{ name: 'Fries', qty: 1, price: 1 }]), b = order([{ name: 'Tofu Salad', qty: 3, price: 1 }]);
await Promise.all([call('POST', '/orders', { token: TOK, body: a }), call('POST', '/orders', { token: TOK, body: b })]);
check('both print, each as a whole ticket (never mixed on the paper)', await wait(() => printed.length === 3) && printed.slice(1).every(x => (x.toString('latin1').match(/ROOM 0516/g) || []).length === 1));

console.log('--- printer off or unplugged');
await new Promise(r => fake.close(r));          // switched off: the connection is refused
const o2 = order([{ name: 'Fries', qty: 2, price: 1 }]);
await call('POST', '/orders', { token: TOK, body: o2 });
await wait(() => out.includes('did not print'));
check('the order is still taken and on the board', (await board()).orders.some(o => o.id === o2.id));
k = await board();
check('the board says the printer is not printing and which ticket did not print', k.printer?.ok === false && !!k.printer.error && k.orders.find(o => o.id === o2.id)?.print === 'failed', JSON.stringify([k.printer, k.orders.find(o => o.id === o2.id)?.print]));
check('the server log says so too', /did not print/.test(out), out.slice(-300));
await new Promise(r => fake.listen(PPORT, '127.0.0.1', r));
r = await call('POST', `/staff/api/kitchen/print/${o2.id}`, { auth: KA, body: {} });
check('Print on the board prints it again once the printer is back, marked REPRINT', r.s === 200 && await wait(() => printed.length === 4) && printed[3].toString('latin1').includes('(REPRINT)') && printed[3].toString('latin1').includes('2 x Fries'), r.t);
k = await board();
check('...and the board is green again', k.printer?.ok === true && k.orders.find(o => o.id === o2.id)?.print === 'printed');
check('reprint of an unknown order: 404', (await call('POST', `/staff/api/kitchen/print/zzzzzzzzzz`, { auth: KA, body: {} })).s === 404);
check('reprint needs a kitchen or staff login', (await call('POST', `/staff/api/kitchen/print/${o2.id}`, { body: {} })).s === 401);

console.log('--- the promised time');
const set = (oid, b) => call('POST', `/staff/api/kitchen/orders/${oid}`, { auth: KA, body: b });
const my = async () => (await call('GET', '/my', { token: TOK })).j.orders.find(o => o.id === o1.id);
check('before the kitchen starts there is no time', !(await my()).due && !(await board()).orders.find(o => o.id === o1.id).due);
let t0 = Date.now();
check('START with 20 minutes', (await set(o1.id, { status: 'preparing', readyIn: 20 })).s === 200);
let d1 = Date.parse((await my()).due);
check('the guest\'s TV gets the time: now + 20 minutes', Math.abs(d1 - (t0 + 20 * 60e3)) < 5000, (await my()).due);
check('the kitchen board gets the same time', Date.parse((await board()).orders.find(o => o.id === o1.id).due) === d1);
check('+10 minutes moves it back by 10', (await set(o1.id, { status: 'preparing', later: 10 })).s === 200 && Date.parse((await my()).due) === d1 + 10 * 60e3, (await my()).due);
check('the status stays "preparing" and its time stamp is not reset', (await my()).status === 'preparing');
check('a time with another status is refused', (await set(o1.id, { status: 'ready', readyIn: 10 })).s === 400);
check('silly times are refused (2 or 500 minutes, text)', (await set(o1.id, { status: 'preparing', readyIn: 2 })).s === 400 && (await set(o1.id, { status: 'preparing', readyIn: 500 })).s === 400 && (await set(o1.id, { status: 'preparing', readyIn: '20' })).s === 400);
check('READY keeps the time (the guest still sees when it arrives)', (await set(o1.id, { status: 'ready' })).s === 200 && !!(await my()).due);
check('back to NEW forgets the promise', (await set(o1.id, { status: 'new' })).s === 200 && !(await my()).due && !(await board()).orders.find(o => o.id === o1.id).due);
await set(o1.id, { status: 'preparing', readyIn: 10 }); await set(o1.id, { status: 'delivered' });
check('once delivered the TV is not sent a time any more', !(await my()).due && (await my()).status === 'delivered');
const o3 = order([{ name: 'Fries', qty: 1, price: 1 }]); await call('POST', '/orders', { token: TOK, body: o3 });
await set(o3.id, { status: 'preparing' });
check('a plain START without a time still works (older boards), and sends no time', !(await call('GET', '/my', { token: TOK })).j.orders.find(o => o.id === o3.id).due);
t0 = Date.now(); await set(o3.id, { status: 'preparing', later: 10 });
check('+10 with no time yet counts from now', Math.abs(Date.parse((await call('GET', '/my', { token: TOK })).j.orders.find(o => o.id === o3.id).due) - (t0 + 10 * 60e3)) < 5000);

console.log('--- orders typed in on the order page (/staff/orders)');
const SA = 'Basic ' + Buffer.from(`staff:${STAFF}`).toString('base64');
r = await call('POST', '/staff/api/orders/new', { auth: SA, body: { id: 'p' + id(), room: '0516', source: 'whatsapp', payment: 'bill', items: [{ name: 'Fries', qty: 2 }], eta: 30 } });
const isWa = x => x.toString('latin1').includes('ORDER BY WHATSAPP');
check('an order typed in from a WhatsApp message prints in the kitchen too, saying so', r.s === 200 && await wait(() => printed.some(isWa)) && printed.find(isWa).toString('latin1').includes('2 x Fries')
  && printed.find(isWa).toString('latin1').includes('Charge to room'), r.t);
let pst = '';
for (let i = 0; i < 60 && pst !== 'printed'; i++) { pst = (await board()).orders.find(o => o.id === r.j?.id)?.print; if (pst !== 'printed') await new Promise(x => setTimeout(x, 50)); }
check('...and the board shows it printed', pst === 'printed', pst);

srv.kill(); fake.close();
console.log('--- without a printer');
const env2 = { ...env, KITCHEN_PRINTER: '', PORT: String(PORT + 40) };
const srv2 = spawn('node', [path.join(proj, 'server/server.mjs')], { env: env2, stdio: ['ignore', 'pipe', 'pipe'] });
let out2 = ''; srv2.stdout.on('data', d => out2 += d);
process.on('exit', () => srv2.kill());
const B2 = `http://127.0.0.1:${PORT + 40}`;
for (let i = 0; i < 60; i++) { try { await fetch(B2 + '/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
const k2 = await (await fetch(B2 + '/staff/api/kitchen', { headers: { Authorization: KA } })).json();
check('no printer set: the board shows no printer', k2.printer === null, JSON.stringify(k2.printer));
check('the start-up log says how to turn it on', /kitchen printer: off/.test(out2), out2);
const rp = await fetch(B2 + `/staff/api/kitchen/print/${o2.id}`, { method: 'POST', headers: { Authorization: KA, 'X-Staff': '1', 'Content-Type': 'application/json' }, body: '{}' });
check('server print without a printer: 409, the board falls back to the browser print', rp.status === 409);
srv2.kill();

console.log('--- the IT team\'s test print (npm run test-print, tools/test-print.mjs)');
// A stand-in printer that answers the ESC/POS status questions (DLE EOT 1, 2, 4) the way it is told, then records the print job.
async function standIn(answers) {
  const got = { jobs: [], asked: [] };
  const srvP = net.createServer(sk => {
    let buf = Buffer.alloc(0), asking = true; const parts = [];
    sk.on('data', d => {
      if (!asking) return parts.push(d);
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 3 && buf[0] === 0x10 && buf[1] === 0x04) { got.asked.push(buf[2]); const v = answers?.[buf[2]]; if (v !== undefined) sk.write(Buffer.from([v])); buf = buf.subarray(3); }
      if (buf.length && buf[0] !== 0x10) { asking = false; parts.push(buf); }
    });
    sk.on('end', () => { got.jobs.push(Buffer.concat(parts)); sk.end(); });
  });
  await new Promise(r => srvP.listen(0, '127.0.0.1', r));
  return { got, port: srvP.address().port, close: () => new Promise(r => srvP.close(r)) };
}
const tp = (args, envX = {}) => new Promise(res => {
  const c = spawn('node', [path.join(proj, 'tools/test-print.mjs'), ...args], { env: { ...process.env, KITCHEN_PRINTER: '', KITCHEN_PRINTER_COLS: '', ...envX } });
  let o = ''; c.stdout.on('data', d => o += d); c.stderr.on('data', d => o += d);
  c.on('exit', code => res({ code, out: o }));
});
const plain = b => b.toString('latin1').split('\n').map(l => l.replace(/[\x00-\x1f]./g, '').replace(/[\x00-\x1f]/g, ''));
let pr = await standIn({ 1: 0x12, 2: 0x12, 4: 0x12 });
let t = await tp(['127.0.0.1:' + pr.port]);
let job = pr.got.jobs[0] || Buffer.alloc(0), jt = job.toString('latin1');
check('it connects, asks the printer about paper and cover, and says all is well', t.code === 0 && /1\. Connecting \.\.\. yes/.test(t.out) && /paper in, cover closed, no error/.test(t.out) && pr.got.asked.join() === '1,2,4', t.out);
check('it prints a test slip: title, address and time, and rulers for 32, 42 and 48 characters of exactly that length', jt.includes('PRINTER TEST') && new RegExp('127\\.0\\.0\\.1:' + pr.port + '   \\d\\d/\\d\\d \\d\\d:\\d\\d').test(jt)
  && [32, 42, 48].every(n => plain(job).includes('-'.repeat(n - 3) + '|' + n)), JSON.stringify(jt.slice(0, 300)));
check('...then a sample kitchen ticket made by the server\'s own ticket code, marked TEST and DO NOT COOK', jt.includes('ROOM TEST') && jt.includes('!! PRINTER TEST - DO NOT COOK') && jt.includes('2 x Creme brulee (TEST)')
  && jt.includes('COLLECT Rp139.150 - Cash') && jt.includes('#TEST'), jt.slice(-400));
check('...each slip cut off (two cuts), the ticket lines within 42 characters', (jt.match(/\x1dVB\x00/g) || []).length === 2 && plain(job.subarray(job.indexOf('ROOM TEST'))).every(l => l.length <= 42));
check('the screen says what to look for and what to put in the server settings', /Two slips should come out/.test(t.out) && t.out.includes('KITCHEN_PRINTER=127.0.0.1:' + pr.port) && !/KITCHEN_PRINTER_COLS=/.test(t.out), t.out);
await pr.close();

pr = await standIn({ 1: 0x1a, 2: 0x36, 4: 0x72 });
t = await tp(['127.0.0.1:' + pr.port, '--cols', '32']);
check('paper out and cover open: it says so, sends the test anyway and says to run it again', t.code === 0 && /cover is OPEN/.test(t.out) && /paper is OUT/.test(t.out) && /run this again/.test(t.out) && pr.got.jobs.length === 1, t.out);
check('--cols 32 (58 mm paper): the sample ticket fits 32 characters, and the screen names KITCHEN_PRINTER_COLS=32', plain(pr.got.jobs[0].subarray(pr.got.jobs[0].indexOf('ROOM TEST'))).every(l => l.length <= 32) && t.out.includes('KITCHEN_PRINTER_COLS=32'), t.out);
await pr.close();
pr = await standIn({ 1: 0x12, 2: 0x12, 4: 0x1e });
t = await tp(['127.0.0.1:' + pr.port]);
check('paper running low: it says so', /paper is running low/.test(t.out) && !/OUT/.test(t.out), t.out);
await pr.close();
pr = await standIn({});
t = await tp(['127.0.0.1:' + pr.port]);
check('a printer that does not report its status: it says to look at the printer, and still prints', t.code === 0 && /does not report them/.test(t.out) && pr.got.asked.join() === '1' && pr.got.jobs[0]?.includes('ROOM TEST'), t.out);
await pr.close();
pr = await standIn({ 1: 0xff });
t = await tp(['127.0.0.1:' + pr.port]);
check('an answer no ESC/POS printer gives: it warns about another command language (Star) and points to the guide', /another command language/.test(t.out) && /Garbled print/.test(t.out), t.out);
const closedPort = pr.port; await pr.close();
t = await tp(['127.0.0.1:' + closedPort]);
check('nothing listening on that port: exit 1, "refused port", what to check', t.code === 1 && /refused port \d+/.test(t.out) && /KITCHEN-PRINTER\.md/.test(t.out), t.out);
t = await tp(['a b c']);
check('an address that makes no sense: exit 2 with an example', t.code === 2 && /is not a printer address/.test(t.out) && /192\.168\.1\.50/.test(t.out), t.out);
t = await tp([]);
check('no address at all: exit 2, asks which printer', t.code === 2 && /Which printer\?/.test(t.out), t.out);
pr = await standIn({ 1: 0x12, 2: 0x12, 4: 0x12 });
const envf = path.join(DATA, 'server.env');
fs.writeFileSync(envf, `# test\nSTAFF_PASSWORD=x\nKITCHEN_PRINTER=127.0.0.1:${pr.port}\nKITCHEN_PRINTER_COLS=32\nTZ_OFFSET_MIN=0\n`);
t = await tp(['--env', envf]);
check('--env reads the printer and the paper width from the server\'s settings file and says so', t.code === 0 && t.out.includes('(from ' + envf + ')') && /32 characters per line/.test(t.out) && pr.got.jobs.length === 1, t.out);
fs.writeFileSync(envf, `# KITCHEN_PRINTER=127.0.0.1:${pr.port}\n`);
t = await tp(['--env', envf]);
check('--env with the printer line turned off (#): says so', t.code === 2 && /no KITCHEN_PRINTER line/.test(t.out), t.out);
t = await tp([], { KITCHEN_PRINTER: '127.0.0.1:' + pr.port });
check('with KITCHEN_PRINTER set (as the server has it), no address is needed', t.code === 0 && t.out.includes('(from KITCHEN_PRINTER)') && pr.got.jobs.length === 2, t.out);
await pr.close();
t = await tp(['--help']);
check('--help explains it, including the hotel server command', t.code === 0 && t.out.includes('npm run test-print -- 192.168.1.50') && t.out.includes('--env /etc/lamora-tv/server.env'), t.out);

console.log(`\n${pass}/${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
