// "Puzzle Sirkuit" campaign mini game: tile rules and levels.
//
// Adapted from Circuit Craftsman (OhMyGame examples, Apache License 2.0,
// https://github.com/WhiteTowerAI/ohmygame-examples, commit 02eaf66):
// src/game/rules.ts + src/game/levels.ts. See assets/circuit/CREDITS.md.
//
// Only the first 30 authored layouts are kept (4×4, 5×5 and 6×6 boards); 7×7
// is too small to tap inside a chat card on a phone. The client renderer in
// widget-games.client.js carries a JS twin of evaluate(). The puzzle is only a
// gate in front of the prize: the SERVER draws the prize, so solving it never
// changes the odds.
import { randomInt } from 'node:crypto';

export type TileKind = 'power' | 'straight' | 'elbow' | 'tee' | 'cross' | 'bulb' | 'obstacle' | 'empty';
type Coordinate = readonly [number, number];
interface Tile { kind: TileKind; initial: number; solution: number; required: boolean }
export interface CircuitLevel { id: number; name: string; size: number; tiles: Tile[]; source: number; goals: number[]; reference: number }

const DIRECTIONS = [
  { bit: 1, opposite: 4, dx: 0, dy: -1 },
  { bit: 2, opposite: 8, dx: 1, dy: 0 },
  { bit: 4, opposite: 1, dx: 0, dy: 1 },
  { bit: 8, opposite: 2, dx: -1, dy: 0 },
] as const;
export const BASE_MASK: Record<TileKind, number> = { power: 2, straight: 10, elbow: 6, tee: 14, cross: 15, bulb: 4, obstacle: 0, empty: 0 };
export const isRotatable = (kind: TileKind): boolean => kind === 'straight' || kind === 'elbow' || kind === 'tee';
export function rotateMask(mask: number, turns: number): number {
  for (let i = 0; i < ((turns % 4 + 4) % 4); i++) mask = ((mask << 1) & 15) | (mask >> 3);
  return mask;
}
const tileMask = (tile: Tile, rotation: number): number => rotateMask(BASE_MASK[tile.kind], isRotatable(tile.kind) ? rotation : tile.initial);
function rotationForMask(kind: TileKind, mask: number): number {
  for (let r = 0; r < 4; r++) if (rotateMask(BASE_MASK[kind], r) === mask) return r;
  throw new Error(`Unsupported ${kind} interface mask ${mask}`);
}
function turnsToMask(kind: TileKind, current: number, mask: number): number {
  for (let s = 0; s < 4; s++) if (rotateMask(BASE_MASK[kind], current + s) === mask) return s;
  return 0;
}
function neighbor(index: number, direction: number, size: number): number | null {
  const d = DIRECTIONS[direction]!;
  const x = index % size + d.dx, y = Math.floor(index / size) + d.dy;
  return x < 0 || y < 0 || x >= size || y >= size ? null : y * size + x;
}
/** Which tiles carry power and whether every bulb is lit. */
export function evaluate(level: Pick<CircuitLevel, 'tiles' | 'source' | 'goals' | 'size'>, rotations: readonly number[]): { powered: Set<number>; solved: boolean } {
  const masks = level.tiles.map((t, i) => tileMask(t, rotations[i] ?? t.initial));
  const powered = new Set<number>([level.source]);
  const queue = [level.source];
  for (let head = 0; head < queue.length; head++) {
    const index = queue[head]!;
    DIRECTIONS.forEach((d, dir) => {
      if (!(masks[index]! & d.bit)) return;
      const next = neighbor(index, dir, level.size);
      if (next === null || !(masks[next]! & d.opposite) || powered.has(next)) return;
      powered.add(next); queue.push(next);
    });
  }
  return { powered, solved: level.goals.every((g) => powered.has(g)) };
}
export const referenceRotations = (level: CircuitLevel): number[] => level.tiles.map((t) => (t.required ? t.solution : t.initial));

