// Import a whole Codary market team (BDT, PKR, MXN, THB) into that market's
// knowledge (sop_chunks), so a chat for one of its companies is answered from
// its own market's Codary content instead of the PH knowledge it borrowed
// (owner request 2026-11-03, staging). See src/retrieval/codary-market.ts for
// which variants are kept.
//
//   tsx scripts/codary-import-market.ts --market BDT [--dry-run] [--replace] [--no-media] [--show-brand GOLDBD]
//
// Images: each kept variant's Codary image becomes knowledge_media for its
// chunk (same source + heading), stored once for every brand (company NULL —
// Codary keeps no per-brand copies for these teams); an image-only variant (no
// text) goes with every language of its section/subtab. Only files in the
// team's own folder (team<id>/…) — PH copies are dropped. --no-media skips them.
//
// Every chunk is source `codary:<market>-<page-slug>`, company = the brand for
// brand copies (else NULL = all brands), category `template` (or `human_only`
// for agent fill-ins). Inactive-promotion categories are skipped.
//
// GUARD: refuses PH — PH's Codary knowledge is the hand-curated import
// (codary-import-section/page.ts) and a bulk import would duplicate it. Refuses
// a market that already has Codary chunks unless --replace (inserts the new
// set first, then deletes the old one, so a failed run leaves the old set).
import { env } from '../src/config/env.js';
import { upsertChunks } from '../src/retrieval/pgvector.js';
import { insertMedia } from '../src/retrieval/media.js';
import { llm } from '../src/llm/index.js';
import { classifyVariant, classifyThaiVariant, codaryTeamFor, isAgentFillIn, LANG_TAG } from '../src/retrieval/codary-market.js';
import { localLangFor } from '../src/pipeline/stages/market-lang.js';
import { db } from '../src/db/pool.js';

const arg = (n: string): string | undefined => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const flag = (n: string): boolean => process.argv.includes(`--${n}`);
// Edit distance ≤ 1 (one letter changed, added, dropped or two swapped).
function near(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  if (i === a.length && i === b.length) return true;
  const ra = a.slice(i + 1), rb = b.slice(i + 1);
  return ra === rb || a.slice(i) === rb || ra === b.slice(i) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

// The client module only exposes PH-shaped helpers; teams and per-team
// categories need the raw PostgREST query.
let token: string | null = null;
async function q<T>(table: string, params: string): Promise<T[]> {
  const e = env();
  if (!token) {
    const r = await fetch(`${e.CODARY_SUPABASE_URL}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: e.CODARY_SUPABASE_ANON_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: e.CODARY_EMAIL, password: e.CODARY_PASSWORD }) });
    token = ((await r.json()) as { access_token?: string }).access_token ?? null;
    if (!token) throw new Error('Codary login failed');
  }
  const res = await fetch(`${e.CODARY_SUPABASE_URL}/rest/v1/${table}?${params}`, { headers: { apikey: e.CODARY_SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Codary ${table}: ${res.status}`);
  return res.json() as Promise<T[]>;
}
async function inChunks<T>(table: string, select: string, col: string, ids: number[]): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 150) out.push(...await q<T>(table, `select=${select}&${col}=in.(${ids.slice(i, i + 150).join(',')})`));
  return out;
}

