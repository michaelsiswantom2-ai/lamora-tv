// Hotel content: the hotel's name, logo, contacts, Wi-Fi, welcome text, hours, promotions and the Hotel Info tabs.
// Stored in data/content.json, edited by staff on the content page (/staff/content), read by the TVs (GET /content).
// Without content.json the TVs keep the text built into the page (CONFIG), so turning this on is a choice, not a migration.
// No dependencies. Every save sends the whole document with the revision it was based on; a save based on an older revision
// is refused (someone else saved in between), so two people editing never silently overwrite each other. Every save keeps a
// snapshot (the last 40), so any earlier version can be put back.
//
// content.json: { rev, updated,
//   hotel:  { name, city, addr, web, ig, tel, ext, emergency, hospital, reviewUrl, wa, orderWa, reqWa, logo },
//   wifi:   { ssid, pass, user, portalPass },
//   welcome:{ en, id },
//   hours:  { breakfast, kitchenOpen, kitchenClose },
//   promos: [{ id, title, text, titleId, textId, dept, ask, when: 'always'|'eve', hidden }],
//   tabs:   [{ id, name, nameId, trains, items: [{ title, text, titleId, textId, map }] }],
//   transfers: null | [{ id, dest, destId, price, hidden }],
//   requests: null | { groups: [{ id, name, nameId }], items: [{ id, group, icon, title, titleId, text, textId, dept, kind: ''|'@wake'|'@transfer'|'@late'|'@upgrade', price, hidden }] },
//   apps:     null | [{ id, label, open: 'app'|'live'|'input', pkg, input, hidden }],
//   payments: null | [{ method, label, labelId, hidden }],
//   upsells:  null | { checkout, late: [{ id, until, price, hidden }], upgrades: [{ id, name, nameId, text, textId, price, hidden }] } }
//   - a tab with trains:true also lists the next trains on the TV (only one may). Older files without the flag: the tab called "Getting Around".
//   - transfers null = the airport/station transfer prices are not kept here (the TVs keep theirs, the server bills transfer.json).
//     As a list, they are the destinations the TVs offer and the prices the server bills; hidden ones are neither offered nor billed.
//   - logo is the file name of a PNG or JPEG in data/content-img/ (the page has already resized it); served at /content-img/<name>.
//   - a promotion's ask is the title of the request the guest's "Book" sends to dept, or '@transfer' (opens the transfer booking), '@late' or '@upgrade'.
//   - requests, apps, payments null = not kept here: the TVs keep the lists built into the page (CONFIG req/rcat, apps, pay). As lists, they
//     replace them on every TV. requests: the Request Service tiles and their groups (the chips across the top); an item's group is a group id;
//     kind '@wake' opens the wake-up call, '@transfer' the transfer booking, '@late' / '@upgrade' the offers below; price (rupiah, or null) is shown on the tile, confirmed by the
//     guest and written on the request for staff (it is not billed: a request is not an order). apps: the Home tiles; open 'app' starts the
//     first installed package of pkg, 'live' the TV's own Live TV, 'input' an HDMI input by its TV input id. payments: which of the ways of
//     paying the server knows (PAY_METHODS) the TVs offer, in what order and under what name; hidden ones are neither offered nor accepted.
//   - upsells null = the TVs offer no late check-out or upgrade (their tiles send a plain request). checkout: the usual check-out time;
//     late: the times a guest can ask to stay until and their prices, sorted by time; upgrades: the better rooms and their price per night.
//     A price is what goes on the room's bill (no service charge or tax is added). The guest asks on the TV, the front desk confirms
//     (upsells.mjs); a request tile of kind '@late' / '@upgrade', or a promotion whose ask is '@late' / '@upgrade', opens the offer.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { jpegInfo } from './menu.mjs';

