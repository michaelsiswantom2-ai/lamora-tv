// Hotel content shown on every TV: the hotel's facts (phone, WhatsApp, Wi-Fi sign-in, kitchen hours…), the Home screen promotions,
// the Hotel Info tabs and the airport/station transfer prices. Stored in data/content.json, edited by staff on /staff/content,
// read by the TVs (GET /content). No dependencies.
//
// Before content.json exists, the TVs use what is built into the page (CONFIG in web/index.html). The editor starts the file from
// content.example.json, which is that same built-in content, so nothing changes on the TVs until staff change something.
//
// Each save replaces ONE section (facts, promos, tabs or transfers). The editor sends the section as it was when the page loaded
// ("was"); if someone else has changed that section since, the save is refused instead of overwriting their change.
// Every save keeps a snapshot (the last 40) with who made it and a one-line summary, so a mistake can be undone.
//
// content.json: { rev, updated,
//   facts:     { tel, ext, wa, orderWa, reqWa, addr, web, ig, emergency, hospital, ssid, portalUser, portalPass, reviewUrl, kitchenOpen, kitchenClose, eta },
//   promos:    [{ id, title, titleId, text, textId, dept, action:'request'|'transfer', req, when:'always'|'eve', hidden }],
//   tabs:      [{ id, name, nameId, trains, items:[{ id, title, titleId, text, textId, map }] }],
//   transfers: [{ id, dest, destId, price, hidden }] }
// The *Id fields are the Bahasa Indonesia text; empty means "use the TV's own translation, or show the English".
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const KEEP = 40;
const ID_RE = /^[0-9a-f]{8}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const BAD = /^(__proto__|constructor|prototype)$/i;                  // would clash with the TV's translation table
export const SECTIONS = ['facts', 'promos', 'tabs', 'transfers'];
export const FACTS = {                                                // field: [label for staff and history, max length]
  tel: ['Telephone', 30], ext: ['Front desk extension', 8], wa: ['WhatsApp (reception)', 16], orderWa: ['WhatsApp for room-service orders', 16], reqWa: ['WhatsApp for requests', 16],
  addr: ['Address', 120], web: ['Website', 60], ig: ['Instagram', 40], emergency: ['Emergency number', 8], hospital: ['Nearest hospital', 60],
  ssid: ['Wi-Fi network name', 40], portalUser: ['Wi-Fi sign-in username', 40], portalPass: ['Wi-Fi sign-in password', 40], reviewUrl: ['Review page link', 300],
  kitchenOpen: ['Kitchen opens', 5], kitchenClose: ['Kitchen closes', 5], eta: ['Delivery time shown to guests', 30],
};
const LIMIT = { promos: 12, tabs: 10, items: 20, transfers: 12 };
const LEN = { title: 60, text: 300, dept: 30, req: 60, name: 40, dest: 60 };

