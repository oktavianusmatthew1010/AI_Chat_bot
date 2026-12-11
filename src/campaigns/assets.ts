// Static artwork for campaign mini games (Puzzle Sirkuit tiles, see
// assets/circuit/CREDITS.md). Served at /play/assets/circuit/<name>.webp.
// Only names on the allow-list are served (no path input reaches the disk);
// files are read once and cached. CORS * so the chat widget on customer
// sites can load them; immutable caching, since the files never change.
import { readFileSync } from 'node:fs';
import { CIRCUIT_TILE_FILES } from './circuit-levels.js';

const cache = new Map<string, Buffer>();
export function circuitAsset(file: string): Buffer | null {
  const name = /^([a-z-]+)\.webp$/.exec(file)?.[1];
  if (!name || !(CIRCUIT_TILE_FILES as readonly string[]).includes(name)) return null;
  let b = cache.get(name);
  if (!b) { b = readFileSync(new URL(`./assets/circuit/${name}.webp`, import.meta.url)); cache.set(name, b); }
  return b;
}
