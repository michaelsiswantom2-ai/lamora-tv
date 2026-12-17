// Guest stays: who is in which room, and from when to when. The front desk keeps them on /staff/rooms (or imports the in-house list);
// each TV asks for its own room's stay (GET /guest) and shows the guest's name, language, welcome text and departure-day offers.
// At check-out the TV forgets the guest by itself (name, cart, Do Not Disturb, theme, language, messages). No dependencies.
//
// db.rooms[room] = { dnd, dndAt, stay: {id, guest, sal, lang, arrive, depart, msg, at, by} | undefined, outAt, signout: {at} | undefined, reload: n,
//                    xco: the guest's express check-out from the TV, waiting for the front desk (bill.mjs) | undefined }
import crypto from 'node:crypto';

export const ROOM_RE = /^[A-Za-z0-9._-]{1,20}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = s => typeof s === 'string' && DATE_RE.test(s) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const cleanName = v => clean(v, 60).replace(/[^\p{L}\p{N} .'’-]/gu, '').replace(/\s+/g, ' ').trim();   // what the TV can show safely; no markup characters
const cleanSal = v => clean(v, 12).replace(/[^\p{L}. ]/gu, '').trim();
const newId = () => crypto.randomBytes(6).toString('hex');

/** Read the fields of a stay from a request body. `base` is the stay being edited (only the fields present change). Returns {stay} or {error}. */
export function parseStay(o, { today, base = null, nowIso, by = 'staff' }) {
  if (!o || typeof o !== 'object') return { error: 'bad request' };
  const s = base ? { ...base } : { id: newId(), guest: '', sal: '', lang: '', arrive: today, depart: '', msg: '', at: nowIso, by };
  if ('guest' in o) s.guest = cleanName(o.guest);
  if ('sal' in o) s.sal = cleanSal(o.sal);
  if ('lang' in o) { if (!['', 'en', 'id'].includes(o.lang)) return { error: 'language must be en or id' }; s.lang = o.lang; }
  if ('msg' in o) s.msg = clean(o.msg, 200);
  if ('arrive' in o) { if (o.arrive === '' || o.arrive == null) s.arrive = base ? base.arrive : today; else if (!validDate(o.arrive)) return { error: 'arrival date must look like 2026-12-03' }; else s.arrive = o.arrive; }
  if ('depart' in o) { if (o.depart === '' || o.depart == null) s.depart = ''; else if (!validDate(o.depart)) return { error: 'departure date must look like 2026-12-03' }; else s.depart = o.depart; }
  if (!s.guest) return { error: 'the guest name is needed' };
  if (s.depart && s.depart < s.arrive) return { error: 'the departure date is before the arrival date' };
  if (!base && s.depart && s.depart < today) return { error: 'the departure date is in the past' };
  return { stay: s };
}

/** What a TV may know about its stay. */
export const stayForTv = s => (s ? { id: s.id, guest: s.guest, sal: s.sal, lang: s.lang, arrive: s.arrive, depart: s.depart, msg: s.msg } : null);

/** Start a stay in a room (replaces the previous guest: the room is checked out first). */
export function checkIn(db, room, stay) {
  const r = (db.rooms[room] ||= {});
  r.stay = stay; r.dnd = false; r.dndAt = stay.at; db.staysOn = true; delete r.xco;   // a sign-out still waiting from the previous guest stays: the worker must clear that guest's streaming accounts
  if (r.outAt === undefined) r.outAt = '';
  return r;
}

/** End the stay: the TV clears the guest, Do Not Disturb is off, and the room waits for the streaming apps to be signed out (tools/signout-worker.sh). */
export function checkOut(db, room, nowIso) {
  const r = (db.rooms[room] ||= {});
  const had = r.stay || null;
  if (r.xco) {                                                         // an express check-out the guest asked for on the TV is answered by this check-out
    const q = (db.requests || []).find(x => x.id === r.xco.req);
    if (q && q.status !== 'done') { q.status = 'done'; q.updated = nowIso; }
    delete r.xco;
  }
  delete r.stay; r.dnd = false; r.dndAt = nowIso; r.outAt = nowIso; r.signout = { at: nowIso }; db.staysOn = true;
  return had;
}

/** The earliest time a message must have been written to be shown to the room's current (or next) guest. */
export const messageCut = r => (r && (r.stay ? r.stay.at : r.outAt)) || '';

// ---------- the in-house list (an export from the PMS, or typed in): room, guest, salutation, arrival, departure, language ----------
const COLS = ['room', 'guest', 'sal', 'arrive', 'depart', 'lang'];
const HEAD = { room: 'room', kamar: 'room', guest: 'guest', name: 'guest', nama: 'guest', salutation: 'sal', sal: 'sal', title: 'sal', arrive: 'arrive', arrival: 'arrive', checkin: 'arrive', 'check-in': 'arrive', depart: 'depart', departure: 'depart', checkout: 'depart', 'check-out': 'depart', lang: 'lang', language: 'lang', bahasa: 'lang' };
export function parseList(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean).slice(0, 1000);
  if (!lines.length) return [];
  const first = lines[0], delim = first.includes('\t') ? '\t' : (first.split(';').length > first.split(',').length ? ';' : ',');
  const split = line => { const out = []; let cur = '', q = false; for (let i = 0; i < line.length; i++) { const c = line[i]; if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; } else if (c === '"') q = true; else if (c === delim) { out.push(cur.trim()); cur = ''; } else cur += c; } out.push(cur.trim()); return out; };
  let cols = COLS, start = 0;
  const h = split(first).map(x => HEAD[x.toLowerCase().replace(/[\s_]/g, '')]);
  if (h.includes('room') && h.includes('guest')) { cols = h; start = 1; }   // a header line names the columns, in any order
  return lines.slice(start).map((line, i) => { const c = split(line), row = { line: start + i + 1 }; cols.forEach((k, j) => { if (k) row[k] = c[j] ?? ''; }); return row; });
}

