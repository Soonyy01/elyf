// SQLite (node:sqlite, built in to Node 22). The database is an index of Elysium plus hosted registration files.
// HYPE amounts are stored in micro-HYPE (1e-6 HYPE).
// Everything in it except sessions and registration drafts can be rebuilt from the chain.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { cfg } from './config.js';

mkdirSync(dirname(cfg.dbPath), { recursive: true });
export const db = new DatabaseSync(cfg.dbPath);
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS agents(id INTEGER PRIMARY KEY, owner TEXT NOT NULL, wallet TEXT, uri TEXT, registered_at INTEGER NOT NULL,
  owner_since INTEGER NOT NULL, transfers INTEGER NOT NULL DEFAULT 0, defaulted INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS a_owner ON agents(owner); CREATE INDEX IF NOT EXISTS a_wallet ON agents(wallet);
CREATE TABLE IF NOT EXISTS ownership(agent_id INTEGER NOT NULL, owner TEXT NOT NULL, since INTEGER NOT NULL, tx TEXT);
CREATE TABLE IF NOT EXISTS wallet_history(agent_id INTEGER NOT NULL, wallet TEXT, since INTEGER NOT NULL, tx TEXT);
CREATE TABLE IF NOT EXISTS payments(id TEXT PRIMARY KEY, tx TEXT NOT NULL, block INTEGER NOT NULL, ts INTEGER NOT NULL,
  from_addr TEXT NOT NULL, to_addr TEXT NOT NULL, amount INTEGER NOT NULL, agent_from INTEGER, agent_to INTEGER);
CREATE INDEX IF NOT EXISTS p_to ON payments(agent_to, ts); CREATE INDEX IF NOT EXISTS p_from ON payments(agent_from, ts); CREATE INDEX IF NOT EXISTS p_fromaddr ON payments(from_addr);
CREATE TABLE IF NOT EXISTS feedback(id TEXT PRIMARY KEY, agent_id INTEGER NOT NULL, from_addr TEXT NOT NULL, score INTEGER NOT NULL, tag TEXT,
  payment_tx TEXT, comment TEXT, tx TEXT, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS f_agent ON feedback(agent_id, ts);
CREATE TABLE IF NOT EXISTS stakes(agent_id INTEGER NOT NULL, backer TEXT NOT NULL, amount INTEGER NOT NULL, PRIMARY KEY(agent_id, backer));
CREATE TABLE IF NOT EXISTS lenders(address TEXT PRIMARY KEY, shares TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS loans(id TEXT PRIMARY KEY, agent_id INTEGER NOT NULL, principal INTEGER NOT NULL, fee INTEGER NOT NULL, due INTEGER NOT NULL,
  borrowed_at INTEGER NOT NULL, status TEXT NOT NULL, closed_at INTEGER, covered INTEGER DEFAULT 0, tx TEXT);
CREATE INDEX IF NOT EXISTS l_agent ON loans(agent_id);
CREATE TABLE IF NOT EXISTS covered(backer TEXT NOT NULL, agent_id INTEGER NOT NULL, amount INTEGER NOT NULL, ts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pool(k TEXT PRIMARY KEY, v INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS registrations(slug TEXT PRIMARY KEY, owner TEXT NOT NULL, json TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, address TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS nonces(nonce TEXT PRIMARY KEY, address TEXT NOT NULL, message TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS x402_used(id TEXT PRIMARY KEY, payer TEXT, amount INTEGER, resource TEXT, ts INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS uri_cache(uri TEXT PRIMARY KEY, body TEXT, fetched_at INTEGER NOT NULL, error TEXT);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);`);

export const now = () => Date.now();
export const one = (sql, ...a) => db.prepare(sql).get(...a);
export const all = (sql, ...a) => db.prepare(sql).all(...a);
export const run = (sql, ...a) => db.prepare(sql).run(...a);
export const kvGet = (k, d = null) => one('SELECT v FROM kv WHERE k=?', k)?.v ?? d;
export const kvSet = (k, v) => run('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, String(v));
export function tx(fn) { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } }
export const httpErr = (status, message, code) => Object.assign(new Error(message), { status, code });
