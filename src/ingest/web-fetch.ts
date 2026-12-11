// Safe page fetch for the knowledge-base crawler (src/ingest/web-crawl.ts).
//
// GUARD (rule 4c) — SSRF + load:
//   Protects this server from being pointed at internal addresses through a
//   URL an admin types (or a link / redirect on the crawled site): only
//   http(s) on ports 80/443, the host's DNS answer must be PUBLIC (no loopback,
//   private, link-local / cloud metadata 169.254.x, CGNAT, multicast, ULA…),
//   checked inside the socket's own DNS lookup so the IP that is checked is the
//   IP that is connected to (no DNS-rebinding gap); redirects are followed by
//   hand (max 5), each one checked again. Only text/html / xml bodies, 2 MB
//   cap, 15 s timeout.
//   False trigger: a site on an internal network / a non-standard port.
//   Bypass: upload or paste that content in Knowledge Base › Knowledge.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

export const CRAWLER_UA = 'OptimarkKnowledgeBot/1.0 (+customer-service knowledge import)';
const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;

/** True for an address that is reachable on the public internet. */
export function isPublicIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;        // CGNAT
    if (a === 169 && b === 254) return false;                   // link-local / metadata
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0) return false;                     // 192.0.0.0/24, 192.0.2.0/24
    if (a === 198 && (b === 18 || b === 19)) return false;      // benchmarking
    if (a >= 224) return false;                                  // multicast / reserved / broadcast
    return true;
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase();
    if (x === '::' || x === '::1') return false;
    const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPublicIp(mapped[1]!);
    if (/^f[cd]/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x)) return false; // ULA, link-local, multicast
    if (x.startsWith('2001:db8') || x.startsWith('64:ff9b')) return false;
    return true;
  }
  return false;
}

export class FetchRefused extends Error {}

/** Checks a URL's shape before any network call. */
export function checkUrlShape(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new FetchRefused('Alamat website tidak valid.'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new FetchRefused('Hanya alamat http:// atau https:// yang bisa dibaca.');
  if (u.username || u.password) throw new FetchRefused('Alamat tidak boleh berisi username/password.');
  if (u.port && !['80', '443'].includes(u.port)) throw new FetchRefused('Hanya port standar (80/443) yang diizinkan.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host || /^localhost$/i.test(host) || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) throw new FetchRefused('Alamat internal tidak bisa dibaca.');
  if (net.isIP(host) && !isPublicIp(host)) throw new FetchRefused('Alamat internal / privat tidak bisa dibaca.');
  return u;
}

/** DNS lookup that only ever hands the socket a public address. */
function safeLookup(hostname: string, options: dns.LookupOptions, cb: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void): void {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err, '', 4);
    const list = addrs as dns.LookupAddress[];
    if (!list.length || list.some((a) => !isPublicIp(a.address))) {
      const e = new FetchRefused(`${hostname} mengarah ke alamat internal / privat.`) as NodeJS.ErrnoException;
      e.code = 'EPRIVATE';
      return cb(e, '', 4);
    }
    if ((options as { all?: boolean }).all) return cb(null, list);
    cb(null, list[0]!.address, list[0]!.family);
  });
}

export interface FetchedPage { url: string; status: number; contentType: string; body: string }

function once(u: URL, accept: string): Promise<{ status: number; location: string | null; contentType: string; body: string }> {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, {
      method: 'GET', lookup: safeLookup as unknown as typeof dns.lookup, timeout: TIMEOUT_MS,
      // Node tries each address for only 250 ms by default ("happy eyeballs"),
      // so a site whose TCP connect takes ~1 s from this VPS (rrfx.co.id via
      // Cloudflare, 2026-12-07) failed on every address with ETIMEDOUT.
      ...({ autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 2500 } as object),
      headers: { 'user-agent': CRAWLER_UA, accept, 'accept-language': 'id,en;q=0.8' },
    }, (res) => {
      const status = res.statusCode ?? 0;
      const contentType = String(res.headers['content-type'] ?? '');
      if (status >= 300 && status < 400) { res.resume(); return resolve({ status, location: res.headers.location ?? null, contentType, body: '' }); }
      if (status >= 200 && status < 300 && !/text\/html|application\/xhtml|xml|text\/plain/i.test(contentType)) {
        res.resume(); return resolve({ status: 415, location: null, contentType, body: '' });
      }
      let size = 0; const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BYTES) { req.destroy(new FetchRefused('Halaman lebih besar dari 2 MB.')); return; }
        parts.push(c);
      });
      res.on('end', () => resolve({ status, location: null, contentType, body: Buffer.concat(parts).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout (15 s)')));
    req.on('error', reject);
    req.end();
  });
}

/** GET with the guard above; follows up to 5 redirects, each re-checked. */
export async function safeFetch(raw: string, accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5'): Promise<FetchedPage> {
  let u = checkUrlShape(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const r = await once(u, accept);
    if (r.status >= 300 && r.status < 400 && r.location) {
      u = checkUrlShape(new URL(r.location, u).toString());
      continue;
    }
    return { url: u.toString(), status: r.status, contentType: r.contentType, body: r.body };
  }
  throw new FetchRefused('Terlalu banyak redirect.');
}

/** One public IPv4/IPv6 address of `host` (all answers must be public), for pinning the renderer. */
export async function resolvePublic(host: string): Promise<string> {
  if (net.isIP(host)) { if (!isPublicIp(host)) throw new FetchRefused('Alamat internal / privat tidak bisa dibaca.'); return host; }
  const list = await dns.promises.lookup(host, { all: true });
  if (!list.length || list.some((a) => !isPublicIp(a.address))) throw new FetchRefused(`${host} mengarah ke alamat internal / privat.`);
  return (list.find((a) => a.family === 4) ?? list[0]!).address;
}
