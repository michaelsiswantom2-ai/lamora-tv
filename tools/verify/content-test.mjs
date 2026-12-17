// End-to-end test of the hotel content editor's server side: logins, start, save, conflicts, checks, logo, history/restore, what the TVs get,
// transfer prices (kept here and billed by the server), the train tab, how many TVs have the latest version,
// Request Service tiles (groups, prices written on the request), Home app tiles, payment methods (a hidden one is refused).
// It starts the real server on a free port with a temp data folder.   node tools/verify/content-test.mjs <project dir>
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

const proj = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  — ' + String(extra).slice(0, 300))); };
const { createContent, pngInfo } = await import(pathToFileURL(path.join(proj, 'server/content.mjs')).href);

// a real PNG of w x h (solid colour), made here so the test needs no fixture file
function png(w, h) {
  const crc = b => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t, 'latin1'), d]), l = Buffer.alloc(4), c = Buffer.alloc(4); l.writeUInt32BE(d.length); c.writeUInt32BE(crc(b)); return Buffer.concat([l, b, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 4, 0x80)]), raw = Buffer.concat(Array(h).fill(row));
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ---------- the module on its own ----------
check('pngInfo reads the size of a real PNG', JSON.stringify(pngInfo(png(300, 120))) === '{"w":300,"h":120}');
check('pngInfo refuses a cut-off PNG, a JPEG-looking start and text', !pngInfo(png(300, 120).subarray(0, 60)) && !pngInfo(Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(60).fill(0)])) && !pngInfo(Buffer.from('<svg onload=alert(1)>'.padEnd(80))));
{
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'content-mod-'));
  const c = createContent({ dataDir: d, samplePath: path.join(proj, 'server/content.example.json') });
  const s = c.sample();
  check('the starting content (content.example.json) has the hotel, Wi-Fi, 4 promotions and 6 Hotel Info tabs', s && s.hotel.name === 'LAMORA SAGAN' && s.wifi.ssid === 'Lamora Sagan Yogyakarta' && s.promos.length === 4 && s.tabs.length === 6, JSON.stringify(s).slice(0, 200));
  const n = c.normalize({ hotel: { name: ' X\u0000  Y ', wa: '+62 812-0000', reviewUrl: 'javascript:alert(1)', logo: '../../etc/passwd' }, promos: [{ title: 'A' }, { title: '' }, 'bad'], tabs: [{ name: 'T', items: [{ title: 'i' }] }, { name: 't', items: [] }] }, { strict: true });
  check('cleaning: control characters and spaces, WhatsApp digits only, a bad logo name dropped, empty promotions reported', n.doc.hotel.name === 'X Y' && n.doc.hotel.wa === '628120000' && n.doc.hotel.logo === '' && n.problems.includes('Every promotion needs a title.'), JSON.stringify(n));
  check('cleaning: a non-https review link and two tabs with the same name are reported', n.problems.some(p => /https/.test(p)) && n.problems.some(p => /two tabs/.test(p)), n.problems);
  check('a promotion without a request title uses its own title, and goes to the front desk', n.doc.promos[0].ask === 'A' && n.doc.promos[0].dept === 'Front desk' && n.doc.promos[0].when === 'always');
  check('the starting content has the TV\'s 4 transfer destinations and prices, and "Getting Around" lists the trains', s.transfers.map(d => d.dest + '=' + d.price).join() === 'YIA Airport=350000,Adisutjipto Airport (JOG)=150000,Tugu Railway Station=90000,Lempuyangan Railway Station=90000' && s.tabs.filter(t => t.trains).map(t => t.name).join() === 'Getting Around', JSON.stringify(s.transfers));
  const old = c.normalize({ hotel: { name: 'H' }, tabs: [{ name: 'Getting Around', items: [{ title: 'x' }] }, { name: 'Spa', items: [{ title: 'y' }] }] });
  check('a file saved before transfer prices and the train flag existed: transfers not kept here (null), the tab called "Getting Around" lists the trains', old.doc.transfers === null && old.doc.tabs[0].trains === true && old.doc.tabs[1].trains === false);
  const wa = c.normalize({ hotel: { name: 'H', wa: '+62 812-3456-7890', orderWa: '0812 3456 7890' }, tabs: [{ name: 'T', items: [{ title: 'i' }] }] }, { strict: true });
  check('WhatsApp: "+62 812-3456-7890" becomes 6281234567890; a number starting with 0 is refused (wa.me needs the country code)', wa.doc.hotel.wa === '6281234567890' && wa.problems.some(p => /country code/.test(p)), JSON.stringify(wa));
  const tp = c.normalize({ hotel: { name: 'H' }, tabs: [{ name: 'A', trains: true, items: [{ title: 'i' }] }, { name: 'B', trains: true, items: [{ title: 'j' }] }],
    transfers: [{ dest: 'YIA', price: 350000 }, { dest: 'yia', price: 1000 }, { dest: '', price: 5000 }, { dest: 'Cheap', price: 500 }, { dest: 'Text', price: '90000' }, { dest: 'Ok', price: 90000, hidden: true }] }, { strict: true });
  check('checks: one train tab only; a destination twice, without a name, under Rp 1.000 or not a whole number is refused in plain words', tp.problems.some(p => /Only one Hotel Info tab/.test(p)) && tp.problems.some(p => /listed twice/.test(p)) && tp.problems.some(p => /needs a name/.test(p)) && tp.problems.filter(p => /whole number of rupiah/.test(p)).length === 2 && tp.doc.transfers.map(d => d.dest).join() === 'YIA,Ok' && tp.doc.tabs.filter(t => t.trains).length === 1, JSON.stringify(tp.problems));
}
{
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'content-tf-'));
  fs.writeFileSync(path.join(d, 'transfer.json'), JSON.stringify({ 'YIA Airport': 375000, 'Tugu Railway Station': 95000 }));
  const c = createContent({ dataDir: d, samplePath: path.join(proj, 'server/content.example.json'), transferFile: path.join(d, 'transfer.json') });
  const r = c.apply({ op: 'start' });
  check('start with the server\'s old price file (transfer.json): the transfer list starts from it, so what is billed does not jump', r.ok && r.content.transfers.map(x => x.dest + '=' + x.price).join() === 'YIA Airport=375000,Tugu Railway Station=95000' && JSON.stringify(c.transferPrices()) === '{"YIA Airport":375000,"Tugu Railway Station":95000}', JSON.stringify(r.content && r.content.transfers));
}

