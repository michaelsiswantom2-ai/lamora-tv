// Creates one secret token per room.
//   node server/make-tokens.mjs 0101 0102 0103        (or:  node server/make-tokens.mjs --file rooms.txt  with one room per line)
// - data/tokens.json gets the SHA-256 of each token (the server never stores the token itself).
// - The tokens themselves are printed once as CSV "room,token". Put them into provision.sh's rooms.csv
//   (ip,room,token) and keep that file private. Running it again for a room replaces that room's token.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = path.resolve(process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'data'));
let rooms = process.argv.slice(2);
if (rooms[0] === '--file') rooms = fs.readFileSync(rooms[1], 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
rooms = rooms.filter(r => /^[A-Za-z0-9._-]{1,20}$/.test(r));
if (!rooms.length) { console.error('usage: node server/make-tokens.mjs 0101 0102 ...'); process.exit(1); }

fs.mkdirSync(DATA, { recursive: true });
const file = path.join(DATA, 'tokens.json');
let t = {};
try { t = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* new file */ }
for (const r of rooms) {
  const token = crypto.randomBytes(24).toString('base64url');
  t[r] = crypto.createHash('sha256').update(token).digest('hex');
  console.log(`${r},${token}`);
}
fs.writeFileSync(file, JSON.stringify(t, null, 1), { mode: 0o600 });
console.error(`\nSaved ${rooms.length} token hash(es) to ${file}. The tokens above are shown only once.`);
