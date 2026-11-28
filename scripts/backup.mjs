// Consistent SQLite backup while the server runs:  npm run backup
// Writes backups/elyf-YYYYMMDD-HHMMSS.db and keeps the newest BACKUP_KEEP files (default 14).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
try { process.loadEnvFile(process.env.ENV_FILE || '.env'); } catch {}
const src = resolve(process.env.DB_PATH || './data/elyf.db');
const dir = resolve(process.env.BACKUP_DIR || './backups');
const keep = Number(process.env.BACKUP_KEEP || 14);
mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const out = join(dir, `elyf-${stamp}.db`);
const db = new DatabaseSync(src, { readOnly: true });
db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
db.close();
const check = new DatabaseSync(out, { readOnly: true });
const ok = check.prepare('PRAGMA integrity_check').get();
const regs = check.prepare('SELECT COUNT(*) n FROM registrations').get().n;
check.close();
if (Object.values(ok)[0] !== 'ok') { console.error('Backup failed the integrity check:', ok); process.exit(1); }
const files = readdirSync(dir).filter((f) => /^elyf-\d{8}-\d{6}\.db$/.test(f)).sort().reverse();
for (const f of files.slice(keep)) rmSync(join(dir, f));
console.log(`Backup written: ${out} (${(statSync(out).size / 1024).toFixed(0)} KB, ${regs} hosted registration files). Keeping ${Math.min(files.length, keep)} backups.`);
