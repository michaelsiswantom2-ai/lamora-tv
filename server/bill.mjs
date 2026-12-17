// The room bill and express check-out. No dependencies.
//
// A stay's bill is everything charged to the room during that stay, settled when the guest checks out. It is read from:
//   - orders paid "Charge to room" (payment 'bill'): room service and transfers; cancelled ones are left out
//   - db.charges: other charges the front desk adds on /staff/rooms (kind 'extra': minibar, laundry, a damaged towel...)
//   - db.upsells (the TV's upsell offers, when that feature is installed): only the ones the front desk confirmed
// Every source is stamped with the stay id, so a bill never shows the previous guest's charges. Amounts are whole rupiah with
// service charge and tax included. The room rate is not here: the front desk (the PMS) keeps it and settles it with the rest.
// A new source only needs to give lines of the same shape: { id, at, kind, label, labelId, amount }; the TV and the front desk
// show a line of any kind as it is.
//
// db.charges[i] = { id, at, room, stay, kind, label, labelId, amount, by, ref, void: {at, by} | undefined }
// db.rooms[room].xco = { id, at, stay, settle: 'deposit'|'desk', leave: 'HH:MM', total, req }   the guest's express check-out, waiting for the front desk
// db.checkouts[i] = { at, by, room, stay, guest, arrive, depart, total, lines, settled, express, asked }   one per check-out done on /staff/rooms
import crypto from 'node:crypto';

const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const label = v => clean(v, 60).replace(/[<>]/g, '');                  // shown on the TV and the staff pages as text; no markup characters
const newId = () => 'c' + crypto.randomBytes(6).toString('hex');
export const KIND_RE = /^[a-z][a-z0-9-]{1,23}$/;
export const MAX_AMOUNT = 100_000_000;
const OPEN = new Set(['new', 'preparing', 'ready']);

/** Add a charge to a stay's bill. Another feature passes its own kind and its record id as ref: the same kind + ref is never added twice. */
export function addCharge(db, o, nowIso) {
  if (!o || typeof o !== 'object') return { error: 'bad request' };
  const room = clean(o.room, 20), stay = clean(o.stay, 40), kind = o.kind || 'extra', ref = clean(o.ref, 40);
  if (!room || !stay) return { error: 'the room has no guest checked in' };
  if (!KIND_RE.test(kind)) return { error: 'bad kind' };
  const l = label(o.label); if (!l) return { error: 'Say what the charge is for.' };
  const amount = o.amount;
  if (!Number.isInteger(amount) || amount < 1 || amount > MAX_AMOUNT) return { error: 'The amount must be a whole number of rupiah, more than 0.' };
  db.charges ||= [];
  if (ref) { const old = db.charges.find(c => c.kind === kind && c.ref === ref && !c.void); if (old) return { charge: old, same: true }; }
  const charge = { id: newId(), at: nowIso, room, stay, kind, label: l, ...(label(o.labelId) ? { labelId: label(o.labelId) } : {}), amount, by: clean(o.by, 20) || 'staff', ...(ref ? { ref } : {}) };
  db.charges.push(charge);
  if (db.charges.length > 5000) db.charges = db.charges.slice(-5000);
  return { charge };
}

/** Take a charge off the bill (a mistake). It is kept, marked void, so the audit trail can still explain it. */
export function voidCharge(db, id, by, nowIso) {
  const c = (db.charges || []).find(x => x.id === id);
  if (!c) return { error: 'This charge no longer exists.' };
  if (!c.void) c.void = { at: nowIso, by: clean(by, 20) || 'staff' };
  return { charge: c };
}

/** The bill for one stay: lines oldest first, and the total. With no stay there is no bill. */
export function roomBill(db, room, stayId) {
  if (!stayId) return { lines: [], total: 0 };
  const lines = [];
  for (const o of db.orders || []) {
    if (o.room !== room || o.stay !== stayId || o.payment !== 'bill' || o.status === 'cancelled') continue;
    lines.push(o.type === 'food'
      ? { id: o.id, at: o.at, kind: 'food', label: 'Room service', items: (o.items || []).map(i => ({ name: i.name, qty: i.qty })), amount: o.total, ...(OPEN.has(o.status) ? { open: true } : {}) }
      : { id: o.id, at: o.at, kind: 'transfer', label: 'Transfer', dest: o.dest, date: o.date, time: o.time, amount: o.total, ...(OPEN.has(o.status) ? { open: true } : {}) });
  }
  for (const c of db.charges || []) {
    if (c.room !== room || c.stay !== stayId || c.void) continue;
    lines.push({ id: c.id, at: c.at, kind: c.kind, label: c.label, ...(c.labelId ? { labelId: c.labelId } : {}), amount: c.amount });
  }
  for (const u of db.upsells || []) {          // late check-out, room upgrade: on the bill once the front desk confirmed them
    if (!u || u.room !== room || u.stay !== stayId || u.status !== 'confirmed' || !Number.isInteger(u.amount)) continue;
    lines.push({ id: u.id, at: (u.answered && u.answered.at) || u.at, kind: u.kind === 'late' ? 'late-checkout' : clean(u.kind, 24) || 'upsell', label: label(u.label) || 'Stay extra', ...(label(u.labelId) ? { labelId: label(u.labelId) } : {}), amount: u.amount });
  }
  lines.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return { lines, total: lines.reduce((a, l) => a + (Number.isInteger(l.amount) ? l.amount : 0), 0) };
}

