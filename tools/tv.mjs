// Put the app on a test TV and open it, in one command. Works on Windows, macOS and Linux (needs adb: Android Studio's SDK has it).
//   npm run tv -- 192.168.1.50            install the newest APK on the TV at that address, link it to the laptop demo
//                                          (npm run demo, in another window) and open it as room 0516
//   npm run tv -- --serial emulator-5554   use a device adb already sees (USB TV, emulator) instead of an address
// Options:
//   --apk <file>      which APK; default: the newest of the Android Studio builds (app/build/outputs/apk/...) and the
//                     lamora-tv-*.apk files in this folder and in Downloads (the GitHub test APK, unzipped)
//   --fresh           uninstall first (needed once when the APK on the TV was signed with another key)
//   --no-install      do not install, only link and open
//   --room 0516       which room the TV becomes; its token is read from the demo (.demo-data/demo-rooms.csv)
//   --api <url> --token <t>   use a real server instead of the laptop demo (https, or http://localhost through adb reverse)
//   --guest "Name"    greet this guest
//   --port 8787       the demo's port (linked to the TV with adb reverse)
//   --data <folder>   the demo's data folder (default .demo-data)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = 'com.lamorasagan.tv', ACTIVITY = `${PKG}/.MainActivity`;
const argv = process.argv.slice(2);
const flag = n => argv.includes(n);
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const VALUED = ['--serial', '--apk', '--room', '--api', '--token', '--guest', '--port', '--data'];
const positional = argv.filter((a, i) => !a.startsWith('--') && !VALUED.includes(argv[i - 1]));
if (flag('--help') || flag('-h')) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport')[0].replace(/^\/\/ ?/gm, '')); process.exit(0); }
const fail = (msg) => { console.error('\n' + msg); process.exit(1); };
const say = (msg) => console.log(msg);

// ---- adb ----
function findAdb() {
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const sdks = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    process.platform === 'win32' && process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
    process.platform === 'darwin' && path.join(os.homedir(), 'Library', 'Android', 'sdk'),
    process.platform === 'linux' && path.join(os.homedir(), 'Android', 'Sdk')].filter(Boolean);
  if (process.env.ADB) return process.env.ADB;
  for (const s of sdks) { const p = path.join(s, 'platform-tools', exe); if (fs.existsSync(p)) return p; }
  return exe;                                   // hope it is on PATH
}
const ADB = findAdb();
const adb = (...args) => {
  const r = spawnSync(ADB, args, { encoding: 'utf8', timeout: 120000 });
  if (r.error && r.error.code === 'ENOENT') fail(`adb was not found. Install Android Studio (it brings adb under Android/Sdk/platform-tools),
or the "SDK Platform-Tools" download from developer.android.com, then run this again. To point at it directly: set ADB=<full path to adb>.`);
  return { ok: r.status === 0, out: ((r.stdout || '') + (r.stderr || '')).trim() };
};

// ---- which TV ----
let serial = opt('--serial');
if (!serial && positional[0]) {
  const addr = positional[0].includes(':') ? positional[0] : positional[0] + ':5555';
  say(`Connecting to the TV at ${addr} ...`);
  const c = adb('connect', addr);
  if (!/connected to|already connected/.test(c.out)) fail(`Could not connect to ${addr}: ${c.out}
Check: the TV is on and on the same network; Developer options > USB debugging (and Network debugging, if the TV has it) are on;
the address is the TV's (Settings > Network & Internet > the network).`);
  serial = addr;
}
if (!serial) {
  const devs = adb('devices').out.split('\n').slice(1).map(l => l.trim().split(/\s+/)).filter(x => x[0]);
  if (devs.length === 1) serial = devs[0][0];
  else fail(devs.length ? `adb sees several devices (${devs.map(d => d[0]).join(', ')}): name one with --serial, or give the TV's address.`
                        : 'Give the TV\'s address (npm run tv -- 192.168.1.50), or connect it over USB.');
}
const A = (...a) => adb('-s', serial, ...a);
let state = '';
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
for (let i = 0; i < 20; i++) { state = A('get-state').out; if (state === 'device' || /unauthorized/.test(state)) break; sleep(1000); }
if (state !== 'device') fail(/unauthorized/.test(state)
  ? 'The TV shows "Allow USB debugging?": choose Always allow from this computer, then run this again.'
  : `The TV is not ready for adb (${state || 'no answer'}).`);
