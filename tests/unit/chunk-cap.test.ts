import { describe, it, expect } from 'vitest';
import { chunkText } from '../../src/ingest/knowledge.js';

describe('chunkText size cap', () => {
  it('splits a punctuation-free giant block', () => {
    const txt = Array.from({ length: 5000 }, (_, i) => `kata${i}`).join(' ');
    const cs = chunkText(txt);
    expect(cs.length).toBeGreaterThan(10);
    for (const c of cs) expect(c.text.length).toBeLessThanOrEqual(1500);
    expect(cs.map((c) => c.text).join(' ').split(' ').length).toBe(5000);
  });
  it('splits a long FAQ answer and keeps the question as heading', () => {
    const long = 'x'.repeat(20000);
    const doc = `## Apa A? jawab a\n## Apa B? jawab b\n## Apa C?\n${long}`;
    const cs = chunkText(doc);
    for (const c of cs) expect(c.text.length).toBeLessThanOrEqual(1500);
    expect(cs.filter((c) => c.heading === 'Apa C?').length).toBeGreaterThan(10);
  });
});