/** A PMS may write the language as EN, English, ID, Indonesia, Indonesian, Bahasa: anything else leaves the choice to the guest. */
export const listLang = v => { const x = String(v || '').trim().toLowerCase(); return /^en/.test(x) ? 'en' : /^(id|ind|bah)/.test(x) ? 'id' : ''; };

/** Work out (and, unless dry, do) what an in-house list changes. Returns {rows:[{line, room, action, note}], summary}. */
export function applyList(db, rows, { today, nowIso, known, closeOthers = false, dry = false, by = 'staff' }) {
  const out = [], listed = new Set(), sum = { checkedIn: 0, updated: 0, same: 0, checkedOut: 0, errors: 0 };
  for (const x of rows.slice(0, 1000)) {
    const room = clean(x.room, 20), res = { line: x.line, room, action: 'error', note: '' };
    out.push(res);
    if (!ROOM_RE.test(room)) { res.note = 'not a room number'; sum.errors++; continue; }
    if (!known.has(room)) { res.note = 'no TV is set up for this room'; sum.errors++; continue; }
    if (listed.has(room)) { res.note = 'room is on the list twice'; sum.errors++; continue; }
    listed.add(room);
    const r = db.rooms[room] || {}, body = {};
    for (const k of ['guest', 'sal', 'lang', 'arrive', 'depart']) if (k in x) body[k] = x[k];             // a column that is not in the list leaves that detail as it is
    if ('lang' in body) body.lang = listLang(body.lang);
    const same = r.stay && r.stay.guest === cleanName(x.guest);
    const p = parseStay(body, { today, base: same ? r.stay : null, nowIso, by });
    if (p.error) { res.note = p.error; sum.errors++; continue; }
    if (same) {
      const ch = ['sal', 'lang', 'arrive', 'depart'].some(k => p.stay[k] !== r.stay[k]);
      res.action = ch ? 'update' : 'same'; ch ? sum.updated++ : sum.same++;
      if (!dry && ch) { r.stay = p.stay; db.rooms[room] = r; }
    } else {
      res.action = 'checkin'; res.note = r.stay ? 'replaces ' + r.stay.guest : ''; sum.checkedIn++;
      if (!dry) { if (r.stay) checkOut(db, room, nowIso); checkIn(db, room, p.stay); }   // same as the check-in route: the previous guest's streaming accounts still have to be signed out
    }
  }
  if (closeOthers) {
    for (const room of known) {
      if (listed.has(room) || !(db.rooms[room] && db.rooms[room].stay)) continue;
      out.push({ line: 0, room, action: 'checkout', note: 'not on the list: ' + db.rooms[room].stay.guest }); sum.checkedOut++;
      if (!dry) checkOut(db, room, nowIso);
    }
  }
  if (!dry && (sum.checkedIn || sum.updated || sum.checkedOut)) db.staysOn = true;
  return { rows: out, summary: sum };
}