say(`TV: ${serial} (${A('shell', 'getprop', 'ro.product.model').out}, Android ${A('shell', 'getprop', 'ro.build.version.release').out})`);

// ---- install ----
function newestApk() {
  const dirs = [path.join(ROOT, 'app/build/outputs/apk/debug'), path.join(ROOT, 'app/build/outputs/apk/release'), ROOT, path.join(os.homedir(), 'Downloads')];
  const all = dirs.flatMap(d => { try { return fs.readdirSync(d).map(f => path.join(d, f)); } catch { return []; } })
    .filter(f => /\.apk$/i.test(f) && (/[\\/]app[\\/]build[\\/]/.test(f) || /lamora-tv-.*\.apk$/i.test(path.basename(f))));
  return all.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}
if (!flag('--no-install')) {
  const apk = opt('--apk') || newestApk();
  if (!apk) fail(`No APK found. Build one in Android Studio (Build > Build App Bundle(s) / APK(s) > Build APK(s)), or download the test APK
from GitHub (Actions > the newest green run > Artifacts > lamora-tv-test-apk, unzip it into Downloads), or name one with --apk.`);
  if (!fs.existsSync(apk)) fail(`${apk} does not exist.`);
  if (flag('--fresh')) { say('Removing the app first (--fresh) ...'); A('uninstall', PKG); }
  say(`Installing ${path.relative(process.cwd(), apk) || apk} ...`);
  const r = A('install', '-r', apk);
  if (!/Success/.test(r.out)) {
    if (/UPDATE_INCOMPATIBLE|signatures do not match/i.test(r.out)) fail(`The app on the TV was signed with another key, so Android refuses this one over it.
Run again with --fresh to remove it first (the TV then needs its room and server again, which this command sends).`);
    if (/VERSION_DOWNGRADE/.test(r.out)) fail('The TV has a newer version of the app. Use a newer APK, or --fresh to replace it.');
    fail('Install failed: ' + r.out);
  }
}

// ---- server and room ----
const room = opt('--room', '0516'), port = +opt('--port', 8787);
let api = opt('--api'), token = opt('--token');
const demo = !api;
if (demo) {
  api = `http://localhost:${port}`;
  const csv = path.join(path.resolve(opt('--data', path.join(ROOT, '.demo-data'))), 'demo-rooms.csv');
  if (!token) {
    try { token = fs.readFileSync(csv, 'utf8').split(/\r?\n/).map(l => l.split(',')).find(([r]) => r === room)?.[1]; } catch { /* no demo yet */ }
    if (!token) fail(`No demo token for room ${room}. Start the laptop demo first (npm run demo, in another window), then run this again.`);
  }
  const up = await new Promise(ok => http.get({ host: '127.0.0.1', port, path: '/health', timeout: 2000 }, res => { res.resume(); ok(res.statusCode === 200); }).on('error', () => ok(false)));
  if (!up) say(`Note: the laptop demo is not answering on port ${port}. Start it with "npm run demo" in another window; the TV will find it once it runs.`);
  const r = A('reverse', `tcp:${port}`, `tcp:${port}`);
  if (!r.ok) fail('Could not link the TV to this computer (adb reverse): ' + r.out);
  say(`Linked: the TV reaches this computer's port ${port} as ${api} (until the TV or adb restarts; run this again then).`);
} else if (!token) fail('--api needs --token too.');
if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(api)) fail('The app only accepts an https address, or http://localhost through adb reverse.');

// ---- open ----
const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;          // adb shell joins its arguments into one command line on the TV
const extras = ['--es', 'room', q(room), '--es', 'api', q(api), '--es', 'token', q(token)];
if (opt('--guest')) extras.push('--es', 'guest', q(opt('--guest')));
const s = A('shell', 'am', 'start', '-W', '-S', '-n', ACTIVITY, ...extras);    // -W: return once the app is on screen
if (/Error|Exception/.test(s.out) || !/Status: ok|Complete/.test(s.out)) fail('Could not open the app: ' + s.out);
const dbg = A('shell', 'dumpsys', 'package', PKG).out.includes('DEBUGGABLE');
say(`
Opened Lamora TV on ${serial} as room ${room}${demo ? ', using the laptop demo' : ''}.
- Remote: on the TV. The app is also in the TV's app list ("Lamora TV").
- Diagnostics on the TV: on Home press Up Up Down Down Left Right.${dbg ? `
- Inspect the page from this computer: open chrome://inspect in Chrome (test build only).` : ''}`);
