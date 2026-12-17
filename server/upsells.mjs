// Stay upsells: a late check-out or a room upgrade that the guest asks for on the TV. Staff set the offers and their prices on
// /staff/content (content.upsells, see content.mjs); the guest asks on the TV (POST /upsells); the front desk confirms or declines it
// on /staff/rooms, and the guest sees the answer on the TV (My orders, a pop-up, and a note under Notifications). Only a confirmed one
// is on the room's bill: the room-charges list (charges.csv), the PMS posting hook (data/pms.mjs), the TV's bill at check-out, and the
// sales report. No dependencies.
//
// db.upsells: [{ id, at, room, stay, guest, kind: 'late'|'upgrade',
//   until, date            (late: stay in the room until this time on this day, the stay's departure day)
//   name, nameId, nights, per   (upgrade: the better room, for this many nights, at this price per night)
//   label, labelId,        the bill line in English and Indonesian ("Late check-out until 14:00 (20 Dec)")
//   amount,                whole rupiah: what staff priced it at (it already includes any service charge and tax)
//   status: 'new'|'confirmed'|'declined', answered: {at, by} | null, reason, note, pms: {status, ref, error, at} }]
//   - 'new' waits for the front desk. 'declined': the front desk said no, with a reason the guest sees, or took back one it had confirmed.
//   - one late check-out and one upgrade per stay that are not declined (a guest who wants another time calls the front desk).

export const KINDS = ['late', 'upgrade'];
const DAY_MS = 864e5, MAX_NIGHTS = 30;
const MON = { en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], id: ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'] };
const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
export const dayShort = (d, lang = 'en') => (d ? +d.slice(8, 10) + ' ' + (MON[lang] || MON.en)[+d.slice(5, 7) - 1] : '');
export const nextDay = d => new Date(Date.parse(d + 'T00:00:00Z') + DAY_MS).toISOString().slice(0, 10);
export const nightsBetween = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY_MS);
export const rp = n => 'Rp' + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const night = (n, lang) => (lang === 'id' ? n + ' malam' : n + (n === 1 ? ' night' : ' nights'));

/** Is this upsell part of the room's current stay? With stays in use, the stay id; without them, the last 24 hours. */
export const sameStay = (u, room, stayId, nowMs) => u.room === room && (stayId ? u.stay === stayId : !u.stay && nowMs - Date.parse(u.at) < DAY_MS);

/** A guest's ask, checked against the offers. o: what the TV sent ({id, kind, until | name}); offers: contentStore.upsellOffers();
 *  today and nowHm: the hotel's date and time ('2026-12-17', '13:05'). Returns {rec} or {status, code, error}. */
export function makeUpsell(db, o, { room, stay, guest, offers, today, nowHm, nowIso }) {
  const no = (status, code, error) => ({ status, code, error });
  if (!KINDS.includes(o.kind)) return no(400, 'bad', 'bad kind');
  if (!offers) return no(409, 'gone', 'nothing is offered');
  const sid = stay ? stay.id : '', nowMs = Date.parse(nowIso);
  const had = (db.upsells || []).find(u => u.kind === o.kind && u.status !== 'declined' && sameStay(u, room, sid, nowMs));
  if (had) return { ...no(409, 'asked', 'already asked during this stay'), upsell: had };
  const base = { id: o.id, at: nowIso, room, stay: sid, guest: clean(stay ? stay.guest : guest, 60), kind: o.kind, status: 'new', answered: null, reason: '', note: '' };
  if (o.kind === 'late') {
    const x = offers.late.find(l => l.until === o.until); if (!x) return no(409, 'gone', 'that time is no longer offered');
    // the check-out day: the departure date; not known: today, or tomorrow once today's usual check-out time has passed (the TV shows the same day)
    const date = stay && stay.depart && stay.depart >= today ? stay.depart : nowHm >= offers.checkout ? nextDay(today) : today;
    return { rec: { ...base, until: x.until, date, label: `Late check-out until ${x.until} (${dayShort(date)})`, labelId: `Check-out lebih lambat hingga pukul ${x.until} (${dayShort(date, 'id')})`, amount: x.price } };
  }
  const x = offers.upgrades.find(r => r.name === o.name); if (!x) return no(409, 'gone', 'that room is no longer offered');
  if (stay && stay.depart && stay.depart <= today) return no(409, 'ends', 'the stay ends today: no night is left to upgrade');
  const nights = stay && stay.depart ? Math.min(MAX_NIGHTS, nightsBetween(today, stay.depart)) : 1;   // the departure date not known: tonight only
  const nameId = x.nameId || x.name;
  return { rec: { ...base, name: x.name, nameId, nights, per: x.price, label: `Room upgrade: ${x.name}, ${night(nights)}`, labelId: `Upgrade kamar: ${nameId}, ${night(nights, 'id')}`, amount: x.price * nights } };
}

