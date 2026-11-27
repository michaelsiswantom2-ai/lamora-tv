// End-to-end test of the menu editor's server side: logins, edits, pictures, history/undo, what the TVs get, pricing of orders.
// It starts the real server on a free port with a temp data folder.   node tools/verify/menu-test.mjs <project dir>
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const proj = path.resolve(process.argv[2] || '.');
const FIX = path.join(proj, 'tools/verify/fixtures');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  — ' + String(extra).slice(0, 260))); };
const { createMenu, jpegInfo } = await import(pathToFileURL(path.join(proj, 'server/menu.mjs')).href);

// ---------- the module on its own ----------
const dish = fs.readFileSync(path.join(FIX, 'dish.jpg')), tiny = fs.readFileSync(path.join(FIX, 'tiny.jpg'));
check('jpegInfo reads the size of a real JPEG', JSON.stringify(jpegInfo(dish)) === '{"h":280,"w":560}', JSON.stringify(jpegInfo(dish)));
check('jpegInfo refuses a PNG, a cut-off JPEG, an empty buffer and text', !jpegInfo(Buffer.from('\x89PNG\r\n\x1a\n')) && !jpegInfo(dish.subarray(0, dish.length - 10)) && !jpegInfo(Buffer.alloc(0)) && !jpegInfo(Buffer.from('<script>alert(1)</script>')));
{
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'menu-legacy-'));
  fs.writeFileSync(path.join(d, 'menu.json'), JSON.stringify({ items: [{ name: 'Tofu Salad', price: 35000 }, { name: 'Tofu Salad', price: 1 }, { name: '__proto__', price: 5 }, { name: 'Fries', price: -3, cat: 'Snacks' }, { name: 'Tea', price: 18000.5 }], charges: [['Service charge', 0.1, 0], ['Tax', 0.1, 1]] }));
  const c = createMenu({ dataDir: d }).current();
  check('a hand-written menu.json is read: ids filled in, duplicates and reserved names dropped, bad prices become 0', c && c.items.length === 3 && c.items.every(i => /^[0-9a-f]{8}$/.test(i.id)) && c.items[0].price === 35000 && c.items[1].price === 0 && c.items[2].price === 0 && c.cats.map(k => k.n).join() === 'Other,Snacks' && c.charges.length === 2, JSON.stringify(c));
}

