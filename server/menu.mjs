// The room-service menu: stored in data/menu.json, edited by F&B staff on the menu page (/staff/menu), read by the TVs (GET /menu).
// No dependencies. Every change is one small operation applied to the LATEST menu on the server, so two people editing at the
// same time do not overwrite each other. Every change also keeps a snapshot (the last 40), so a mistake can be undone.
//
// menu.json:  { rev, updated, cats:[{n, i}], items:[{id, name, cat, desc, price, icon, img, hidden, nameId, descId}], charges:[[label, rate, appliesToRunningTotal]] }
//   - the old hand-written form {"items":[{"name":"Tofu Salad","price":35000}]} still works (it is filled in on first read).
//   - name is what the TV, the kitchen and the orders call the item; id is what the editor uses, so renaming is safe.
//   - img is the file name of a picture in data/menu-img/ (a JPEG the editor page has already resized); served at /menu-img/<name>.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DEFAULT_CHARGES = [['Service charge', 0.1, 0], ['Tax', 0.1, 1]];   // hotel policy: 10% service, then 10% tax on (price + service) = 121%
const BAD_NAME = /^(__proto__|constructor|prototype)$/i;                  // would clash with the TV's translation table
const IMG_RE = /^[0-9a-f]{16}\.jpg$/;
const ID_RE = /^[0-9a-f]{8}$/;
const MAX_IMG = 150 * 1024, MAX_IMGS = 600, KEEP = 40, ORPHAN_MS = 3600e3;
const LEN = { name: 60, cat: 40, desc: 140, icon: 16, nameId: 60, descId: 140 };

const err = (status, error) => ({ ok: false, status, error });
const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const newId = () => crypto.randomBytes(4).toString('hex');
const fmt = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

// size of a baseline/progressive JPEG, or null when the bytes are not a complete, plain JPEG
export function jpegInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  if (buf[buf.length - 2] !== 0xff || buf[buf.length - 1] !== 0xd9) return null;
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    while (buf[i + 1] === 0xff) i++;
    const mk = buf[i + 1];
    if (mk === 0xd9 || mk === 0xda) return null;                           // end or scan data before any frame header
    if (mk === 0x01 || (mk >= 0xd0 && mk <= 0xd7)) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return null;
    if (mk === 0xc0 || mk === 0xc1 || mk === 0xc2) {                      // baseline, extended, progressive
      if (i + 9 > buf.length || buf[i + 4] !== 8) return null;
      return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    }
    if (mk >= 0xc3 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) return null;   // lossless, arithmetic: not for a TV
    i += 2 + len;
  }
  return null;
}

