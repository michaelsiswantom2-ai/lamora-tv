// Test print on the kitchen printer, for the IT team. Works on Windows, macOS and Linux (Node 18+, nothing to install).
//   npm run test-print -- 192.168.1.50          send a test slip and a sample kitchen ticket to the printer at that address (port 9100)
//   npm run test-print -- 192.168.1.50:9101     the same, on another port
//   npm run test-print                          the printer in KITCHEN_PRINTER (and KITCHEN_PRINTER_COLS), if they are set
// On the hotel server, to test exactly what the server will use:
//   sudo -u lamora node /opt/lamora-tv/tools/test-print.mjs --env /etc/lamora-tv/server.env
// Options:
//   --cols 32         characters per line, as KITCHEN_PRINTER_COLS: 42 for 80 mm paper (the default), 32 for 58 mm
//   --env <file>      read KITCHEN_PRINTER, KITCHEN_PRINTER_COLS and TZ_OFFSET_MIN from the server's settings file
// It connects the way the server does (raw TCP, ESC/POS), asks the printer about its paper and cover (many printers answer,
// some do not), then prints. The step-by-step guide, with what to look for and what to do when it fails: KITCHEN-PRINTER.md.
import fs from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { ticketBytes, parseAddr } from '../server/printer.mjs';

const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const VALUED = ['--cols', '--env'];
const positional = argv.filter((a, i) => !a.startsWith('--') && !VALUED.includes(argv[i - 1]));
if (argv.includes('--help') || argv.includes('-h')) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport')[0].replace(/^\/\/ ?/gm, '')); process.exit(0); }
const usage = msg => { console.error(msg + '\n\nUsage: npm run test-print -- <printer address>     (npm run test-print -- --help for more)'); process.exit(2); };
const fail = msg => { console.error('\nFAILED. ' + msg + '\nMore help: KITCHEN-PRINTER.md, "When it does not work".'); process.exit(1); };

