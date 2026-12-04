// Housekeeping for the data folder: a copy of everything that matters once a day, and removal of data nobody needs any more.
// No dependencies. Backups are plain folders (data/backups/YYYY-MM-DD/), so restoring is "copy the files back while the server is stopped".
import fs from 'node:fs';
import path from 'node:path';

const FILES = ['db.json', 'menu.json', 'content.json', 'tokens.json', 'transfer.json', 'flights.json', 'trains.json', 'staff.json'];
const DIRS = ['menu-img', 'content-img'];   // pictures never change once written, so a backup links to them instead of copying them again

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const a = path.join(src, e.name), b = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(a, b);
    else { try { fs.linkSync(a, b); } catch { fs.copyFileSync(a, b); } }
  }
}

export function createBackups({ dataDir, keepDays = 14, now = () => new Date(), flush = () => {} }) {
  const root = path.join(dataDir, 'backups');
  const dayName = d => d.toISOString().slice(0, 10);
  function run() {
    flush();
    const day = dayName(now()), dst = path.join(root, day);
    if (fs.existsSync(path.join(dst, '.done'))) return { skipped: true, day };
    fs.rmSync(dst, { recursive: true, force: true });
    fs.mkdirSync(dst, { recursive: true });
    for (const f of FILES) { const a = path.join(dataDir, f); if (fs.existsSync(a)) fs.copyFileSync(a, path.join(dst, f)); }
    for (const d of DIRS) { const a = path.join(dataDir, d); if (fs.existsSync(a)) copyTree(a, path.join(dst, d)); }
    fs.writeFileSync(path.join(dst, '.done'), new Date().toISOString());      // a half-written backup (power cut) has no .done and is redone
    const old = fs.readdirSync(root).filter(n => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort().slice(0, -keepDays);
    for (const n of old) fs.rmSync(path.join(root, n), { recursive: true, force: true });
    return { skipped: false, day, removed: old.length };
  }
  function last() {
    try { return fs.readdirSync(root).filter(n => /^\d{4}-\d{2}-\d{2}$/.test(n) && fs.existsSync(path.join(root, n, '.done'))).sort().pop() || null; } catch { return null; }
  }
  return { run, last };
}

// Messages for a room are only useful for a short while; this keeps db.json from growing for ever.
export function pruneDb(db, { nowMs = Date.now(), messageDays = 60 } = {}) {
  const cutoff = nowMs - messageDays * 864e5, before = db.messages.length;
  db.messages = db.messages.filter(m => Date.parse(m.at) >= cutoff);
  return before - db.messages.length;
}
