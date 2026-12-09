// Kitchen ticket printer. Most network receipt printers (Epson TM-T82/T88, Xprinter, the usual 80 mm thermal printers)
// accept ESC/POS commands on a raw TCP socket, port 9100. Set KITCHEN_PRINTER=192.168.1.50 (or host:port) and every new
// room-service order prints there as it arrives; the kitchen board's Print button reprints through the same printer.
// No printer set = nothing here runs. No dependencies.
import net from 'node:net';

const ESC = 0x1b, GS = 0x1d;
// The printer's built-in character set is plain ASCII here: accents are dropped (é -> e) and anything else becomes '?'.
const ascii = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e]/g, '?');
const rp = n => 'Rp' + Number(n || 0).toLocaleString('id-ID').replace(/[^\d.]/g, '.');
const SRC = { phone: 'ORDER BY PHONE', whatsapp: 'ORDER BY WHATSAPP', desk: 'ORDERED AT THE DESK' };
const PAYN = { cash: 'Cash', credit: 'Credit card', debit: 'Debit card', bill: 'Charge to room', qris: 'QRIS', ovo: 'OVO', shopeepay: 'ShopeePay', gopay: 'GoPay', dana: 'DANA' };

// Wraps a line to the paper width; a continuation line is indented by `ind` spaces.
function wrap(text, cols, ind = 0) {
  const words = [];
  for (const w of ascii(text).split(/\s+/).filter(Boolean)) for (let i = 0; i < w.length; i += cols - ind) words.push(w.slice(i, i + cols - ind));
  const out = []; let line = '';
  for (const w of words) {
    if (line && line.length + 1 + w.length > cols) { out.push(line); line = ' '.repeat(ind) + w; }
    else line += (line ? ' ' : '') + w;
  }
  if (line) out.push(line);
  return out;
}

// The ticket as ESC/POS bytes. `when` is a function that turns an ISO time into the hotel's local "dd/mm hh:mm".
export function ticketBytes(o, { cols = 42, when = iso => iso, reprint = false } = {}) {
  const parts = [];
  const raw = (...b) => parts.push(Buffer.from(b));
  const text = s => parts.push(Buffer.from(ascii(s) + '\n', 'latin1'));
  const rule = () => text('-'.repeat(cols));
  raw(ESC, 0x40);                                  // reset
  raw(ESC, 0x61, 1);                               // centre
  raw(GS, 0x21, 0x11); text('ROOM ' + o.room);     // double width and height
  raw(GS, 0x21, 0x00); text('ROOM SERVICE' + (reprint ? ' (REPRINT)' : ''));
  if (SRC[o.source]) text(SRC[o.source]);           // typed in on /staff/orders: how the guest ordered
  text(when(o.at) + '   #' + String(o.id).slice(-4).toUpperCase());
  raw(ESC, 0x61, 0);                               // left
  rule();
  raw(GS, 0x21, 0x01); raw(ESC, 0x45, 1);          // double height, bold: the cook reads this from a distance
  for (const i of o.items || []) for (const l of wrap(i.qty + ' x ' + i.name, cols, 4)) text(l);
  raw(GS, 0x21, 0x00); raw(ESC, 0x45, 0);
  if (o.notes && o.notes.length) {
    rule(); raw(ESC, 0x45, 1); raw(GS, 0x42, 1);   // bold, white on black
    for (const l of wrap('!! ' + o.notes.join(', '), cols)) text(l);
    raw(GS, 0x42, 0); raw(ESC, 0x45, 0);
  }
  rule();
  const cod = ['cash', 'credit', 'debit'].includes(o.payment);
  text((cod ? 'COLLECT ' + rp(o.total) + ' - ' : '') + (PAYN[o.payment] || o.payment) + (cod ? '' : ' - ' + rp(o.total)));
  raw(ESC, 0x64, 4);                               // feed 4 lines
  raw(GS, 0x56, 66, 0);                            // partial cut
  return Buffer.concat(parts);
}

export function parseAddr(v) {
  const m = /^\s*([A-Za-z0-9.-]{1,253}|\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?\s*$/.exec(v || '');
  if (!m) return null;
  const port = m[2] ? Number(m[2]) : 9100;
  return port > 0 && port < 65536 ? { host: m[1].replace(/^\[|\]$/g, ''), port } : null;
}

// Sends bytes to the printer. Resolves when the printer has taken them, rejects on refusal or after `timeout` ms.
export function send(addr, buf, timeout = 5000) {
  return new Promise((ok, no) => {
    const s = net.connect(addr.port, addr.host);
    const fail = e => { s.destroy(); no(e instanceof Error ? e : new Error(String(e))); };
    s.setTimeout(timeout, () => fail(new Error('the printer did not answer in ' + Math.round(timeout / 1000) + ' s')));
    s.on('error', e => fail(new Error(e.code === 'ECONNREFUSED' ? 'the printer refused the connection' : e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? 'the printer cannot be reached' : e.message)));
    s.on('connect', () => s.end(buf, () => { s.destroy(); ok(); }));
  });
}

// One printer, one ticket at a time, in order: two orders arriving together must not mix on the paper.
export function makePrinter(addrText, opts = {}) {
  const addr = parseAddr(addrText);
  if (!addr) return null;
  let chain = Promise.resolve();
  const state = { addr: addr.host + ':' + addr.port, last: null };   // last: { ok, at, error }
  return {
    state,
    print(order, extra = {}) {
      const job = chain.then(async () => {
        try { await send(addr, ticketBytes(order, { ...opts, ...extra }), opts.timeout); state.last = { ok: true, at: new Date().toISOString() }; return { ok: true }; }
        catch (e) { state.last = { ok: false, at: new Date().toISOString(), error: String(e.message).slice(0, 120) }; return { ok: false, error: state.last.error }; }
      });
      chain = job;
      return job;
    },
  };
}