const err = (status, error) => ({ ok: false, status, error });
const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[ \t]+/g, ' ').trim().slice(0, max) : '');
const newId = () => crypto.randomBytes(4).toString('hex');
const rp = n => 'Rp ' + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- checking one section. Returns {value} or {error}: a message staff can act on. ----
function checkFacts(raw) {
  if (!raw || typeof raw !== 'object') return { error: 'bad request' };
  const f = {};
  for (const [k, [label, max]] of Object.entries(FACTS)) f[k] = clean(raw[k], max);
  for (const k of ['wa', 'orderWa', 'reqWa']) {
    f[k] = clean(typeof raw[k] === 'string' ? raw[k].replace(/[\s+\-().]/g, '') : '', 40);   // spaces, +, dashes and brackets removed before the length check
    if (f[k] && !/^\d{8,15}$/.test(f[k])) return { error: `${FACTS[k][0]}: use the number with the country code and digits only, for example 6281234567890.` };
    if (f[k].startsWith('0')) return { error: `${FACTS[k][0]}: start with the country code (62), not 0.` };
  }
  if (!f.wa) return { error: 'The reception WhatsApp number is needed: the TV offers it when the hotel system is down.' };
  if (!/^[0-9*#]{1,8}$/.test(f.ext)) return { error: 'Front desk extension: digits only, for example 0 or 101.' };
  if (f.emergency && !/^\d{2,8}$/.test(f.emergency)) return { error: 'Emergency number: digits only, for example 112.' };
  if (f.reviewUrl && !/^https:\/\/[^\s<>"]+$/.test(f.reviewUrl)) return { error: 'Review page link: it must start with https://' };
  if (!TIME_RE.test(f.kitchenOpen) || !TIME_RE.test(f.kitchenClose)) return { error: 'Kitchen hours: use 24-hour times such as 06:30 and 22:30.' };
  if (!f.ssid) return { error: 'The Wi-Fi network name is needed.' };
  return { value: f };
}
function ids(list) { const seen = new Set(); return x => { let id = typeof x.id === 'string' && ID_RE.test(x.id) && !seen.has(x.id) ? x.id : newId(); while (seen.has(id)) id = newId(); seen.add(id); return id; }; }
function checkPromos(raw) {
  if (!Array.isArray(raw)) return { error: 'bad request' };
  if (raw.length > LIMIT.promos) return { error: `At most ${LIMIT.promos} promotions.` };
  const id = ids(), out = [];
  for (const [i, x] of raw.entries()) {
    if (!x || typeof x !== 'object') return { error: 'bad request' };
    const p = { id: id(x), title: clean(x.title, LEN.title), titleId: clean(x.titleId, LEN.title), text: clean(x.text, LEN.text), textId: clean(x.textId, LEN.text),
      dept: clean(x.dept, LEN.dept), action: x.action === 'transfer' ? 'transfer' : 'request', req: clean(x.req, LEN.req), when: x.when === 'eve' ? 'eve' : 'always', hidden: !!x.hidden };
    const n = `Promotion ${i + 1}`;
    if (!p.title) return { error: `${n} needs a title.` };
    if (BAD.test(p.title) || BAD.test(p.text)) return { error: `${n}: please choose another title.` };
    if (p.action === 'request') {
      if (!p.req) p.req = p.title;
      if (!p.dept) return { error: `"${p.title}": choose which team receives the guest's request.` };
    } else { p.req = ''; p.dept = p.dept || 'Transport'; }
    out.push(p);
  }
  return { value: out };
}
function checkTabs(raw) {
  if (!Array.isArray(raw)) return { error: 'bad request' };
  if (!raw.length) return { error: 'Hotel Info needs at least one tab.' };
  if (raw.length > LIMIT.tabs) return { error: `At most ${LIMIT.tabs} tabs.` };
  const tid = ids(), iid = ids(), out = [], names = new Set();
  for (const t of raw) {
    if (!t || typeof t !== 'object' || !Array.isArray(t.items)) return { error: 'bad request' };
    const tab = { id: tid(t), name: clean(t.name, LEN.name), nameId: clean(t.nameId, LEN.name), trains: !!t.trains, items: [] };
    if (!tab.name || BAD.test(tab.name)) return { error: 'Every tab needs a name.' };
    if (names.has(tab.name.toLowerCase())) return { error: `Two tabs are called "${tab.name}".` };
    names.add(tab.name.toLowerCase());
    if (t.items.length > LIMIT.items) return { error: `"${tab.name}": at most ${LIMIT.items} entries.` };
    for (const x of t.items) {
      if (!x || typeof x !== 'object') return { error: 'bad request' };
      const it = { id: iid(x), title: clean(x.title, LEN.title), titleId: clean(x.titleId, LEN.title), text: clean(x.text, LEN.text), textId: clean(x.textId, LEN.text), map: !!x.map };
      if (!it.title || BAD.test(it.title) || BAD.test(it.text)) return { error: `"${tab.name}": every entry needs a title.` };
      tab.items.push(it);
    }
    if (!tab.items.length && !tab.trains) return { error: `"${tab.name}" has no entries. Add one or delete the tab.` };
    out.push(tab);
  }
  if (out.filter(t => t.trains).length > 1) return { error: 'Only one tab can show the train times.' };
  return { value: out };
}
function checkTransfers(raw) {
  if (!Array.isArray(raw)) return { error: 'bad request' };
  if (raw.length > LIMIT.transfers) return { error: `At most ${LIMIT.transfers} destinations.` };
  const id = ids(), out = [], names = new Set();
  for (const x of raw) {
    if (!x || typeof x !== 'object') return { error: 'bad request' };
    const d = { id: id(x), dest: clean(x.dest, LEN.dest), destId: clean(x.destId, LEN.dest), price: x.price, hidden: !!x.hidden };
    if (!d.dest || BAD.test(d.dest)) return { error: 'Every destination needs a name.' };
    if (names.has(d.dest.toLowerCase())) return { error: `"${d.dest}" is listed twice.` };
    names.add(d.dest.toLowerCase());
    if (!Number.isInteger(d.price) || d.price < 1000 || d.price > 1e7) return { error: `"${d.dest}": the price must be a whole number of rupiah, from 1,000 to 10,000,000.` };
    out.push(d);
  }
  return { value: out };
}
const CHECK = { facts: checkFacts, promos: checkPromos, tabs: checkTabs, transfers: checkTransfers };

// ---- one line for the history: what changed in a section ----
function listDiff(a, b, key, label, detail) {
  const ch = [], A = new Map(a.map(x => [x.id, x])), B = new Map(b.map(x => [x.id, x]));
  for (const x of b) if (!A.has(x.id)) ch.push(`added ${label} "${x[key]}"`);
  for (const x of a) if (!B.has(x.id)) ch.push(`deleted ${label} "${x[key]}"`);
  for (const x of b) { const o = A.get(x.id); if (o && !same(o, x)) ch.push(detail(o, x)); }
  if (!ch.length && !same(a.map(x => x.id), b.map(x => x.id))) ch.push(`changed the order of the ${label}s`);
  return ch;
}
function summarize(section, a, b) {
  let ch = [];
  if (section === 'facts') {
    for (const k of Object.keys(FACTS)) if (a[k] !== b[k]) ch.push(k === 'portalPass' ? 'Wi-Fi sign-in password changed' : `${FACTS[k][0]} "${a[k] || '-'}" → "${b[k] || '-'}"`);
    return 'Hotel facts: ' + ch.join(', ');
  }
  if (section === 'promos') ch = listDiff(a, b, 'title', 'promotion', (o, x) => `"${x.title}": ` + [o.title !== x.title && `renamed from "${o.title}"`, o.hidden !== x.hidden && (x.hidden ? 'hidden' : 'shown'), o.when !== x.when && (x.when === 'eve' ? 'now only before departure' : 'now always shown'), (o.text !== x.text || o.titleId !== x.titleId || o.textId !== x.textId || o.dept !== x.dept || o.req !== x.req || o.action !== x.action) && 'text changed'].filter(Boolean).join(', '));
  if (section === 'tabs') ch = listDiff(a, b, 'name', 'tab', (o, x) => `"${x.name}": ` + [o.name !== x.name && `renamed from "${o.name}"`, o.items.length !== x.items.length && `${x.items.length} entries (was ${o.items.length})`, o.trains !== x.trains && (x.trains ? 'shows train times' : 'no train times'), o.items.length === x.items.length && !same(o.items, x.items) && 'entries changed', o.nameId !== x.nameId && 'Indonesian name changed'].filter(Boolean).join(', '));
  if (section === 'transfers') ch = listDiff(a, b, 'dest', 'destination', (o, x) => `"${x.dest}": ` + [o.dest !== x.dest && `renamed from "${o.dest}"`, o.price !== x.price && `${rp(o.price)} → ${rp(x.price)}`, o.hidden !== x.hidden && (x.hidden ? 'hidden' : 'shown'), o.destId !== x.destId && 'Indonesian name changed'].filter(Boolean).join(', '));
  const name = { promos: 'Promotions', tabs: 'Hotel Info', transfers: 'Transfers' }[section];
  const s = name + ': ' + ch.join('; ');
  return s.length > 300 ? s.slice(0, 297) + '…' : s;
}

export function createContent({ dataDir, now = () => new Date().toISOString(), samplePath = null }) {
  const file = path.join(dataDir, 'content.json'), histDir = path.join(dataDir, 'content-history');
  fs.mkdirSync(histDir, { recursive: true });

  function normalize(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const c = { rev: Number.isInteger(raw.rev) && raw.rev >= 0 ? raw.rev : 0, updated: typeof raw.updated === 'string' ? raw.updated : '' };
    for (const s of SECTIONS) { const r = CHECK[s](raw[s]); if (r.error) return null; c[s] = r.value; }
    return c;
  }
  function current() { try { return normalize(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { return null; } }
  const histFiles = () => { try { return fs.readdirSync(histDir).filter(f => /^\d{6}\.json$/.test(f)).sort(); } catch { return []; } };
  function history() {
    return histFiles().reverse().map(f => { try { const h = JSON.parse(fs.readFileSync(path.join(histDir, f), 'utf8')); return { rev: h.rev, at: h.at, by: h.by, summary: h.summary }; } catch { return null; } }).filter(Boolean);
  }
  function commit(c, summary, by) {
    const prev = current();
    c.rev = (prev ? prev.rev : 0) + 1; c.updated = now();
    const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(c, null, 1)); fs.renameSync(tmp, file);
    fs.writeFileSync(path.join(histDir, String(c.rev).padStart(6, '0') + '.json'), JSON.stringify({ rev: c.rev, at: c.updated, by, summary, content: c }));
    for (const f of histFiles().slice(0, -KEEP)) { try { fs.unlinkSync(path.join(histDir, f)); } catch { /* skip */ } }
    return c;
  }

  function apply(op, by = 'staff') {
    if (!op || typeof op !== 'object') return err(400, 'bad request');
    let c = current();
    if (op.op === 'start') {
      if (c) return err(409, 'The hotel content has already been started.');
      let raw = null; try { raw = JSON.parse(fs.readFileSync(samplePath, 'utf8')); } catch { /* none */ }
      c = normalize(raw); if (!c) return err(404, 'The starting content file is missing.');
      return { ok: true, content: commit(c, 'Started from the content built into the TVs', by) };
    }
    if (!c) return err(409, 'The hotel content has not been started yet.');
    if (op.op === 'save') {
      if (!SECTIONS.includes(op.section)) return err(400, 'bad request');
      const was = CHECK[op.section](op.was);
      if (was.error || !same(was.value, c[op.section])) return err(409, 'Someone else changed this section a moment ago. Your change was not saved: reload the page and make it again.');
      const r = CHECK[op.section](op.value);
      if (r.error) return err(400, r.error);
      if (same(r.value, c[op.section])) return { ok: true, content: c, unchanged: true };
      const summary = summarize(op.section, c[op.section], r.value);
      c[op.section] = r.value;
      return { ok: true, content: commit(c, summary, by) };
    }
    if (op.op === 'restore') {
      let h = null; try { h = JSON.parse(fs.readFileSync(path.join(histDir, String(+op.rev).padStart(6, '0') + '.json'), 'utf8')); } catch { /* none */ }
      const snap = h && normalize(h.content); if (!snap) return err(404, 'That version is no longer stored.');
      return { ok: true, content: commit(snap, `Restored version ${h.rev} (${h.at.slice(0, 16).replace('T', ' ')} UTC)`, by) };
    }
    return err(400, 'bad request');
  }

  // Transfer prices the server bills with: only the destinations that are shown. null = no content yet (use transfer.json or the TV's price).
  function transferPrices() {
    const c = current(); if (!c) return null;
    return Object.fromEntries(c.transfers.filter(x => !x.hidden).map(x => [x.dest, x.price]));
  }

  // What the TVs get: short field names, hidden things left out, and one English → Indonesian table for the texts that have a translation.
  function tvView(clientRev) {
    const c = current(); if (!c) return null;
    if (clientRev !== undefined && +clientRev === c.rev) return { rev: c.rev, same: true };
    const id = {}, tr = (en, i) => { if (en && i && !BAD.test(en)) id[en] = i; };
    const f = c.facts, promo = [], promoEve = [];
    for (const p of c.promos) {
      if (p.hidden) continue;
      tr(p.title, p.titleId); tr(p.text, p.textId);
      (p.when === 'eve' ? promoEve : promo).push([p.title, p.text, p.dept, p.action === 'transfer' ? '@transfer' : p.req]);
    }
    const tabs = c.tabs.map(t => { tr(t.name, t.nameId); return [t.name, t.items.map(x => { tr(x.title, x.titleId); tr(x.text, x.textId); return x.map ? [x.title, x.text, 1] : [x.title, x.text]; }), t.trains ? 1 : 0]; });
    const transfer = c.transfers.filter(x => !x.hidden).map(x => { tr(x.dest, x.destId); return [x.dest, x.price]; });
    return { rev: c.rev,
      hotel: { tel: f.tel, ext: f.ext, wa: f.wa, orderWa: f.orderWa, reqWa: f.reqWa, addr: f.addr, web: f.web, ig: f.ig, emergency: f.emergency, hospital: f.hospital, ssid: f.ssid, portal: { user: f.portalUser, pass: f.portalPass }, reviewUrl: f.reviewUrl },
      kitchen: { open: f.kitchenOpen, close: f.kitchenClose }, eta: f.eta, promo, promoEve, tabs, transfer, id };
  }
  return { current, apply, history, tvView, transferPrices, normalize, hasContent: () => !!current() };
}