export function createMenu({ dataDir, now = () => new Date().toISOString(), samplePath = null }) {
  const file = path.join(dataDir, 'menu.json'), histDir = path.join(dataDir, 'menu-history'), imgDir = path.join(dataDir, 'menu-img');
  fs.mkdirSync(histDir, { recursive: true }); fs.mkdirSync(imgDir, { recursive: true });

  // ---- reading ----
  function normalize(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) return null;
    const items = [], seen = new Set(), ids = new Set();
    for (const x of raw.items) {
      if (!x || typeof x !== 'object') continue;
      const name = clean(x.name, LEN.name);
      if (!name || BAD_NAME.test(name) || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      let id = typeof x.id === 'string' && ID_RE.test(x.id) ? x.id : crypto.createHash('sha256').update(name).digest('hex').slice(0, 8);
      while (ids.has(id)) id = newId();
      ids.add(id);
      items.push({ id, name, cat: clean(x.cat, LEN.cat) || 'Other', desc: clean(x.desc, LEN.desc), price: Number.isInteger(x.price) && x.price >= 0 && x.price <= 1e7 ? x.price : 0,
        icon: clean(x.icon, LEN.icon), img: typeof x.img === 'string' && IMG_RE.test(x.img) ? x.img : '', hidden: !!x.hidden, nameId: clean(x.nameId, LEN.nameId), descId: clean(x.descId, LEN.descId) });
    }
    const cats = [];
    for (const c of Array.isArray(raw.cats) ? raw.cats : []) {
      const n = clean(typeof c === 'string' ? c : c && c.n, LEN.cat);
      if (n && !BAD_NAME.test(n) && !cats.some(k => k.n === n)) cats.push({ n, i: clean(typeof c === 'string' ? '' : c && c.i, LEN.cat) });
    }
    for (const it of items) if (!cats.some(c => c.n === it.cat)) cats.push({ n: it.cat, i: '' });
    const charges = Array.isArray(raw.charges) && raw.charges.length <= 5 && raw.charges.every(c => Array.isArray(c) && typeof c[0] === 'string' && Number.isFinite(c[1]) && c[1] >= 0 && c[1] <= 1)
      ? raw.charges.map(c => [clean(c[0], 40), c[1], c[2] ? 1 : 0]) : null;
    return { rev: Number.isInteger(raw.rev) && raw.rev >= 0 ? raw.rev : 0, updated: typeof raw.updated === 'string' ? raw.updated : '', cats, items, charges };
  }
  function current() { try { return normalize(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { return null; } }

  // ---- history, pictures ----
  const histFiles = () => { try { return fs.readdirSync(histDir).filter(f => /^\d{6}\.json$/.test(f)).sort(); } catch { return []; } };
  function history() {
    return histFiles().reverse().map(f => { try { const h = JSON.parse(fs.readFileSync(path.join(histDir, f), 'utf8')); return { rev: h.rev, at: h.at, by: h.by, summary: h.summary }; } catch { return null; } }).filter(Boolean);
  }
  function cleanupImages() {
    const used = new Set(), add = m => { for (const it of (m && m.items) || []) if (it.img) used.add(it.img); };
    add(current());
    for (const f of histFiles()) { try { add(JSON.parse(fs.readFileSync(path.join(histDir, f), 'utf8')).menu); } catch { /* skip */ } }
    for (const f of fs.readdirSync(imgDir)) {
      if (!IMG_RE.test(f) || used.has(f)) continue;
      try { if (Date.now() - fs.statSync(path.join(imgDir, f)).mtimeMs > ORPHAN_MS) fs.unlinkSync(path.join(imgDir, f)); } catch { /* skip */ }   // an hour of grace: a photo just uploaded is not attached yet
    }
  }
  function commit(m, summary, by) {
    const prev = current();
    m.rev = (prev ? prev.rev : 0) + 1; m.updated = now();
    if (!m.charges) m.charges = prev && prev.charges ? prev.charges : DEFAULT_CHARGES;
    const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(m, null, 1)); fs.renameSync(tmp, file);
    fs.writeFileSync(path.join(histDir, String(m.rev).padStart(6, '0') + '.json'), JSON.stringify({ rev: m.rev, at: m.updated, by, summary, menu: m }));
    for (const f of histFiles().slice(0, -KEEP)) { try { fs.unlinkSync(path.join(histDir, f)); } catch { /* skip */ } }
    cleanupImages();
    return m;
  }
  function savePhoto(b64) {
    if (typeof b64 !== 'string' || !b64) return err(400, 'No picture was sent.');
    if (b64.length > Math.ceil(MAX_IMG * 1.4)) return err(413, 'The picture is too big. Use a smaller picture.');
    const buf = Buffer.from(b64, 'base64');
    if (!buf.length || buf.length > MAX_IMG) return err(413, 'The picture is too big. Use a smaller picture.');
    const d = jpegInfo(buf);
    if (!d) return err(400, 'That is not a JPEG picture.');
    if (d.w < 160 || d.h < 80 || d.w > 1280 || d.h > 1280) return err(400, 'The picture must be between 160x80 and 1280x1280 pixels.');
    const name = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16) + '.jpg', p = path.join(imgDir, name);
    if (!fs.existsSync(p)) {
      if (fs.readdirSync(imgDir).filter(f => IMG_RE.test(f)).length >= MAX_IMGS) return err(507, 'Too many pictures stored. Delete unused items first.');
      const tmp = p + '.tmp'; fs.writeFileSync(tmp, buf); fs.renameSync(tmp, p);
    } else { const t = new Date(); fs.utimesSync(p, t, t); }
    return { ok: true, img: name };
  }
  const imgFile = name => (typeof name === 'string' && IMG_RE.test(name) && fs.existsSync(path.join(imgDir, name)) ? path.join(imgDir, name) : null);

  // ---- changes ----
  function apply(op, by = 'staff') {
    if (!op || typeof op !== 'object') return err(400, 'bad request');
    let m = current();
    if (op.op === 'start') {
      if (m) return err(409, 'There is already a menu.');
      if (op.from === 'sample') {
        let raw = null; try { raw = JSON.parse(fs.readFileSync(samplePath, 'utf8')); } catch { /* none */ }
        m = normalize(raw); if (!m) return err(404, 'The sample menu file is missing.');
        m.rev = 0; return { ok: true, renamed: [], removed: [], menu: commit(m, 'Started with the sample menu', by) };
      }
      return { ok: true, renamed: [], removed: [], menu: commit({ rev: 0, cats: [], items: [], charges: null }, 'Started an empty menu', by) };
    }
    if (!m) return err(409, 'There is no menu yet. Start one first.');
    const out = { ok: true, renamed: [], removed: [] };
    let summary = '';
    switch (op.op) {
      case 'item': {
        const f = op.item && typeof op.item === 'object' ? op.item : {};
        const old = typeof f.id === 'string' ? m.items.find(x => x.id === f.id) : null;
        if (f.id && !old) return err(404, 'That item no longer exists. Reload the page.');
        const next = old ? { ...old } : { id: newId(), name: '', cat: '', desc: '', price: 0, icon: '', img: '', hidden: false, nameId: '', descId: '' };
        for (const k of ['name', 'cat', 'desc', 'icon', 'nameId', 'descId']) if (k in f) next[k] = clean(f[k], LEN[k]);
        if ('price' in f) { if (!Number.isInteger(f.price) || f.price < 0 || f.price > 1e7) return err(400, 'The price must be a whole number of rupiah, from 0 to 10,000,000.'); next.price = f.price; }
        if ('hidden' in f) next.hidden = !!f.hidden;
        if ('img' in f) {
          if (!f.img) next.img = '';
          else if (!imgFile(f.img)) return err(400, 'That picture was not found. Upload it again.');
          else next.img = f.img;
        }
        if (!next.name) return err(400, 'The item needs a name.');
        if (BAD_NAME.test(next.name)) return err(400, 'Please choose another name.');
        if (m.items.some(x => x.id !== next.id && x.name.toLowerCase() === next.name.toLowerCase())) return err(409, 'Another item already has this name.');
        if (!next.cat || !m.cats.some(c => c.n === next.cat)) return err(400, 'Pick a category for the item.');
        if (!old) { m.items.push(next); summary = `Added "${next.name}" (Rp ${fmt(next.price)})`; }
        else {
          const ch = [];
          if (old.name !== next.name) { ch.push(`name "${old.name}" → "${next.name}"`); out.renamed.push([old.name, next.name]); }
          if (old.price !== next.price) ch.push(`price Rp ${fmt(old.price)} → Rp ${fmt(next.price)}`);
          if (old.cat !== next.cat) ch.push(`category ${old.cat} → ${next.cat}`);
          if (old.hidden !== next.hidden) ch.push(next.hidden ? 'hidden from the TV' : 'shown on the TV');
          if (old.img !== next.img) ch.push(next.img ? 'picture changed' : 'picture removed');
          if (old.desc !== next.desc || old.icon !== next.icon || old.nameId !== next.nameId || old.descId !== next.descId) ch.push('text changed');
          if (!ch.length) return { ok: true, menu: m, unchanged: true, renamed: [], removed: [] };
          summary = `Changed "${next.name}": ${ch.join(', ')}`;
          Object.assign(old, next);
        }
        break;
      }
      case 'delete': {
        const it = m.items.find(x => x.id === op.id); if (!it) return err(404, 'That item no longer exists. Reload the page.');
        m.items = m.items.filter(x => x !== it); out.removed.push(it.name); summary = `Deleted "${it.name}"`;
        break;
      }
      case 'move': {
        const i = m.items.findIndex(x => x.id === op.id); if (i < 0) return err(404, 'That item no longer exists. Reload the page.');
        const d = op.dir === -1 ? -1 : op.dir === 1 ? 1 : 0; if (!d) return err(400, 'bad request');
        let j = i + d; while (j >= 0 && j < m.items.length && m.items[j].cat !== m.items[i].cat) j += d;
        if (j < 0 || j >= m.items.length) return { ok: true, menu: m, unchanged: true, renamed: [], removed: [] };
        [m.items[i], m.items[j]] = [m.items[j], m.items[i]]; summary = `Moved "${m.items[j].name}" ${d < 0 ? 'up' : 'down'}`;
        break;
      }
      case 'cat-add': {
        const n = clean(op.name, LEN.cat); if (!n || BAD_NAME.test(n)) return err(400, 'The category needs a name.');
        if (m.cats.some(c => c.n.toLowerCase() === n.toLowerCase())) return err(409, 'That category already exists.');
        m.cats.push({ n, i: clean(op.i, LEN.cat) }); summary = `Added category "${n}"`;
        break;
      }
      case 'cat-rename': {
        const c = m.cats.find(x => x.n === op.from); if (!c) return err(404, 'That category no longer exists. Reload the page.');
        const n = clean(op.to ?? op.from, LEN.cat); if (!n || BAD_NAME.test(n)) return err(400, 'The category needs a name.');
        if (m.cats.some(x => x !== c && x.n.toLowerCase() === n.toLowerCase())) return err(409, 'That category already exists.');
        const i = 'i' in op ? clean(op.i, LEN.cat) : c.i;
        if (c.n === n && c.i === i) return { ok: true, menu: m, unchanged: true, renamed: [], removed: [] };
        for (const it of m.items) if (it.cat === c.n) it.cat = n;
        summary = c.n !== n ? `Renamed category "${c.n}" → "${n}"` : `Changed the Indonesian name of category "${n}"`;
        c.n = n; c.i = i;
        break;
      }
      case 'cat-move': {
        const i = m.cats.findIndex(x => x.n === op.name), d = op.dir === -1 ? -1 : op.dir === 1 ? 1 : 0;
        if (i < 0) return err(404, 'That category no longer exists. Reload the page.');
        if (!d || i + d < 0 || i + d >= m.cats.length) return { ok: true, menu: m, unchanged: true, renamed: [], removed: [] };
        [m.cats[i], m.cats[i + d]] = [m.cats[i + d], m.cats[i]]; summary = `Moved category "${op.name}" ${d < 0 ? 'up' : 'down'}`;
        break;
      }
      case 'cat-delete': {
        const c = m.cats.find(x => x.n === op.name); if (!c) return err(404, 'That category no longer exists. Reload the page.');
        const n = m.items.filter(x => x.cat === c.n).length;
        if (n) return err(409, `The category "${c.n}" still has ${n} item${n > 1 ? 's' : ''}. Move or delete them first.`);
        m.cats = m.cats.filter(x => x !== c); summary = `Deleted category "${c.n}"`;
        break;
      }
      case 'restore': {
        let h = null; try { h = JSON.parse(fs.readFileSync(path.join(histDir, String(+op.rev).padStart(6, '0') + '.json'), 'utf8')); } catch { /* none */ }
        const snap = h && normalize(h.menu); if (!snap) return err(404, 'That version is no longer stored.');
        const was = m; m = snap; m.charges = was.charges;                      // the charges (service, tax) are not part of a restore
        for (const it of was.items) { const back = m.items.find(x => x.id === it.id); if (!back) out.removed.push(it.name); else if (back.name !== it.name) out.renamed.push([it.name, back.name]); }
        summary = `Restored version ${h.rev} (${h.at.slice(0, 16).replace('T', ' ')} UTC)`;
        break;
      }
      default: return err(400, 'bad request');
    }
    out.menu = commit(m, summary, by);
    return out;
  }

  // ---- what the TV gets: only the dishes that are shown, in category order, with the service and tax rules the server bills with ----
  function tvView(clientRev) {
    const m = current(); if (!m) return null;
    if (clientRev !== undefined && +clientRev === m.rev) return { rev: m.rev, same: true };
    const order = new Map(m.cats.map((c, i) => [c.n, i]));
    const items = m.items.filter(x => !x.hidden).map((x, k) => [x, k]).sort((a, b) => order.get(a[0].cat) - order.get(b[0].cat) || a[1] - b[1]).map(([x]) => {
      const o = { n: x.name, c: x.cat, d: x.desc, p: x.price };
      if (x.icon) o.i = x.icon; if (x.img) o.m = x.img; if (x.nameId) o.ni = x.nameId; if (x.descId) o.di = x.descId;
      return o;
    });
    return { rev: m.rev, cats: m.cats.filter(c => items.some(x => x.c === c.n)).map(c => (c.i ? { n: c.n, i: c.i } : { n: c.n })), items, ...(m.charges ? { charges: m.charges } : {}) };
  }
  return { current, apply, savePhoto, imgFile, history, tvView, normalize, hasMenu: () => !!current(), DEFAULT_CHARGES };
}