const SIZES = [4, 5, 6] as const;
type Layout = { name: string; routes: Coordinate[][]; obstacles?: Coordinate[] };
// Authored routes of the original game (regions street, campus, station).
const LAYOUTS: Layout[] = [
  { name: 'Cahaya pertama', routes: [[[0,1],[2,1],[2,0]]] },
  { name: 'Lampu di tikungan', routes: [[[0,2],[3,2],[3,0]]] },
  { name: 'Gang kecil', routes: [[[0,3],[2,3],[2,1],[1,1],[1,0]]] },
  { name: 'Ambil jalan memutar', routes: [[[0,1],[1,1],[1,3],[3,3],[3,0]]] },
  { name: 'Lampu ujung jalan', routes: [[[0,3],[3,3],[3,1],[1,1],[1,0]]] },
  { name: 'Jalan berliku', routes: [[[0,2],[1,2],[1,3],[3,3],[3,1],[2,1],[2,0]]] },
  { name: 'Sinar di kejauhan', routes: [[[0,1],[2,1],[2,3],[3,3],[3,0]]] },
  { name: 'Lewat jalan belakang', routes: [[[0,2],[1,2],[1,3],[2,3],[2,1],[3,1],[3,0]]] },
  { name: 'Pulang di bawah lampu', routes: [[[0,3],[3,3],[3,2],[1,2],[1,1],[2,1],[2,0]]] },
  { name: 'Sudut jalan baru', routes: [[[0,1],[1,1],[1,2],[2,2],[2,3],[3,3],[3,0]]] },
  { name: 'Dua ujung kelas', routes: [[[0,2],[4,2],[4,0]],[[2,2],[2,0]]] },
  { name: 'Cabang lorong', routes: [[[0,3],[3,3],[3,0]],[[1,3],[1,1]]] },
  { name: 'Lampu lapangan', routes: [[[0,4],[4,4],[4,1]],[[2,4],[2,1]]] },
  { name: 'Di tepi jendela', routes: [[[0,2],[1,2],[1,4],[4,4],[4,0]],[[3,4],[3,2]]] },
  { name: 'Kelas di sudut', routes: [[[0,3],[2,3],[2,1],[4,1],[4,0]],[[2,3],[3,3],[3,2]]] },
  { name: 'Sepulang sekolah', routes: [[[0,4],[1,4],[1,1],[3,1],[3,0]],[[1,3],[4,3],[4,2]]] },
  { name: 'Tiga lampu kecil', routes: [[[0,2],[4,2],[4,0]],[[1,2],[1,0]],[[3,2],[3,1]]] },
  { name: 'Belajar malam', routes: [[[0,4],[4,4],[4,0]],[[1,4],[1,1]],[[3,4],[3,2]]] },
  { name: 'Titik temu', routes: [[[0,3],[2,3],[2,0]],[[2,2],[4,2],[4,1]],[[2,3],[3,3],[3,1]]] },
  { name: 'Kampus baru', routes: [[[0,2],[4,2],[4,0]],[[2,2],[2,0]],[[2,2],[2,4],[3,4],[3,3]]] },
  { name: 'Stasiun berikutnya', routes: [[[0,3],[5,3],[5,0]],[[2,3],[2,1]]], obstacles: [[1,1],[3,2],[4,4]] },
  { name: 'Memutari peron', routes: [[[0,4],[1,4],[1,2],[4,2],[4,0]],[[1,4],[5,4],[5,1]]], obstacles: [[2,1],[2,3],[3,5]] },
  { name: 'Sinyal kembali', routes: [[[0,2],[2,2],[2,5],[5,5],[5,1]],[[2,3],[4,3],[4,2]]], obstacles: [[1,1],[3,1],[4,4]] },
  { name: 'Lampu ruang tunggu', routes: [[[0,5],[5,5],[5,0]],[[2,5],[2,1]],[[4,5],[4,3]]], obstacles: [[1,2],[3,3]] },
  { name: 'Jalur perawatan', routes: [[[0,3],[1,3],[1,5],[4,5],[4,1],[5,1],[5,0]],[[4,4],[2,4],[2,2]]], obstacles: [[2,1],[3,3]] },
  { name: 'Kereta segera tiba', routes: [[[0,4],[3,4],[3,1],[5,1],[5,0]],[[3,3],[1,3],[1,1]],[[3,4],[5,4],[5,2]]], obstacles: [[2,2],[4,5]] },
  { name: 'Bertemu di lingkar', routes: [[[0,2],[1,2],[1,5],[5,5],[5,0]],[[3,5],[3,2]],[[1,4],[4,4],[4,1]]], obstacles: [[2,1],[2,3]] },
  { name: 'Jalur pulang', routes: [[[0,5],[2,5],[2,1],[4,1],[4,0]],[[2,3],[5,3],[5,1]],[[2,4],[4,4],[4,2]]], obstacles: [[1,2],[3,0]] },
  { name: 'Simpang empat', routes: [[[0,3],[5,3],[5,0]],[[1,3],[1,1]],[[3,3],[3,5],[4,5],[4,4]],[[3,3],[3,1]]], obstacles: [[2,2],[4,1],[1,5]] },
  { name: 'Stasiun baru', routes: [[[0,4],[5,4],[5,0]],[[1,4],[1,2],[3,2],[3,0]],[[3,4],[3,3]]], obstacles: [[2,1],[2,3],[4,5]] },
];

