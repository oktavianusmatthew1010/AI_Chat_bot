import { describe, it, expect } from 'vitest';
import { readsAsLocal, writtenInLocal, urduStyle, localLangFor } from '../../src/pipeline/stages/market-lang.js';

describe('bot reply language follows the market (staging 2026-11-03)', () => {
  it('maps markets by name first (staging Mexico has code MY)', () => {
    expect(localLangFor('MY', 'MXN').code).toBe('es');
    expect(localLangFor('BDT', 'BDT').code).toBe('bn');
    expect(localLangFor('PK', 'PKR').code).toBe('ur');
    expect(localLangFor('PH', 'PHP').code).toBe('tl');
  });

  it('reads the customer’s message as the market language, script or romanised', () => {
    expect(readsAsLocal('আমি কিভাবে ডিপোজিট করব?', 'bn')).toBe(true);
    expect(readsAsLocal('amar taka ashe nai', 'bn')).toBe(true);
    expect(readsAsLocal('mera paisa nahi aaya', 'ur')).toBe(true);
    expect(readsAsLocal('¿Cómo hago un depósito?', 'es')).toBe(true);
    expect(readsAsLocal('How do I deposit?', 'bn')).toBe(false);
    expect(readsAsLocal('Paano mag deposit?', 'tl')).toBe(false); // PH decides on its own path
  });

  it('a Taglish draft is never taken as already written in the market language', () => {
    expect(writtenInLocal('Salamat po! May iba pa po ba akong maitutulong?', 'es')).toBe(false);
    expect(writtenInLocal('Paano po mag deposit sa account ninyo', 'bn')).toBe(false);
    expect(writtenInLocal('Gracias por su paciencia. ¿Hay algo más en que pueda ayudarle?', 'es')).toBe(true);
    expect(writtenInLocal('Aap ka withdrawal process ho raha hai.', 'ur')).toBe(true);
    expect(writtenInLocal('آپ کا ودڈرال جاری ہے', 'ur')).toBe(true);
  });

  it('Urdu mirrors the customer: Urdu script only when they write in it', () => {
    expect(urduStyle('میں ڈپازٹ کیسے کروں؟')).toMatch(/Urdu script/);
    expect(urduStyle('bhai withdrawal kab aayega')).toMatch(/Roman Urdu/);
  });
});
