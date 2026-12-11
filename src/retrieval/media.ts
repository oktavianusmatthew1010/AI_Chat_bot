// Knowledge media store: a scenario's screenshot(s), linked to its text chunks
// by (market, source_file, heading). The pipeline asks getMediaForChunk() when a
// reply is grounded in a scenario, and sends any enabled image(s) with the text.
import { db } from '../db/pool.js';
import { resolveContentCompany } from './company-alias.js';

export interface MediaRow {
  id: number;
  source_file: string;
  heading: string | null;
  ord: number;
  mime: string;
  hosted_url: string | null;
  send_enabled: boolean;
  company: string | null;
}

export interface MediaInput {
  sourceFile: string;
  heading: string | null;
  ord: number;
  mime: string;
  dataB64: string;
  sendEnabled?: boolean;
  description?: string | null; // AI caption of what the screenshot shows
  company?: string | null; // NULL = shown to every company; set = that brand's UI only
}

// Replace a source's media (idempotent re-upload) — caller deletes first.
export async function deleteMediaBySource(marketId: number, source: string): Promise<number> {
  const conn = await db();
  const { rowCount } = await conn.query(
    'DELETE FROM knowledge_media WHERE market_id=$1 AND source_file=$2', [marketId, source],
  );
  return rowCount ?? 0;
}

