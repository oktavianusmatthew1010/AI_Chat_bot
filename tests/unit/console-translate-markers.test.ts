import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

// The console labels its translate buttons with its own copy of the
// pipeline's Tagalog word list (admin can't import src/). Keep them in step.
test('console TL_MARKERS matches the pipeline\'s hasTagalogMarkers list', () => {
  const grab = (f: string) => /const TL_MARKERS =\s*(\/.*?\/i);/s.exec(readFileSync(new URL(f, import.meta.url), 'utf8'))?.[1];
  const pipeline = grab('../../src/pipeline/stages/detect.ts');
  expect(pipeline).toBeTruthy();
  expect(grab('../../admin/components/translate.tsx')).toBe(pipeline);
});