// ---------- the server ----------
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'menu-'));
const PORT = 8800 + Math.floor(Math.random() * 150);
const STAFF = 'staffpass-123', KIT = 'kitchenpass-456', FNB = 'fnbpass-789012';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const TOK = 'tv-token-0516-aaaaaaaa';
fs.writeFileSync(path.join(DATA, 'tokens.json'), JSON.stringify({ '0516': sha(TOK) }));
const env = { ...process.env, DATA_DIR: DATA, PORT: String(PORT), STAFF_PASSWORD: STAFF, KITCHEN_PASSWORD: KIT, FNB_PASSWORD: FNB, RATE_PER_MIN: '600' };
for (const [what, e] of [['equal to the staff password', { FNB_PASSWORD: STAFF }], ['equal to the kitchen password', { FNB_PASSWORD: KIT }], ['too short', { FNB_PASSWORD: 'short' }]]) {
  const r = spawnSync('node', [path.join(proj, 'server/server.mjs')], { env: { ...env, ...e }, encoding: 'utf8', timeout: 5000 });
  check(`the F&B password is refused when it is ${what}`, r.status === 1 && /FNB_PASSWORD/.test(r.stderr), r.stderr);
}
const srv = spawn('node', [path.join(proj, 'server/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; srv.stdout.on('data', d => out += d); srv.stderr.on('data', d => out += d);
process.on('exit', () => srv.kill());
const BASE = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 60; i++) { try { await fetch(BASE + '/health'); break; } catch { await new Promise(r => setTimeout(r, 100)); } }

const basic = (u, p) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const SA = basic('staff', STAFF), FA = basic('fnb', FNB), KA = basic('kitchen', KIT);
async function call(method, p, { auth, token, body, hdr, raw } = {}) {
  const h = { ...(hdr || {}) };
  if (auth) h.Authorization = auth; if (token) h.Authorization = 'Bearer ' + token;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (auth && method === 'POST') h['X-Staff'] = '1';
  const r = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const buf = Buffer.from(await r.arrayBuffer()); let j = null; try { j = JSON.parse(buf.toString('utf8')); } catch { /* html or image */ }
  return { s: r.status, j, buf, h: r.headers };
}
const edit = (body, auth = FA) => call('POST', '/staff/api/menu', { auth, body });
const state = async (auth = FA) => (await call('GET', '/staff/api/menu', { auth })).j;
const tvMenu = async q => call('GET', '/menu' + (q || ''), { token: TOK });

// ----- logins -----
check('the menu page needs a login', (await call('GET', '/staff/menu')).s === 401 && (await call('GET', '/staff/api/menu')).s === 401);
const pg = await call('GET', '/staff/menu', { auth: FA });
check('the F&B login opens the menu page; the page may show its own pictures but loads nothing from outside', pg.s === 200 && /Menu editor/.test(pg.buf.toString()) && /img-src 'self' data: blob:/.test(pg.h.get('content-security-policy')) && /default-src 'none'/.test(pg.h.get('content-security-policy')), pg.h.get('content-security-policy'));
check('the staff login opens it too', (await call('GET', '/staff/menu', { auth: SA })).s === 200);
check('the kitchen login does not (it only opens the board)', (await call('GET', '/staff/menu', { auth: KA })).s === 403 && (await call('GET', '/staff/api/menu', { auth: KA })).s === 403 && (await edit({ op: 'start', from: 'empty' }, KA)).s === 403);
check('the F&B login opens the kitchen board and nothing else of the staff area', (await call('GET', '/staff/kitchen', { auth: FA })).s === 200 && (await call('GET', '/staff', { auth: FA })).s === 403 && (await call('GET', '/staff/api/state', { auth: FA })).s === 403 && (await call('GET', '/staff/api/charges.csv', { auth: FA })).s === 403);
check('a wrong F&B password is refused', (await call('GET', '/staff/api/menu', { auth: basic('fnb', 'nope-nope-nope') })).s === 401);

// ----- no menu yet -----
let st = await state();
check('before a menu exists: the editor is told so and the TV gets 404', st.hasMenu === false && st.menu === null && (await tvMenu()).s === 404 && st.role === 'fnb', JSON.stringify(st).slice(0, 120));
check('a change before a menu exists is refused', (await edit({ op: 'item', item: { name: 'X', cat: 'Y', price: 1 } })).s === 409);
check('a change needs the staff header and JSON (a page on another site cannot send them)', (await fetch(BASE + '/staff/api/menu', { method: 'POST', headers: { Authorization: FA, 'Content-Type': 'application/json' }, body: '{}' })).status === 400 && (await fetch(BASE + '/staff/api/menu', { method: 'POST', headers: { Authorization: FA, 'X-Staff': '1', 'Content-Type': 'text/plain' }, body: '{}' })).status === 400);

// ----- start from the sample -----
let r = await edit({ op: 'start', from: 'sample' });
st = r.j;
check('"Start with the sample menu" copies the sample: 18 items, categories with Indonesian names, service + tax rules, version 1', r.s === 200 && st.menu.items.length === 18 && st.menu.cats[0].i === 'Pembuka' && st.menu.charges.length === 2 && st.menu.rev === 1 && st.history.length === 1 && st.history[0].by === 'fnb', JSON.stringify(st.history));
check('a second start is refused', (await edit({ op: 'start', from: 'empty' })).s === 409);
const tofu = st.menu.items.find(i => i.name === 'Tofu Salad'), soup = st.menu.items.find(i => i.name === 'Beef Soup'), tea = st.menu.items.find(i => i.name === 'Iced Tea');

// ----- editing an item -----
r = await edit({ op: 'item', item: { id: tofu.id, price: 38000 } });
check('a price change saves, bumps the version and is written in the history in words', r.s === 200 && r.j.menu.items.find(i => i.id === tofu.id).price === 38000 && r.j.menu.rev === 2 && /Tofu Salad.*price Rp 35\.000 → Rp 38\.000/.test(r.j.history[0].summary), r.j.history && r.j.history[0].summary);
r = await edit({ op: 'item', item: { id: tofu.id, price: 38000 } });
check('saving with no change makes no new version', r.s === 200 && r.j.unchanged === true && r.j.menu.rev === 2);
for (const [what, item] of [['a negative price', { price: -1 }], ['a price with cents', { price: 100.5 }], ['a price over 10 million', { price: 1e8 }], ['a price sent as text', { price: '35000' }], ['an empty name', { name: '  ' }], ['the reserved name constructor', { name: 'constructor' }], ['a category that does not exist', { cat: 'Nope' }], ['a picture that was never uploaded', { img: '0123456789abcdef.jpg' }], ['a picture path trick', { img: '../../tokens.json' }]]) {
  const x = await edit({ op: 'item', item: { id: tofu.id, ...item } });
  check(`${what} is refused`, x.s === 400, x.s + ' ' + JSON.stringify(x.j));
}
check('a second item with the same name is refused (any capitals)', (await edit({ op: 'item', item: { name: 'beef soup', cat: 'Soup', price: 1000 } })).s === 409 && (await edit({ op: 'item', item: { id: tofu.id, name: 'BEEF SOUP' } })).s === 409);
check('an unknown item id is refused', (await edit({ op: 'item', item: { id: 'deadbeef', price: 1 } })).s === 404);
check('the version number did not move while all that was refused', (await state()).menu.rev === 2);

// add a new item and a new category
r = await edit({ op: 'cat-add', name: 'Local Specials', i: 'Spesial Lokal' });
check('a category is added', r.s === 200 && r.j.menu.cats.at(-1).n === 'Local Specials' && r.j.menu.cats.at(-1).i === 'Spesial Lokal');
check('the same category twice is refused', (await edit({ op: 'cat-add', name: 'local specials' })).s === 409);
r = await edit({ op: 'item', item: { name: '  Gudeg   Jogja ', cat: 'Local Specials', price: 55000, desc: 'Young jackfruit stew with rice.', icon: '🍛', nameId: 'Gudeg Jogja', descId: 'Gudeg dengan nasi.' } });
const gudeg = r.j.menu.items.find(i => i.name === 'Gudeg Jogja');
check('a new item is added: spaces tidied, id given, shown by default', r.s === 200 && gudeg && /^[0-9a-f]{8}$/.test(gudeg.id) && gudeg.hidden === false && gudeg.price === 55000, JSON.stringify(r.j && r.j.menu.items.at(-1)));

// ----- what the TV gets -----
let tv = await tvMenu();
check('the TV gets the menu: categories in order, only shown items, short field names, service + tax rules', tv.s === 200 && tv.j.items.length === 19 && tv.j.cats.at(-1).n === 'Local Specials' && tv.j.charges.length === 2 && tv.j.items.find(i => i.n === 'Gudeg Jogja').ni === 'Gudeg Jogja' && tv.j.items.find(i => i.n === 'Gudeg Jogja').p === 55000, JSON.stringify(tv.j).slice(0, 200));
check('the TV sees the price change', tv.j.items.find(i => i.n === 'Tofu Salad').p === 38000);
const rev = tv.j.rev;
check('asking with the current version number gets "same" and no menu', (await tvMenu('?rev=' + rev)).j.same === true && !(await tvMenu('?rev=' + rev)).j.items && (await tvMenu('?rev=' + (rev - 1))).j.items.length === 19);
check('the TV menu needs the TV token', (await call('GET', '/menu')).s === 401);
const order = (items, o = {}) => call('POST', '/orders', { token: TOK, body: { id: crypto.randomBytes(6).toString('hex'), room: '0516', guest: 'T', type: 'food', payment: 'cash', items, notes: [], ...o } });
r = await order([{ name: 'Tofu Salad', qty: 2, price: 1 }]);
check('an order is priced from the menu on the server (the TV said Rp 1; the menu says Rp 38.000), with 10% service and 10% tax on top', r.s === 200, JSON.stringify(r.j));
const od = (await call('GET', '/staff/api/state', { auth: SA })).j.orders[0];
check('the order total is 121% of 2 x 38.000 = 91.960', od.sub === 76000 && od.total === 91960, JSON.stringify([od.sub, od.total]));

// ----- hide / sold out -----
r = await edit({ op: 'item', item: { id: soup.id, hidden: true } });
check('hiding an item removes it from the TV menu', r.s === 200 && !(await tvMenu()).j.items.some(i => i.n === 'Beef Soup'));
r = await order([{ name: 'Beef Soup', qty: 1, price: 96000 }, { name: 'Tofu Salad', qty: 1, price: 38000 }]);
check('a guest who still has a hidden item in the cart gets 409 with its name, and no order is made', r.s === 409 && r.j.soldOut.join() === 'Beef Soup', JSON.stringify(r.j));
r = await order([{ name: 'No Such Dish', qty: 1, price: 1 }]);
check('an item that is not on the menu any more gets the same 409', r.s === 409 && r.j.soldOut[0] === 'No Such Dish');
check('the kitchen board no longer offers the hidden item for "sold out"', (await call('GET', '/staff/api/kitchen', { auth: KA })).j.menu.indexOf('Beef Soup') < 0);
await edit({ op: 'item', item: { id: soup.id, hidden: false } });
r = await call('POST', '/staff/api/kitchen/soldout', { auth: FA, body: { name: 'Iced Tea', out: true } });
check('the F&B login can mark an item sold out (same switch as the kitchen board)', r.s === 200 && r.j.soldout.includes('Iced Tea'));
r = await edit({ op: 'item', item: { id: tea.id, name: 'Iced Lemon Tea' } });
check('renaming a sold-out item keeps it sold out under the new name', r.s === 200 && (await tvMenu()).j.items.some(i => i.n === 'Iced Lemon Tea') && (await call('GET', '/soldout', { token: TOK })).j.out.join() === 'Iced Lemon Tea', JSON.stringify((await call('GET', '/soldout', { token: TOK })).j));
r = await edit({ op: 'delete', id: tea.id });
check('deleting a sold-out item drops it from the sold-out list', r.s === 200 && (await call('GET', '/soldout', { token: TOK })).j.out.length === 0 && !r.j.menu.items.some(i => i.id === tea.id));

// ----- order of items and categories -----
let m0 = (await state()).menu, bev = m0.items.filter(i => i.cat === 'Beverages').map(i => i.name);
r = await edit({ op: 'move', id: m0.items.find(i => i.name === bev[1]).id, dir: -1 });
const bev2 = r.j.menu.items.filter(i => i.cat === 'Beverages').map(i => i.name);
check('"up" swaps an item with the one above it inside its category', bev2[0] === bev[1] && bev2[1] === bev[0], bev2.join());
const tvBev = (await tvMenu()).j.items.filter(i => i.c === 'Beverages').map(i => i.n);
check('the TV shows that order', tvBev[0] === bev[1]);
r = await edit({ op: 'move', id: m0.items.find(i => i.name === bev[1]).id, dir: -1 });
check('"up" on the first item changes nothing and makes no version', r.s === 200 && r.j.unchanged === true);
r = await edit({ op: 'cat-move', name: 'Local Specials', dir: -1 });
check('a category moves up and the TV follows', r.s === 200 && r.j.menu.cats.at(-2).n === 'Local Specials' && (await tvMenu()).j.cats.at(-2).n === 'Local Specials');
r = await edit({ op: 'cat-rename', from: 'Local Specials', to: 'Jogja Specials', i: 'Spesial Jogja' });
check('renaming a category moves its items along', r.s === 200 && r.j.menu.items.find(i => i.name === 'Gudeg Jogja').cat === 'Jogja Specials');
check('a category that still has items cannot be deleted (and the message says how many)', (await edit({ op: 'cat-delete', name: 'Jogja Specials' })).j.error.includes('1 item'));
check('renaming onto an existing category is refused', (await edit({ op: 'cat-rename', from: 'Jogja Specials', to: 'soup' })).s === 409);
await edit({ op: 'delete', id: gudeg.id });
check('an empty category can be deleted', (await edit({ op: 'cat-delete', name: 'Jogja Specials' })).j.menu.cats.every(c => c.n !== 'Jogja Specials'));

// ----- pictures -----
const photo = (buf, extra) => call('POST', '/staff/api/menu/photo', { auth: FA, body: { data: buf.toString('base64'), ...extra } });
r = await photo(dish);
const img = r.j && r.j.img;
check('a picture uploads and gets a name from its content', r.s === 200 && /^[0-9a-f]{16}\.jpg$/.test(img), JSON.stringify(r.j));
check('the same picture again gives the same name (no second copy)', (await photo(dish)).j.img === img && fs.readdirSync(path.join(DATA, 'menu-img')).length === 1);
for (const [what, buf, code] of [['a PNG', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), 400], ['a cut-off JPEG', dish.subarray(0, 4000), 400], ['text', Buffer.from('<html>hi</html>'), 400], ['a JPEG that is too small (100x50)', tiny, 400], ['a file over 150 KB', Buffer.concat([dish.subarray(0, dish.length - 2), Buffer.alloc(160 * 1024), Buffer.from([0xff, 0xd9])]), 413]]) {
  const x = await photo(buf);
  check(`${what} is refused`, x.s === code, x.s + ' ' + JSON.stringify(x.j));
}
check('a picture request without data is refused', (await call('POST', '/staff/api/menu/photo', { auth: FA, body: {} })).s === 400 && (await call('POST', '/staff/api/menu/photo', { auth: FA, body: { data: 5 } })).s === 400);
check('only the files that were accepted are on disk', fs.readdirSync(path.join(DATA, 'menu-img')).join() === img);
const pic = await call('GET', '/menu-img/' + img);
check('the picture is served without a login (the TV\'s <img> cannot send a token), as an image, cached for a year, not sniffable', pic.s === 200 && pic.h.get('content-type') === 'image/jpeg' && /immutable/.test(pic.h.get('cache-control')) && /max-age=31536000/.test(pic.h.get('cache-control')) && pic.h.get('x-content-type-options') === 'nosniff' && pic.buf.equals(dish));
check('an unknown picture name gets 404, a path trick finds nothing, and the /api prefix works too', (await call('GET', '/menu-img/0123456789abcdef.jpg')).s === 404 && (await call('GET', '/menu-img/..%2Ftokens.json')).s !== 200 && !(await call('GET', '/menu-img/..%2Ftokens.json')).buf.toString().includes(sha(TOK)) && (await call('GET', '/menu-img/../tokens.json')).s !== 200 && (await call('GET', '/api/menu-img/' + img)).s === 200);
r = await edit({ op: 'item', item: { id: tofu.id, img } });
check('a picture is attached to an item and reaches the TV', r.s === 200 && (await tvMenu()).j.items.find(i => i.n === 'Tofu Salad').m === img);
r = await edit({ op: 'item', item: { id: tofu.id, img: '' } });
check('removing a picture takes it off the TV', r.s === 200 && !(await tvMenu()).j.items.find(i => i.n === 'Tofu Salad').m);
// pictures that nothing uses are cleaned up after an hour; pictures an older version uses are kept
const f2 = path.join(DATA, 'menu-img', 'aaaaaaaaaaaaaaaa.jpg'); fs.writeFileSync(f2, dish); const old = new Date(Date.now() - 2 * 3600e3); fs.utimesSync(f2, old, old);
const f3 = path.join(DATA, 'menu-img', 'bbbbbbbbbbbbbbbb.jpg'); fs.writeFileSync(f3, dish);
await edit({ op: 'item', item: { id: tofu.id, price: 38500 } });
check('a picture nothing uses and older than an hour is deleted; a fresh one (just uploaded, not attached yet) and one an old version uses are kept', !fs.existsSync(f2) && fs.existsSync(f3) && fs.existsSync(path.join(DATA, 'menu-img', img)));

// ----- history, undo -----
st = await state();
check('every change is in the history, newest first, with the login that made it', st.history.length >= 15 && st.history[0].rev === st.menu.rev && st.history.every(h => h.by === 'fnb' && h.summary));
const target = st.history.find(h => /price Rp 35\.000 → Rp 38\.000/.test(h.summary));
const before = st.menu.charges;
r = await edit({ op: 'restore', rev: target.rev - 1 });
check('restoring the version before the price change brings the old price back, as a new version', r.s === 200 && r.j.menu.items.find(i => i.id === tofu.id).price === 35000 && r.j.menu.rev === st.menu.rev + 1 && /Restored version/.test(r.j.history[0].summary), JSON.stringify(r.j.history && r.j.history[0]));
check('a restore does not touch the service charge and tax rules', JSON.stringify(r.j.menu.charges) === JSON.stringify(before));
check('restoring a version that is not stored is refused', (await edit({ op: 'restore', rev: 9999 })).s === 404 && (await edit({ op: 'restore', rev: 'x' })).s === 404);
for (let i = 0; i < 45; i++) await edit({ op: 'item', item: { id: tofu.id, price: 40000 + i } });
check('only the last 40 versions are kept', (await state()).history.length === 40 && fs.readdirSync(path.join(DATA, 'menu-history')).length === 40);

// ----- two people at once -----
const both = await Promise.all([edit({ op: 'item', item: { name: 'Parallel A', cat: 'Soup', price: 1000 } }, SA), edit({ op: 'item', item: { name: 'Parallel B', cat: 'Soup', price: 2000 } }, FA)]);
const names = (await state()).menu.items.map(i => i.name);
check('two people adding different items at the same moment both succeed and both items exist', both.every(x => x.s === 200) && names.includes('Parallel A') && names.includes('Parallel B'));
check('the staff login is recorded in the history too', (await state()).history.some(h => h.by === 'staff'));

// ----- the menu file on disk is the one the order pricing reads, and is valid JSON written whole -----
const file = JSON.parse(fs.readFileSync(path.join(DATA, 'menu.json'), 'utf8'));
check('data/menu.json is complete valid JSON with the version number, and no temp file is left behind', file.rev === (await state()).menu.rev && Array.isArray(file.items) && !fs.existsSync(path.join(DATA, 'menu.json.tmp')));
check('names with markup are stored as text (the pages escape them): "<img src=x onerror=alert(1)>"', (await edit({ op: 'item', item: { name: '<img src=x onerror=alert(1)>', cat: 'Soup', price: 1000 } })).s === 200);

console.log(`\n${pass} checks passed${fail ? ', ' + fail + ' FAILED' : ''}`);
if (fail) console.log(out.slice(-1500));
srv.kill();
process.exit(fail ? 1 : 0);
