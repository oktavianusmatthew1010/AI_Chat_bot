// Knowledge base from a website (owner 2026-12-05: "knowledge base juga bisa
// dibuat untuk di ambil dari website, di crawl").
//
// One kb_web_sources row = a start URL. A crawl:
//   1. robots.txt (Disallow for *, Sitemap: lines) → sitemap.xml URLs, else
//      breadth-first links from the start page;
//   2. only the SAME host, UNDER the start path, no files / tracking params;
//   3. each page → readable text (main/article, no nav/footer/scripts) →
//      ingestKnowledge() as source "web:<host><path>" (same cleanup, chunking,
//      embeddings as an upload; safe replace-by-source);
//   4. unchanged pages (content hash) are skipped — no LLM / embedding cost;
//      pages gone from the site are removed from the knowledge base.
// Fetching goes through safeFetch() (SSRF guard, src/ingest/web-fetch.ts).
// Politeness: one request at a time, ~0.7 s apart, max_pages cap.
import { createHash } from 'node:crypto';
import { parse, type HTMLElement } from 'node-html-parser';
import { db } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { safeFetch, checkUrlShape, FetchRefused } from './web-fetch.js';

// ── pure helpers (unit-tested) ───────────────────────────────────────────────
const FILE_EXT = /\.(pdf|jpe?g|png|gif|webp|svg|ico|zip|rar|7z|gz|mp4|mp3|avi|mov|webm|docx?|xlsx?|pptx?|css|js|json|woff2?|ttf|eot|apk|exe|dmg)$/i;
const TRACKING = /^(utm_\w+|fbclid|gclid|msclkid|mc_[a-z]+|ref|_ga|igshid)$/i;

/** Canonical form of a link found on `base`, or null when it is not a page in scope. */
export function normalizeUrl(href: string, base: string): string | null {
  let u: URL;
  try { u = new URL(href, base); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  if (FILE_EXT.test(u.pathname)) return null;
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) u.port = '';
  let s = u.toString();
  if (u.pathname !== '/' && s.endsWith('/') && !u.search) s = s.slice(0, -1);
  return s;
}
/** A sitemap entry on this site's origin: staging / mirror sites often keep the
 *  production host in their sitemap (staging.x.com → www.x.com/...); the path is
 *  what the sitemap is about, so it is read from the host being crawled. */
export function onOrigin(href: string, origin: string): string {
  try { const u = new URL(href, origin); return `${origin}${u.pathname}${u.search}`; } catch { return href; }
}
/** Same host (www. ignored) and under the start URL's directory. */
export function inScope(url: string, start: string): boolean {
  const a = new URL(url), b = new URL(start);
  const host = (h: string) => h.toLowerCase().replace(/^www\./, '');
  if (host(a.hostname) !== host(b.hostname)) return false;
  const dir = b.pathname.endsWith('/') ? b.pathname : b.pathname.replace(/[^/]*$/, '');
  return a.pathname.startsWith(dir) || a.pathname === b.pathname;
}

/** robots.txt → Disallow rules for "*" (or our bot) + Sitemap: URLs. */
export function parseRobots(txt: string): { disallow: string[]; allow: string[]; sitemaps: string[] } {
  const out = { disallow: [] as string[], allow: [] as string[], sitemaps: [] as string[] };
  let applies = false, sawRule = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1]!.toLowerCase(), val = m[2]!.trim();
    if (key === 'sitemap') { if (val) out.sitemaps.push(val); continue; }
    if (key === 'user-agent') {
      if (sawRule) { applies = false; sawRule = false; }
      if (val === '*' || /optimarkknowledgebot/i.test(val)) applies = true;
      continue;
    }
    if (key === 'disallow' || key === 'allow') {
      sawRule = true;
      if (applies && val) (key === 'disallow' ? out.disallow : out.allow).push(val);
    }
  }
  return out;
}
export function robotsAllows(rules: { disallow: string[]; allow: string[] }, url: string): boolean {
  const p = new URL(url).pathname + new URL(url).search;
  const match = (r: string) => {
    const re = new RegExp('^' + r.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*').replace(/\\\$$/, '$'));
    return re.test(p);
  };
  const longest = (list: string[]) => Math.max(-1, ...list.filter(match).map((r) => r.length));
  return longest(rules.allow) >= longest(rules.disallow);
}

/** <loc> entries of a sitemap (urlset) or a sitemap index (sitemapindex). */
export function parseSitemap(xml: string): { pages: string[]; sitemaps: string[] } {
  const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]!.replace(/&amp;/g, '&'));
  return /<sitemapindex/i.test(xml) ? { pages: [], sitemaps: locs } : { pages: locs, sitemaps: [] };
}