{
  // ---- Request Service tiles, app tiles, payment methods: the model on its own ----
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'content-lists-'));
  const c = createContent({ dataDir: d, samplePath: path.join(proj, 'server/content.example.json') });
  const s = c.sample();
  check('the starting content has the page\'s 6 request groups and 14 requests, 5 app tiles and 9 payment methods', s.requests.groups.length === 6 && s.requests.items.length === 14 && s.apps.length === 5 && s.payments.length === 9 && s.requests.items.every(r => s.requests.groups.some(g => g.id === r.group)), JSON.stringify([s.requests.groups.length, s.requests.items.length, s.apps.length, s.payments.length]));
  check('... the wake-up call, the transfer, late check-out and room upgrade open their own screens, and nothing has a price yet', s.requests.items.find(r => r.title === 'Wake-up call').kind === '@wake' && s.requests.items.find(r => r.title === 'Airport & station transfer').kind === '@transfer' && s.requests.items.find(r => r.title === 'Late check-out').kind === '@late' && s.requests.items.find(r => r.title === 'Room upgrade').kind === '@upgrade' && s.requests.items.every(r => r.price === null));
  const base = { hotel: { name: 'H' }, tabs: [{ name: 'T', items: [{ title: 'i' }] }] };
  const g = [{ id: 'aaaaaaaa', name: 'Room' }, { id: 'bbbbbbbb', name: 'Extras', nameId: 'Tambahan' }];
  const rq = c.normalize({ ...base, requests: { groups: [...g, { name: 'All' }, { name: 'room' }, { name: '' }], items: [
    { group: 'aaaaaaaa', icon: '🧺', title: 'Linen', text: 'Fresh linen' }, { group: 'bbbbbbbb', title: 'Extra bed', price: 200000 }, { group: 'bbbbbbbb', title: 'extra bed' },
    { group: 'nope0000', title: 'Lost' }, { group: 'aaaaaaaa', title: '' }, { group: 'aaaaaaaa', title: 'Cheap', price: 500 }, { group: 'aaaaaaaa', title: 'Wake', kind: '@wake', price: 90000 }, { group: 'aaaaaaaa', title: 'Odd', kind: 'rm -rf' }] } }, { strict: true });
  check('requests: a group called "All", two groups or two requests with the same name, a request without a title or with an unknown group, and a price under Rp 1.000 are all refused in plain words',
    ['cannot be called "All"', 'two request groups called "room"', 'Every request group needs a name.', 'two requests called "extra bed"', '"Lost": choose its group.', 'Every request needs a title.', '"Cheap": the price must be a whole number of rupiah'].every(x => rq.problems.some(p => p.includes(x))), JSON.stringify(rq.problems));
  check('requests: a priced request keeps its price; the wake-up call cannot have one; an unknown action is a plain request to the front desk',
    rq.doc.requests.items.find(r => r.title === 'Extra bed').price === 200000 && rq.doc.requests.items.find(r => r.title === 'Wake').price === null && rq.doc.requests.items.find(r => r.title === 'Odd').kind === '' && rq.doc.requests.items.find(r => r.title === 'Odd').dept === 'Front desk', JSON.stringify(rq.doc.requests.items));
  const ap = c.normalize({ ...base, apps: [{ label: 'Vidio', pkg: 'com.vidio.android.tv' }, { label: 'Bad', pkg: 'not a package' }, { label: 'Settings', pkg: 'com.android.tv.settings' }, { label: 'Home', pkg: 'com.google.android.apps.tv.launcherx' },
    { label: 'Store', pkg: 'com.android.vending' }, { label: 'Empty', open: 'app', pkg: '' }, { label: 'HDMI 1', open: 'input', input: '' }, { label: 'Game', open: 'input', input: 'com.mediatek.tvinput/.hdmi.HDMIInputService/HW2' }, { label: '', pkg: 'com.x.y' }, { label: 'TV', open: 'live', pkg: '' }] }, { strict: true });
  check('app tiles: a package name that is not one, the TV\'s settings, home screen or Play Store, an app without a package, an input without its id, a tile without a name are refused',
    ['"Bad": the package name looks wrong', '"Settings": the TV\'s settings', '"Home": the TV\'s settings', '"Store": the TV\'s settings', '"Empty": enter the app\'s package name.', '"HDMI 1": enter the HDMI input\'s id', 'Every app tile needs a name.'].every(x => ap.problems.some(p => p.includes(x))) && ap.doc.apps.map(a => a.label).join() === 'Vidio,Game,TV', JSON.stringify([ap.problems, ap.doc.apps]));
  const py = c.normalize({ ...base, payments: [{ method: 'qris', label: 'QRIS' }, { method: 'bill', label: 'Room bill', labelId: 'Tagihan kamar' }, { method: 'bitcoin', label: 'BTC' }, { method: 'bill', label: 'again' }, { method: 'cash', label: 'Cash', hidden: true }] }, { strict: true });
  check('payments: only the methods the server knows, each once; the missing ones are added hidden; the room ones come first (the TV shows the groups apart)',
    py.doc.payments.map(m => m.method + (m.hidden ? '-' : '')).join() === 'bill,cash-,credit-,debit-,qris,ovo-,shopeepay-,gopay-,dana-' && py.doc.payments[0].label === 'Room bill' && !py.problems.length, JSON.stringify([py.doc.payments, py.problems]));
  const none = c.normalize({ ...base, payments: [{ method: 'cash', label: 'Cash', hidden: true }] }, { strict: true });
  check('payments: hiding every way to pay is refused', none.problems.includes('Keep at least one way to pay.'));
  const old = c.normalize(base);
  check('a file saved before these lists existed: none of them is kept here (null), so the TVs keep their own', old.doc.requests === null && old.doc.apps === null && old.doc.payments === null);
}