async function main(): Promise<void> {
  const code = (arg('market') ?? '').toUpperCase();
  if (!code) throw new Error('usage: --market <BDT|PK|MY> [--dry-run] [--replace]');
  if (code === 'PH') throw new Error('PH is the hand-curated Codary import — not bulk-imported');
  const conn = await db();
  const m = (await conn.query<{ id: number; name: string }>('SELECT id, name FROM markets WHERE code = $1', [code])).rows[0];
  if (!m) throw new Error(`market ${code} not found`);
  // Thailand labels variants freely → its own classifier (codary-market.ts).
  const thai = localLangFor(code, m.name).code === 'th';
  const companies = (await conn.query<{ name: string }>('SELECT name FROM companies WHERE market_id = $1', [m.id])).rows.map((r) => r.name);

  // Every other brand anywhere (other Codary teams + other markets' companies).
  const nrm = (x: string) => x.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const mine = new Set(companies.map(nrm));
  const team = codaryTeamFor(m.name, await q<{ id: number; name: string }>('teams', 'select=id,name'));
  if (team == null) throw new Error(`no Codary team named ${m.name}`);
  // This team's own Codary "brands" are never another market's brand: THB's
  // are its language tabs "THAI" / "ENG" (its "(ENG)" subtabs were skipped as
  // another brand). Other teams' brands are their companies anyway.
  const ownTeamBrands = new Set((await q<{ name: string }>('brands', `select=name&team_id=eq.${team}`)).map((b) => nrm(b.name)));
  const otherBrands = [...new Set([
    ...(await q<{ name: string }>('brands', 'select=name')).map((b) => b.name),
    ...(await conn.query<{ name: string }>('SELECT name FROM companies WHERE market_id <> $1', [m.id])).rows.map((r) => r.name),
  ])].filter((b) => nrm(b).length >= 3 && !mine.has(nrm(b)) && !ownTeamBrands.has(nrm(b)));
  const cats = (await q<{ id: number; name: string }>('page_categories', `select=id,name&team_id=eq.${team}`)).filter((c) => !/inactive/i.test(c.name));
  const pages = await inChunks<{ id: number; name: string; category_id: number }>('pages', 'id,name,category_id', 'category_id', cats.map((c) => c.id));
  const sections = await inChunks<{ id: number; page_id: number; name: string }>('sections', 'id,page_id,name', 'page_id', pages.map((p) => p.id));
  const subtabs = await inChunks<{ id: number; section_id: number; name: string }>('subtabs', 'id,section_id,name', 'section_id', sections.map((s) => s.id));
  const variants = await inChunks<{ section_id: number; subtab_id: number | null; language: string | null; body: string | null; hidden: boolean | null; image_path: string | null }>('variants', 'section_id,subtab_id,language,body,hidden,image_path', 'section_id', sections.map((s) => s.id));

  type Row = { intent: null; lang: string; company: string | null; heading: string; text: string; embedText: string; sourceFile: string; category: string };
  const rows: Row[] = []; const seen = new Set<string>(); const skipped: Record<string, number> = {};
  // Images: per chunk (source|heading|company) its own variant's image; image-only variants per section|subtab.
  const imageOf = new Map<string, string[]>(); const where = new Map<string, string>(); const imageOnly = new Map<string, string[]>();
  const add = (m: Map<string, string[]>, k: string, path: string) => { const a = m.get(k) ?? []; if (!a.includes(path)) a.push(path); m.set(k, a); };
  for (const v of variants) {
    const body = (v.body ?? '').trim();
    // Only images in this team's own folder ("team6/…"): the BDT / PK / MXN
    // teams were cloned from PH and still carry PH screenshots (team5/…,
    // WINMAYA / GCash) — never sent to another market's customers.
    const rawImg = (v.image_path ?? '').trim();
    const img = rawImg.startsWith(`team${team}/`) ? rawImg : '';
    if (!v.hidden && !body && img) { add(imageOnly, `${v.section_id}|${v.subtab_id ?? ''}`, img); continue; }
    if (v.hidden || !body) continue;
    const kind = thai ? classifyThaiVariant(v.language, body, companies) : classifyVariant(v.language, body, companies);
    if (!kind) { const k = (v.language ?? '').trim() || '(blank)'; skipped[k] = (skipped[k] ?? 0) + 1; continue; }
    const s = sections.find((x) => x.id === v.section_id)!; const p = pages.find((x) => x.id === s.page_id)!;
    const cat = cats.find((c) => c.id === p.category_id)!;
    const tab = subtabs.find((t) => t.id === v.subtab_id)?.name?.trim();
    // A subtab naming one of this market's brands ("GOLDBD", "OROMX SELF
    // RESET") is that brand's copy; one naming ANOTHER market's brand (PH
    // leftovers like "BAYPH", "WINMAYA" in the BDT team) is skipped — it shows
    // that brand's name, logo and site.
    const tabWords = tab ? tab.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean) : [];
    // This market's brands match exactly (GOLDBD ≠ GOODBD, PROPK ≠ PH's PROPH);
    // another market's brand also one typo off ("SPINQH" = SpinHQ), unless the
    // word IS one of this market's brands.
    const wordIs = (w: string, t: string) => { const n = nrm(t); return w === n || (n.length >= 5 && w.length >= 5 && !mine.has(w) && near(w, n)); };
    const names = (t: string) => tabWords.some((w) => w === nrm(t)) || nrm(tab ?? '').startsWith(nrm(t));
    const tabBrand = tab ? companies.find((c) => names(c)) : undefined;
    if (!tabBrand && tab && otherBrands.some((b) => tabWords.some((w) => wordIs(w, b)) || nrm(tab).startsWith(nrm(b)))) { skipped[`(other brand) ${tab}`] = (skipped[`(other brand) ${tab}`] ?? 0) + 1; continue; }
    // Same for a page / section titled after another market's brand ("TROUBLESHOOTING YESPH").
    const titleWords = `${p.name} ${s.name}`.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
    const titleBrand = companies.find((c) => titleWords.includes(nrm(c)));
    const other = otherBrands.find((b) => titleWords.some((w) => wordIs(w, b)));
    if (other && !titleBrand) { skipped[`(other brand) ${other}`] = (skipped[`(other brand) ${other}`] ?? 0) + 1; continue; }
    // …and one titled after THIS market's brand ("HOW TO LOGIN VIA GOOGLE - GOLDBD") is that brand's.
    if (!kind.company && !tabBrand && titleBrand) kind.company = titleBrand;
    if (!kind.company && tabBrand) kind.company = tabBrand;
    const sub = tab && !/^main$/i.test(tab) && nrm(tab) !== nrm(tabBrand ?? '') ? tab : '';
    const heading = [p.name.trim(), s.name.trim(), sub, LANG_TAG[kind.lang]].filter(Boolean).join(' — ').toUpperCase().slice(0, 200);
    const sourceFile = `codary:${code.toLowerCase()}-${slug(p.name)}`;
    const mk = `${sourceFile}|${heading}|${kind.company ?? ''}`;
    where.set(mk, `${v.section_id}|${v.subtab_id ?? ''}`);
    if (img) add(imageOf, mk, img);
    const key = `${heading}|${kind.company ?? ''}|${body}`;
    if (seen.has(key)) continue; seen.add(key);
    rows.push({ intent: null, lang: kind.lang, company: kind.company, heading, text: body,
      embedText: [cat.name, p.name, s.name, sub, body].filter(Boolean).join('\n'),
      sourceFile, category: isAgentFillIn(body) ? 'human_only' : 'template' });
  }
  for (const [mk, sec] of where) if (!imageOf.has(mk) && imageOnly.has(sec)) imageOf.set(mk, imageOnly.get(sec)!);
  // Agent-only chunks never send an image either.
  const sendable = new Set(rows.filter((r) => r.category === 'template').map((r) => `${r.sourceFile}|${r.heading}|${r.company ?? ''}`));
  const mediaPlan = [...imageOf].filter(([mk]) => sendable.has(mk));

  const by = (f: (r: Row) => string) => rows.reduce<Record<string, number>>((a, r) => { a[f(r)] = (a[f(r)] ?? 0) + 1; return a; }, {});
  console.log(`${code} (${m.name}) ← Codary team ${team}: ${cats.length} categories, ${pages.length} pages, ${sections.length} sections, ${variants.length} variants`);
  console.log(`chunks ${rows.length} · lang ${JSON.stringify(by((r) => r.lang))} · category ${JSON.stringify(by((r) => r.category))} · brand ${JSON.stringify(by((r) => r.company ?? '(all)'))}`);
  if (flag("show-brand")) for (const r of rows.filter((r) => r.company === arg("show-brand"))) console.log("  B " + r.heading.slice(0, 120));
  console.log(`skipped labels ${JSON.stringify(skipped)}`);
  console.log(`images: ${mediaPlan.length} chunks with an image, ${new Set(mediaPlan.flatMap(([, a]) => a)).size} unique files${flag('no-media') ? ' (skipped: --no-media)' : ''}`);
  for (const r of rows.slice(0, 4)) console.log(`  [${r.lang}] ${r.heading} :: ${r.text.replace(/\s+/g, ' ').slice(0, 90)}`);

  const existing = (await conn.query<{ id: number }>("SELECT id FROM sop_chunks WHERE market_id = $1 AND source_file LIKE 'codary:%'", [m.id])).rows.map((r) => r.id);
  if (existing.length && !flag('replace')) throw new Error(`${code} already has ${existing.length} Codary chunks — pass --replace to refresh`);
  if (flag('dry-run')) { console.log(`dry-run: would insert ${rows.length}${existing.length ? `, delete ${existing.length}` : ''}`); return; }
  const n = await upsertChunks(m.id, rows);
  if (existing.length) await conn.query('DELETE FROM sop_chunks WHERE id = ANY($1::int[])', [existing]);
  console.log(`inserted ${n}${existing.length ? `, deleted ${existing.length} old` : ''}`);
  if (flag('no-media')) return;

  // Download each file once (sequential, small — keeps the 2-core box quiet).
  const base = env().CODARY_IMAGE_BASE_URL.replace(/\/+$/, '');
  const files = new Map<string, { mime: string; b64: string } | null>();
  for (const path of new Set(mediaPlan.flatMap(([, a]) => a))) {
    try {
      const r = await fetch(`${base}/${path}`, { signal: AbortSignal.timeout(20_000) });
      const mime = r.headers.get('content-type') ?? '';
      const buf = Buffer.from(await r.arrayBuffer());
      files.set(path, r.ok && /^image\//.test(mime) && buf.length <= 10 * 1024 * 1024 ? { mime, b64: buf.toString('base64') } : null);
    } catch { files.set(path, null); }
  }
  // A shared (company NULL) image can still show ONE brand's logo (VAROMX's
  // "add bank account" guide): the vision model names the logo — one of this
  // market's brands → that brand only; another brand → dropped; none → shared.
  // Owner rule (2026-10-22): a chat only ever gets ITS brand's screenshot.
  const brandOf = new Map<string, string | null | 'OTHER'>();
  const ask = llm().describeImage;
  const shared = new Set(mediaPlan.filter(([mk]) => !mk.split('|')[2]).flatMap(([, a]) => a));
  for (const path of shared) {
    const f = files.get(path);
    if (!f || !ask) { brandOf.set(path, null); continue; }
    try {
      const r = await ask.call(llm(), { url: `data:${f.mime};base64,${f.b64}`, prompt:
        `Which online casino brand's name or logo appears in this image? Answer with EXACTLY one word: one of ${companies.join(', ')}, or OTHER if a different brand name/logo is shown (e.g. ${otherBrands.slice(0, 6).join(', ')}), or NONE if no casino brand name/logo is visible (a bank/e-wallet app like bKash, Easypaisa or GCash is NOT a casino brand).` });
      const a = nrm(r.text ?? '');
      brandOf.set(path, companies.find((c) => a.includes(nrm(c))) ?? (a.includes('OTHER') ? 'OTHER' : null));
    } catch { brandOf.set(path, 'OTHER'); } // unknown → not sent (safe side)
  }
  const tally: Record<string, number> = {};
  for (const v of brandOf.values()) tally[v ?? 'NONE'] = (tally[v ?? 'NONE'] ?? 0) + 1;
  if (shared.size) console.log(`shared images by logo: ${JSON.stringify(tally)}`);
  const media = mediaPlan.flatMap(([mk, paths]) => {
    const [sourceFile, heading, company] = mk.split('|') as [string, string, string];
    return paths.filter((p) => files.get(p) && (company || brandOf.get(p) !== 'OTHER'))
      .map((p, i) => ({ sourceFile, heading, ord: i + 1, mime: files.get(p)!.mime, dataB64: files.get(p)!.b64,
        company: company || (brandOf.get(p) as string | null) || null }));
  });
  const oldMedia = (await conn.query<{ id: number }>("SELECT id FROM knowledge_media WHERE market_id = $1 AND source_file LIKE 'codary:%'", [m.id])).rows.map((r) => r.id);
  const nm = await insertMedia(m.id, media);
  if (oldMedia.length) await conn.query('DELETE FROM knowledge_media WHERE id = ANY($1::int[])', [oldMedia]);
  const failed = [...files.values()].filter((f) => !f).length;
  console.log(`images: inserted ${nm} (${files.size - failed}/${files.size} files downloaded)${oldMedia.length ? `, deleted ${oldMedia.length} old` : ''}`);
}
main().then(() => process.exit(0)).catch((err) => { console.error(String(err)); process.exit(1); });
