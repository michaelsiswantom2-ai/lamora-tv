// Guest ratings. Two kinds:
//   - a room-service order, rated on the TV once it is delivered: kept on the order itself (o.rating = { stars, at, reasons, note });
//   - "Rate your stay" (the Home tile): kept in db.feedback, as before ({ id, at, room, guest, rating, reasons?, note? }).
// A rating of 3 stars or less asks the guest why: quick reasons (the TV sends the codes below) and an optional note.
// The kitchen board shows the order ratings (no guest names), the staff page shows both. No dependencies.

export const LOW = 3;   // 1-3 stars is low: the guest is asked why, and the staff pages mark it
// The TV page has the same codes (WHY in web/index.html); ratings-test.mjs keeps the two lists equal. Words are English: staff pages.
export const REASONS = {
  order: { slow: 'Took too long', cold: 'Arrived cold', wrong: 'Wrong or missing item', taste: 'Taste', portion: 'Portion size', price: 'Price', delivery: 'Delivery service' },
  stay: { clean: 'Cleanliness', noise: 'Noise', comfort: 'Bed or air conditioning', bath: 'Bathroom or hot water', wifi: 'Wi-Fi or TV', staff: 'Staff service', food: 'Breakfast or food', price: 'Price' },
};
const NOTE_MAX = 200;
const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const hotelDay = (iso, tz) => new Date(Date.parse(iso) + tz * 60000).toISOString().slice(0, 10);
const stars = v => (Number.isInteger(v) && v >= 0 && v <= 5 ? v : null);

// known reason codes only, each once, in the order the guest gave them; the note cleaned and cut
export function cleanWhy(kind, reasons, note) {
  const known = REASONS[kind];
  return { reasons: Array.isArray(reasons) ? [...new Set(reasons.filter(c => typeof c === 'string' && Object.hasOwn(known, c)))] : [], note: text(note, NOTE_MAX) };
}
export const words = (kind, codes) => (codes || []).map(c => REASONS[kind][c]).filter(Boolean);

// POST /orders/<id>/rating from the guest's TV. Body { stars: 1-5, reasons?, note? }, or { stars: 0 } for "Not now" (the TV then stops asking).
// The TV sends the stars at once and a low rating's reasons in a second call with the same stars, so a guest who walks away
// from the "why" step still leaves the stars. A rating is not changed afterwards (409). Answers [http code, body, changed].
export function rateOrder(o, body, at) {
  if (!o || o.type !== 'food') return [404, { error: 'not found' }, false];
  if (o.status !== 'delivered') return [409, { error: 'This order has not been delivered yet.' }, false];
  const n = stars(body && body.stars);
  if (n === null) return [400, { error: 'stars must be 0 to 5' }, false];
  const old = o.rating && o.rating.stars > 0 ? o.rating : null;
  if (old && n !== old.stars) return [409, { error: 'This order has already been rated.', stars: old.stars }, false];
  if (n === 0) { if (o.rating) return [200, { stars: o.rating.stars }, false]; o.rating = { stars: 0, at }; return [200, { stars: 0 }, true]; }
  const w = n <= LOW ? cleanWhy('order', body.reasons, body.note) : { reasons: [], note: '' };
  if (old) {                                       // the second call: the reasons for the stars already given (only once; a retry changes nothing)
    if (old.reasons.length || old.note || (!w.reasons.length && !w.note)) return [200, { stars: n }, false];
    Object.assign(old, w, { whyAt: at }); return [200, { stars: n }, true];
  }
  o.rating = { stars: n, at, ...w }; return [200, { stars: n }, true];
}

// POST /feedback ("Rate your stay"). Same two steps: the rating, then (3 or less) the reasons under the same id. Answers [http code, body, changed].
export function addFeedback(list, o, { room, guest, stay, at }) {
  const n = stars(o && o.rating), id = o && o.id;
  if (typeof id !== 'string' || !/^[a-z0-9]{6,40}$/.test(id) || !n) return [400, { error: 'bad feedback' }, false];
  const w = n <= LOW ? cleanWhy('stay', o.reasons, o.note) : { reasons: [], note: '' }, why = w.reasons.length || w.note ? w : {};
  const old = list.find(x => x.id === id);
  if (!old) { list.push({ id, at, room, guest, rating: n, ...(stay ? { stay } : {}), ...why }); return [200, { id }, true]; }
  if (old.room !== room || old.rating !== n || old.reasons || old.note || !why.reasons) return [200, { id }, false];
  Object.assign(old, why); return [200, { id }, true];
}

// count, average and the reasons given (most often first) for a list of [stars, kind, codes]
function summary(rows) {
  const by = {};
  for (const [, kind, codes] of rows) for (const c of codes || []) { const k = REASONS[kind][c]; if (k) by[k] = (by[k] || 0) + 1; }
  return { count: rows.length, average: rows.length ? +(rows.reduce((a, r) => a + r[0], 0) / rows.length).toFixed(2) : null,
    low: rows.filter(r => r[0] <= LOW).length, reasons: Object.entries(by).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])) };
}
const orderRated = o => o.type === 'food' && o.rating && o.rating.stars > 0;

// Ratings given between two hotel days (YYYY-MM-DD, both included), by the day the guest rated: room service and the stay apart.
// For a report: { orders: { count, average, low, reasons: [[words, n], ...] }, stay: { ... } }
export function ratingSummary(db, { from, to, tzOffsetMin = 420 }) {
  const inR = iso => { const d = hotelDay(iso, tzOffsetMin); return d >= from && d <= to; };
  return { orders: summary((db.orders || []).filter(o => orderRated(o) && inR(o.rating.at)).map(o => [o.rating.stars, 'order', o.rating.reasons])),
    stay: summary((db.feedback || []).filter(f => inR(f.at)).map(f => [f.rating, 'stay', f.reasons])) };
}

// For the kitchen board: today's room-service ratings and the last week's, newest first. Room and dishes only: no guest names.
export function kitchenRatings(db, { now, tzOffsetMin = 420, days = 7, limit = 30 }) {
  const since = Date.parse(now) - days * 864e5, day = hotelDay(now, tzOffsetMin);
  const list = (db.orders || []).filter(o => orderRated(o) && Date.parse(o.rating.at) >= since).sort((a, b) => (a.rating.at < b.rating.at ? 1 : -1));
  return { today: ratingSummary(db, { from: day, to: day, tzOffsetMin }).orders, days,
    list: list.slice(0, limit).map(o => ({ id: o.id, room: o.room, at: o.rating.at, ordered: o.at, items: (o.items || []).map(i => ({ qty: i.qty, name: i.name })),
      stars: o.rating.stars, reasons: words('order', o.rating.reasons), note: o.rating.note || '' })) };
}

// For the staff page: the latest ratings of both kinds together, newest first, with the reasons in words.
export function recentRatings(db, limit = 40) {
  const orders = (db.orders || []).filter(orderRated).map(o => ({ kind: 'order', id: o.id, at: o.rating.at, room: o.room, guest: o.guest || '',
    items: (o.items || []).map(i => ({ qty: i.qty, name: i.name })), stars: o.rating.stars, reasons: words('order', o.rating.reasons), note: o.rating.note || '' }));
  const stay = (db.feedback || []).map(f => ({ kind: 'stay', id: f.id, at: f.at, room: f.room, guest: f.guest || '', stars: f.rating, reasons: words('stay', f.reasons), note: f.note || '' }));
  return orders.concat(stay).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, limit);
}