function hash(value: number): number {
  let h = Math.imul(value ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 16), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
function createLevel(layout: Layout, ordinal: number): CircuitLevel {
  const size = SIZES[Math.floor(ordinal / 10)]!;
  const interfaces = new Array<number>(size * size).fill(0);
  const indexOf = ([x, y]: Coordinate) => {
    if (x < 0 || y < 0 || x >= size || y >= size) throw new Error(`Out-of-bounds level ${ordinal + 1}`);
    return y * size + x;
  };
  for (const route of layout.routes) {
    for (let step = 1; step < route.length; step++) {
      let [x, y] = route[step - 1]!;
      const [endX, endY] = route[step]!;
      if (x !== endX && y !== endY) throw new Error('Diagonal authored route');
      const dx = Math.sign(endX - x), dy = Math.sign(endY - y);
      const direction = DIRECTIONS.find((d) => d.dx === dx && d.dy === dy)!;
      while (x !== endX || y !== endY) {
        const current = indexOf([x, y]);
        x += dx; y += dy;
        const next = indexOf([x, y]);
        interfaces[current]! |= direction.bit;
        interfaces[next]! |= direction.opposite;
      }
    }
  }
  const source = indexOf(layout.routes[0]![0]!);
  const obstacleSet = new Set((layout.obstacles ?? []).map(indexOf));
  const goals: number[] = [];
  const tiles: Tile[] = interfaces.map((mask, index) => {
    const degree = [1, 2, 4, 8].filter((bit) => mask & bit).length;
    let kind: TileKind;
    if (index === source) kind = 'power';
    else if (degree === 1) { kind = 'bulb'; goals.push(index); }
    else if (degree === 2) kind = mask === 5 || mask === 10 ? 'straight' : 'elbow';
    else if (degree === 3) kind = 'tee';
    else if (degree === 4) kind = 'cross';
    else if (obstacleSet.has(index)) kind = 'obstacle';
    else {
      const choice = hash((ordinal + 1) * 73 + index) % 10;
      kind = ordinal < 3 ? 'empty' : choice < 5 ? 'empty' : choice < 7 ? 'straight' : 'elbow';
    }
    const required = mask !== 0;
    const solution = required ? rotationForMask(kind, mask) : hash(index * 47 + ordinal) % 4;
    let initial = solution;
    if (isRotatable(kind)) {
      if (required) initial = (solution - (ordinal < 3 ? 1 : hash(ordinal * 83 + index * 41) % 4) + 4) % 4;
      else initial = hash(index * 31 + ordinal * 11) % 4;
    }
    return { kind, required, initial, solution };
  });
  const level: CircuitLevel = { id: ordinal + 1, name: layout.name, size, tiles, source, goals, reference: 0 };
  if (!evaluate(level, referenceRotations(level)).solved) throw new Error(`Invalid solution in level ${level.id}`);
  if (evaluate(level, tiles.map((t) => t.initial)).solved) {
    const direction = DIRECTIONS.findIndex((d) => interfaces[source]! & d.bit);
    const first = source + DIRECTIONS[direction]!.dy * size + DIRECTIONS[direction]!.dx;
    const tile = tiles[first]!;
    tile.initial = [0, 1, 2, 3].find((r) => !(rotateMask(BASE_MASK[tile.kind], r) & DIRECTIONS[direction]!.opposite))!;
  }
  level.reference = tiles.reduce((sum, t) => sum + (t.required && isRotatable(t.kind)
    ? turnsToMask(t.kind, t.initial, rotateMask(BASE_MASK[t.kind], t.solution)) : 0), 0);
  return level;
}

export const CIRCUIT_LEVELS: CircuitLevel[] = LAYOUTS.map(createLevel);
export type CircuitDifficulty = 'mudah' | 'sedang' | 'sulit';
export const CIRCUIT_DIFFICULTIES: CircuitDifficulty[] = ['mudah', 'sedang', 'sulit'];
const RANGE: Record<CircuitDifficulty, [number, number]> = { mudah: [0, 10], sedang: [10, 20], sulit: [20, 30] };

/** What the client needs to draw one level: tiles as [kind, initialRotation]. No solution is sent. */
export interface CircuitPayload { id: number; name: string; size: number; source: number; goals: number[]; tiles: Array<[TileKind, number]> }
export function circuitPayload(level: CircuitLevel): CircuitPayload {
  return { id: level.id, name: level.name, size: level.size, source: level.source, goals: level.goals, tiles: level.tiles.map((t) => [t.kind, t.initial]) };
}
/** A random level of the campaign's difficulty. */
export function pickCircuitLevel(difficulty: CircuitDifficulty | undefined, rand: (n: number) => number = randomInt): CircuitPayload {
  const [a, b] = RANGE[difficulty ?? 'mudah'] ?? RANGE.mudah;
  return circuitPayload(CIRCUIT_LEVELS[a + rand(b - a)]!);
}
export const CIRCUIT_TILE_FILES = ['tile-power', 'tile-straight', 'tile-elbow', 'tile-tee', 'tile-cross', 'tile-bulb-off', 'tile-bulb-on', 'tile-obstacle', 'tile-empty'] as const;
