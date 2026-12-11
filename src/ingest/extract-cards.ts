// Card-model extraction: turn an uploaded .docx / .xlsx into "cards" where each
// scenario's TEXT and its SCREENSHOT(S) stay bound together. This is the data
// model that lets the AI reply with the steps AND the matching image, the way a
// human CS agent does. Image position is preserved as an inline [[IMG:ref]]
// marker so later AI restructuring keeps the picture attached to the right
// section (markers are treated like facts/links the refiner must not drop).
//
// Accuracy contract (owner requirement): a screenshot is only ever bound to the
// scenario it actually belongs to.
//   - .docx: images are inline in reading order → bound to the section they sit in.
//   - .xlsx: each SHEET is one scenario (sheet name = scenario title); images are
//     anchored on that sheet → they belong to that sheet's scenario, ordered by
//     their anchor row. No cross-scenario guessing.
import JSZip from 'jszip';

export interface CardImage {
  ref: string;        // stable marker id within the card, e.g. "img1"
  mime: string;       // image/png, image/jpeg
  bytes: Buffer;      // raw image data
  order: number;      // 1-based order within the card
}
export interface KnowledgeCard {
  heading: string;        // scenario title
  text: string;           // reply text, with [[IMG:ref]] markers where images sit
  images: CardImage[];    // images referenced by the markers, in order
  company?: string | null;
}

const EXT_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
};
function mimeFromName(name: string): string {
  const ext = (name.split('.').pop() ?? '').toLowerCase();
  return EXT_MIME[ext] ?? 'application/octet-stream';
}

// ── DOCX ────────────────────────────────────────────────────────────────────
// Use mammoth to get reading-order HTML (headings + paragraphs + <img>), with a
// custom image handler that captures the bytes and leaves an inline marker.
export async function extractDocxCards(buf: Buffer): Promise<KnowledgeCard[]> {
  const mammoth = (await import('mammoth')).default ?? (await import('mammoth'));
  const images: CardImage[] = [];
  let n = 0;
  const convertImage = (mammoth as any).images.imgElement(async (image: any) => {
    const b64 = await image.read('base64');
    const ref = `img${++n}`;
    images.push({ ref, mime: image.contentType || 'image/png', bytes: Buffer.from(b64, 'base64'), order: n });
    return { src: `marker:${ref}` };
  });
  const { value: html } = await (mammoth as any).convertToHtml({ buffer: buf }, { convertImage });
  const text = promoteNumberedHeaders(htmlToMarkedText(html));
  return splitIntoCards(text, images);
}

// Many real SOP/transcript docs use a bold "1. Topic?  2. Topic?  3. Topic"
// outline instead of Word heading styles. Promote those to `## ` headings so
// each topic becomes its own card (and its image binds to it). We only promote a
// numbered line when its number is the next in the TOP-LEVEL sequence (1,2,3…)
// AND it is short/title-like — so inner numbered STEP lists ("1. Click Register
// on the homepage…", which are long) are NOT mistaken for section headers.
function promoteNumberedHeaders(text: string): string {
  const lines = text.split('\n');
  let expected = 1;
  const out: string[] = [];
  for (const line of lines) {
    const m = line.match(/^(\d{1,2})\.\s+(\S.*)$/);
    if (m && Number(m[1]) === expected && line.trim().length <= 120 && !line.startsWith('#')) {
      out.push(`## ${m[2]!.trim()}`);
      expected += 1;
    } else {
      out.push(line);
    }
  }
  return out.join('\n');
}

// Convert mammoth HTML → heading-aware plain text with [[IMG:ref]] markers.
function htmlToMarkedText(html: string): string {
  let s = html;
  s = s.replace(/<img[^>]*src="marker:(img\d+)"[^>]*>/gi, '\n[[IMG:$1]]\n');
  s = s.replace(/<h1[^>]*>/gi, '\n# ').replace(/<h2[^>]*>/gi, '\n## ').replace(/<h3[^>]*>/gi, '\n### ');
  s = s.replace(/<\/(h1|h2|h3)>/gi, '\n');
  s = s.replace(/<li[^>]*>/gi, '\n- ').replace(/<\/li>/gi, '');
  s = s.replace(/<\/(p|div|tr)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<td[^>]*>/gi, ' ').replace(/<\/td>/gi, ' ');
  s = s.replace(/<[^>]+>/g, '');                 // strip remaining tags
  s = decodeEntities(s);
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
}

