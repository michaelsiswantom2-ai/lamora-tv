// Build: web/index.html  ->  app/src/main/assets/index.html
//   - inlines web/vendor/qrcode.js (no CDN, works offline on the TV)
//   - minifies CSS and JS (smaller APK, faster parse on a weak CPU)
//   - drops the desktop-only help note
//   - REFUSES to build while placeholder content is still in CONFIG (sample prices, fake phone numbers, the demo Wi-Fi
//     password ...), so an unfinished page cannot reach a guest. For testing:  npm run build:dev
// Usage:  npm install && npm run build        (edit web/index.html, never the generated asset)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// TOOLS_DIR lets CI or a shared folder supply esbuild; otherwise it comes from this project's node_modules
const require = createRequire(path.join(process.env.TOOLS_DIR || root, 'noop.js'));
const esbuild = require('esbuild');

const DEV = process.argv.includes('--dev') || process.env.DEV === '1';
const TARGET = 'chrome84'; // oldest System WebView this page supports (flex gap, aspect-ratio need 84+)
const js = async (code) => (await esbuild.transform(code, { loader: 'js', minify: true, target: TARGET, legalComments: 'inline' })).code.trim();
const css = async (code) => (await esbuild.transform(code, { loader: 'css', minify: true, target: TARGET, legalComments: 'none' })).code.trim();

const src = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
let html = src;

// 0. placeholder check: what must be replaced before a guest sees the page
const problems = [], notes = [];
const serverMenu = /menuSrc:'server'/.test(src);   // the menu, pictures and prices live on the hotel server (F&B staff edit them at /staff/menu): the sample list in CONFIG is never shown
const sample = ((src.match(/sample:\[([^\]]*)\]/) || [, ''])[1].match(/'[^']+'/g) || []).filter(x => !(serverMenu && /^'(menu|prices)'$/.test(x)));
if (sample.length) problems.push(`CONFIG.sample still lists ${sample.join(', ')}: enter the real ${serverMenu ? '' : 'menu, prices, '}transfer prices and hotel facts (service charge 10% + tax 10% on the total, i.e. 21%, is already set), then empty that list`);
for (const [re, what] of [[/wa:'6281200000000'/, 'hotel.wa is the placeholder WhatsApp number'], [/tel:'\(0274\) 000-0000'/, 'hotel.tel is the placeholder phone number'], [/pass:'welcome2025'/, 'hotel.pass is the demo Wi-Fi password'], [/ssid:'Lamora-Guest'/, 'hotel.ssid is the demo network name (ignore if that really is your guest network)']]) {
  if (re.test(src)) (what.includes('ignore if') ? notes : problems).push(what);
}
// the hotel logo: hotel.logo = 'logo.png' (a file in web/: png, jpg, svg or webp, up to 200 KB) is inlined into the page; empty = the dashed placeholder box shows
const logoM = /logo:'([^']*)'/.exec(src);
if (!logoM || !logoM[1]) problems.push("hotel.logo is empty: the dashed 'HOTEL LOGO' placeholder would show on every guest TV. Put the logo file in web/ (png, jpg, svg or webp) and set hotel.logo:'logo.png'");
else if (!/^(data:image\/|https:\/\/)/.test(logoM[1])) {
  const f = path.join(root, 'web', logoM[1]), mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', webp: 'image/webp' }[path.extname(logoM[1]).slice(1).toLowerCase()];
  if (!fs.existsSync(f) || !mime) problems.push(`hotel.logo '${logoM[1]}' is not a png, jpg, svg or webp file in web/`);
  else if (fs.statSync(f).size > 200 * 1024) problems.push(`hotel.logo '${logoM[1]}' is over 200 KB: shrink it (the TV shows it about 190 px wide)`);
  else html = html.replace(logoM[0], () => `logo:'data:${mime};base64,${fs.readFileSync(f).toString('base64')}'`);
}
if (serverMenu) notes.push("menuSrc is 'server': the TV shows the menu, pictures and prices from the hotel server (F&B staff edit them at /staff/menu); until the server has a menu the TV says \"Menu is being updated\"");
if (/portal:\{[^}]*login:''/.test(src)) notes.push('hotel.portal.login is empty: the Wi-Fi screen shows the sign-in username and password to type; a second "sign in" QR only appears when the portal supports an auto-login address');
if (/hospital:''/.test(src)) notes.push('hotel.hospital is empty: the "Nearest hospital" entry stays hidden');
if (/reviewUrl:''/.test(src)) notes.push('hotel.reviewUrl is empty: no public-review QR after a 4-5 star rating');
if (/apps:\[\['Live TV','',''\]/.test(src)) notes.push('the Live TV tile is hidden until you give it a package or TV input id (CONFIG.apps)');
if (problems.length && !DEV) {
  console.error('\nBUILD REFUSED: placeholder content is still in web/index.html\n' + problems.map(p => '  - ' + p).join('\n') + '\n\nFix these in CONFIG, or build a test copy with:  npm run build:dev\n');
  process.exit(1);
}

// the build date is shown on the TV's staff diagnostics screen, so you can tell which page a TV runs
html = html.replace("const BUILD='dev';", () => `const BUILD='${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC${DEV ? ' dev' : ''}';`);

// 1. local vendor scripts -> inline
for (const m of [...html.matchAll(/<script src="(vendor\/[^"]+)"><\/script>/g)]) {
  const lib = fs.readFileSync(path.join(root, 'web', m[1]), 'utf8');
  const lic = fs.readFileSync(path.join(root, 'LICENSES.txt'), 'utf8').split('\n\n').find(b => /Permission is hereby granted/.test(b));
  // the MIT licence asks that the notice travels with the code, so it stays in the shipped page as a /*! */ comment
  html = html.replace(m[0], () => `<script>/*! QR Code Generator for JavaScript, Copyright (c) 2009 Kazuhiko Arase, MIT license. ${lic.replace(/\s+/g, ' ').trim().replace(/\*\//g, '* /')} */\n${lib}</script>`);
}
// 2. minify every inline <style> and <script>
const parts = [];
html = html.replace(/<(style|script)>([\s\S]*?)<\/\1>/g, (_, tag, body) => { parts.push([tag, body]); return `\u0000${parts.length - 1}\u0000`; });
const done = await Promise.all(parts.map(async ([tag, body]) => `<${tag}>${tag === 'style' ? await css(body) : await js(body)}</${tag}>`));
html = html.replace(/\u0000(\d+)\u0000/g, (_, i) => done[+i]);
// 3. markup: drop dev note and comments, collapse whitespace between tags
html = html.replace(/<p class="note">[\s\S]*?<\/p>/, '').replace(/<!--[\s\S]*?-->/g, '').replace(/>\s+</g, '><').trim();

const out = path.join(root, 'app/src/main/assets/index.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
const kb = (n) => (n / 1024).toFixed(1) + ' KB';
if (DEV && problems.length) console.warn('DEV build with placeholders:\n' + problems.map(p => '  - ' + p).join('\n'));
for (const n of notes) console.warn('note: ' + n);
console.log(`web/index.html ${kb(Buffer.byteLength(src))} (+ qrcode.js) -> assets/index.html ${kb(Buffer.byteLength(html))}`);