export async function insertMedia(marketId: number, rows: MediaInput[]): Promise<number> {
  if (rows.length === 0) return 0;
  const conn = await db();
  let n = 0;
  for (const r of rows) {
    await conn.query(
      `INSERT INTO knowledge_media (market_id, source_file, heading, ord, mime, data_b64, send_enabled, description, company)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [marketId, r.sourceFile, r.heading, r.ord, r.mime, r.dataB64, r.sendEnabled ?? true, r.description ?? null, r.company ?? null],
    );
    n += 1;
  }
  return n;
}

// Fallback brand for media lookups when no scenario-matching row exists for the
// caller's own company — whether that's because the caller has no company info
// at all (real LiveChat traffic and the admin "Test the AI" console — company
// isn't wired into either yet, see src/pipeline/index.ts's greetingPreview
// comment) or because it named a real, known brand that this scenario was never
// ingested for (most brands only have a handful of screenshots; see L-039).
// Every screenshot in knowledge_media is scoped to one brand, so a lookup that
// can't find its own brand's row has to pick *something* rather than silently
// return zero images; Winmaya is the flagship brand and the only one with full
// screenshot coverage. This is a stopgap — the real fix is backfilling
// per-brand screenshots for every scenario, at which point this fallback goes
// away entirely.
const FALLBACK_MEDIA_COMPANY = 'Winmaya';

// Media for a grounded scenario: matched by source_file + heading, scoped to the
// active company (a screenshot is inherently brand-specific UI, unlike text
// which can genuinely be shared). Tries an exact match on the caller's company
// first; if that company has no row for this scenario (common — see
// FALLBACK_MEDIA_COMPANY above), falls back to Winmaya's screenshot rather than
// returning nothing, same as an unknown/absent company already does. Only
// enabled rows are returned (safety: disabled media is never sent). Ordered by ord.
// Pages whose brand screenshot goes with EVERY answer from that page, as in
// Codary (owner 2026-10-22: every Free Ball answer — what it is, how much, is
// it free, withdraw directly, reset — shares the brand's "How to claim Free
// Ball" image), including owner corrections ("fix: …free ball…") about it.
const SOURCE_WIDE_MEDIA: Array<{ source: string; matches: RegExp }> = [
  { source: 'codary:what-is-free-ball', matches: /^codary:what-is-free-ball$|^fix:.*\bfree\s*-?\s*balls?\b/i },
];

export async function getMediaForChunk(
  marketId: number, sourceFile: string | null, heading: string | null, company?: string | null,
): Promise<MediaRow[]> {
  if (!sourceFile) return [];
  const conn = await db();
  // A brand of a market borrowing this AI (BDT / PK / Mexico, staging
  // 2026-11-03) gets its OWN market's Codary images
  // (scripts/codary-import-market.ts). Codary keeps no per-brand copies there,
  // so they are stored once for every brand (company NULL); a brand-specific
  // row, when one exists, wins.
  const ownMarket = company?.trim() ? (await conn.query<{ id: number }>(
    `SELECT c.market_id id FROM companies c JOIN markets mk ON mk.id = c.market_id
      WHERE lower(c.name) = lower($1) AND mk.ai_market = (SELECT code FROM markets WHERE id = $2) LIMIT 1`,
    [company.trim(), marketId])).rows[0]?.id : undefined;
  if (ownMarket != null) {
    const { rows } = await conn.query<MediaRow>(
      `SELECT id, source_file, heading, ord, mime, hosted_url, send_enabled, company
         FROM knowledge_media
        WHERE market_id=$1 AND source_file=$2 AND send_enabled=TRUE AND heading IS NOT DISTINCT FROM $3
          AND (company IS NULL OR lower(company) = lower($4))
        ORDER BY ord ASC, id ASC`,
      [ownMarket, sourceFile, heading, company!.trim()],
    );
    const mine = rows.filter((r) => r.company != null);
    if (rows.length) return mine.length ? mine : rows;
  }
  // Brand order (owner rule: a chat only gets ITS brand — another brand's
  // screenshot shows that brand's logo and site, 2026-10-22): the chat's own
  // company, then the company whose content it follows (company-alias.ts,
  // e.g. Acemaya → YesPH), and Winmaya only when the company is unknown.
  const own = company?.trim() || null;
  const follows = (await resolveContentCompany(company ?? undefined)) ?? null;
  const brands = [...new Set([own, follows, own ? null : FALLBACK_MEDIA_COMPANY].filter((x): x is string => !!x))];
  if (!brands.length) return [];
  const wide = SOURCE_WIDE_MEDIA.find((w) => w.matches.test(sourceFile));
  const { rows } = await conn.query<MediaRow>(
    `SELECT id, source_file, heading, ord, mime, hosted_url, send_enabled, company
       FROM knowledge_media
      WHERE market_id=$1 AND source_file=$2
        AND send_enabled=TRUE
        AND ($5::boolean OR heading IS NOT DISTINCT FROM $3)
        AND lower(company) = ANY($4)
      ORDER BY ord ASC, id ASC`,
    [marketId, wide?.source ?? sourceFile, heading, brands.map((b) => b.toLowerCase()), !!wide],
  );
  for (const b of brands) {
    let mine = rows.filter((r) => (r.company ?? '').toLowerCase() === b.toLowerCase());
    if (!mine.length) continue;
    if (wide) {
      // One image set: this heading's if it has one, else the same language's, else any.
      const lang = /\bTAG\b/i.test(heading ?? '') ? 'TAG' : 'ENG';
      const exact = mine.filter((r) => r.heading === heading);
      const sameLang = mine.filter((r) => new RegExp(`\\b${lang}\\b`).test(r.heading ?? ''));
      const pick = exact.length ? exact : sameLang.length ? sameLang : mine;
      const h0 = pick[0]!.heading;
      mine = pick.filter((r) => r.heading === h0);
    }
    return mine;
  }
  return [];
}

// Raw bytes for a media row (used when uploading to the chat platform).
export async function getMediaBytes(id: number): Promise<{ mime: string; bytes: Buffer } | null> {
  const conn = await db();
  const { rows } = await conn.query<{ mime: string; data_b64: string }>(
    'SELECT mime, data_b64 FROM knowledge_media WHERE id=$1', [id],
  );
  const r = rows[0];
  return r ? { mime: r.mime, bytes: Buffer.from(r.data_b64, 'base64') } : null;
}

export async function setMediaHostedUrl(id: number, url: string): Promise<void> {
  const conn = await db();
  await conn.query('UPDATE knowledge_media SET hosted_url=$2 WHERE id=$1', [id, url]);
}

export async function setMediaSendEnabled(marketId: number, id: number, enabled: boolean): Promise<void> {
  const conn = await db();
  await conn.query('UPDATE knowledge_media SET send_enabled=$3 WHERE id=$1 AND market_id=$2', [id, marketId, enabled]);
}

// Dashboard listing: media per source (no bytes), with a tiny data-URL preview
// cap so the page stays light.
export async function listMedia(marketId: number, source?: string): Promise<Array<MediaRow & { heading: string | null }>> {
  const conn = await db();
  const { rows } = await conn.query<MediaRow>(
    `SELECT id, source_file, heading, ord, mime, hosted_url, send_enabled, company
       FROM knowledge_media
      WHERE market_id=$1 ${source ? 'AND source_file=$2' : ''}
      ORDER BY source_file, heading, ord`,
    source ? [marketId, source] : [marketId],
  );
  return rows;
}

// Shared scenario→screenshot selector, used by BOTH the live send path
// (pipeline sendScenarioImages) and the dashboard test console (simulate) so the
// console shows exactly what production would attach. hits[0] is frequently the
// "(screenshot)" caption chunk or a "fix:" correction (pointers, not competing
// topics), so: measure the margin from the best PRIMARY-content hit, resolve the
// caption suffix, keep only on-topic media within MARGIN, then prefer the
// language-matching (ENG/TAG) set.
export async function selectScenarioMedia(
  marketId: number,
  hits: Array<{ source_file: string | null; heading: string | null; score?: number }>,
  opts: { lang?: string; floor?: number; margin?: number; scan?: number; company?: string | null; relevant?: (heading: string | null) => boolean; question?: string } = {},
): Promise<{ heading: string | null; media: MediaRow[] } | null> {
  const floor = opts.floor ?? 0.3;
  const margin = opts.margin ?? 0.15;
  const scan = opts.scan ?? 4;
  const lang = opts.lang ?? 'en';
  const company = opts.company ?? null;
  const scenarioHeading = (h: string | null | undefined): string | null =>
    ((h || '').replace(/\s*\(screenshot\)\s*$/i, '').trim()) || null;
  const isCorrection = (h: { source_file: string | null }): boolean => (h.source_file || '').startsWith('fix:');
  const isCaption = (h: { heading: string | null }): boolean => /\(screenshot\)\s*$/i.test(h.heading || '');
  const baseline = hits.find((h) => !isCorrection(h) && !isCaption(h)) ?? hits[0];
  if (!baseline) return null;
  const baseScore = baseline.score ?? 1;
  const cands: Array<{ heading: string | null; media: MediaRow[]; relevant: boolean }> = [];
  for (const h of hits.slice(0, scan)) {
    const score = h.score ?? 1;
    if (score < floor) continue;
    if (baseScore - score > margin) continue;
    if (!h.source_file) continue;
    const media = await getMediaForChunk(marketId, h.source_file, scenarioHeading(h.heading), company);
    if (media.length) cands.push({ heading: h.heading, media, relevant: opts.relevant ? opts.relevant(h.heading) : true });
  }
  if (!cands.length) return null;
  // When the caller can judge relevance (does the customer's own message name
  // this candidate's scenario?), prefer a relevant candidate over whichever one
  // merely happened to be scanned first — two near-tied siblings (e.g. the
  // ANDROID and IOS download guides, same source file, near-identical cosine
  // score) previously resolved to array order alone, so an "Android" question
  // could pick up the IOS screenshot just because it was scanned first. Only
  // when NOTHING in the scan window is relevant do we fall through to the old
  // any-candidate behavior — the caller (pipeline/index.ts) still applies its
  // own strict veto (headingMentionedInText) on whatever comes back, so a
  // genuinely irrelevant lone candidate (e.g. a game mentioned only in
  // passing) is still discarded there rather than sent on this fallback.
  let pool = cands.some((c) => c.relevant) ? cands.filter((c) => c.relevant) : cands;
  // Several relevant scenarios of one page ("HOW TO CLAIM REFERRAL BONUS" vs
  // "BONUS PERCENTAGE") → the one whose sub-heading shares the most words with
  // the question ("referral bonus percentage?" got the how-to-claim image,
  // ReqAI TKT-0545 / #86175). Ties keep the scan order.
  if (opts.question && pool.length > 1) {
    const q = new Set((opts.question.toLowerCase().match(/[a-z]{4,}/g) ?? []));
    const overlap = (h: string | null): number => {
      const sub = (h || '').split(/\s+—\s+/).slice(1).join(' ').replace(/\b(?:ENG|TAG|BN|UR|ES)\b/g, '').toLowerCase();
      const words = (sub.match(/[a-z]{4,}/g) ?? []).filter((w) => !['what', 'when', 'where', 'with', 'from', 'this', 'that'].includes(w));
      const hit = words.filter((w) => q.has(w) || q.has(w.replace(/s$/, '')) || [...q].some((x) => x.startsWith(w.slice(0, 6)) && w.length >= 6)).length;
      // Share of the sub-heading the question covers ("BONUS PERCENTAGE" 2/2 beats "HOW TO CLAIM REFERRAL BONUS" 2/3).
      return words.length ? hit + hit / words.length : 0;
    };
    const best = Math.max(...pool.map((c) => overlap(c.heading)));
    if (best > 0) pool = pool.filter((c) => overlap(c.heading) === best);
  }
  // The reply language's own set: TAG (Tagalog), BN / UR / ES / TH (a borrowing
  // market's Bangla / Urdu / Spanish / Thai), then ENG, then whatever matched.
  const l = lang.toLowerCase();
  const want = l.startsWith('tl') ? 'TAG' : l === 'bn' ? 'BN' : l === 'ur' ? 'UR' : l === 'es' ? 'ES' : l === 'th' ? 'TH' : 'ENG';
  const has = (c: { heading: string | null }, tag: string): boolean => new RegExp(`\\b${tag}\\b`, 'i').test(c.heading || '');
  const chosen = pool.find((c) => has(c, want)) ?? (want === 'TAG' ? undefined : pool.find((c) => has(c, 'ENG'))) ?? pool[0];
  return chosen ?? null;
}