/** What the guest's TV sees of an upsell (My orders). */
export const tvView = u => ({ id: u.id, at: u.at, kind: u.kind, label: u.label, labelId: u.labelId, amount: u.amount, status: u.status,
  ...(u.status === 'declined' && u.reason ? { reason: u.reason } : {}), ...(u.status === 'confirmed' && u.note ? { note: u.note } : {}) });

/** The front desk answers: 'confirm' (with an optional note for the guest) or 'decline' (with a reason the guest sees; also takes back a confirmed one). */
export function answer(u, act, { by, reason, note, nowIso }) {
  if (!u) return { status: 404, error: 'This request no longer exists.' };
  if (act === 'confirm') {
    if (u.status !== 'new') return { status: 409, error: u.status === 'confirmed' ? 'This is already confirmed.' : 'This was declined. The guest can ask again on the TV.' };
    u.status = 'confirmed'; u.answered = { at: nowIso, by }; u.note = clean(note, 120); u.reason = '';
    return { ok: true };
  }
  if (act === 'decline') {
    if (u.status === 'declined') return { status: 409, error: 'This is already declined.' };
    const why = clean(reason, 120); if (!why) return { status: 400, error: 'Give a reason: the guest sees it on the TV.' };
    const was = u.status; u.status = 'declined'; u.answered = { at: nowIso, by }; u.reason = why; u.note = '';
    return { ok: true, tookBack: was === 'confirmed' };
  }
  return { status: 400, error: 'bad request' };
}

/** The note that goes under Notifications on the guest's TV, in the language the front desk set for the stay. */
export function guestMessage(u, lang, tookBack = false) {
  const id = lang === 'id', date = dayShort(u.date, id ? 'id' : 'en');
  if (u.status === 'confirmed') {
    const what = u.kind === 'late' ? (id ? `Check-out lebih lambat Anda hingga pukul ${u.until} (${date})` : `Your late check-out until ${u.until} (${date})`)
      : (id ? `Upgrade kamar Anda ke ${u.nameId} (${night(u.nights, 'id')})` : `Your room upgrade to ${u.name} (${night(u.nights)})`);
    return (id ? `${what} sudah dikonfirmasi. ${rp(u.amount)} ditambahkan ke tagihan kamar Anda.` : `${what} is confirmed. ${rp(u.amount)} is added to your room bill.`) + (u.note ? ' ' + u.note : '');
  }
  const what = u.kind === 'late' ? (id ? `check-out lebih lambat hingga pukul ${u.until}` : `your late check-out until ${u.until}`) : (id ? `upgrade kamar ke ${u.nameId}` : `your room upgrade to ${u.name}`);
  return (id ? `Kami tidak dapat mengonfirmasi ${what}: ${u.reason}` : `We could not confirm ${what}: ${u.reason}`) + (tookBack ? (id ? ' Biaya ini tidak ada di tagihan kamar Anda.' : ' It is not on your room bill.') : '');
}

/** The stay's bill lines (the express check-out bill reads these): confirmed upsells only. */
export const billLines = (db, room, stayId) => (db.upsells || []).filter(u => u.room === room && u.stay === stayId && u.status === 'confirmed')
  .map(u => ({ id: u.id, at: u.answered ? u.answered.at : u.at, kind: u.kind, label: u.label, labelId: u.labelId, amount: u.amount }));

/** What the PMS posting hook gets: shaped like a charge-to-room order (one line), so an adapter written for orders posts it too. */
export const pmsCharge = u => ({ id: u.id, room: u.room, type: 'upsell', kind: u.kind, at: u.answered ? u.answered.at : u.at, description: u.label,
  items: [{ name: u.label, qty: 1, price: u.amount }], charges: [], sub: u.amount, total: u.amount });

/** Confirmed upsells whose confirmation falls on these hotel days (from..to, inclusive), for the room-charges list and the sales report. */
export function confirmedIn(db, from, to, tzOffsetMin) {
  const day = iso => new Date(Date.parse(iso) + tzOffsetMin * 60000).toISOString().slice(0, 10);
  return (db.upsells || []).filter(u => u && u.status === 'confirmed' && u.answered && typeof u.answered.at === 'string' && (d => d >= from && d <= to)(day(u.answered.at)))
    .sort((a, b) => Date.parse(a.answered.at) - Date.parse(b.answered.at));
}
