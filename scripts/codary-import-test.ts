// One-off test-batch importer: pulls a single Codary page_category (default
// "ACCOUNT RELATED") and runs it through the existing self-service knowledge
// ingest pipeline as category 'sop', so the result can be reviewed before a
// full-corpus import. Not wired into any npm script yet — run directly:
//   CODARY_EMAIL=... CODARY_PASSWORD=... tsx scripts/codary-import-test.ts [category name]
import { ingestKnowledge } from '../src/ingest/knowledge.js';
import { db } from '../src/db/pool.js';

const SUPABASE_URL = 'https://yfgldxvsickzxvsomxyr.supabase.co';
const SUPABASE_KEY = 'sb_publishable_qoAgXW3GbOalF6kTPMAbig_yLjo9cpX';

async function codaryLogin(email: string, password: string): Promise<string> {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const j = (await res.json()) as { access_token?: string; error?: string; msg?: string };
  if (!j.access_token) throw new Error(`Codary login failed: ${j.error ?? j.msg ?? res.status}`);
  return j.access_token;
}

async function codaryQuery<T>(token: string, table: string, params: string): Promise<T[]> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${table}?${params}`, {
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Codary query ${table} failed: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T[]>;
}

async function main(): Promise<void> {
  const categoryName = (process.argv[2] ?? 'ACCOUNT RELATED').toUpperCase();
  const email = process.env.CODARY_EMAIL;
  const password = process.env.CODARY_PASSWORD;
  if (!email || !password) throw new Error('set CODARY_EMAIL and CODARY_PASSWORD env vars');

  const token = await codaryLogin(email, password);

  const cats = await codaryQuery<{ id: number; name: string }>(token, 'page_categories', 'select=id,name');
  const cat = cats.find((c) => c.name.toUpperCase() === categoryName);
  if (!cat) throw new Error(`category "${categoryName}" not found among: ${cats.map((c) => c.name).join(', ')}`);

  const pages = await codaryQuery<{ id: number; name: string }>(token, 'pages', `select=id,name&category_id=eq.${cat.id}`);
  const pageIds = pages.map((p) => p.id);
  if (pageIds.length === 0) throw new Error(`no pages under category "${categoryName}"`);

  const sections = await codaryQuery<{ id: number; page_id: number; name: string }>(
    token, 'sections', `select=id,page_id,name&page_id=in.(${pageIds.join(',')})`,
  );
  const sectionIds = sections.map((s) => s.id);

  const subtabs = sectionIds.length
    ? await codaryQuery<{ id: number; section_id: number; name: string }>(
        token, 'subtabs', `select=id,section_id,name&section_id=in.(${sectionIds.join(',')})`,
      )
    : [];

  const variants = sectionIds.length
    ? await codaryQuery<{ section_id: number; subtab_id: number | null; language: string; body: string }>(
        token, 'variants', `select=section_id,subtab_id,language,body&section_id=in.(${sectionIds.join(',')})`,
      )
    : [];

  const pageById = new Map(pages.map((p) => [p.id, p]));
  const subtabById = new Map(subtabs.map((s) => [s.id, s]));

  // One "# heading" chunk per (section, subtab) combo — mirrors how the
  // hand-written config/sop/ph/*.md files are structured.
  const grouped = new Map<string, { heading: string; bodies: string[] }>();
  for (const v of variants) {
    const section = sections.find((s) => s.id === v.section_id);
    if (!section) continue;
    const page = pageById.get(section.page_id);
    const subtab = v.subtab_id != null ? subtabById.get(v.subtab_id) : null;
    const key = `${section.id}:${v.subtab_id ?? ''}`;
    const heading = [page?.name, section.name, subtab?.name].filter(Boolean).join(' - ');
    if (!grouped.has(key)) grouped.set(key, { heading, bodies: [] });
    const body = (v.body ?? '').trim();
    if (body) grouped.get(key)!.bodies.push(`[${v.language}]\n${body}`);
  }

  const mdParts: string[] = [];
  for (const { heading, bodies } of grouped.values()) {
    if (bodies.length === 0) continue;
    mdParts.push(`# ${heading}\n${bodies.join('\n\n')}`);
  }
  const markdown = mdParts.join('\n\n');

  console.log(`Pulled ${pages.length} pages / ${sections.length} sections / ${subtabs.length} subtabs / ${variants.length} variants under "${cat.name}".`);
  console.log(`Built ${mdParts.length} heading blocks, ${markdown.length} chars of markdown.\n`);
  console.log('--- markdown preview (first 2000 chars) ---');
  console.log(markdown.slice(0, 2000));
  console.log('--- end preview ---\n');

  const source = `codary-${cat.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const result = await ingestKnowledge('PH', { category: 'sop', source, text: markdown });
  console.log('Ingest result:', result, `(source="${source}")`);

  const conn = await db();
  await conn.close();
}

main().catch((err) => {
  console.error('codary-import-test failed:', err);
  process.exit(1);
});
