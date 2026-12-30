/* Orbit online backup.
   Every record is scrambled on the phone first, so this server only ever holds data it cannot read.
   Each account is its own small database. Older versions of a record are kept, and there is no way to delete one. */
import { DurableObject } from 'cloudflare:workers';
const ORIGIN = 'https://jscarp9.github.io', MAX_ACCOUNTS = 40, MAX_RECORD = 700000, MAX_BODY = 2000000, MAX_TOTAL = 150e6, MAX_PUT = 100, KEEP = 12;
const cors = { 'Access-Control-Allow-Origin': ORIGIN, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Max-Age': '86400', 'Cache-Control': 'no-store' };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const HEX = /^[0-9a-f]{64}$/, B64 = /^[A-Za-z0-9+/=]+$/;

export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (path === '/' || path === '/ping') return json({ orbit: 1 });
    if (req.method !== 'POST' || path !== '/sync') return json({ error: 'not found' }, 404);
    if (+req.headers.get('content-length') > MAX_BODY) return json({ error: 'size' }, 413);
    let b; try { const t = await req.text(); if (t.length > MAX_BODY) return json({ error: 'size' }, 413); b = JSON.parse(t); } catch { return json({ error: 'bad json' }, 400); }
    const put = b?.put ?? [];
    if (!HEX.test(String(b?.id)) || !Array.isArray(put) || put.length > MAX_PUT) return json({ error: 'bad request' }, 400);
    for (const p of put) if (!HEX.test(String(p?.k)) || typeof p.d !== 'string' || p.d.length < 20 || p.d.length > MAX_RECORD || !B64.test(p.d) || !Number.isInteger(p.base) || p.base < 0) return json({ error: 'bad record' }, 400);
    try {
      const box = env.VAULT.get(env.VAULT.idFromName(b.id));
      if (put.length && !(await box.known())) {
        if (!(await env.VAULT.get(env.VAULT.idFromName('accounts')).admit(b.id, MAX_ACCOUNTS))) return json({ error: 'full' }, 403);
      }
      const [r, s] = await box.sync(Math.max(0, +b.since || 0), put);
      return json(r, s);
    } catch (e) { console.error(e); return json({ error: 'server' }, 500); }
  }
};

export class Vault extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.sql = ctx.storage.sql; }
  open() {
    this.sql.exec('CREATE TABLE IF NOT EXISTS rec (k TEXT PRIMARY KEY, rev INTEGER, at INTEGER, d TEXT)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS rec_rev ON rec (rev)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS old (k TEXT, rev INTEGER, at INTEGER, d TEXT, PRIMARY KEY (k, rev))');
  }
  rows(q, ...a) { return this.sql.exec(q, ...a).toArray(); }
  has() { return this.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'rec'").length > 0; }
  known() { return this.has() && this.rows('SELECT 1 AS x FROM rec LIMIT 1').length > 0; }
  admit(id, max) {
    this.sql.exec('CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, at INTEGER)');
    if (this.rows('SELECT 1 AS x FROM accounts WHERE id = ?', id).length) return true;
    if (this.rows('SELECT COUNT(*) AS n FROM accounts')[0].n >= max) return false;
    this.sql.exec('INSERT INTO accounts (id, at) VALUES (?, ?)', id, Date.now());
    return true;
  }
  sync(since, put) {
    if (!put.length && !this.has()) return [{ exists: false, rev: 0, ok: {}, stale: [], recs: [], more: false }, 200];
    this.open();
    if (put.length && this.ctx.storage.sql.databaseSize > MAX_TOTAL) return [{ error: 'full' }, 413];
    const exists = this.rows('SELECT 1 AS x FROM rec LIMIT 1').length > 0, ok = {}, stale = [], now = Date.now();
    this.ctx.storage.transactionSync(() => {
      let top = this.rows('SELECT COALESCE(MAX(rev), 0) AS n FROM rec')[0].n;
      for (const p of put) {
        const cur = this.rows('SELECT rev, at, d FROM rec WHERE k = ?', p.k)[0];
        /* someone saved a newer copy first: send it back so the phone can combine the two */
        if ((cur ? cur.rev : 0) !== p.base) { stale.push(p.k); continue; }
        if (cur) {
          this.sql.exec('INSERT OR REPLACE INTO old (k, rev, at, d) VALUES (?, ?, ?, ?)', p.k, cur.rev, cur.at, cur.d);
          this.trim(p.k, now);
        }
        this.sql.exec('INSERT OR REPLACE INTO rec (k, rev, at, d) VALUES (?, ?, ?, ?)', p.k, ++top, now, p.d);
        ok[p.k] = top;
      }
    });
    const recs = []; let size = 0, more = false, rev = since;
    for (const r of this.sql.exec('SELECT k, rev, d FROM rec WHERE rev > ? ORDER BY rev', since)) {
      if (ok[r.k] !== r.rev) { if (recs.length && (recs.length >= 200 || size + r.d.length > 1500000)) { more = true; break; } recs.push(r); size += r.d.length; }
      rev = r.rev;
    }
    for (const k of stale) if (!recs.some(r => r.k === k)) { const r = this.rows('SELECT k, rev, d FROM rec WHERE k = ?', k)[0]; if (r) recs.push(r); }
    return [{ exists, rev, ok, stale, recs, more }, 200];
  }
  /* keep the newest versions, then the last one of each day for 60 days */
  trim(k, now) {
    const seen = new Set(); let n = 0;
    for (const r of this.rows('SELECT rev, at FROM old WHERE k = ? ORDER BY rev DESC', k)) {
      const day = new Date(r.at).toISOString().slice(0, 10);
      if (++n > KEEP && (seen.has(day) || now - r.at > 60 * 864e5)) this.sql.exec('DELETE FROM old WHERE k = ? AND rev = ?', k, r.rev);
      seen.add(day);
    }
  }
}
