import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { marketConfigPath } from './market-file.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const CategorySchema = z.object({
  id: z.string(),
  severity: z.enum(['P0', 'P1', 'P2']),
  group: z.number().int(),
  triggers: z.array(z.string()),
  script_en: z.string(),
  script_tl: z.string(),
  // Market-language overrides (keyed by the conversation's local language,
  // src/pipeline/stages/market-lang.ts): a script that must differ per country
  // (e.g. the crisis hotline number). `local` = in that language, `en` = in
  // English for that market's members. Missing → the default scripts.
  local_scripts: z.record(z.string(), z.object({ en: z.string().optional(), local: z.string().optional() })).optional(),
});
const FileSchema = z.object({ categories: z.array(CategorySchema) });

export type RiskCategory = z.infer<typeof CategorySchema>;

const cache = new Map<string, RiskCategory[]>();

export function loadRiskTaxonomy(market: string): RiskCategory[] {
  const key = market.toLowerCase();
  const hit = cache.get(key);
  if (hit) return hit;
  const path = marketConfigPath('risk-taxonomy', key);
  const parsed = FileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  cache.set(key, parsed.categories);
  return parsed.categories;
}

export function scriptFor(cat: RiskCategory, lang: string, local = 'tl'): string {
  const o = local !== 'tl' ? cat.local_scripts?.[local] : undefined;
  if (o) {
    if (lang === local && o.local) return o.local;
    if (o.en) return o.en;
  }
  return lang === 'tl' ? cat.script_tl : cat.script_en;
}