// Split heading-marked text into cards (one per `#`/`##`/`###` heading), keeping
// the [[IMG:ref]] markers in the section they appear in, and attaching only the
// images referenced by THAT card.
function splitIntoCards(text: string, allImages: CardImage[]): KnowledgeCard[] {
  const byRef = new Map(allImages.map((im) => [im.ref, im]));
  const lines = text.split('\n');
  const cards: KnowledgeCard[] = [];
  let heading = 'General';
  let body: string[] = [];
  const flush = () => {
    const t = body.join('\n').trim();
    if (!t && !/\[\[IMG:/.test(t)) { body = []; return; }
    const refs = [...t.matchAll(/\[\[IMG:(img\d+)\]\]/g)].map((m) => m[1]!);
    const imgs = refs.map((r) => byRef.get(r)).filter((x): x is CardImage => !!x)
      .map((im, i) => ({ ...im, order: i + 1 }));
    if (t) cards.push({ heading, text: t, images: imgs });
    body = [];
  };
  for (const line of lines) {
    const h = line.match(/^#{1,3}\s+(.*)$/);
    if (h) { flush(); heading = h[1]!.trim() || heading; }
    else body.push(line);
  }
  flush();
  return cards.length ? cards : [{ heading: 'General', text: text.trim(), images: allImages }];
}

// ── XLSX ──────────────────────────────────────────────────────────────────────
// One card per SHEET (sheet name = scenario). Text from cells; images from the
// sheet's drawing, ordered by anchor row. Images append as markers in row order.
export async function extractXlsxCards(buf: Buffer): Promise<KnowledgeCard[]> {
  const zip = await JSZip.loadAsync(buf);
  const XLSX = await import('xlsx');
  const wb = XLSX.read(buf, { type: 'buffer' });

  // workbook sheet order/names ↔ sheetN.xml file (via workbook rels).
  const wbXml = await readStr(zip, 'xl/workbook.xml');
  const wbRels = await readStr(zip, 'xl/_rels/workbook.xml.rels');
  const relTarget = new Map<string, string>();
  for (const m of wbRels.matchAll(/<Relationship[^>]*Id="(rId\d+)"[^>]*Target="([^"]+)"/g)) {
    relTarget.set(m[1]!, m[2]!.replace(/^\/?xl\//, ''));
  }
  const sheets: Array<{ name: string; file: string }> = [];
  for (const m of wbXml.matchAll(/<sheet[^>]*name="([^"]+)"[^>]*r:id="(rId\d+)"/g)) {
    const file = relTarget.get(m[2]!);
    if (file) sheets.push({ name: decodeEntities(m[1]!), file: `xl/${file}` });
  }

  const cards: KnowledgeCard[] = [];
  for (const sh of sheets) {
    const ws = wb.Sheets[sh.name];
    const cellText = ws ? cleanCsv(XLSX.utils.sheet_to_csv(ws, { blankrows: false })) : '';
    const images = await sheetImages(zip, sh.file);
    if (!cellText && images.length === 0) continue; // skip empty sheets (e.g. "List")
    let text = cellText;
    images.forEach((im) => { text += `\n[[IMG:${im.ref}]]`; });
    cards.push({ heading: sh.name, text: text.trim(), images });
  }
  return cards;
}

// Resolve a sheet's images via: sheetN rels → drawingM → drawingM rels → media,
// ordered by the image's anchor <xdr:from><xdr:row>.
async function sheetImages(zip: JSZip, sheetFile: string): Promise<CardImage[]> {
  const base = sheetFile.replace(/^xl\//, '');                 // worksheets/sheetN.xml
  const relsPath = `xl/${base.replace(/([^/]+)$/, '_rels/$1.rels')}`;
  const rels = await readStr(zip, relsPath);
  if (!rels) return [];
  const drawingRel = [...rels.matchAll(/Target="([^"]*drawings\/drawing\d+\.xml)"/g)][0];
  if (!drawingRel) return [];
  const drawingPath = `xl/${drawingRel[1]!.replace(/^\.\.\//, '').replace(/^\/?xl\//, '')}`;
  const drawingXml = await readStr(zip, drawingPath);
  const drawingRels = await readStr(zip, drawingPath.replace(/([^/]+)$/, '_rels/$1.rels'));
  if (!drawingXml || !drawingRels) return [];
  const embedToMedia = new Map<string, string>();
  for (const m of drawingRels.matchAll(/<Relationship[^>]*Id="(rId\d+)"[^>]*Target="([^"]+)"/g)) {
    embedToMedia.set(m[1]!, m[2]!.replace(/^\.\.\//, ''));     // media/imageN.jpeg
  }
  // Each anchor block carries a from-row and an r:embed; order by row.
  const anchors: Array<{ row: number; embed: string }> = [];
  for (const block of drawingXml.split(/<xdr:(?:oneCellAnchor|twoCellAnchor|absoluteAnchor)/).slice(1)) {
    const row = Number((block.match(/<xdr:from>[\s\S]*?<xdr:row>(\d+)<\/xdr:row>/) ?? block.match(/<xdr:row>(\d+)<\/xdr:row>/))?.[1] ?? 1e9);
    const embed = block.match(/r:embed="(rId\d+)"/)?.[1];
    if (embed) anchors.push({ row, embed });
  }
  anchors.sort((a, b) => a.row - b.row);
  const out: CardImage[] = [];
  let n = 0;
  for (const a of anchors) {
    const media = embedToMedia.get(a.embed);
    if (!media) continue;
    const bytes = await zip.file(`xl/${media}`)?.async('nodebuffer');
    if (!bytes) continue;
    n += 1;
    out.push({ ref: `img${n}`, mime: mimeFromName(media), bytes: Buffer.from(bytes), order: n });
  }
  return out;
}

function cleanCsv(csv: string): string {
  return csv.split('\n').map((l) => l.replace(/,+$/g, '').replace(/"/g, '').trim())
    .filter((l) => l && l !== ',').join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function readStr(zip: JSZip, path: string): Promise<string> {
  const f = zip.file(path);
  return f ? f.async('string') : '';
}
