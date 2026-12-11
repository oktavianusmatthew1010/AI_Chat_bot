// Extract plain text from an uploaded knowledge file. Plain formats are read
// directly; binary formats (docx/xlsx/pdf) are parsed with pure-JS libraries
// loaded on demand so they don't weigh down the rest of the app.
const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log']);

export function extOf(filename: string): string {
  const m = filename.toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1]! : '';
}

export const SUPPORTED_EXT = ['txt', 'md', 'csv', 'xlsx', 'docx', 'pdf'];

export async function parseFileToText(filename: string, buf: Buffer): Promise<string> {
  const ext = extOf(filename);
  if (TEXT_EXT.has(ext)) return buf.toString('utf8');

  if (ext === 'docx') {
    const mammoth = await import('mammoth');
    const { value } = await mammoth.extractRawText({ buffer: buf });
    return value ?? '';
  }
  if (ext === 'xlsx' || ext === 'xls') {
    const XLSX = await import('xlsx');
    const wb = XLSX.read(buf, { type: 'buffer' });
    const parts: string[] = [];
    for (const name of wb.SheetNames) {
      const sheet = wb.Sheets[name];
      if (!sheet) continue;
      const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
      if (csv.trim()) parts.push(`# ${name}\n${csv}`);
    }
    return parts.join('\n\n');
  }
  if (ext === 'pdf') return parsePdf(buf);
  throw new Error(`unsupported file type: .${ext} (supported: ${SUPPORTED_EXT.join(', ')})`);
}

// A scanned PDF (a signed letter, a stamped notice) has no text layer: pdf-parse
// returns only its page markers ("-- 1 of 1 --"), the upload looked fine and
// nothing reached the knowledge base (owner 2026-12-07, RRFX "US CPI" notice).
// Such a page is rendered to an image and read by the vision model (OCR).
// GUARD: a page counts as scanned when it has fewer than SCANNED_MIN_CHARS
// letters/digits of its own. False trigger: a text page that is really almost
// empty (a cover with one word) — it is OCR'd too, which only costs one call.
// Bounded by OCR_MAX_PAGES so a 300-page scan can't run up the LLM bill; past
// it the upload is refused with a reason (split the file).
const SCANNED_MIN_CHARS = 20;
export const OCR_MAX_PAGES = 30;
const OCR_PROMPT =
  'This is one page of a scanned document. Transcribe ALL of its text exactly as written, in its original language, ' +
  'keeping the reading order, headings, line breaks between paragraphs, and tables as plain rows. ' +
  'Do not translate, summarise or add anything. Skip logos and stamps that have no readable text. ' +
  'If the page has no readable text, reply with exactly: [no text]';

type PageOcr = (png: Buffer, page: number) => Promise<string>;

async function visionOcr(png: Buffer): Promise<string> {
  const { llm } = await import('../llm/index.js');
  const provider = llm();
  if (typeof provider.describeImage !== 'function') throw new Error('this PDF is a scanned image with no text, and the active AI provider cannot read images — upload a text PDF, .docx or .txt instead');
  const r = await provider.describeImage({ url: `data:image/png;base64,${png.toString('base64')}`, prompt: OCR_PROMPT });
  const t = (r.text ?? '').trim();
  return t === '[no text]' ? '' : t;
}

const meaningful = (t: string) => (t.match(/[\p{L}\p{N}]/gu) ?? []).length;

export async function parsePdf(buf: Buffer, ocr: PageOcr = visionOcr): Promise<string> {
  // pdf-parse v2 exposes a PDFParse class.
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: new Uint8Array(buf) });
  try {
    const result = await parser.getText();
    const pages = (result?.pages ?? []) as Array<{ num: number; text: string }>;
    const scanned = pages.filter((p) => meaningful(p.text ?? '') < SCANNED_MIN_CHARS).map((p) => p.num);
    if (scanned.length === 0) return result?.text ?? '';
    if (scanned.length > OCR_MAX_PAGES) throw new Error(`this PDF has ${scanned.length} scanned pages (image, no text); at most ${OCR_MAX_PAGES} can be read per upload — split the file`);
    const shots = await parser.getScreenshot({ partial: scanned, desiredWidth: 1600, imageDataUrl: false, imageBuffer: true });
    // ~6 s per page on the vision model: 4 at a time keeps a 30-page scan
    // well inside the proxy's request timeout.
    const ocrText = new Map<number, string>();
    const todo = [...(shots.pages as Array<{ pageNumber: number; data: Uint8Array }>)];
    await Promise.all(Array.from({ length: Math.min(4, todo.length) }, async () => {
      for (let s = todo.shift(); s; s = todo.shift()) ocrText.set(s.pageNumber, await ocr(Buffer.from(s.data), s.pageNumber));
    }));
    return pages.map((p) => (ocrText.has(p.num) ? ocrText.get(p.num)! : p.text ?? '').trim()).filter(Boolean).join('\n\n');
  } finally {
    await parser.destroy?.();
  }
}