// ---- which printer: the address given, else the server's settings file (--env), else the environment ----
const fileEnv = {};
const envFile = opt('--env');
if (envFile) {
  let text = '';
  try { text = fs.readFileSync(envFile, 'utf8'); }
  catch (e) { usage(`Cannot read ${envFile}: ` + (e.code === 'EACCES' ? 'no permission. Run it as the server does: sudo -u lamora node ...' : e.code === 'ENOENT' ? 'there is no such file.' : e.message)); }
  for (const l of text.split(/\r?\n/)) { const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(l); if (m) fileEnv[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2'); }
}
const setting = k => fileEnv[k] ?? process.env[k];
const addrText = positional[0] ?? setting('KITCHEN_PRINTER');
const from = positional[0] ? '' : fileEnv.KITCHEN_PRINTER !== undefined ? `   (from ${envFile})` : '   (from KITCHEN_PRINTER)';
if (!addrText) usage('Which printer? Give its address, such as:  npm run test-print -- 192.168.1.50' + (envFile ? `\n${envFile} has no KITCHEN_PRINTER line (or it starts with #, which turns it off).` : ''));
const addr = parseAddr(addrText);
if (!addr) usage(`"${addrText}" is not a printer address. Use the IP address from the printer's self-test slip, such as 192.168.1.50 (port 9100), or 192.168.1.50:9101 for another port.`);
const colsText = opt('--cols', setting('KITCHEN_PRINTER_COLS') || '42');
const cols = Number(colsText);
if (!Number.isInteger(cols) || cols < 24 || cols > 64) usage(`"${colsText}" is not a paper width. Characters per line: 42 for 80 mm paper, 32 for 58 mm.`);
const tz = Number(setting('TZ_OFFSET_MIN') ?? 420);
const hotelWhen = iso => { const d = new Date(Date.parse(iso) + (Number.isFinite(tz) ? tz : 420) * 60000).toISOString(); return d.slice(8, 10) + '/' + d.slice(5, 7) + ' ' + d.slice(11, 16); };
const TIMEOUT = 5000;                     // as the server (server/printer.mjs)
const host = addr.host, port = addr.port;

console.log(`Kitchen printer test
  Printer:     ${host}, port ${port}${from}
  Paper width: ${cols} characters per line (${cols <= 34 ? '58 mm paper' : '80 mm paper'})`);

// ---- 1. connect, as the server does ----
process.stdout.write('1. Connecting ... ');
const s = await new Promise(ok => {
  const c = net.connect(port, host);
  const t = setTimeout(() => { c.destroy(); ok({ error: 'TIMEOUT' }); }, TIMEOUT);
  c.once('connect', () => { clearTimeout(t); ok(c); });
  c.once('error', e => { clearTimeout(t); c.destroy(); ok({ error: e.code || e.message }); });
});
if (s.error) {
  console.log('no.');
  const silent = `Nothing answered at ${host}. The printer is switched off or unplugged, the address is wrong, or the printer is on a network this computer cannot reach. ` +
    `Print the printer's self-test slip to see its address (KITCHEN-PRINTER.md, step 1), and check that this computer's address starts the same way (for example both 192.168.1.x).`;
  fail({
    TIMEOUT: silent, EHOSTUNREACH: silent, EHOSTDOWN: silent,
    ENETUNREACH: `This computer has no route to ${host}'s network. Check the address, and that this computer is on the hotel's staff network (not the guest Wi-Fi).`,
    ECONNREFUSED: `A device at ${host} answered, but it refused port ${port}. Either that address belongs to another device, not the printer, or the printer's raw printing port is not ${port} or is switched off ` +
      `in its settings. The self-test slip or the printer's web page shows the port (often called RAW, Port 9100 or JetDirect). For another port use ${host}:<port>.`,
    ENOTFOUND: `The name "${host}" is not known on this network. Use the printer's IP address instead.`,
  }[s.error] || `Could not connect to ${host}:${port} (${s.error}).`);
}
console.log(`yes, the printer accepts print jobs on port ${port}.`);

// ---- 2. ask for paper and cover (ESC/POS "DLE EOT": one status byte per question, pattern 0xx1xx10) ----
process.stdout.write('2. Paper and cover ... ');
const inbox = []; let wake = null;
s.on('data', d => { inbox.push(...d); if (wake) wake(); });
s.on('error', () => {});
const ask = n => new Promise(ok => {
  const done = () => { clearTimeout(t); wake = null; ok(inbox.length ? inbox.shift() : null); };
  const t = setTimeout(done, 1500);
  wake = () => { if (inbox.length) done(); };
  s.write(Buffer.from([0x10, 0x04, n]));
});
const valid = b => b !== null && (b & 0x93) === 0x12;
const warn = [];
const st1 = await ask(1);
if (st1 === null) console.log('the printer does not report them over the network (many printers do not). Look at it instead: paper in, cover closed, no red light.');
else if (!valid(st1)) {
  console.log(`the printer answered something an ESC/POS printer would not (0x${st1.toString(16).padStart(2, '0')}).`);
  warn.push('It may use another command language (some Star printers use their own unless switched to ESC/POS). If the slips below come out garbled or not at all, see KITCHEN-PRINTER.md, "Garbled print".');
} else {
  const st2 = await ask(2), st4 = await ask(4);
  const cover = valid(st2) && (st2 & 0x04), out = (valid(st4) && (st4 & 0x60) === 0x60) || (valid(st2) && (st2 & 0x20)),
    low = valid(st4) && (st4 & 0x0c) === 0x0c, err = valid(st2) && (st2 & 0x40), offline = st1 & 0x08;
  const said = [];
  if (cover) said.push('the cover is OPEN');
  if (out) said.push('the paper is OUT');
  else if (low) said.push('the paper is running low');
  if (err) said.push('it reports an ERROR (often paper stuck in the cutter: open the cover, clear it, close it, or switch it off and on)');
  if (offline && !cover && !out && !err) said.push('it says it is not ready');
  console.log(said.length ? 'the printer says ' + said.join(', ') + '.' : 'paper in, cover closed, no error.');
  if (cover || out || err || offline) warn.push('The test is sent anyway. Many printers keep it and print it once the problem is fixed; some drop it. Fix it, then run this again.');
}

// ---- 3. print: a test slip (rulers for the paper width), then a sample kitchen ticket made by the server's own code ----
const now = new Date().toISOString();
const ESC = 0x1b, GS = 0x1d, parts = [];
const raw = (...b) => parts.push(Buffer.from(b));
const text = l => parts.push(Buffer.from(l + '\n', 'latin1'));
const ruler = n => '-'.repeat(n - 3) + '|' + n;
raw(ESC, 0x40); raw(ESC, 0x61, 1);
raw(GS, 0x21, 0x11); text('PRINTER TEST'); raw(GS, 0x21, 0x00);
text('Lamora TV kitchen printer');
text(`${host}:${port}   ${hotelWhen(now)}`);
raw(ESC, 0x61, 0);
text('');
text('PAPER WIDTH');
text(`Tickets use ${cols} characters a`);
text(`line: the ${cols} ruler must fit`);
text('on ONE line, ending in |' + cols + '.');
for (const n of [...new Set([32, 42, 48, cols])].sort((a, b) => a - b)) text(ruler(n));
text('');
text('Next: a sample kitchen ticket.');
raw(ESC, 0x64, 4); raw(GS, 0x56, 66, 0);   // feed 4 lines, partial cut (as the tickets)
const sample = { id: 'printertest', room: 'TEST', at: now, payment: 'cash', total: 139150,
  items: [{ qty: 1, name: 'Nasi Goreng Kampung Spesial dengan Telur Mata Sapi (TEST)' }, { qty: 2, name: 'Crème brûlée (TEST)' }],
  notes: ['PRINTER TEST - DO NOT COOK'] };
const job = Buffer.concat([...parts, ticketBytes(sample, { cols, when: hotelWhen })]);
process.stdout.write('3. Printing ... ');
const sent = await new Promise(ok => {
  const t = setTimeout(() => ok('the printer stopped taking data'), TIMEOUT);
  s.once('error', e => { clearTimeout(t); ok(e.code === 'ECONNRESET' || e.code === 'EPIPE' ? 'the printer closed the connection' : e.message); });
  s.end(job, () => { clearTimeout(t); ok(''); });
});
s.destroy();
if (sent) { console.log('no.'); fail(`The test was not fully sent: ${sent}. Switch the printer off and on, then run this again.`); }
console.log(`sent (${job.length} bytes).`);
for (const w of warn) console.log('   ' + w);

console.log(`
Now look at the printer. Two slips should come out, each cut off (or ready to tear off):
  1. PRINTER TEST, with rulers. The ${cols} ruler fits on one line and ends in |${cols}.${cols > 34 ? `
     If it breaks onto a second line, the paper is narrower: use 32 (58 mm paper).` : ''}
  2. A sample ticket for ROOM TEST: the room in big letters, the dishes in tall bold print, the long dish
     name wrapped and indented, the note in white on black, and "COLLECT Rp139.150 - Cash".
     "Creme brulee" has no accents: that is on purpose (the ticket uses plain letters only).
Nothing came out, or it looks wrong: KITCHEN-PRINTER.md, "When it does not work".
All right: put KITCHEN_PRINTER=${addrText.trim()}${cols !== 42 ? ` and KITCHEN_PRINTER_COLS=${cols}` : ''} in the server's settings (KITCHEN-PRINTER.md, step 5).`);
