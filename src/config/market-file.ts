// Per-market JSON config (risk taxonomy, KYC checklist, de-escalation tones…)
// with a fallback to THIS server's market file.
//
// A market added on the Markets page (JAVA, KZ…) borrows this server's AI but
// has no config files of its own. Before 2026-11-23 every chat on such a
// market's sandbox/chat link threw ENOENT on config/risk-taxonomy-java.json and
// degraded to the Tagalog "Salamat sa pag-message!" handoff (owner report).
// GUARD (rule 4c): the market's own file always wins; only a MISSING file falls
// back. Protects the risk gate from silently not running for a new market (the
// fallback keeps every risk category active). False trigger: a market that
// needs different risk scripts / hotlines — add config/<name>-<code>.json.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { instanceMarket } from './env.js';

const CONFIG_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'config');

export function marketConfigPath(prefix: string, market: string): string {
  const own = join(CONFIG_DIR, `${prefix}-${market.toLowerCase()}.json`);
  if (existsSync(own)) return own;
  const home = join(CONFIG_DIR, `${prefix}-${instanceMarket().toLowerCase()}.json`);
  if (existsSync(home)) return home;
  const baseline = join(CONFIG_DIR, `${prefix}-ph.json`);
  return existsSync(baseline) ? baseline : own;
}
