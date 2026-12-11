// JavaScript rendering for the knowledge-base crawler (owner 2026-12-05: the
// RR Express site is a React app — its HTML is an empty <div id="root">, so the
// plain fetch read every page as "Kosong"). When a page's plain HTML has too
// little text, the crawler opens it in headless Chromium (playwright-core +
// the Chromium build in ~/.cache/ms-playwright) and reads the rendered DOM.
//
// GUARD (rule 4c) — SSRF + load, for the browser:
//   Protects: the browser being used to reach internal addresses. The site's
//   host is resolved in Node and every answer must be public (resolvePublic);
//   Chromium is then started with --host-resolver-rules that pin THAT host to
//   THAT checked IP and make EVERY other host unresolvable — so redirects,
//   third-party scripts, iframes or fetch() to anything else (internal or not)
//   cannot connect, and there is no DNS-rebinding gap. Requests are also
//   filtered per type: images / media / fonts are aborted (text only). One
//   browser at a time for the whole server; 20 s per page; 2 MB DOM cap.
//   False trigger: a site that loads its content from ANOTHER host (an API on
//   api.example.com, a headless CMS) renders without that content → still
//   "Kosong".
//   Bypass: paste / upload the content in Knowledge Base › Knowledge. Off
//   switch: KB_CRAWL_RENDER=off in .env (pages then stay "Kosong").
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { checkUrlShape, resolvePublic, CRAWLER_UA, FetchRefused } from './web-fetch.js';
import { logger } from '../lib/logger.js';

const PAGE_TIMEOUT_MS = 20_000;
const MAX_DOM = 2 * 1024 * 1024;

export const renderEnabled = (): boolean => (process.env.KB_CRAWL_RENDER ?? 'on').toLowerCase() !== 'off';

/** Plain HTML that is an app shell: little text, but scripts that build the page. */
export function looksLikeAppShell(html: string): boolean {
  return /<script\b[^>]*\bsrc=/i.test(html) || /<div[^>]+id=["'](root|app|__next|__nuxt)["'][^>]*>\s*<\/div>/i.test(html);
}

function chromiumPath(): string | null {
  if (process.env.KB_CRAWL_CHROMIUM && existsSync(process.env.KB_CRAWL_CHROMIUM)) return process.env.KB_CRAWL_CHROMIUM;
  const base = path.join(homedir(), '.cache', 'ms-playwright');
  if (!existsSync(base)) return null;
  for (const d of readdirSync(base).filter((x) => x.startsWith('chromium-')).sort().reverse()) {
    const p = path.join(base, d, 'chrome-linux', 'chrome');
    if (existsSync(p)) return p;
  }
  return null;
}

// One browser at a time across the server (memory).
let lock: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = lock.then(fn, fn);
  lock = run.catch(() => undefined);
  return run;
}

export interface Renderer { render(url: string): Promise<{ url: string; html: string }>; close(): Promise<void> }

/** A browser for one crawl of `startUrl`'s host; call close() when the crawl ends. */
export async function openRenderer(startUrl: string): Promise<Renderer | null> {
  if (!renderEnabled()) return null;
  const exe = chromiumPath();
  if (!exe) { logger.warn('KB crawler: no Chromium found — JavaScript pages stay empty'); return null; }
  const host = checkUrlShape(startUrl).hostname.replace(/^\[|\]$/g, '');
  const ip = await resolvePublic(host);
  const { chromium } = await import('playwright-core');
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  await new Promise<void>((ready) => { void exclusive(async () => { ready(); await held; }); });
  try {
    const browser = await chromium.launch({
      executablePath: exe, headless: true,
      args: ['--disable-dev-shm-usage', '--disable-gpu', `--host-resolver-rules=MAP ${host} ${ip}, MAP * ~NOTFOUND`],
    });
    const ctx = await browser.newContext({ userAgent: CRAWLER_UA, javaScriptEnabled: true, serviceWorkers: 'block', acceptDownloads: false });
    await ctx.route('**/*', (route) => {
      const req = route.request();
      if (['image', 'media', 'font'].includes(req.resourceType())) return route.abort();
      let h = '';
      try { h = new URL(req.url()).hostname; } catch { return route.abort(); }
      if (h !== host) return route.abort();
      return route.continue();
    });
    return {
      async render(url: string) {
        const u = checkUrlShape(url);
        if (u.hostname.replace(/^\[|\]$/g, '') !== host) throw new FetchRefused('Halaman di luar situs ini.');
        const page = await ctx.newPage();
        try {
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT_MS });
          await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
          await page.waitForFunction('(document.body && document.body.innerText || "").trim().length > 200', undefined, { timeout: 5000 }).catch(() => undefined);
          const html = await page.content();
          if (html.length > MAX_DOM) throw new FetchRefused('Halaman lebih besar dari 2 MB.');
          return { url: page.url(), html };
        } finally { await page.close().catch(() => undefined); }
      },
      async close() { await browser.close().catch(() => undefined); release(); },
    };
  } catch (err) {
    release();
    throw err;
  }
}
