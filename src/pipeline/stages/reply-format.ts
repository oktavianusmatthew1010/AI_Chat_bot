// Reply layout for the customer (owner 2026-11-27: "di chat customer harusnya
// tampilan lebih bagus" — knowledge text arrived as one wall: "## Apa Itu
// Futures? Futures adalah … Contoh sederhana: 1. Bayangkan … 2. Pengiriman …
// 🔹 **Peluang profit** …", and steps as "1. Buka … 2. Pilih … 3. …" on one line).
//
// Deterministic, text-only:
//   • "## Heading" (anywhere)       → its own paragraph, as **Heading**
//   • "1. a 2. b 3. c" on one line   → one item per line (needs 2+ items numbered 1, 2, 3… in order)
//   • "🔹 / • / ▪ item" inline        → one bullet per line
//   • a closing sentence glued to the last list item ("… Dashboard". Jika ada
//     pertanyaan …) → its own paragraph
// **bold** is kept: the web widget renders it; plain-text channels (LiveChat,
// LINE, Telegram) strip the asterisks when sending (stripMarkdown).
//
// GUARD (rule 4c): a list is only split when the numbers run 1, 2, 3… in order
// and each marker is "<n>. " followed by text — "Rp 1.000", "v2.5", "pukul 1.30",
// "1.000 barel" never match (no space after the dot). False trigger: a sentence
// that happens to contain "1. " and later "2. " in order (rare) — it gets line
// breaks, nothing is removed.

const ITEM_RE = /(^|[\s:;(])(\d{1,2})\.\s+(?=\S)/g;
const BULLET_RE = /\s*(🔹|🔸|▪️?|•|✅|✔️|➤|►)\s+/gu;

function splitNumbered(line: string): string {
  const marks: Array<{ n: number; at: number; end: number }> = [];
  ITEM_RE.lastIndex = 0;
  for (let m = ITEM_RE.exec(line); m; m = ITEM_RE.exec(line)) {
    const n = Number(m[2]);
    const expected = marks.length + 1;
    if (n === expected) marks.push({ n, at: m.index + m[1]!.length, end: m.index + m[0].length });
    else if (n === 1 && marks.length >= 2) break; // a second list later in the line: stop at the first one
  }
  if (marks.length < 2) return line;
  const intro = line.slice(0, marks[0]!.at).trim();
  const items = marks.map((mk, i) => {
    let body = line.slice(mk.end, i + 1 < marks.length ? marks[i + 1]!.at : line.length).trim();
    if (i + 1 < marks.length) body = body.replace(/[;,]\s*$/, '');
    return { n: mk.n, body };
  });
  // A closing sentence glued to the last item: "… Pilih "Lanjut". Jika ada pertanyaan…"
  let outro = '';
  const last = items[items.length - 1]!;
  const cut = /^(.*?[.!?]["”')]?)\s+((?:Jika|Kalau|Apabila|Silakan|Silahkan|Semoga|Pastikan|Terima kasih|Bila|Untuk informasi|If|Please|Feel free|Let me know|Hope|Thank)\b[\s\S]*)$/.exec(last.body);
  // …or any new sentence after a short last step ("6. Pilih "Withdrawal". Proses withdrawal maksimal 1 jam…").
  const cut2 = cut ? null : /^(.{3,120}?[.!?]["”')]?)\s+(\p{Lu}[^\n]{15,})$/u.exec(last.body);
  if (cut) { last.body = cut[1]!.trim(); outro = cut[2]!.trim(); }
  else if (cut2) { last.body = cut2[1]!.trim(); outro = cut2[2]!.trim(); }
  const list = items.map((it) => `${it.n}. ${it.body}`).join('\n');
  return `${intro ? `${intro}\n` : ''}${list}${outro ? `\n\n${outro}` : ''}`;
}

/** Lays a reply out for chat: headings, numbered lists and bullets on their own lines. */
export function formatReplyLayout(text: string): string {
  if (!text || text.length < 12) return text;
  let t = text.replace(/\r\n/g, '\n');
  // Markdown headings, at a line start or glued mid-line: "## Apa Itu Futures? Futures adalah…"
  t = t.replace(/(^|\n|\s)#{1,6}\s+([^\n#]{2,90}?)(?:([?:!])\s+|\n|$)/g, (_m, pre: string, head: string, punct: string | undefined) => {
    const h = `${head.trim()}${punct ?? ''}`.replace(/^\*\*|\*\*$/g, '');
    return `${pre && pre !== '\n' ? '\n\n' : pre}**${h}**\n`;
  });
  // Inline bullets (🔹 **Peluang** … 🔹 **Pasar** …) → one per line.
  t = t.replace(BULLET_RE, (m, b: string, off: number) => (off === 0 ? `${b} ` : `\n${b} `));
  // "🔹 **Title**   Description" → the description under its title.
  t = t.replace(/^((?:🔹|🔸|▪️?|•|✅|✔️|➤|►) \*\*[^*\n]+\*\*)[ \t]{2,}(?=\S)/gmu, '$1\n');
  // Numbered lists, line by line.
  t = t.split('\n').map((line) => splitNumbered(line)).join('\n');
  // A list right after a sentence ending with ":" keeps a line break before it.
  t = t.replace(/:\s*\n?(1\. )/g, ':\n$1');
  return t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').trim();
}

/**
 * Markdown links → plain text (JavaFX QA CLI-010 / ADMWA-012, 2026-12-08): the
 * knowledge writes links as [url](url), which showed raw, or — converted to
 * "label: url" — as the same link twice. A label that IS the link → the link
 * once; otherwise "label: link". http(s) and www. links only.
 */
export function plainLinks(text: string): string {
  const bare = (u: string) => u.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
  return text.replace(/\[([^\]\n]+)\]\(((?:https?:\/\/|www\.)[^)\s]+)\)/g, (_m, label: string, url: string) =>
    (bare(label.trim()) === bare(url) ? url : `${label.trim()}: ${url}`));
}

/** Plain-text channels: drop markdown emphasis / heading marks; links as plain text. */
export function stripMarkdown(text: string): string {
  return plainLinks(text.replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/(^|\n)#{1,6}\s+/g, '$1'));
}