// ---------- the server ----------
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'content-'));
const PORT = 8650 + Math.floor(Math.random() * 100);
const STAFF = 'staffpass-123', KIT = 'kitchenpass-456', FNB = 'fnbpass-789012';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const TOK = 'tv-token-0516-aaaaaaaa';
fs.writeFileSync(path.join(DATA, 'tokens.json'), JSON.stringify({ '0516': sha(TOK) }));
const env = { ...process.env, DATA_DIR: DATA, PORT: String(PORT), STAFF_PASSWORD: STAFF, KITCHEN_PASSWORD: KIT, FNB_PASSWORD: FNB, RATE_PER_MIN: '600' };
const srv = spawn('node', [path.join(proj, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; srv.stdout.on('data', d => out += d); srv.stderr.on('data', d => out += d);
process.on('exit', () => srv.kill());
const BASE = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 60; i++) { try { await fetch(BASE + '/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const SA = basic('staff', STAFF), FA = basic('fnb', FNB), KA = basic('kitchen', KIT);
async function call(method, p, { auth, token, body, hdr } = {}) {
  const h = { ...(hdr || {}) };
  if (auth) h.Authorization = auth; if (token) h.Authorization = 'Bearer ' + token;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (auth && method === 'POST' && !('X-Staff' in h)) h['X-Staff'] = '1';
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const buf = Buffer.from(await r.arrayBuffer()); let j = null; try { j = JSON.parse(buf.toString('utf8')); } catch { /* html or image */ }
  return { s: r.status, j, buf, h: r.headers };
}
const edit = (body, auth = SA) => call('POST', '/staff/api/content', { auth, body });
const state = async () => (await call('GET', '/staff/api/content', { auth: SA })).j;
const tv = q => call('GET', '/content' + (q || ''), { token: TOK });

// ----- who may edit -----
check('without a login the editor asks for one', (await call('GET', '/staff/content')).s === 401);
check('the kitchen login and the F&B login cannot open or change the hotel content (staff only)', (await call('GET', '/staff/content', { auth: KA })).s === 403 && (await call('GET', '/staff/api/content', { auth: FA })).s === 403 && (await edit({ op: 'start' }, FA)).s === 403);
const page = await call('GET', '/staff/content', { auth: SA });
check('the staff login opens the editor page, with a strict content-security-policy that allows only its own pictures', page.s === 200 && /<title>Hotel content/.test(page.buf.toString()) && /img-src 'self' data: blob:/.test(page.h.get('content-security-policy')) && /default-src 'none'/.test(page.h.get('content-security-policy')));
check('a change without the X-Staff header is refused (another site cannot post a form here)', (await call('POST', '/staff/api/content', { auth: SA, body: { op: 'start' }, hdr: { 'X-Staff': '0' } })).s === 400);

// ----- before anything is managed -----
let st = await state();
check('at first nothing is managed: the editor gets the starting content to show, the TV gets 404 and keeps its own text', !st.has && st.content === null && st.start.hotel.name === 'LAMORA SAGAN' && (await tv()).s === 404);
check('saving before starting is refused', (await edit({ op: 'save', base: 0, content: st.start })).s === 409);
check('the TV endpoint needs the TV token', (await call('GET', '/content')).s === 401);

// ----- start -----
let r = await edit({ op: 'start' });
check('start: version 1 with what the TVs showed, recorded in the history', r.s === 200 && r.j.has && r.j.content.rev === 1 && r.j.history[0].summary === 'Started from what the TVs showed' && r.j.history[0].by === 'staff', JSON.stringify(r.j).slice(0, 200));
check('starting twice is refused', (await edit({ op: 'start' })).s === 409);
let t = await tv();
check('the TV now gets the content: hotel, Wi-Fi, welcome with Indonesian, hours, promotions with when they show, tabs', t.s === 200 && t.j.rev === 1 && t.j.hotel.name === 'LAMORA SAGAN' && t.j.wifi.user === 'lamorasagan' && t.j.welcome.id.length > 20 && t.j.hours.kitchenOpen === '06:30' && t.j.promos.length === 4 && t.j.promos.filter(p => p.when === 'eve').length === 2 && t.j.tabs.length === 6, JSON.stringify(t.j).slice(0, 300));
check('a TV that already has this version gets a short answer', JSON.stringify((await tv('?rev=1')).j) === '{"rev":1,"same":true}');
check('the TV view carries no editor ids and no hidden flags', t.j.promos.concat(t.j.tabs, t.j.transfers).every(x => !('id' in x) && !('hidden' in x)));
check('the TV gets the transfer destinations and prices, and which tab lists the trains', t.j.transfers.length === 4 && t.j.transfers[0].dest === 'YIA Airport' && t.j.transfers[0].price === 350000 && t.j.tabs.filter(x => x.trains).map(x => x.name).join() === 'Getting Around');

// ----- save -----
const base = r.j.content;
const next = JSON.parse(JSON.stringify(base));
next.hotel.name = 'Lamora Sagan Hotel'; next.promos[1].hidden = true;
next.promos.push({ title: 'Happy hour', titleId: 'Happy hour', text: 'Two drinks for one, 17:00–19:00', textId: 'Beli satu gratis satu, 17:00–19:00', dept: 'FnB', ask: '', when: 'always' });
next.tabs[0].items.push({ title: 'Rooftop bar', text: 'Level 8 · 17:00–23:00', titleId: 'Bar atap', textId: 'Lantai 8 · 17:00–23:00', map: false });
r = await edit({ op: 'save', base: 1, content: next });
check('save: version 2, the history says what changed in plain words', r.s === 200 && r.j.content.rev === 2 && r.j.history[0].summary === 'Changed hotel details, promotions, Hotel Info (name "LAMORA SAGAN" → "Lamora Sagan Hotel")', r.j.history && r.j.history[0].summary);
t = await tv('?rev=1');
check('the TV gets the new version: new name, the hidden promotion left out, the new promotion and info line in', t.j.rev === 2 && t.j.hotel.name === 'Lamora Sagan Hotel' && t.j.promos.length === 4 && !t.j.promos.some(p => p.title === 'Alaya Spa') && t.j.promos.some(p => p.title === 'Happy hour' && p.ask === 'Happy hour' && p.dept === 'FnB') && t.j.tabs[0].items.some(i => i.title === 'Rooftop bar'));
check('saving the same content again changes nothing (no new version)', (await edit({ op: 'save', base: 2, content: r.j.content })).j.unchanged === true && (await state()).content.rev === 2);
check('only the id changing is not a change', (await edit({ op: 'save', base: 2, content: { ...r.j.content, promos: r.j.content.promos.map(p => ({ ...p, id: 'abcdef01' })) } })).j.unchanged === true);
const stale = await edit({ op: 'save', base: 1, content: { ...next, hotel: { ...next.hotel, name: 'Overwrite' } } });
check('a save based on an older version is refused with a plain reason (someone else saved in between)', stale.s === 409 && /Someone else saved/.test(stale.j.error) && (await state()).content.hotel.name === 'Lamora Sagan Hotel');
const bad = await edit({ op: 'save', base: 2, content: { ...r.j.content, hotel: { ...r.j.content.hotel, name: '' }, hours: { breakfast: '', kitchenOpen: '25:00', kitchenClose: '' } } });
check('a save with problems is refused and says what to fix (no hotel name, bad kitchen hours)', bad.s === 400 && /needs a name/.test(bad.j.error) && /Kitchen hours/.test(bad.j.error), bad.j && bad.j.error);
const noTabs = await edit({ op: 'save', base: 2, content: { ...r.j.content, tabs: [] } });
check('a save that removes every Hotel Info tab is refused', noTabs.s === 400 && /at least one/.test(noTabs.j.error));
const reserved = await edit({ op: 'save', base: 2, content: { ...r.j.content, promos: [{ title: '__proto__' }] } });
check('reserved words that would break the TV translation table are refused', reserved.s === 400);
const big = await call('POST', '/staff/api/content', { auth: SA, body: { op: 'save', base: 2, content: { ...r.j.content, junk: 'x'.repeat(200 * 1024) } } });
check('an oversized save is refused (413)', big.s === 413);
const closed = await edit({ op: 'save', base: 2, content: { ...r.j.content, hours: { ...r.j.content.hours, kitchenOpen: '', kitchenClose: '' } } });
check('kitchen hours can be left empty (always open)', closed.s === 200 && (await tv()).j.hours.kitchenOpen === '');

// ----- transfer prices: staff keep them here, the TVs offer them and the server bills them -----
let ordN = 0;
const book = (dest, price = 1) => call('POST', '/orders', { token: TOK, body: { id: 'tr' + (++ordN) + 'abcdef', type: 'transfer', room: '0516', dest, date: '2026-12-01', time: '10:30', pax: 2, price, total: price, payment: 'bill' } });
const billed = id => call('GET', '/staff/api/state', { auth: SA }).then(x => (x.j.orders.find(o => o.id === id) || {}).total);
let b1 = await book('YIA Airport', 1);
check('a transfer is billed at the price kept here, whatever price the TV sends', b1.s === 200 && await billed(b1.j.id) === 350000);
let cur = (await state()).content;
let trs = JSON.parse(JSON.stringify(cur.transfers));
trs[0].price = 375000; trs[2].hidden = true; trs.push({ dest: 'Prambanan Temple', destId: 'Candi Prambanan', price: 450000, hidden: false });
r = await edit({ op: 'save', base: cur.rev, content: { ...cur, transfers: trs } });
check('changing transfer prices: the history lists each price change and new destination', r.s === 200 && /^Changed transfer prices \(YIA Airport Rp 350\.000 → Rp 375\.000, new destination Prambanan Temple Rp 450\.000\)$/.test(r.j.history[0].summary), r.j.history && r.j.history[0].summary);
t = await tv();
check('the TVs get the new prices; a hidden destination is not offered', t.j.transfers.map(d => d.dest + '=' + d.price).join() === 'YIA Airport=375000,Adisutjipto Airport (JOG)=150000,Lempuyangan Railway Station=90000,Prambanan Temple=450000' && t.j.transfers[3].destId === 'Candi Prambanan', JSON.stringify(t.j.transfers));
b1 = await book('YIA Airport', 350000); const b2 = await book('Prambanan Temple', 1), b3 = await book('Tugu Railway Station', 90000);
check('the server bills the new prices at once, and refuses a destination that staff hid', b1.s === 200 && await billed(b1.j.id) === 375000 && b2.s === 200 && await billed(b2.j.id) === 450000 && b3.s === 400 && /unknown destination/.test(b3.j.error));
const badTr = await edit({ op: 'save', base: r.j.content.rev, content: { ...r.j.content, transfers: [...r.j.content.transfers, { dest: 'Borobudur', price: 'about 500k' }] } });
check('a price that is not a whole number of rupiah is refused, and nothing changes', badTr.s === 400 && /whole number of rupiah/.test(badTr.j.error) && (await state()).content.rev === r.j.content.rev);
cur = r.j.content;
let tabs = JSON.parse(JSON.stringify(cur.tabs)); const gi = tabs.findIndex(x => x.trains);
tabs[gi].name = 'Transport'; tabs[gi].items = [];
r = await edit({ op: 'save', base: cur.rev, content: { ...cur, tabs } });
t = await tv();
check('the train tab keeps its train times when renamed, and stays on the TV with no lines of its own (the trains are its lines)', r.s === 200 && t.j.tabs.some(x => x.name === 'Transport' && x.trains && x.items.length === 0));
tabs = JSON.parse(JSON.stringify(r.j.content.tabs)); tabs[0].trains = true;
check('two tabs that list the trains are refused', (await edit({ op: 'save', base: r.j.content.rev, content: { ...r.j.content, tabs } })).j.error.includes('Only one Hotel Info tab'));
// ----- Request Service tiles, app tiles, payment methods -----
t = await tv();
check('the TV gets the request groups and tiles by name (no editor ids, no hidden flags), the app tiles (Live TV as @live) and the payment methods with their group',
  t.j.requests.groups.length === 6 && t.j.requests.groups[0].join() === 'Room,Kamar' && t.j.requests.items.length === 14 && t.j.requests.items[0].group === 'Room' && t.j.requests.items.every(x => !('id' in x) && !('hidden' in x) && !('price' in x))
  && t.j.apps.map(a => a.label + ':' + a.input).join() === 'Live TV:@live,Spotify:,Prime Video:,Netflix:,YouTube:' && t.j.payments.length === 9 && t.j.payments.find(m => m.method === 'ovo').group === 'online' && t.j.payments[0].group === 'room', JSON.stringify(t.j.requests.groups));
cur = (await state()).content;
const RQ = JSON.parse(JSON.stringify(cur.requests)), room = RQ.groups.find(x => x.name === 'Room');
RQ.groups.push({ name: 'Extras', nameId: 'Tambahan' });
r = await edit({ op: 'save', base: cur.rev, content: { ...cur, requests: RQ } });
const extras = r.j.content.requests.groups.find(x => x.name === 'Extras');
check('a new request group gets an id from the server', r.s === 200 && /^[0-9a-f]{8}$/.test(extras.id) && (await tv()).j.requests.groups.every(x => x[0] !== 'Extras'), JSON.stringify(extras));
cur = r.j.content;
const RQ2 = JSON.parse(JSON.stringify(cur.requests));
RQ2.items.push({ group: extras.id, icon: '🛏️', title: 'Extra bed', titleId: 'Tempat tidur tambahan', text: 'A rollaway bed for one more guest, per night.', textId: 'Tempat tidur lipat untuk satu tamu lagi, per malam.', dept: 'Housekeeping', kind: '', price: 200000, hidden: false });
RQ2.items.find(x => x.title === 'Weak Wi-Fi').hidden = true;
RQ2.items.find(x => x.title === 'City shuttle').price = 50000;
RQ2.items.find(x => x.title === 'Late check-out').price = 150000;   // a tile that opens the late check-out offer has no price of its own (the offer has them)
const AP = JSON.parse(JSON.stringify(cur.apps)); AP.unshift({ label: 'Vidio', open: 'app', pkg: 'com.vidio.android.tv', input: '', hidden: false }); AP.find(a => a.label === 'Prime Video').hidden = true;
const PY = JSON.parse(JSON.stringify(cur.payments)); PY.find(m => m.method === 'ovo').hidden = true; PY.find(m => m.method === 'bill').label = 'Room bill';
r = await edit({ op: 'save', base: cur.rev, content: { ...cur, requests: RQ2, apps: AP, payments: PY } });
check('saving new tiles, prices and payment names: the history names each part and each request price', r.s === 200 && /^Changed Request Service, app tiles, payment methods \(City shuttle free → Rp 50\.000, new request Extra bed Rp 200\.000\)$/.test(r.j.history[0].summary), r.j.history && r.j.history[0].summary);
t = await tv();
check('the TV gets them: the new group and priced request, the hidden ones left out, the new app first, OVO not offered, the new name',
  t.j.requests.groups.map(x => x[0]).join() === 'Room,Repairs,Food & drink,Front desk,Transport,Safety,Extras' && t.j.requests.items.some(x => x.title === 'Extra bed' && x.group === 'Extras' && x.price === 200000 && x.titleId === 'Tempat tidur tambahan')
  && !t.j.requests.items.some(x => x.title === 'Weak Wi-Fi') && t.j.requests.items.find(x => x.title === 'City shuttle').price === 50000 && !('price' in t.j.requests.items.find(x => x.title === 'Late check-out'))
  && t.j.apps.map(a => a.label).join() === 'Vidio,Live TV,Spotify,Netflix,YouTube' && !t.j.payments.some(m => m.method === 'ovo') && t.j.payments.find(m => m.method === 'bill').label === 'Room bill', JSON.stringify(t.j.apps));
const food = pay => call('POST', '/orders', { token: TOK, body: { id: 'pm' + (++ordN) + 'abcdef', type: 'transfer', room: '0516', dest: 'YIA Airport', date: '2026-12-01', time: '10:30', pax: 1, price: 1, total: 1, payment: pay } });
const ovo = await food('ovo'), cash = await food('cash');
check('an order paid with a method staff hid is refused; one the TVs offer is taken', ovo.s === 400 && /payment method/.test(ovo.j.error) && cash.s === 200, JSON.stringify([ovo.s, cash.s]));
const ask = (title, price) => call('POST', '/requests', { token: TOK, body: { id: 'rq' + (++ordN) + 'abcdef', room: '0516', title, dept: 'Housekeeping', text: 'x', price } });
const a1 = await ask('Extra bed', 1), a2 = await ask('Change linen', 99000), a3 = await ask('Spa booking', 500000);
let reqs = (await call('GET', '/staff/api/state', { auth: SA })).j.requests;
const got = id => reqs.find(x => x.id === id) || {};
check('a request for a priced tile carries the staff\'s price (not the TV\'s); a free tile and a promotion\'s request carry none', a1.s === 200 && got(a1.j.id).price === 200000 && !('price' in got(a2.j.id)) && !('price' in got(a3.j.id)), JSON.stringify([got(a1.j.id), got(a2.j.id)]));
const my = (await call('GET', '/my', { token: TOK })).j;
check('the guest\'s My orders list shows the price of the request', my.requests.find(x => x.id === a1.j.id).price === 200000);
const page2 = (await call('GET', '/staff', { auth: SA })).buf.toString();
check('the staff page shows a request\'s price', /r\.price\?el\('span','tag',fmt\(r\.price\)\)/.test(page2));
const badApp = await edit({ op: 'save', base: r.j.content.rev, content: { ...r.j.content, apps: [...r.j.content.apps, { label: 'Settings', open: 'app', pkg: 'com.android.tv.settings' }] } });
check('a tile that would open the TV\'s settings is refused, and nothing changes', badApp.s === 400 && /cannot be guest tiles/.test(badApp.j.error) && (await state()).content.rev === r.j.content.rev);
const used = JSON.parse(JSON.stringify(r.j.content.requests)); used.groups = used.groups.filter(x => x.name !== 'Extras');
check('removing a group that still has requests is refused (the request would lose its group)', (await edit({ op: 'save', base: r.j.content.rev, content: { ...r.j.content, requests: used } })).j.error.includes('"Extra bed": choose its group.'));
await call('POST', '/heartbeat', { token: TOK, body: { room: '0516', version: '1.4', crev: r.j.content.rev } });
st = await state();
check('the editor knows how many TVs show the latest version (from the heartbeat)', st.tvs === 1 && st.tvsLatest === 1, JSON.stringify([st.tvs, st.tvsLatest]));
await call('POST', '/heartbeat', { token: TOK, body: { room: '0516', version: '1.4', crev: r.j.content.rev - 1 } });
st = await state();
check('a TV still on an older version is not counted', st.tvs === 1 && st.tvsLatest === 0);

// ----- logo -----
const lg = png(400, 160);
let L = await call('POST', '/staff/api/content/logo', { auth: SA, body: { data: lg.toString('base64') } });
check('a PNG logo is accepted and named from its content', L.s === 200 && /^[0-9a-f]{16}\.png$/.test(L.j.img), JSON.stringify(L.j));
const jpg = fs.readFileSync(path.join(proj, 'tools/verify/fixtures/dish.jpg'));
check('a JPEG logo is accepted too', /\.jpg$/.test((await call('POST', '/staff/api/content/logo', { auth: SA, body: { data: jpg.toString('base64') } })).j.img || ''));
check('a picture that is not PNG or JPEG is refused', (await call('POST', '/staff/api/content/logo', { auth: SA, body: { data: Buffer.from('<svg onload=alert(1)></svg>').toString('base64') } })).s === 400);
check('a logo that is too small or too large in pixels is refused', (await call('POST', '/staff/api/content/logo', { auth: SA, body: { data: png(20, 10).toString('base64') } })).s === 400 && (await call('POST', '/staff/api/content/logo', { auth: SA, body: { data: png(1600, 100).toString('base64') } })).s === 400);
check('the F&B login cannot upload a logo', (await call('POST', '/staff/api/content/logo', { auth: FA, body: { data: lg.toString('base64') } })).s === 403);
const img = await call('GET', '/content-img/' + L.j.img);
check('the logo is served without a token (an <img> cannot send one), as image/png, cached for a year, no scripts', img.s === 200 && img.h.get('content-type') === 'image/png' && /immutable/.test(img.h.get('cache-control')) && img.h.get('content-security-policy') === "default-src 'none'" && img.buf.equals(lg));
check('names that are not logo files are not served', (await call('GET', '/content-img/..%2Fcontent.json')).s !== 200 && (await call('GET', '/content-img/0123456789abcdef.png')).s === 404);
cur = (await state()).content;
r = await edit({ op: 'save', base: cur.rev, content: { ...cur, hotel: { ...cur.hotel, logo: L.j.img } } });
check('saving with the logo: the history says "new logo", the TV gets its file name', r.s === 200 && /new logo/.test(r.j.history[0].summary) && (await tv()).j.hotel.logo === L.j.img);
check('a save naming a logo that was never uploaded is refused', (await edit({ op: 'save', base: r.j.content.rev, content: { ...r.j.content, hotel: { ...r.j.content.hotel, logo: 'ffffffffffffffff.png' } } })).s === 400);

// ----- history, restore -----
cur = (await state()).content;
r = await edit({ op: 'restore', rev: 1 });
check('putting back version 1 makes a new version with the old content (name and promotions back)', r.s === 200 && r.j.content.rev === cur.rev + 1 && r.j.content.hotel.name === 'LAMORA SAGAN' && r.j.history[0].summary === 'Put back version 1' && (await tv()).j.promos.some(p => p.title === 'Alaya Spa'));
check('putting back a version that is not kept is refused', (await edit({ op: 'restore', rev: 999 })).s === 404);
check('the logo of a version still in the history is kept on disk', fs.existsSync(path.join(DATA, 'content-img', L.j.img)));
for (let i = 0; i < 42; i++) { const c = (await state()).content; await edit({ op: 'save', base: c.rev, content: { ...c, welcome: { ...c.welcome, en: 'Welcome ' + i } } }); }
check('only the last 40 versions are kept', (await state()).history.length === 40 && fs.readdirSync(path.join(DATA, 'content-history')).length === 40);
const file = JSON.parse(fs.readFileSync(path.join(DATA, 'content.json'), 'utf8'));
check('data/content.json is whole valid JSON with the version number, and no temp file is left behind', file.rev === (await state()).content.rev && !fs.existsSync(path.join(DATA, 'content.json.tmp')));
const rooms = await call('GET', '/staff/api/rooms', { auth: SA });
check('changes appear in the staff audit trail', rooms.j.audit.some(a => /^hotel content: Changed/.test(a.what)));

// ----- two people at once -----
cur = (await state()).content;
const both = await Promise.all([edit({ op: 'save', base: cur.rev, content: { ...cur, welcome: { ...cur.welcome, en: 'From A' } } }), edit({ op: 'save', base: cur.rev, content: { ...cur, welcome: { ...cur.welcome, en: 'From B' } } })]);
check('two people saving at the same moment: one wins, the other is told to reload (nothing is silently lost)', both.map(x => x.s).sort().join() === '200,409');

// ----- survives a restart -----
srv.kill(); await new Promise(r => setTimeout(r, 300));
const srv2 = spawn('node', [path.join(proj, 'server/server.mjs')], { env, stdio: 'ignore' }); process.on('exit', () => srv2.kill());
for (let i = 0; i < 60; i++) { try { await fetch(BASE + '/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
check('after a restart the TV gets the same content', (await tv()).j.rev === cur.rev + 1);

// ----- a hotel that started before transfer prices were kept here (its content.json has none) -----
fs.writeFileSync(path.join(DATA, 'transfer.json'), JSON.stringify({ 'YIA Airport': 360000 }));
const f2 = JSON.parse(fs.readFileSync(path.join(DATA, 'content.json'), 'utf8')); delete f2.transfers; delete f2.requests; delete f2.apps; delete f2.payments; for (const x of f2.tabs) delete x.trains;
fs.writeFileSync(path.join(DATA, 'content.json'), JSON.stringify(f2));
st = await state(); t = await tv();
check('older content: transfers are not kept here, the TV gets none (it keeps its own), the editor is offered the prices billed today', st.content.transfers === null && !('transfers' in t.j) && JSON.stringify(st.transferStart.map(d => [d.dest, d.price])) === '[["YIA Airport",360000]]', JSON.stringify(st.transferStart));
check('older content: the request tiles, app tiles and payment methods are not kept here, the TV gets none of them, the editor is offered the page\'s lists to start from',
  st.content.requests === null && st.content.apps === null && st.content.payments === null && !('requests' in t.j) && !('apps' in t.j) && !('payments' in t.j) && st.starts.requests.items.length === 14 && st.starts.apps.length === 5 && st.starts.payments.length === 9, JSON.stringify(st.starts && Object.keys(st.starts)));
check('older content: every known payment method is taken, as before', (await food('ovo')).s === 200);
const b4 = await book('YIA Airport', 1);
check('older content: transfers are billed from transfer.json as before', b4.s === 200 && await billed(b4.j.id) === 360000);
r = await edit({ op: 'save', base: st.content.rev, content: { ...st.content, transfers: st.transferStart } });
check('taking the prices over: the history says so and the TV gets them', r.s === 200 && /transfer prices now kept here/.test(r.j.history[0].summary) && (await tv()).j.transfers[0].price === 360000 && (await state()).transferStart === null);
r = await edit({ op: 'save', base: r.j.content.rev, content: { ...r.j.content, requests: st.starts.requests, apps: st.starts.apps, payments: st.starts.payments } });
check('taking the three lists over: the history says so, the TV gets them, nothing is left to start from', r.s === 200 && /request types now kept here, app tiles now kept here, payment methods now kept here/.test(r.j.history[0].summary) && (await tv()).j.requests.items.length === 14 && (await state()).starts === null, r.j.history && r.j.history[0].summary);
srv2.kill();

console.log(`\n${pass} checks passed${fail ? ', ' + fail + ' FAILED' : ''}`);
if (fail) console.log(out.slice(-1500));
process.exit(fail ? 1 : 0);