const BAD_NAME = /^(__proto__|constructor|prototype)$/i;   // would clash with the TV's translation table
const IMG_RE = /^[0-9a-f]{16}\.(png|jpg)$/;
const ID_RE = /^[0-9a-f]{8}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_IMG = 200 * 1024, KEEP = 40, ORPHAN_MS = 3600e3, MAX_PROMOS = 12, MAX_TABS = 10, MAX_ITEMS = 16, MAX_TRANSFERS = 12, MAX_GROUPS = 10, MAX_REQS = 30, MAX_APPS = 12, MAX_LATE = 6, MAX_UPGRADES = 8;
// the ways of paying the hotel system knows: [method, group, name]. 'room' = paid at the room or on the bill, 'online' = paid with the phone
// (no payment gateway yet: staff send a link). The server accepts no other method; staff choose which of these the TVs offer.
export const PAY_METHODS = [['cash', 'room', 'Cash'], ['credit', 'room', 'Credit card'], ['debit', 'room', 'Debit card'], ['bill', 'room', 'Charge to room'],
  ['qris', 'online', 'QRIS'], ['ovo', 'online', 'OVO'], ['shopeepay', 'online', 'ShopeePay'], ['gopay', 'online', 'GoPay'], ['dana', 'online', 'DANA']];
const PAY_GROUP = Object.fromEntries(PAY_METHODS.map(m => [m[0], m[1]]));
const PKG_RE = /^[a-zA-Z]\w*(\.[a-zA-Z]\w*)+$/, INPUT_RE = /^[\w.\/:-]{3,120}$/;
// a guest tile must not open the TV's settings, its own home screen (a way out of the hotel screen), the Play Store or this app itself
const NO_TILE = /settings|launcher|^com\.android\.vending$|^com\.lamorasagan\.tv$/i;
const HOTEL = { name: 40, city: 40, addr: 140, web: 80, ig: 40, tel: 30, ext: 10, emergency: 10, hospital: 60, reviewUrl: 200, wa: 20, orderWa: 20, reqWa: 20 };
const WIFI = { ssid: 32, pass: 63, user: 40, portalPass: 40 };
const T = { title: 60, text: 200, dept: 40, ask: 60, name: 40 };
// what each part of the page is called in the history ("Changed: promotions, Wi-Fi")
const PART = { hotel: 'hotel details', wifi: 'Wi-Fi', welcome: 'welcome message', hours: 'hours', promos: 'promotions', tabs: 'Hotel Info', transfers: 'transfer prices', requests: 'Request Service', apps: 'app tiles', payments: 'payment methods', upsells: 'late check-out and upgrades' };
export const REQ_KINDS = ['@wake', '@transfer', '@late', '@upgrade'];   // what a request tile can open instead of sending a request
const okPrice = v => Number.isInteger(v) && v >= 1000 && v <= 1e7;
const rp = n => 'Rp ' + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

const err = (status, error) => ({ ok: false, status, error });
const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const newId = () => crypto.randomBytes(4).toString('hex');
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// size of a PNG, or null when the bytes are not a complete PNG
export function pngInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 45 || buf.toString('latin1', 0, 8) !== '\x89PNG\r\n\x1a\n') return null;
  if (buf.toString('latin1', 12, 16) !== 'IHDR' || buf.toString('latin1', buf.length - 8, buf.length - 4) !== 'IEND') return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

