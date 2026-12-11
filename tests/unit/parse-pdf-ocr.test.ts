import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parsePdf } from '../../src/ingest/parse-file.js';

// A scanned PDF (one JPEG page, no text layer) — the RRFX "US CPI" notice case.
const scanned = readFileSync(new URL('../fixtures/scanned-notice.pdf', import.meta.url));

describe('scanned PDF → OCR', () => {
  it('renders an image-only page and uses the OCR text', async () => {
    const seen: Array<{ page: number; png: boolean }> = [];
    const text = await parsePdf(scanned, async (png, page) => {
      seen.push({ page, png: png.subarray(1, 4).toString('latin1') === 'PNG' });
      return 'US CPI 10 Desember 2026 20:30 WIB pelebaran spread';
    });
    expect(seen).toEqual([{ page: 1, png: true }]);
    expect(text).toBe('US CPI 10 Desember 2026 20:30 WIB pelebaran spread');
  });
  it('an OCR page with no text gives empty text (upload is then refused)', async () => {
    expect(await parsePdf(scanned, async () => '')).toBe('');
  });
});
