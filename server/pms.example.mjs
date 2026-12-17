// TEMPLATE for data/pms.mjs: posting a delivered charge-to-room order to the PowerPro folio.
// It does nothing useful yet: PowerPro's interface for outside systems (the "MyPOS" the hotel mentioned) is not public, so the calls below
// are placeholders to fill in once PowerPro gives you their interface document, a test (sandbox) property and credentials.
// Copy to data/pms.mjs to turn posting on. The server calls postCharge() once when the order is delivered, never for cash or card orders.
//
// What PowerPro needs to tell you (ask them these exact questions):
//   1. Is there an interface for a POS or third-party outlet to post a charge to a guest's room folio? (REST, SOAP, XML over TCP, file drop?)
//   2. How do we look up the in-house guest for a room number, and what if the room is vacant or the guest has checked out?
//   3. The outlet / revenue-centre code and item (department) code for room service and for transfers, and how service charge and tax
//      are set up on them (here: service 10% on the price, then tax 10% on price + service, 21% in total).
//   4. A unique external reference per posting, so a retry does not charge the guest twice. Use order.id.
//   5. Credentials, test environment, IP allow-list, rate limits.
//
// order = { id, room, type: 'food' | 'transfer', at, items: [{name, qty, price}], charges: [{label, amount}], sub, total, dest, pax, date, time }
//   or, for a late check-out or room upgrade the front desk confirmed (posted once, when confirmed):
//         { id, room, type: 'upsell', kind: 'late' | 'upgrade', at, description, items: [{name: description, qty: 1, price: total}], charges: [], sub, total }
//   (its price already includes service and tax; ask PowerPro which item code a late check-out and an upgrade go to)
// Return { ref: '<posting id>' } on success. Throw an Error (its message is shown to staff) on failure; staff can retry from the staff page.

export async function postCharge(order) {
  // const res = await fetch(process.env.POWERPRO_URL + '/folio/charge', {
  //   method: 'POST',
  //   headers: { Authorization: 'Bearer ' + process.env.POWERPRO_TOKEN, 'Content-Type': 'application/json' },
  //   body: JSON.stringify({ externalRef: order.id, room: order.room, outlet: 'ROOM-SERVICE', amount: order.total, /* ... as their document says ... */ }),
  // });
  // if (!res.ok) throw new Error('PowerPro answered ' + res.status);
  // return { ref: (await res.json()).postingId };
  throw new Error('data/pms.mjs is still the template: fill in the PowerPro call');
}