// transferFile: the server's old price list ({"YIA Airport":350000,...}); when present it is where staff start from, so the billed prices do not jump
export function createContent({ dataDir, now = () => new Date().toISOString(), samplePath = null, transferFile = null }) {
  const file = path.join(dataDir, 'content.json'), histDir = path.join(dataDir, 'content-history'), imgDir = path.join(dataDir, 'content-img');
  fs.mkdirSync(histDir, { recursive: true }); fs.mkdirSync(imgDir, { recursive: true });
  const imgFile = name => (typeof name === 'string' && IMG_RE.test(name) && fs.existsSync(path.join(imgDir, name)) ? path.join(imgDir, name) : null);

  // Cleans any document (a file, a save from the page, a snapshot). Returns the cleaned document and the problems a person must fix.
  function normalize(raw, { strict = false } = {}) {
    const problems = [];
    if (!raw || typeof raw !== 'object') return { doc: null, problems: ['bad request'] };
    const h = obj(raw.hotel), w = obj(raw.wifi), wl = obj(raw.welcome), hr = obj(raw.hours);
    const hotel = {}; for (const k in HOTEL) hotel[k] = clean(h[k], HOTEL[k]);
    for (const k of ['wa', 'orderWa', 'reqWa']) {
      hotel[k] = (typeof h[k] === 'string' ? h[k] : '').replace(/[^\d]/g, '').slice(0, 15);   // "+62 812-3456-7890" -> 6281234567890
      if (strict && hotel[k] && !/^[1-9]\d{7,14}$/.test(hotel[k])) problems.push('WhatsApp numbers start with the country code, like 6281234567890 (not 0812…).');
    }
    hotel.logo = typeof h.logo === 'string' && IMG_RE.test(h.logo) ? h.logo : '';
    if (strict && h.logo && !imgFile(h.logo)) problems.push('The logo was not found. Upload it again.');
    if (strict && hotel.reviewUrl && !/^https:\/\/\S+$/.test(hotel.reviewUrl)) problems.push('The review link must start with https://');
    if (!hotel.name) problems.push('The hotel needs a name.');
    const wifi = {}; for (const k in WIFI) wifi[k] = typeof w[k] === 'string' ? w[k].replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, WIFI[k]) : '';
    const welcome = { en: clean(wl.en, 200), id: clean(wl.id, 200) };
    const hours = { breakfast: clean(hr.breakfast, 40), kitchenOpen: TIME_RE.test(hr.kitchenOpen) ? hr.kitchenOpen : '', kitchenClose: TIME_RE.test(hr.kitchenClose) ? hr.kitchenClose : '' };
    if (strict && (!!hr.kitchenOpen !== !!hr.kitchenClose || (hr.kitchenOpen && !hours.kitchenOpen) || (hr.kitchenClose && !hours.kitchenClose))) problems.push('Kitchen hours need both times, written like 06:30 and 22:30 (or leave both empty).');
    const ids = new Set(), uid = v => { let id = typeof v === 'string' && ID_RE.test(v) && !ids.has(v) ? v : newId(); while (ids.has(id)) id = newId(); ids.add(id); return id; };
    const words = [];   // texts the TV looks up in its translation table
    const promos = [];
    for (const x of (Array.isArray(raw.promos) ? raw.promos : []).slice(0, MAX_PROMOS)) {
      if (!x || typeof x !== 'object') continue;
      const p = { id: uid(x.id), title: clean(x.title, T.title), text: clean(x.text, T.text), titleId: clean(x.titleId, T.title), textId: clean(x.textId, T.text),
        dept: clean(x.dept, T.dept), ask: clean(x.ask, T.ask), when: x.when === 'eve' ? 'eve' : 'always', hidden: !!x.hidden };
      if (!p.title) { if (strict) problems.push('Every promotion needs a title.'); continue; }
      if (!p.ask) p.ask = p.title;
      if (!p.dept && p.ask !== '@transfer') p.dept = 'Front desk';
      promos.push(p); words.push(p.title, p.text);
    }
    const tabs = [];
    for (const x of (Array.isArray(raw.tabs) ? raw.tabs : []).slice(0, MAX_TABS)) {
      if (!x || typeof x !== 'object') continue;
      const t = { id: uid(x.id), name: clean(x.name, T.name), nameId: clean(x.nameId, T.name), trains: typeof x.trains === 'boolean' ? x.trains : clean(x.name, T.name) === 'Getting Around', items: [] };
      if (!t.name) { if (strict) problems.push('Every Hotel Info tab needs a name.'); continue; }
      if (tabs.some(k => k.name.toLowerCase() === t.name.toLowerCase())) { if (strict) problems.push(`There are two tabs called "${t.name}".`); continue; }
      for (const i of (Array.isArray(x.items) ? x.items : []).slice(0, MAX_ITEMS)) {
        if (!i || typeof i !== 'object') continue;
        const it = { title: clean(i.title, T.title), text: clean(i.text, T.text), titleId: clean(i.titleId, T.title), textId: clean(i.textId, T.text), map: !!i.map };
        if (!it.title) { if (strict) problems.push(`A line in "${t.name}" needs a title.`); continue; }
        t.items.push(it); words.push(it.title, it.text);
      }
      tabs.push(t); words.push(t.name);
    }
    if (strict && !tabs.length) problems.push('Keep at least one Hotel Info tab.');
    if (tabs.filter(t => t.trains).length > 1) { if (strict) problems.push('Only one Hotel Info tab can show the train times.'); let seen = false; for (const t of tabs) { if (t.trains && seen) t.trains = false; seen = seen || t.trains; } }
    let transfers = null;
    if (Array.isArray(raw.transfers)) {
      transfers = [];
      for (const x of raw.transfers.slice(0, MAX_TRANSFERS)) {
        if (!x || typeof x !== 'object') continue;
        const d = { id: uid(x.id), dest: clean(x.dest, 60), destId: clean(x.destId, 60), price: x.price, hidden: !!x.hidden };
        if (!d.dest) { if (strict) problems.push('Every transfer destination needs a name.'); continue; }
        if (transfers.some(k => k.dest.toLowerCase() === d.dest.toLowerCase())) { if (strict) problems.push(`The destination "${d.dest}" is listed twice.`); continue; }
        if (!Number.isInteger(d.price) || d.price < 1000 || d.price > 1e7) { if (strict) problems.push(`"${d.dest}": the price must be a whole number of rupiah, from 1.000 to 10.000.000.`); continue; }
        transfers.push(d); words.push(d.dest);
      }
    }
    // ---- Request Service: groups (the chips on the TV) and the tiles ----
    let requests = null;
    if (raw.requests && typeof raw.requests === 'object' && !Array.isArray(raw.requests)) {
      const gids = new Set(), groups = [], items = [];
      for (const x of (Array.isArray(raw.requests.groups) ? raw.requests.groups : []).slice(0, MAX_GROUPS)) {
        if (!x || typeof x !== 'object') continue;
        let id = typeof x.id === 'string' && ID_RE.test(x.id) && !gids.has(x.id) ? x.id : newId(); while (gids.has(id)) id = newId();
        const g = { id, name: clean(x.name, T.name), nameId: clean(x.nameId, T.name) };
        if (!g.name) { if (strict) problems.push('Every request group needs a name.'); continue; }
        if (/^(all|semua)$/i.test(g.name)) { if (strict) problems.push('A request group cannot be called "All": the TV already shows that one.'); continue; }
        if (groups.some(k => k.name.toLowerCase() === g.name.toLowerCase())) { if (strict) problems.push(`There are two request groups called "${g.name}".`); continue; }
        gids.add(id); groups.push(g); words.push(g.name);
      }
      for (const x of (Array.isArray(raw.requests.items) ? raw.requests.items : []).slice(0, MAX_REQS)) {
        if (!x || typeof x !== 'object') continue;
        const kind = REQ_KINDS.includes(x.kind) ? x.kind : '';
        const r = { id: uid(x.id), group: typeof x.group === 'string' ? x.group : '', icon: clean(x.icon, 16), title: clean(x.title, T.title), titleId: clean(x.titleId, T.title),
          text: clean(x.text, 100), textId: clean(x.textId, 100), dept: clean(x.dept, T.dept), kind, price: null, hidden: !!x.hidden };
        if (!r.title) { if (strict) problems.push('Every request needs a title.'); continue; }
        if (items.some(k => k.title.toLowerCase() === r.title.toLowerCase())) { if (strict) problems.push(`There are two requests called "${r.title}".`); continue; }
        if (!gids.has(r.group)) { if (strict) problems.push(`"${r.title}": choose its group.`); if (!groups.length) continue; r.group = groups[0].id; }
        if (!r.dept) r.dept = 'Front desk';
        if (!kind && x.price !== null && x.price !== undefined && x.price !== '' && x.price !== 0) {
          if (Number.isInteger(x.price) && x.price >= 1000 && x.price <= 1e7) r.price = x.price;
          else if (strict) problems.push(`"${r.title}": the price must be a whole number of rupiah, from 1.000 to 10.000.000.`);
        }
        items.push(r); words.push(r.title, r.text);
      }
      requests = { groups, items };
    }
    // ---- Home tiles: the apps on the TV (and its own Live TV, or an HDMI input) ----
    let apps = null;
    if (Array.isArray(raw.apps)) {
      apps = [];
      for (const x of raw.apps.slice(0, MAX_APPS)) {
        if (!x || typeof x !== 'object') continue;
        const open = x.open === 'live' || x.open === 'input' ? x.open : 'app';
        const pk = (typeof x.pkg === 'string' ? x.pkg : '').split(',').map(v => v.trim()).filter(Boolean).slice(0, 4);
        const a = { id: uid(x.id), label: clean(x.label, 24), open, pkg: pk.join(','), input: open === 'input' ? clean(x.input, 120) : '', hidden: !!x.hidden };
        if (!a.label) { if (strict) problems.push('Every app tile needs a name.'); continue; }
        if (pk.some(v => !PKG_RE.test(v) || v.length > 100)) { if (strict) problems.push(`"${a.label}": the package name looks wrong. Copy it from the app's Google Play address (the part after id=, like com.netflix.ninja).`); continue; }
        if (pk.some(v => NO_TILE.test(v))) { if (strict) problems.push(`"${a.label}": the TV's settings, its home screen and the Play Store cannot be guest tiles.`); continue; }
        if (open === 'app' && !pk.length) { if (strict) problems.push(`"${a.label}": enter the app's package name.`); continue; }
        if (open === 'input' && !INPUT_RE.test(a.input)) { if (strict) problems.push(`"${a.label}": enter the HDMI input's id (shown on the TV's Diagnostics screen).`); continue; }
        apps.push(a);
      }
    }
    // ---- payment methods: which of the known ones the TVs offer, in what order, under what name ----
    let payments = null;
    if (Array.isArray(raw.payments)) {
      payments = [];
      for (const x of raw.payments) {
        if (!x || typeof x !== 'object' || !PAY_GROUP[x.method] || payments.some(k => k.method === x.method)) continue;
        const pm = { method: x.method, label: clean(x.label, 30), labelId: clean(x.labelId, 30), hidden: !!x.hidden };
        if (!pm.label) { if (strict) problems.push('Every payment method needs a name.'); pm.label = PAY_METHODS.find(m => m[0] === pm.method)[2]; }
        payments.push(pm); words.push(pm.label);
      }
      for (const m of PAY_METHODS) if (!payments.some(k => k.method === m[0])) payments.push({ method: m[0], label: m[2], labelId: '', hidden: true });   // always the whole list, so a hidden one can be shown again
      payments = payments.filter(k => PAY_GROUP[k.method] === 'room').concat(payments.filter(k => PAY_GROUP[k.method] === 'online'));   // the TV shows the two groups apart
      if (strict && !payments.some(k => !k.hidden)) problems.push('Keep at least one way to pay.');
    }
    // ---- late check-out and room upgrades: the offers and their prices (the front desk confirms each one a guest asks for) ----
    let upsells = null;
    if (raw.upsells && typeof raw.upsells === 'object' && !Array.isArray(raw.upsells)) {
      const u = raw.upsells, checkout = TIME_RE.test(u.checkout) ? u.checkout : '12:00', late = [], upgrades = [];
      if (strict && u.checkout && !TIME_RE.test(u.checkout)) problems.push('Write the usual check-out time like 12:00.');
      for (const x of (Array.isArray(u.late) ? u.late : []).slice(0, MAX_LATE)) {
        if (!x || typeof x !== 'object') continue;
        const l = { id: uid(x.id), until: typeof x.until === 'string' ? x.until : '', price: x.price, hidden: !!x.hidden };
        if (!TIME_RE.test(l.until)) { if (strict) problems.push('Write each late check-out time like 14:00.'); continue; }
        if (l.until <= checkout) { if (strict) problems.push(`Late check-out until ${l.until} is not later than the usual check-out time (${checkout}).`); continue; }
        if (late.some(k => k.until === l.until)) { if (strict) problems.push(`Late check-out until ${l.until} is listed twice.`); continue; }
        if (!okPrice(l.price)) { if (strict) problems.push(`Late check-out until ${l.until}: the price must be a whole number of rupiah, from 1.000 to 10.000.000.`); continue; }
        late.push(l);
      }
      late.sort((a, b) => (a.until < b.until ? -1 : 1));
      for (const x of (Array.isArray(u.upgrades) ? u.upgrades : []).slice(0, MAX_UPGRADES)) {
        if (!x || typeof x !== 'object') continue;
        const r = { id: uid(x.id), name: clean(x.name, 40), nameId: clean(x.nameId, 40), text: clean(x.text, 100), textId: clean(x.textId, 100), price: x.price, hidden: !!x.hidden };
        if (!r.name) { if (strict) problems.push('Every room upgrade needs the name of the room.'); continue; }
        if (upgrades.some(k => k.name.toLowerCase() === r.name.toLowerCase())) { if (strict) problems.push(`There are two room upgrades called "${r.name}".`); continue; }
        if (!okPrice(r.price)) { if (strict) problems.push(`"${r.name}": the price per night must be a whole number of rupiah, from 1.000 to 10.000.000.`); continue; }
        upgrades.push(r); words.push(r.name, r.text);
      }
      upsells = { checkout, late, upgrades };
    }
    if (words.concat(welcome.en).some(s => BAD_NAME.test(s))) problems.push('Please choose other words (that text is reserved).');
    const doc = { rev: Number.isInteger(raw.rev) && raw.rev >= 0 ? raw.rev : 0, updated: typeof raw.updated === 'string' ? raw.updated : '', hotel, wifi, welcome, hours, promos, tabs, transfers, requests, apps, payments, upsells };
    return { doc, problems: [...new Set(problems)] };
  }
  function current() { try { const r = normalize(JSON.parse(fs.readFileSync(file, 'utf8'))); return r.doc && r.doc.hotel.name ? r.doc : null; } catch { return null; } }

  // ---- history, pictures ----
  const histFiles = () => { try { return fs.readdirSync(histDir).filter(f => /^\d{6}\.json$/.test(f)).sort(); } catch { return []; } };
  const snapshot = rev => { const f = path.join(histDir, String(rev).padStart(6, '0') + '.json'); try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  function history() {
    return histFiles().reverse().map(f => { try { const h = JSON.parse(fs.readFileSync(path.join(histDir, f), 'utf8')); return { rev: h.rev, at: h.at, by: h.by, summary: h.summary }; } catch { return null; } }).filter(Boolean);
  }
  function cleanupImages() {
    const used = new Set(), add = d => { const l = d && d.hotel && d.hotel.logo; if (l) used.add(l); };
    add(current());
    for (const f of histFiles()) { try { add(JSON.parse(fs.readFileSync(path.join(histDir, f), 'utf8')).content); } catch { /* skip */ } }
    for (const f of fs.readdirSync(imgDir)) {
      if (!IMG_RE.test(f) || used.has(f)) continue;
      try { if (Date.now() - fs.statSync(path.join(imgDir, f)).mtimeMs > ORPHAN_MS) fs.unlinkSync(path.join(imgDir, f)); } catch { /* skip */ }   // an hour of grace: a logo just uploaded is not saved yet
    }
  }
  function commit(d, summary, by) {
    const prev = current();
    d.rev = (prev ? prev.rev : 0) + 1; d.updated = now();
    const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(d, null, 1)); fs.renameSync(tmp, file);
    fs.writeFileSync(path.join(histDir, String(d.rev).padStart(6, '0') + '.json'), JSON.stringify({ rev: d.rev, at: d.updated, by, summary, content: d }));
    for (const f of histFiles().slice(0, -KEEP)) { try { fs.unlinkSync(path.join(histDir, f)); } catch { /* skip */ } }
    cleanupImages();
    return d;
  }
  function saveLogo(b64) {
    if (typeof b64 !== 'string' || !b64) return err(400, 'No picture was sent.');
    if (b64.length > Math.ceil(MAX_IMG * 1.4)) return err(413, 'The logo file is too big. Use a smaller picture.');
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length || buf.length > MAX_IMG) return err(413, 'The logo file is too big. Use a smaller picture.');
    const png = pngInfo(buf), d = png || jpegInfo(buf);
    if (!d) return err(400, 'The logo must be a PNG or JPEG picture.');
    if (d.w < 40 || d.h < 20 || d.w > 1200 || d.h > 1200) return err(400, 'The logo must be between 40x20 and 1200x1200 pixels.');
    const name = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16) + (png ? '.png' : '.jpg'), p = path.join(imgDir, name);
    if (!fs.existsSync(p)) { const tmp = p + '.tmp'; fs.writeFileSync(tmp, buf); fs.renameSync(tmp, p); }
    else { const t = new Date(); fs.utimesSync(p, t, t); }
    return { ok: true, img: name };
  }

  // ---- changes ----
  const sample = () => { try { return normalize(JSON.parse(fs.readFileSync(samplePath, 'utf8'))).doc; } catch { return null; } };
  // where the transfer list starts when staff take it over: the server's old price file if there is one (what is billed today), else the page's built-in list
  function transferStart() {
    let old = null; try { old = transferFile ? JSON.parse(fs.readFileSync(transferFile, 'utf8')) : null; } catch { /* none */ }
    if (old && typeof old === 'object' && !Array.isArray(old)) {
      const l = normalize({ transfers: Object.entries(old).map(([dest, price]) => ({ dest, destId: '', price, hidden: false })) }).doc.transfers;
      if (l.length) return l;
    }
    const s = sample(); return s && s.transfers ? s.transfers : [];
  }
  function apply(op, by = 'staff') {
    if (!op || typeof op !== 'object') return err(400, 'bad request');
    const c = current();
    if (op.op === 'start') {
      if (c) return err(409, 'The hotel content is already managed here.');
      const d = sample(); if (!d) return err(404, 'The starting content file is missing.');   // with the request types, app tiles and payment methods built into the page
      d.transfers = transferStart();
      return { ok: true, content: commit(d, 'Started from what the TVs showed', by) };
    }
    if (!c) return err(409, 'Start managing the hotel content first.');
    if (op.op === 'save') {
      if (op.base !== c.rev) return err(409, 'Someone else saved changes in the meantime. Reload the page to see them, then make your change again.');
      const { doc, problems } = normalize(op.content, { strict: true });
      if (problems.length) return err(400, [...new Set(problems)].join(' '));
      const parts = Object.keys(PART).filter(k => JSON.stringify(strip(doc[k])) !== JSON.stringify(strip(c[k])));
      if (!parts.length) return { ok: true, content: c, unchanged: true };
      const extra = [];
      if (doc.hotel.name !== c.hotel.name) extra.push(`name "${c.hotel.name}" → "${doc.hotel.name}"`);
      if (doc.hotel.logo !== c.hotel.logo) extra.push(doc.hotel.logo ? 'new logo' : 'logo removed');
      if (doc.transfers && !c.transfers) extra.push('transfer prices now kept here');
      else if (doc.transfers && c.transfers) for (const d of doc.transfers) { const o = c.transfers.find(x => x.id === d.id); if (o && o.price !== d.price) extra.push(`${d.dest} ${rp(o.price)} → ${rp(d.price)}`); else if (!o) extra.push(`new destination ${d.dest} ${rp(d.price)}`); }
      for (const [k, what] of [['requests', 'request types'], ['apps', 'app tiles'], ['payments', 'payment methods']]) if (doc[k] && !c[k]) extra.push(what + ' now kept here');
      if (doc.requests && c.requests) for (const r of doc.requests.items) { const o = c.requests.items.find(x => x.id === r.id), pr = v => (v ? rp(v) : 'free');
        if (o && o.price !== r.price) extra.push(`${r.title} ${pr(o.price)} → ${pr(r.price)}`); else if (!o && r.price) extra.push(`new request ${r.title} ${rp(r.price)}`); }
      if (doc.upsells && !c.upsells) extra.push('late check-out and upgrades now offered');
      else if (doc.upsells && c.upsells) {
        for (const l of doc.upsells.late) { const o = c.upsells.late.find(x => x.id === l.id); if (o && o.price !== l.price) extra.push(`late check-out ${l.until} ${rp(o.price)} → ${rp(l.price)}`); else if (!o) extra.push(`new late check-out ${l.until} ${rp(l.price)}`); }
        for (const r of doc.upsells.upgrades) { const o = c.upsells.upgrades.find(x => x.id === r.id); if (o && o.price !== r.price) extra.push(`${r.name} ${rp(o.price)} → ${rp(r.price)} a night`); else if (!o) extra.push(`new upgrade ${r.name} ${rp(r.price)} a night`); }
      }
      return { ok: true, content: commit(doc, 'Changed ' + parts.map(k => PART[k]).join(', ') + (extra.length ? ' (' + extra.join(', ') + ')' : ''), by) };
    }
    if (op.op === 'restore') {
      const s = snapshot(op.rev); if (!s || !s.content) return err(404, 'That version is no longer kept.');
      const { doc } = normalize(s.content); doc.hotel.logo = imgFile(doc.hotel.logo) ? doc.hotel.logo : '';
      return { ok: true, content: commit(doc, `Put back version ${op.rev}`, by) };
    }
    return err(400, 'bad request');
  }
  // ids change nothing a guest sees
  function strip(v) { return JSON.parse(JSON.stringify(v, (k, x) => (k === 'id' ? undefined : x))); }

  // What a TV gets: only what it shows. clientRev: the revision the TV already has ({same:true} then).
  function tvView(clientRev) {
    const c = current(); if (!c) return null;
    if (clientRev !== undefined && +clientRev === c.rev) return { rev: c.rev, same: true };
    let requests;
    if (c.requests) {   // groups go by name on the TV; a group with nothing to show is left out
      const items = c.requests.items.filter(r => !r.hidden), gname = Object.fromEntries(c.requests.groups.map(g => [g.id, g.name]));
      requests = { groups: c.requests.groups.filter(g => items.some(r => r.group === g.id)).map(g => [g.name, g.nameId]),
        items: items.map(({ id, hidden, group, price, ...r }) => ({ ...r, group: gname[group], ...(price ? { price } : {}) })) };
    }
    return { rev: c.rev, hotel: c.hotel, wifi: c.wifi, welcome: c.welcome, hours: c.hours,
      promos: c.promos.filter(p => !p.hidden).map(({ id, hidden, ...p }) => p),
      tabs: c.tabs.filter(t => t.items.length || t.trains).map(({ id, ...t }) => t),
      ...(c.transfers ? { transfers: c.transfers.filter(d => !d.hidden).map(({ id, hidden, ...d }) => d) } : {}),
      ...(requests ? { requests } : {}),
      ...(c.apps ? { apps: c.apps.filter(a => !a.hidden).map(a => ({ label: a.label, pkg: a.pkg, input: a.open === 'live' ? '@live' : a.input })) } : {}),
      ...(c.payments ? { payments: c.payments.filter(m => !m.hidden).map(({ hidden, ...m }) => ({ ...m, group: PAY_GROUP[m.method] })) } : {}),
      ...((u => (u ? { upsells: { checkout: u.checkout, late: u.late.map(({ until, price }) => ({ until, price })), upgrades: u.upgrades.map(({ id, hidden, ...r }) => r) } } : {}))(upsellOffers(c))) };
  }
  // the late check-out times and room upgrades the TVs offer (the hidden ones left out), or null when none is offered
  function upsellOffers(c = current()) {
    const u = c && c.upsells; if (!u) return null;
    const late = u.late.filter(x => !x.hidden), upgrades = u.upgrades.filter(x => !x.hidden);
    return late.length || upgrades.length ? { checkout: u.checkout, late, upgrades } : null;
  }
  // the parts a hotel that started before they existed does not keep here yet: what the editor offers to start them from (the page's built-in lists)
  function starts() {
    const c = current(), s = c && (!c.requests || !c.apps || !c.payments) ? sample() : null; if (!s) return null;
    return { requests: c.requests ? null : s.requests, apps: c.apps ? null : s.apps, payments: c.payments ? null : s.payments };
  }
  // the payment methods the TVs may use: null while not kept here (then every known one, as before)
  function payMethods() {
    const c = current(); return c && c.payments ? new Set(c.payments.filter(m => !m.hidden).map(m => m.method)) : null;
  }
  // the price staff put on a request type (written on the request; a request is not billed), or 0
  function requestPrice(title) {
    const c = current(), r = c && c.requests && c.requests.items.find(x => !x.hidden && !x.kind && x.title === title);
    return r && r.price ? r.price : 0;
  }
  // the transfer prices the server bills: null while they are not kept here (then transfer.json, or the TV's own price, as before)
  function transferPrices() {
    const c = current(); if (!c || !c.transfers) return null;
    return Object.fromEntries(c.transfers.filter(d => !d.hidden).map(d => [d.dest, d.price]));
  }
  return { current, apply, saveLogo, imgFile, history, tvView, normalize, hasContent: () => !!current(), sample, transferStart, transferPrices, starts, payMethods, requestPrice, upsellOffers };
}
