// Sales report for the owner and the front office (/staff/report): what room service and airport transfers sold over a run of
// hotel days, by day (or month), dish, room, destination, how the guest paid and how the order came in (the guest's TV, or staff
// taking it by phone, WhatsApp or at the desk). It only reads the orders the server keeps (db.orders) and changes nothing. No dependencies.
//   Counted: every order that was not cancelled or declined, on the hotel day it was placed (a transfer on the day it was booked, not the
//   day of the trip). Orders not delivered yet are counted, and the report says how many there are.
//   Amounts are what the guest is charged: dish prices plus the service charge and tax written on each order; a transfer is its price.

export const MAX_DAYS = 366;
const DAY_MS = 864e5;
const utc = d => Date.parse(d + 'T00:00:00Z');
const isDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(utc(s)) && new Date(utc(s)).toISOString().slice(0, 10) === s;
export const addDays = (d, n) => new Date(utc(d) + n * DAY_MS).toISOString().slice(0, 10);
const span = (a, b) => Math.round((utc(b) - utc(a)) / DAY_MS) + 1;
export const hotelDayOf = (iso, tzOffsetMin) => new Date(Date.parse(iso) + tzOffsetMin * 60000).toISOString().slice(0, 10);

// The period asked for in the address: ?from=YYYY-MM-DD&to=YYYY-MM-DD, ?date=YYYY-MM-DD (one day, as the staff page has always
// asked), ?last=N (the N days up to today) or nothing (today). Answers { from, to } or { error } (a sentence for the page).
export function parseRange(q, today) {
  const get = k => { const v = q.get(k); return v === null || v === '' ? null : v; };
  let from, to;
  if (get('last') !== null) {
    const n = Number(get('last'));
    if (!Number.isInteger(n) || n < 1 || n > MAX_DAYS) return { error: `Choose 1 to ${MAX_DAYS} days.` };
    to = today; from = addDays(today, 1 - n);
  } else {
    to = get('to') ?? get('date') ?? today; from = get('from') ?? get('date') ?? to;
  }
  if (!isDay(from) || !isDay(to)) return { error: 'Write the dates like 2026-12-31.' };
  if (from > to) return { error: 'The first day is after the last day.' };
  if (span(from, to) > MAX_DAYS) return { error: `Choose at most ${MAX_DAYS} days.` };
  return { from, to };
}

// How an order came in. A TV order has no source. Orders typed in on /staff/orders carry phone | whatsapp | desk. A WhatsApp message
// written by the guest's TV (when the TV could not reach the server) is entered with the TV's own reference as the order id, and the
// TV's references start with "o" (rid('o') in web/index.html) while the order page's own start with p, w or d: that order was still
// placed on the TV, so it counts as the TV's ("tvwa").
export function channel(o) {
  if (!o.source || o.source === 'tv') return 'tv';
  if (o.source === 'whatsapp' && /^o/.test(o.id || '')) return 'tvwa';
  return o.source;
}
// How the guest paid: what the runner recorded at the door (/staff/orders), else what the guest chose when ordering
export const paidWith = o => (o.collected && o.collected.method) || o.payment || '';

const amount = v => (Number.isFinite(v) ? v : 0);
const add = (box, o) => { box.count++; box.total += amount(o.total); };
const zero = () => ({ count: 0, total: 0 });
const byTotal = (a, b) => b.total - a.total || b.count - a.count;

