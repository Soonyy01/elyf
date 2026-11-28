// Agent registration files: hosted by Elyf (at /r/<slug>.json) or fetched from the owner's own HTTPS URL.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { randomBytes } from 'node:crypto';
import { cfg } from './config.js';
import { one, run, now, httpErr } from './db.js';

const PRIVATE = [/^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^0\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^::1$/, /^f[cd]/i, /^fe80/i, /^::ffff:/i];
async function assertPublic(u) {
  const url = new URL(u);
  if (url.protocol !== 'https:') throw new Error('only https registration URLs are fetched');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => PRIVATE.some((re) => re.test(a.address)))) throw new Error('registration URL must resolve to a public address');
}

export const registryRef = () => `eip155:${cfg.chainId}:${cfg.identity}`;
export const hostedPrefix = () => `${cfg.publicUrl}/r/`;
const slugFromUri = (uri) => (uri && uri.startsWith(hostedPrefix()) ? uri.slice(hostedPrefix().length).replace(/\.json$/, '') : null);

export function sanitizeRegistration(input = {}) {
  const s = (v, n) => String(v ?? '').trim().slice(0, n);
  const services = Array.isArray(input.services) ? input.services.slice(0, 20).map((x) => ({
    name: s(x.name, 60), endpoint: s(x.endpoint, 300), price: s(x.price, 40), protocol: s(x.protocol || 'x402', 20),
  })).filter((x) => x.name && /^https:\/\//.test(x.endpoint)) : [];
  const name = s(input.name, 60);
  if (!name) throw httpErr(400, 'Agent name is required');
  return { name, description: s(input.description, 1000), website: /^https:\/\//.test(input.website || '') ? s(input.website, 200) : '', services };
}

/** Create or update a hosted registration file. Returns its URI. */
export function saveRegistration(ownerAddr, data, slug = null) {
  const clean = sanitizeRegistration(data);
  if (slug) {
    const r = one('SELECT owner FROM registrations WHERE slug=?', slug);
    if (r && r.owner !== ownerAddr) throw httpErr(403, 'You do not own this registration file');
  } else slug = randomBytes(9).toString('base64url');
  run('INSERT INTO registrations(slug,owner,json,updated_at) VALUES(?,?,?,?) ON CONFLICT(slug) DO UPDATE SET json=excluded.json, owner=excluded.owner, updated_at=excluded.updated_at',
    slug, ownerAddr, JSON.stringify(clean), now());
  return { slug, uri: `${hostedPrefix()}${slug}.json` };
}

/** Public JSON for a hosted file, in ERC-8004 registration format, naming the on-chain identity it belongs to. */
export function hostedFile(slug) {
  const r = one('SELECT * FROM registrations WHERE slug=?', slug);
  if (!r) return null;
  const d = JSON.parse(r.json);
  const agent = one('SELECT id FROM agents WHERE uri=?', `${hostedPrefix()}${slug}.json`);
  return {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1', name: d.name, description: d.description,
    ...(d.website ? { website: d.website } : {}),
    endpoints: d.services.map((x) => ({ name: x.name, endpoint: x.endpoint, protocol: x.protocol, price: x.price })),
    registrations: agent ? [{ agentId: agent.id, agentRegistry: registryRef() }] : [],
  };
}

/** Load and check the registration file behind an agent's URI. */
export async function loadRegistration(agent) {
  if (!agent.uri) return { file: null, source: 'none', linked: false, error: 'No registration URI' };
  const slug = slugFromUri(agent.uri);
  let file = null, error = null, source = slug ? 'elyf' : 'external';
  if (slug) file = hostedFile(slug);
  else {
    const c = one('SELECT * FROM uri_cache WHERE uri=?', agent.uri);
    if (c && now() - c.fetched_at < 3600e3) { file = c.body ? JSON.parse(c.body) : null; error = c.error; }
    else {
      try {
        await assertPublic(agent.uri);
        const r = await fetch(agent.uri, { redirect: 'error', signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
        const text = (await r.text()).slice(0, 65536);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        file = JSON.parse(text);
      } catch (e) { error = e.message; }
      run('INSERT OR REPLACE INTO uri_cache(uri,body,fetched_at,error) VALUES(?,?,?,?)', agent.uri, file ? JSON.stringify(file) : null, now(), error);
    }
  }
  const regs = Array.isArray(file?.registrations) ? file.registrations : [];
  const linked = regs.some((x) => Number(x.agentId) === agent.id && String(x.agentRegistry || '').toLowerCase() === registryRef().toLowerCase());
  return { file, source, linked, error };
}