const DROP = 'script,style,noscript,template,svg,iframe,nav,header,footer,aside,form,button,select,[role=navigation],[role=banner],[role=contentinfo],[aria-hidden=true],.cookie,#cookie,.cookies,.cookie-banner,.navbar,.menu,.breadcrumb,.breadcrumbs,.sidebar,.footer,.header';
/** Readable text of a page: headings as "# …", list / table rows as lines. */
export function extractPage(html: string): { title: string; text: string; links: string[] } {
  const root = parse(html, { comment: false, blockTextElements: { script: false, style: false, noscript: false, pre: true } });
  const links = root.querySelectorAll('a[href]').map((a) => a.getAttribute('href') ?? '').filter(Boolean);
  const title = (root.querySelector('title')?.text || root.querySelector('h1')?.text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  for (const el of root.querySelectorAll(DROP)) el.remove();
  // <main>/<article> narrow the page to its content, but only when they hold
  // most of it: a landing page can carry a small <article> (one testimonial
  // card) that would otherwise become the whole page (rrfx.co.id, 2026-12-07).
  const body = root.querySelector('body') ?? root;
  const bodyLen = body.text.replace(/\s+/g, ' ').trim().length;
  const holdsMost = (el: HTMLElement | null) => !!el && el.text.replace(/\s+/g, ' ').trim().length >= bodyLen * 0.4;
  const main = [root.querySelector('main'), root.querySelector('[role=main]'), root.querySelector('article')].find(holdsMost) ?? body;
  const lines: string[] = [];
  const walk = (el: HTMLElement) => {
    for (const c of el.childNodes) {
      if (c.nodeType === 3) { const t = c.text.replace(/\s+/g, ' ').trim(); if (t) lines.push(t); continue; }
      if (c.nodeType !== 1) continue;
      const e = c as HTMLElement;
      const tag = e.tagName?.toLowerCase();
      if (/^h[1-4]$/.test(tag)) { const t = e.text.replace(/\s+/g, ' ').trim(); if (t) lines.push(`\n# ${t}`); continue; }
      if (tag === 'li') { const t = e.text.replace(/\s+/g, ' ').trim(); if (t) lines.push(`- ${t}`); continue; }
      if (tag === 'tr') { const t = e.querySelectorAll('th,td').map((x) => x.text.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | '); if (t) lines.push(t); continue; }
      if (tag === 'br') continue;
      const block = /^(p|div|section|article|main|dd|dt|blockquote|pre|table|tbody|thead|ul|ol|details|summary)$/.test(tag);
      if (block) lines.push('');
      walk(e);
      if (block) lines.push('');
    }
  };
  walk(main as HTMLElement);
  const text = lines.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { title, text, links };
}
export const contentHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32);
export const sourceKey = (url: string): string => { const u = new URL(url); return `web:${u.hostname.replace(/^www\./, '')}${u.pathname}${u.search}`.slice(0, 250); };
export const MIN_TEXT = 200;

// ── crawl runner ─────────────────────────────────────────────────────────────
const GAP_MS = 700;
const running = new Set<number>(); // source ids
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const isCrawling = (id: number) => running.has(id);

interface SourceRow { id: number; market_id: number; code: string; start_url: string; max_pages: number; category: string }
type Stats = { found: number; done: number; added: number; updated: number; unchanged: number; empty: number; failed: number; removed: number; translated?: number; rendered?: number };

/** Starts a crawl in the background (no-op when that source is already running). */
export function startCrawl(sourceId: number): boolean {
  if (running.has(sourceId)) return false;
  running.add(sourceId);
  void crawlSource(sourceId).catch((err) => logger.error({ sourceId, err: String(err) }, 'web crawl crashed')).finally(() => running.delete(sourceId));
  return true;
}

async function crawlSource(sourceId: number): Promise<void> {
  const conn = await db();
  const s = (await conn.query<SourceRow>(
    'SELECT w.id, w.market_id, m.code, w.start_url, w.max_pages, w.category FROM kb_web_sources w JOIN markets m ON m.id = w.market_id WHERE w.id = $1', [sourceId])).rows[0];
  if (!s) return;
  const stats: Stats = { found: 0, done: 0, added: 0, updated: 0, unchanged: 0, empty: 0, failed: 0, removed: 0 };
  const save = (status: string, err: string | null = null) => conn.query(
    `UPDATE kb_web_sources SET status = $2, stats = $3, last_error = $4${status === 'done' || status === 'failed' ? ', last_crawled_at = NOW()' : ''} WHERE id = $1`,
    [sourceId, status, JSON.stringify(stats), err]);
  await save('running');
  // Headless browser for JavaScript-built pages, opened on the first one that needs it (src/ingest/web-render.ts).
  let renderer: import('./web-render.js').Renderer | null | undefined;
  let rendered = 0;
  try {
    const start = normalizeUrl(s.start_url, s.start_url) ?? s.start_url;
    checkUrlShape(start);
    const origin = new URL(start).origin;
    // robots.txt
    let robots = { disallow: [] as string[], allow: [] as string[], sitemaps: [] as string[] };
    try { const r = await safeFetch(`${origin}/robots.txt`, 'text/plain,*/*;q=0.5'); if (r.status === 200) robots = parseRobots(r.body); } catch { /* no robots.txt */ }
    // sitemap URLs
    const queue: string[] = [];
    const later: string[] = []; // listing pages (tags, categories, pagination): crawled after the content pages
    const seen = new Set<string>();
    // In-scope links are read from the crawled origin: inScope() ignores "www.",
    // so www.x.com/a and x.com/a used to be crawled — and ingested — twice (rrfx.co.id 2026-12-07).
    const push = (raw: string | null) => {
      if (!raw || !inScope(raw, start)) return;
      const u = new URL(raw).origin === origin ? raw : normalizeUrl(onOrigin(raw, origin), origin);
      if (u && !seen.has(u) && robotsAllows(robots, u)) { seen.add(u); (isListingUrl(u) ? later : queue).push(u); }
    };
    push(start);
    const maps = robots.sitemaps.length ? robots.sitemaps.slice(0, 5) : [`${origin}/sitemap.xml`];
    for (let i = 0; i < maps.length && i < 10 && queue.length + later.length < s.max_pages * 3; i++) {
      try {
        const r = await safeFetch(maps[i]!, 'application/xml,text/xml;q=0.9,*/*;q=0.5');
        if (r.status !== 200) continue;
        const sm = parseSitemap(r.body);
        for (const p of sm.pages) push(normalizeUrl(onOrigin(p, origin), origin));
        for (const m of sm.sitemaps.slice(0, 10)) if (!maps.includes(m)) maps.push(m);
      } catch { /* no sitemap → link following */ }
      await sleep(GAP_MS);
    }
    const visited = new Set<string>();
    const { ingestKnowledge } = await import('./knowledge.js');
    const { deleteChunksBySource } = await import('../retrieval/pgvector.js');
    const { runWithBusiness } = await import('../llm/business.js');
    const { marketLanguage, toMarketLanguage } = await import('./kb-language.js');
    const want = await marketLanguage(s.code); // pages are stored in the market's language (owner 2026-12-05)
    const prev = new Map((await conn.query<{ url: string; content_hash: string | null }>('SELECT url, content_hash FROM kb_web_pages WHERE source_id = $1', [sourceId])).rows.map((r) => [r.url, r.content_hash]));
    const page = (url: string, title: string | null, hash: string | null, chunks: number, status: string, note: string | null) => conn.query(
      `INSERT INTO kb_web_pages (source_id, url, title, content_hash, chunks, status, note, fetched_at) VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
       ON CONFLICT (source_id, url) DO UPDATE SET title = EXCLUDED.title, content_hash = EXCLUDED.content_hash, chunks = EXCLUDED.chunks, status = EXCLUDED.status, note = EXCLUDED.note, fetched_at = NOW()`,
      [sourceId, url, title, hash, chunks, status, note]);
    while ((queue.length || later.length) && visited.size < s.max_pages) {
      const url = (queue.shift() ?? later.shift())!;
      if (visited.has(url)) continue;
      visited.add(url);
      stats.found = Math.max(stats.found, Math.min(s.max_pages, visited.size + queue.length + later.length));
      try {
        const r = await safeFetch(url);
        const finalUrl = normalizeUrl(r.url, r.url) ?? r.url;
        if (r.status !== 200 || !/html|xhtml|text\/plain/i.test(r.contentType)) {
          stats.failed++; await page(url, null, null, 0, 'error', `HTTP ${r.status}`);
        } else if (!inScope(finalUrl, start)) {
          stats.failed++; await page(url, null, null, 0, 'blocked', `redirect keluar dari situs: ${finalUrl.slice(0, 120)}`);
        } else {
          let p = /html/i.test(r.contentType) ? extractPage(r.body) : { title: '', text: r.body.trim(), links: [] };
          let viaBrowser = false;
          let emptyNote = 'Teks terlalu sedikit (halaman kosong atau dibuat oleh JavaScript).';
          if (p.text.length < MIN_TEXT && /html/i.test(r.contentType)) {
            const { looksLikeAppShell, renderEnabled, openRenderer } = await import('./web-render.js');
            if (looksLikeAppShell(r.body) && renderEnabled()) {
              if (renderer === undefined) {
                renderer = await openRenderer(start).catch((err) => { logger.warn({ sourceId, err: String(err) }, 'KB crawler: browser could not start'); return null; });
              }
              if (renderer) {
                try {
                  const rr = await renderer.render(finalUrl);
                  const rp = extractPage(rr.html);
                  for (const l of rp.links) push(normalizeUrl(l, finalUrl));
                  if (rp.text.length > p.text.length) { p = rp; viaBrowser = true; }
                  emptyNote = 'Teks terlalu sedikit, juga setelah dibuka di browser (JavaScript).';
                } catch (err) {
                  emptyNote = `Gagal dibuka di browser: ${String(err instanceof Error ? err.message : err).slice(0, 120)}`;
                }
              } else emptyNote = 'Halaman dibuat oleh JavaScript; browser tidak tersedia di server.';
            }
          }
          for (const l of p.links) push(normalizeUrl(l, finalUrl));
          if (viaBrowser) rendered++;
          if (p.text.length < MIN_TEXT) {
            stats.empty++; await page(url, p.title || null, null, 0, 'empty', emptyNote);
          } else {
            const hash = contentHash(p.text);
            if (prev.get(url) === hash) {
              stats.unchanged++; await conn.query("UPDATE kb_web_pages SET fetched_at = NOW(), status = 'ok' WHERE source_id = $1 AND url = $2", [sourceId, url]);
            } else {
              const tr = await toMarketLanguage(`# ${p.title || url}\n\n${p.text}`.slice(0, 120_000), want);
              const text = `${tr.text}\n\n${want === 'en' ? 'Source' : 'Sumber'}: ${url}`;
              const ing = await runWithBusiness(s.code, () => ingestKnowledge(s.code, { category: s.category as never, source: sourceKey(url), text, lang: tr.translated ? want : undefined }));
              if (prev.has(url)) stats.updated++; else stats.added++;
              if (tr.translated) stats.translated = (stats.translated ?? 0) + 1;
              const notes = [viaBrowser ? 'Dibaca dengan browser (JavaScript).' : '', tr.translated ? `Diterjemahkan ke bahasa market (${want === 'en' ? 'English' : 'Indonesia'}).` : ''].filter(Boolean);
              await page(url, p.title || null, hash, ing.ingested, 'ok', notes.join(' ') || null);
            }
          }
        }
      } catch (err) {
        stats.failed++;
        // An error with an empty message used to leave the page row blank
        // (rrfx.co.id 2026-12-07): fall back to its name / string form, and log it.
        const msg = (err instanceof Error ? err.message || String(err) : String(err)) || 'Error tanpa pesan';
        if (!(err instanceof FetchRefused)) logger.warn({ sourceId, url, err: err instanceof Error ? err.stack ?? String(err) : String(err) }, 'KB crawler: page failed');
        await page(url, null, null, 0, err instanceof FetchRefused ? 'blocked' : 'error', msg.slice(0, 200));
      }
      stats.done++;
      await save('running');
      await sleep(GAP_MS);
    }
    // Pages that were stored before but are no longer on the site.
    for (const old of prev.keys()) {
      if (visited.has(old)) continue;
      // Stored under the other www-variant of this host (before links were folded
      // onto the crawled origin): a duplicate of a page read this crawl — drop it.
      const foreign = (() => { try { return new URL(old).origin !== origin; } catch { return true; } })();
      const exists = foreign ? false : await safeFetch(old).then((r) => r.status === 200).catch(() => false);
      if (exists && visited.size >= s.max_pages) continue; // still there, just beyond this crawl's page limit
      if (!exists) {
        await deleteChunksBySource(s.market_id, sourceKey(old));
        await conn.query('DELETE FROM kb_web_pages WHERE source_id = $1 AND url = $2', [sourceId, old]);
        stats.removed++;
      }
    }
    if (rendered) stats.rendered = rendered;
    await save('done');
    logger.info({ sourceId, market: s.code, start, ...stats }, 'web crawl done');
  } catch (err) {
    await save('failed', String(err instanceof Error ? err.message : err).slice(0, 300));
    logger.warn({ sourceId, err: String(err) }, 'web crawl failed');
  } finally {
    if (renderer) await renderer.close();
  }
}

/** Removes a website and all its knowledge. */
// A listing page (a blog tag / category / author index, page 2 of a list)
// only repeats article titles and snippets. optimark.ai's tag sitemap came
// first, so its 31 tag pages used up the 50-page budget and no article was
// read (owner 2026-12-07). Such pages go to the back of the queue.
// False trigger: a real content page under /category/ (a shop's category
// description) — still crawled, only later.
export function isListingUrl(u: string): boolean {
  let path: string;
  try { const x = new URL(u); path = x.pathname + x.search; } catch { return false; }
  return /\/(tags?|categor(y|ies)|kategori|author|penulis|label|topics?|archives?)(\/|$)|\/page\/\d+\/?$|[?&](page|paged)=\d+/i.test(path);
}

export async function deleteWebSource(marketId: number, sourceId: number): Promise<boolean> {
  const conn = await db();
  const s = (await conn.query<{ id: number }>('SELECT id FROM kb_web_sources WHERE id = $1 AND market_id = $2', [sourceId, marketId])).rows[0];
  if (!s) return false;
  const { deleteChunksBySource } = await import('../retrieval/pgvector.js');
  for (const p of (await conn.query<{ url: string }>('SELECT url FROM kb_web_pages WHERE source_id = $1', [sourceId])).rows) await deleteChunksBySource(marketId, sourceKey(p.url));
  await conn.query('DELETE FROM kb_web_sources WHERE id = $1', [sourceId]);
  return true;
}

/** After a restart: a crawl left "running" is marked failed. */
export async function resetStaleCrawls(): Promise<void> {
  await (await db()).query("UPDATE kb_web_sources SET status = 'failed', last_error = 'Dihentikan karena server restart — klik Crawl ulang.' WHERE status = 'running'");
}
/** Weekly refresh sweep. */
export async function runWeeklyCrawls(): Promise<void> {
  const due = (await (await db()).query<{ id: number }>(
    "SELECT id FROM kb_web_sources WHERE auto_refresh = 'weekly' AND status <> 'running' AND (last_crawled_at IS NULL OR last_crawled_at < NOW() - interval '7 days') ORDER BY last_crawled_at NULLS FIRST LIMIT 3")).rows;
  for (const d of due) startCrawl(d.id);
}