export function buildReport(db, { from, to, tzOffsetMin = 420, today = null, menu = null }) {
  const dayOf = o => hotelDayOf(o.at, tzOffsetMin);
  const within = (a, b) => (db.orders || []).filter(o => o && typeof o.at === 'string' && !Number.isNaN(Date.parse(o.at)) && (d => d >= a && d <= b)(dayOf(o)));
  const all = within(from, to), counted = all.filter(o => o.status !== 'cancelled');
  const food = counted.filter(o => o.type === 'food'), trips = counted.filter(o => o.type === 'transfer');
  const sum = a => a.reduce((x, o) => x + amount(o.total), 0);
  const n = span(from, to);

  // every day of the period, the empty ones too, and the months they fall in (the page draws months for a long period)
  const days = [], dayIx = {};
  for (let d = from, i = 0; d <= to; d = addDays(d, 1), i++) { dayIx[d] = i; days.push({ day: d, count: 0, total: 0, food: zero(), transfers: zero() }); }
  for (const o of counted) { const x = days[dayIx[dayOf(o)]]; add(x, o); add(o.type === 'transfer' ? x.transfers : x.food, o); }
  const months = [];
  for (const x of days) {
    const m = x.day.slice(0, 7); let y = months[months.length - 1];
    if (!y || y.month !== m) months.push(y = { month: m, count: 0, total: 0, food: zero(), transfers: zero() });
    y.count += x.count; y.total += x.total; for (const k of ['food', 'transfers']) { y[k].count += x[k].count; y[k].total += x[k].total; }
  }

  // dishes: quantity, the orders they were in and what they sold for (dish price × quantity, before service charge and tax)
  const nameId = {}; for (const i of (menu && menu.items) || []) if (i && i.nameId) nameId[i.name] = i.nameId;
  const dishes = new Map(), charges = new Map();
  let dishSales = 0;
  for (const o of food) {
    const seen = new Set();
    for (const it of Array.isArray(o.items) ? o.items : []) {
      const name = String(it.name || ''), qty = amount(it.qty), sales = qty * amount(it.price);
      let x = dishes.get(name); if (!x) dishes.set(name, x = { name, ...(nameId[name] ? { nameId: nameId[name] } : {}), qty: 0, count: 0, total: 0 });
      x.qty += qty; x.total += sales; dishSales += sales; if (!seen.has(name)) { seen.add(name); x.count++; }
    }
    for (const c of Array.isArray(o.charges) ? o.charges : []) { const k = String(c.label || ''); charges.set(k, (charges.get(k) || 0) + amount(c.amount)); }
  }

  const rooms = new Map(), dests = new Map(), pays = new Map(), chans = new Map();
  for (const o of counted) {
    let r = rooms.get(o.room); if (!r) rooms.set(o.room, r = { room: String(o.room), count: 0, total: 0, food: zero(), transfers: zero() });
    add(r, o); add(o.type === 'transfer' ? r.transfers : r.food, o);
    const p = paidWith(o); if (!pays.has(p)) pays.set(p, { method: p, ...zero() }); add(pays.get(p), o);
    const c = channel(o); if (!chans.has(c)) chans.set(c, { channel: c, ...zero() }); add(chans.get(c), o);
    if (o.type === 'transfer') { let t = dests.get(o.dest); if (!t) dests.set(o.dest, t = { dest: String(o.dest || ''), count: 0, pax: 0, total: 0 }); add(t, o); t.pax += amount(o.pax); }
  }
  const tv = zero(); for (const o of counted) if (channel(o) === 'tv' || channel(o) === 'tvwa') add(tv, o);
  const open = zero(); for (const o of counted) if (o.status !== 'delivered') add(open, o);
  const cancelled = zero(); for (const o of all) if (o.status === 'cancelled') add(cancelled, o);

  // the same number of days just before, to say whether sales went up or down
  const pFrom = addDays(from, -n), pTo = addDays(from, -1), before = within(pFrom, pTo).filter(o => o.status !== 'cancelled');
  const inDays = a => a.filter(x => (d => d >= from && d <= to)(hotelDayOf(x.at, tzOffsetMin)));
  const fb = inDays(db.feedback || []), byPayment = {};
  for (const o of counted) byPayment[o.payment] = (byPayment[o.payment] || 0) + amount(o.total);

  return {
    from, to, days: n, ...(today ? { today } : {}), tz: tzOffsetMin,
    summary: {
      count: counted.length, total: sum(counted), open, cancelled, tv,
      food: { count: food.length, dishes: dishSales, charges: [...charges].map(([label, amount]) => ({ label, amount })), total: sum(food) },
      transfers: { count: trips.length, pax: trips.reduce((x, o) => x + amount(o.pax), 0), total: sum(trips) },
    },
    previous: { from: pFrom, to: pTo, count: before.length, total: sum(before) },
    byDay: days, byMonth: months,
    dishes: [...dishes.values()].sort((a, b) => b.total - a.total || b.qty - a.qty || a.name.localeCompare(b.name)),
    rooms: [...rooms.values()].sort((a, b) => byTotal(a, b) || a.room.localeCompare(b.room, undefined, { numeric: true })),
    destinations: [...dests.values()].sort(byTotal), payments: [...pays.values()].sort(byTotal), channels: [...chans.values()].sort(byTotal),
    requests: inDays(db.requests || []).length,
    feedback: { count: fb.length, average: fb.length ? +(fb.reduce((a, f) => a + amount(f.rating), 0) / fb.length).toFixed(2) : null },
    // the one-line summary the staff page (/staff) has always read for today: kept as it was
    date: from, orders: { count: food.length, revenue: sum(food) }, transfers: { count: trips.length, revenue: sum(trips) }, revenue: sum(counted), byPayment,
  };
}

// One line per counted order, for a spreadsheet. A cell that starts like a formula is quoted, as in the room-charges list.
const csvCell = v => { let x = String(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = "'" + x; return /[",\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };
const CHANNEL_NAME = { tv: 'TV', tvwa: 'TV, sent by WhatsApp', phone: 'phone', whatsapp: 'WhatsApp', desk: 'desk' };
export function reportCsv(db, { from, to, tzOffsetMin = 420 }) {
  const head = ['date', 'time', 'room', 'order', 'type', 'ordered_on', 'description', 'paid_with', 'dishes', 'service_charge', 'tax', 'total', 'status'];
  const rows = (db.orders || []).filter(o => o && o.status !== 'cancelled' && typeof o.at === 'string' && (d => d >= from && d <= to)(hotelDayOf(o.at, tzOffsetMin)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map(o => {
      const ch = o.charges || [], svc = ch.find(c => /service/i.test(c.label)), tax = ch.find(c => /tax/i.test(c.label));
      const t = new Date(Date.parse(o.at) + tzOffsetMin * 60000).toISOString();
      const desc = o.type === 'food' ? (o.items || []).map(i => i.qty + 'x ' + i.name).join('; ') : 'Transfer to ' + o.dest + ' ' + o.date + ' ' + o.time + ', ' + o.pax + ' pax';
      return [t.slice(0, 10), t.slice(11, 16), o.room, String(o.id).toUpperCase(), o.type, CHANNEL_NAME[channel(o)] || channel(o), desc, paidWith(o),
        o.type === 'food' ? o.sub ?? '' : '', svc ? svc.amount : 0, tax ? tax.amount : 0, o.total, o.status];
    });
  return [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
