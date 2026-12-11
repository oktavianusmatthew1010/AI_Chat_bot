// Build an Obsidian vault (owner 2026-12-10: "buatkan graph untuk obsidian",
// both Knowledge Base for every market and the platform architecture).
//
//   env -u OPENAI_API_KEY npx tsx scripts/obsidian-vault.ts <out-dir>
//
// Knowledge Base/  market → file → topic notes; duplicate groups (same rule as the
//                  admin KB search, src/ingest/kb-search.ts) get their own note linking
//                  every copy, so Graph View shows the same content across files.
// Arsitektur/      one note per src/*.ts file linked to what it imports, one hub
//                  per folder, plus "Alur Pesan" (the inbound-message pipeline order).
// Read-only: nothing in the DB or the code is changed.
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync, existsSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
import { db } from '../src/db/pool.js';
import { groupDuplicates, type Hit } from '../src/ingest/kb-search.js';

const OUT = resolve(process.argv[2] ?? 'obsidian-vault');
const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..');
const today = new Date().toISOString().slice(0, 10);

const safe = (s: string, max = 80) => s.replace(/[\\/:*?"<>|#^[\]\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim() || 'tanpa judul';
const write = (rel: string, body: string) => { const p = join(OUT, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, body); };
const fm = (o: Record<string, string | number | string[]>) => `---\n${Object.entries(o).map(([k, v]) => Array.isArray(v) ? `${k}:\n${v.map((x) => `  - ${x}`).join('\n')}` : `${k}: ${typeof v === 'string' ? JSON.stringify(v) : v}`).join('\n')}\n---\n`;

if (existsSync(OUT)) rmSync(OUT, { recursive: true });
mkdirSync(OUT, { recursive: true });

// ───────────────────────── Knowledge Base ─────────────────────────
const conn = await db();
const markets = (await conn.query<{ id: number; code: string; name: string; default_lang: string }>('SELECT id, code, name, default_lang FROM markets ORDER BY code')).rows;
const marketLinks: string[] = [];
const kbStats: string[] = [];
for (const m of markets) {
  const faqs = (await conn.query<{ id: number; source_file: string | null; category: string | null; question: string; answer: string }>(
    'SELECT id, source_file, category, question, answer FROM faq_entries WHERE market_id = $1 ORDER BY source_file, id', [m.id])).rows;
  const chunks = (await conn.query<{ id: number; source_file: string | null; category: string | null; company: string | null; heading: string | null; chunk_text: string }>(
    'SELECT id, source_file, category, company, heading, chunk_text FROM sop_chunks WHERE market_id = $1 ORDER BY source_file, id', [m.id])).rows;
  if (!faqs.length && !chunks.length) continue;
  const hits: Hit[] = [
    ...faqs.map((r) => ({ id: `f${r.id}`, source: r.source_file ?? '(tanpa nama)', category: r.category, company: null, title: r.question, text: `${r.question}\n${r.answer}`, faq: true })),
    ...chunks.map((r) => ({ id: `c${r.id}`, source: r.source_file ?? '(tanpa nama)', category: r.category, company: r.company, title: r.heading, text: r.chunk_text, faq: false })),
  ];
  const { items, groups } = groupDuplicates(hits);
  const base = `Knowledge Base/${m.code}`;
  const hub = `${m.code} · ${safe(m.name)}`;
  const fileNote = (src: string) => `${m.code} · ${safe(src.replace(/^web:/, 'web '), 70)}`;
  const topicNote = (h: Hit) => `${m.code}-${h.id} ${safe(h.title ?? h.text.split('\n')[0] ?? '', 60)}`;
  const dupNote = (i: number) => `${m.code} Duplikat ${String(i + 1).padStart(2, '0')}`;
  const groupOf = new Map<number, number>();
  groups.forEach((g, gi) => g.idx.forEach((i) => groupOf.set(i, gi)));

  // topics
  const bySource = new Map<string, number[]>();
  items.forEach((h, i) => { const l = bySource.get(h.source); if (l) l.push(i); else bySource.set(h.source, [i]); });
  items.forEach((h, i) => {
    const g = groupOf.get(i);
    const body = h.faq ? h.text.slice((h.title ?? '').length).trim() : h.text;
    write(`${base}/Topik/${topicNote(h)}.md`,
      fm({ market: m.code, file: h.source, kategori: h.category ?? '-', jenis: h.faq ? 'FAQ' : 'potongan', tags: [`kb/${m.code}`, h.faq ? 'kb/faq' : 'kb/chunk', ...(g != null ? ['kb/duplikat'] : [])] }) +
      `# ${h.title ?? '(tanpa judul)'}\n\nFile: [[${fileNote(h.source)}]]${h.company ? ` · Company: ${h.company}` : ''}${g != null ? `\n\n> [!warning] Duplikat → [[${dupNote(g)}]]` : ''}\n\n${body.trim()}\n`);
  });
  // files
  const fileLinks: string[] = [];
  for (const [src, idx] of [...bySource.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const dups = [...new Set(idx.map((i) => groupOf.get(i)).filter((x): x is number => x != null))];
    const cat = items[idx[0]!]!.category ?? '-';
    write(`${base}/File/${fileNote(src)}.md`,
      fm({ market: m.code, sumber: src, kategori: cat, topik: idx.length, duplikat: dups.length, tags: [`kb/${m.code}`, src.startsWith('web:') ? 'kb/web' : 'kb/file'] }) +
      `# ${src}\n\nMarket: [[${hub}]] · Kategori: ${cat} · ${idx.length} topik${dups.length ? ` · ⚠ ${dups.length} duplikat` : ''}\n\n` +
      (dups.length ? `## Duplikat\n${dups.map((d) => `- [[${dupNote(d)}]] — juga di: ${[...new Set(groups[d]!.idx.map((i) => items[i]!.source))].filter((s) => s !== src).join(', ') || 'file ini sendiri'}`).join('\n')}\n\n` : '') +
      `## Topik\n${idx.map((i) => `- [[${topicNote(items[i]!)}]]`).join('\n')}\n`);
    fileLinks.push(`- [[${fileNote(src)}]] — ${idx.length} topik${dups.length ? `, ⚠ ${dups.length} duplikat` : ''}`);
  }
  // duplicate groups
  groups.forEach((g, gi) => {
    const srcs = [...new Set(g.idx.map((i) => items[i]!.source))];
    write(`${base}/Duplikat/${dupNote(gi)}.md`,
      fm({ market: m.code, jenis: g.kind === 'same' ? 'sama' : 'mirip', jumlah: g.idx.length, tags: [`kb/${m.code}`, 'kb/duplikat-grup'] }) +
      `# Duplikat ${gi + 1} (${g.kind === 'same' ? 'isi sama' : 'isi mirip'}) — ${m.code}\n\n${srcs.length > 1 ? `Ada di ${srcs.length} file: ${srcs.map((s) => `[[${fileNote(s)}]]`).join(', ')}` : `Berulang di dalam [[${fileNote(srcs[0]!)}]]`}\n\n## Salinan\n${g.idx.map((i) => `- [[${topicNote(items[i]!)}]] — ${items[i]!.source}`).join('\n')}\n`);
  });
  write(`${base}/${hub}.md`,
    fm({ market: m.code, bahasa: m.default_lang, file: bySource.size, topik: items.length, duplikat: groups.length, tags: ['kb/market'] }) +
    `# ${m.name} (${m.code})\n\n${bySource.size} file · ${items.length} topik (${faqs.length} FAQ, ${chunks.length} potongan) · ${groups.length} kelompok duplikat\n\nKembali ke [[Knowledge Base]]\n\n## File\n${fileLinks.join('\n')}\n` +
    (groups.length ? `\n## Duplikat\n${groups.map((g, gi) => `- [[${dupNote(gi)}]] (${g.kind === 'same' ? 'sama' : 'mirip'}, ${g.idx.length}×)`).join('\n')}\n` : ''));
  marketLinks.push(`- [[${hub}]] — ${bySource.size} file, ${items.length} topik, ${groups.length} duplikat`);
  kbStats.push(`| ${m.code} | ${m.name} | ${bySource.size} | ${items.length} | ${groups.length} |`);
}
write('Knowledge Base/Knowledge Base.md', fm({ tags: ['hub'] }) +
  `# Knowledge Base\n\nSemua knowledge yang di-upload per market (diambil ${today}). Topik yang isinya sama / mirip di lebih dari satu tempat dikumpulkan di catatan **Duplikat**.\n\n| Market | Nama | File | Topik | Duplikat |\n|---|---|---|---|---|\n${kbStats.join('\n')}\n\n## Market\n${marketLinks.join('\n')}\n\nLihat juga [[Mulai di sini]]\n`);

// ───────────────────────── Arsitektur ─────────────────────────
const SRC = join(ROOT, 'src');
const files: string[] = [];
const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts') && !p.endsWith('.d.ts')) files.push(p); } };
walk(SRC);
const rel = (p: string) => relative(SRC, p).replace(/\.ts$/, '');
const archNote = (p: string) => `src∕${rel(p).replace(/\//g, '∕')}`; // division slash: no folders in link names
const folderNote = (f: string) => `📁 ${(f || 'src').replace(/\//g, '∕')}`;
const folderOf = (p: string) => { const r = relative(SRC, dirname(p)); return r.split('/').slice(0, 2).join('/'); };
const fileSet = new Set(files);
const importedBy = new Map<string, Set<string>>();
const importsOf = new Map<string, string[]>();
for (const f of files) {
  const code = readFileSync(f, 'utf8');
  const deps = new Set<string>();
  for (const mm of code.matchAll(/(?:from\s+|import\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const t = resolve(dirname(f), mm[1]!.replace(/\.js$/, '.ts'));
    const cand = [t, `${t}.ts`, join(t, 'index.ts')].find((c) => fileSet.has(c));
    if (cand && cand !== f) deps.add(cand);
  }
  importsOf.set(f, [...deps]);
  for (const d of deps) { const s = importedBy.get(d) ?? new Set(); s.add(f); importedBy.set(d, s); }
}
const describe = (f: string) => {
  const code = readFileSync(f, 'utf8');
  const m = code.match(/^((?:\s*\/\/[^\n]*\n)+)/) ?? code.match(/^\s*\/\*\*?([\s\S]*?)\*\//);
  const text = (m?.[1] ?? '').split('\n').map((l) => l.replace(/^\s*(\/\/|\*)\s?/, '')).join(' ').replace(/\s+/g, ' ').trim();
  return text.slice(0, 400);
};
const folders = new Map<string, string[]>();
for (const f of files) {
  const fo = folderOf(f);
  (folders.get(fo) ?? folders.set(fo, []).get(fo)!).push(f);
  const exp = [...readFileSync(f, 'utf8').matchAll(/export\s+(?:async\s+)?(?:function|const|class|interface|type)\s+(\w+)/g)].map((x) => x[1]).slice(0, 25);
  const deps = importsOf.get(f)!;
  const users = [...(importedBy.get(f) ?? [])];
  write(`Arsitektur/${fo || 'src'}/${archNote(f)}.md`,
    fm({ path: `src/${rel(f)}.ts`, folder: fo || 'src', imports: deps.length, dipakai_oleh: users.length, tags: ['arsitektur', `arsitektur/${(fo || 'src').split('/')[0]}`] }) +
    `# src/${rel(f)}.ts\n\nFolder: [[${folderNote(fo)}]]\n\n${describe(f) ? `> ${describe(f)}\n\n` : ''}` +
    (exp.length ? `**Export:** ${exp.map((e) => `\`${e}\``).join(', ')}\n\n` : '') +
    (deps.length ? `## Memakai\n${deps.map((d) => `- [[${archNote(d)}]]`).join('\n')}\n\n` : '') +
    (users.length ? `## Dipakai oleh\n${users.length} file (lihat backlinks)\n` : ''));
}
for (const fo of [...folders.keys()]) for (let p = fo.split('/')[0]!; p && p !== fo; p = '') if (!folders.has(p)) folders.set(p, []);
for (const [fo, fs] of [...folders.entries()].sort()) {
  const subs = [...folders.keys()].filter((k) => k.startsWith(`${fo}/`));
  const parent = fo.includes('/') ? fo.split('/')[0]! : '';
  write(`Arsitektur/${fo || 'src'}/${folderNote(fo)}.md`, fm({ tags: ['arsitektur/folder'] }) +
    `# ${fo ? `src/${fo}` : 'src'}\n\n${fo ? `Induk: [[${parent ? folderNote(parent) : 'Arsitektur'}]]` : 'Induk: [[Arsitektur]]'}\n\n${subs.length ? `## Subfolder\n${subs.sort().map((x) => `- [[${folderNote(x)}]]`).join('\n')}\n\n` : ''}${fs.length ? `## File\n${fs.sort().map((f) => `- [[${archNote(f)}]]`).join('\n')}\n` : ''}`);
}
const stage = (n: string) => { const p = join(SRC, `${n}.ts`); return fileSet.has(p) ? `[[${archNote(p)}]]` : `\`${n}\``; };
write('Arsitektur/Alur Pesan.md', fm({ tags: ['arsitektur', 'hub'] }) + `# Alur pesan masuk → balasan

Urutan kerja pipeline untuk satu pesan pelanggan (sesuai aturan di CLAUDE.md). Kerja internal dalam bahasa Inggris; balasan dalam bahasa pelanggan.

1. **Masuk dari channel** — konektor LiveChat / WhatsApp / Telegram / LINE / widget → ${stage('connectors/livechat/normalize')}
2. **Pipeline utama** → ${stage('pipeline/index')}
3. **Deteksi bahasa & terjemahan ke Inggris** → ${stage('pipeline/stages/detect')}, ${stage('pipeline/stages/translate')}, ${stage('pipeline/stages/market-lang')}
4. **Risk gate (paling awal)** — sengketa, ancaman, regulator, chargeback, self-harm → balasan skrip **dan** eskalasi ke manusia → ${stage('pipeline/stages/risk-gate')}
5. **FAQ cepat** — pertanyaan yang cocok langsung dijawab dari FAQ upload → ${stage('pipeline/stages/faq-fast')}, ${stage('retrieval/faq')}
6. **Intent & konteks percakapan** → ${stage('pipeline/stages/intent')}, ${stage('pipeline/stages/contextualize')}
7. **Identitas / KYC (deterministik, dicek ke data BO)** → ${stage('pipeline/stages/identity')}, ${stage('kyc/engine')}, ${stage('adapters/bo/index')}
8. **Ambil knowledge (RAG)** — hanya dari potongan knowledge market → ${stage('pipeline/stages/retrieve')}, ${stage('retrieval/pgvector')}
9. **Susun jawaban** → ${stage('pipeline/stages/generate')}
10. **Pemeriksaan jawaban** → ${stage('pipeline/stages/answer-check')}, ${stage('pipeline/stages/evidence-check')}, ${stage('pipeline/stages/gate')}
11. **Keputusan kirim / serahkan ke CS** → ${stage('pipeline/stages/decide')}, ${stage('pipeline/stages/summary')}
12. **Bahasa balasan & penjaga Tagalog** → ${stage('pipeline/stages/no-tagalog')}, ${stage('pipeline/stages/reply-format')}

Pengetahuan diisi lewat ${stage('ingest/knowledge')} (upload) dan dicari di dashboard lewat ${stage('ingest/kb-search')}.

Kembali ke [[Arsitektur]]
`);
write('Arsitektur/Arsitektur.md', fm({ tags: ['hub'] }) +
  `# Arsitektur ai-cs-platform\n\n${files.length} file TypeScript di \`src/\`. Setiap catatan file terhubung ke file yang di-import-nya, jadi Graph View memperlihatkan ketergantungan antar modul.\n\n- [[Alur Pesan]] — urutan kerja satu pesan\n\n## Folder\n${[...folders.keys()].sort().filter((f) => !f.includes('/')).map((f) => `- [[${folderNote(f)}]] — ${files.filter((x) => folderOf(x) === f || folderOf(x).startsWith(`${f}/`)).length} file`).join('\n')}\n\nLihat juga [[Mulai di sini]]\n`);

write('Mulai di sini.md', `# Optimark AI CS — Graph\n\nDibuat ${today} dari database dan kode produksi.\n\n- [[Knowledge Base]] — semua knowledge per market, file, topik, dan duplikat\n- [[Arsitektur]] — modul kode dan [[Alur Pesan]]\n\n## Cara pakai Graph View\n- Buka **Graph view** (Ctrl/Cmd + G). Warna: 🟥 duplikat · 🟧 file knowledge · 🟦 topik · 🟩 market · 🟪 kode.\n- Klik catatan **Duplikat** untuk melihat semua file yang berisi isi yang sama.\n- Filter di Graph: \`path:"Knowledge Base/PH"\` untuk satu market, \`tag:#kb/duplikat\` untuk duplikat saja, \`path:Arsitektur\` untuk kode saja.\n- Atau pakai **Local graph** di catatan mana pun untuk melihat tetangganya.\n`);

// Graph colours + defaults
const rgb = (h: string) => parseInt(h.replace('#', ''), 16);
write('.obsidian/graph.json', JSON.stringify({
  'collapse-filter': false, search: '', showTags: false, showAttachments: false, hideUnresolved: true, showOrphans: false,
  colorGroups: [
    { query: 'tag:#kb/duplikat-grup', color: { a: 1, rgb: rgb('#e03131') } },
    { query: 'tag:#kb/duplikat', color: { a: 1, rgb: rgb('#ff8787') } },
    { query: 'tag:#kb/market', color: { a: 1, rgb: rgb('#2f9e44') } },
    { query: 'tag:#kb/file OR tag:#kb/web', color: { a: 1, rgb: rgb('#f08c00') } },
    { query: 'path:"Knowledge Base"', color: { a: 1, rgb: rgb('#1c7ed6') } },
    { query: 'path:Arsitektur', color: { a: 1, rgb: rgb('#9c36b5') } },
  ],
  'collapse-display': false, showArrow: true, textFadeMultiplier: 0, nodeSizeMultiplier: 1, lineSizeMultiplier: 1,
  'collapse-forces': false, centerStrength: 0.5, repelStrength: 12, linkStrength: 1, linkDistance: 200, scale: 0.4, close: false,
}, null, 2));
write('.obsidian/app.json', JSON.stringify({ alwaysUpdateLinks: true, newFileLocation: 'root' }, null, 2));

const count = (d: string): number => readdirSync(d).reduce((n, x) => { const p = join(d, x); return n + (statSync(p).isDirectory() ? count(p) : x.endsWith('.md') ? 1 : 0); }, 0);
console.log(JSON.stringify({ out: OUT, notes: count(OUT), markets: kbStats.length, codeFiles: files.length }));
process.exit(0);