// ---------- express check-out: the guest asks on the TV, the front desk settles the bill and checks the room out ----------
export const SETTLE_TV = ['deposit', 'desk'];                 // what the guest can choose on the TV
// how the front desk records the settlement when it checks the room out
export const SETTLED = [['deposit', 'Deposit or card from check-in'], ['card', 'Card at the desk'], ['cash', 'Cash'], ['qris', 'QRIS'], ['company', 'Company or travel agent pays'], ['none', 'Nothing to pay']];
const SETTLE_TXT = { deposit: 'Use the deposit or the card from check-in', desk: 'Pays at the front desk' };
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const rp = n => 'Rp ' + Number(n || 0).toLocaleString('id-ID');

/** The guest's express check-out from the TV. Returns {xco, request} for a new one, {xco, same:true} for a retry, or {error, status}. */
export function askCheckout(db, room, o, { nowIso, guestTotal }) {
  const r = db.rooms[room] || {}, st = r.stay;
  if (!db.staysOn || !st) return { error: 'this room has no guest checked in', status: 409 };
  if (r.xco && r.xco.stay === st.id) return { xco: r.xco, same: true };
  if (!o || typeof o.id !== 'string' || !/^[a-z0-9]{6,40}$/.test(o.id)) return { error: 'bad id', status: 400 };
  if (!SETTLE_TV.includes(o.settle)) return { error: 'bad settle', status: 400 };
  if (!TIME_RE.test(o.leave || '')) return { error: 'bad time', status: 400 };
  const bill = roomBill(db, room, st.id);
  if (o.total !== bill.total) return { error: 'the bill changed', total: bill.total, status: 409 };   // the guest confirms the bill they see, never an older one
  const text = 'Leaving about ' + o.leave + ' · ' + SETTLE_TXT[o.settle] + ' · Bill ' + rp(bill.total) + ' (' + bill.lines.length + (bill.lines.length === 1 ? ' charge' : ' charges') + ') · Settle it on the Rooms page';
  const request = { id: o.id, at: nowIso, room, stay: st.id, guest: st.guest, title: 'Express check-out', dept: 'Front desk', text, status: 'new', xco: true };
  const xco = { id: o.id, at: nowIso, stay: st.id, settle: o.settle, leave: o.leave, total: bill.total, req: o.id };
  r.xco = xco; db.rooms[room] = r;
  if (!(db.requests || []).some(q => q.id === o.id)) (db.requests ||= []).push(request);   // the staff page lists it with the other requests (and beeps)
  return { xco, request };
}

/** The guest changed their mind on the TV. */
export function cancelCheckout(db, room, nowIso) {
  const r = db.rooms[room];
  if (!r || !r.xco) return { ok: true, none: true };
  closeRequest(db, r.xco.req, nowIso, 'Cancelled by the guest on the TV');
  delete r.xco;
  return { ok: true };
}

function closeRequest(db, id, nowIso, note) {
  const q = (db.requests || []).find(x => x.id === id);
  if (!q) return;
  q.status = 'done'; q.updated = nowIso;
  if (note && !q.text.endsWith(note)) q.text = (q.text ? q.text + ' · ' : '') + note;
}

/** What the TV is told about its express check-out. */
export const xcoForTv = (r, st) => (r && r.xco && st && r.xco.stay === st.id ? { at: r.xco.at, settle: r.xco.settle, leave: r.xco.leave } : null);

/** Before the room is checked out on /staff/rooms: record how the bill was settled, close the guest's request. Returns {record} or {error, status}. */
export function settleCheckout(db, room, o, { nowIso, by }) {
  const r = db.rooms[room] || {}, st = r.stay;
  if (!st) return { record: null };
  const bill = roomBill(db, room, st.id), x = r.xco && r.xco.stay === st.id ? r.xco : null;
  const settled = o && o.settled !== undefined && o.settled !== '' ? o.settled : '';
  if (settled && !SETTLED.some(s => s[0] === settled)) return { error: 'Choose how the bill was settled.', status: 400 };
  if (settled === 'none' && bill.total > 0) return { error: 'The bill is ' + rp(bill.total) + ': choose how it was settled.', status: 400 };
  if (o && o.total !== undefined && o.total !== bill.total) return { error: 'The bill changed while you were looking at it: it is now ' + rp(bill.total) + '. Check it again.', total: bill.total, status: 409 };
  const record = { at: nowIso, by, room, stay: st.id, guest: st.guest, arrive: st.arrive, depart: st.depart, total: bill.total, lines: bill.lines.length, settled, express: !!x, ...(x ? { asked: x.at, choice: x.settle } : {}) };
  (db.checkouts ||= []).push(record);
  if (db.checkouts.length > 2000) db.checkouts = db.checkouts.slice(-2000);
  if (x) closeRequest(db, x.req, nowIso, 'Checked out by ' + by);
  return { record };
}
