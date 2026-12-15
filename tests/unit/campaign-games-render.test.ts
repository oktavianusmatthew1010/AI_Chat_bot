// Runs the widget game renderer (src/campaigns/widget-games.client.js) on a
// tiny fake DOM with fake timers: every style must finish (call done) and show
// the prize the SERVER drew — no headless browser on this host.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';

class El {
  tag: string; children: El[] = []; parentNode: El | null = null; className = ''; textContent: string | null = null; type = ''; disabled = false; title = '';
  style: Record<string, unknown> & { setProperty: () => void } = { setProperty: () => {} };
  listeners: Record<string, () => void> = {}; onclick: null | (() => void) = null; clientWidth = 0; clientHeight = 0;
  classList = { set: new Set<string>(), add: (c: string) => this.classList.set.add(c), remove: (c: string) => this.classList.set.delete(c), contains: (c: string) => this.classList.set.has(c) };
  constructor(tag: string) { this.tag = tag; }
  appendChild(c: El) { this.children.push(c); c.parentNode = this; return c; }
  removeChild(c: El) { this.children = this.children.filter((x) => x !== c); return c; }
  get firstChild(): El | null { return this.children[0] ?? null; }
  addEventListener(ev: string, fn: () => void) { this.listeners[ev] = fn; }
  getContext() { return null; }
  getBoundingClientRect() { return { left: 0, top: 0 }; }
  click() { this.onclick?.(); }
}
const text = (e: El): string => (e.textContent ?? '') + e.children.map(text).join(' ');
const find = (e: El, cls: string): El[] => [...(e.className.split(' ').includes(cls) ? [e] : []), ...e.children.flatMap((c) => find(c, cls))];

function load() {
  const js = readFileSync(new URL('../../src/campaigns/widget-games.client.js', import.meta.url), 'utf8');
  const cards: El[] = [];
  const document = { createElement: (t: string) => new El(t), createTextNode: (t: string) => Object.assign(new El('#text'), { textContent: t }), head: new El('head') };
  const add = (_k: string, _t: string | null, _m: unknown, _i: unknown, extra: El) => { cards.push(extra); };
  const log = new El('log');
  const showGame = new Function('add', 'log', 'sendText', 'document', 'window', 'requestAnimationFrame', `${js}\nreturn showGame;`)(
    add, log, () => {}, document, { addEventListener: () => {} }, (fn: () => void) => setTimeout(fn, 16)) as (g: unknown, done?: () => void) => void;
  return { showGame, cards };
}
const segs = ['Voucher 50rb', '+20 poin', 'Free ongkir', 'Coba lagi'];

describe('widget game renderer', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  for (const style of ['wheel', 'slot', 'box', 'scratch', 'angpao', 'fishing']) {
    for (const [win, won] of [[0, true], [3, false]] as const) {
      it(`${style} — ${won ? 'win' : 'lose'}: finishes and shows the drawn prize`, () => {
        const { showGame, cards } = load();
        const done = vi.fn();
        showGame({ kind: 'spin', style, title: 'T', segments: segs, win, won }, done);
        expect(cards).toHaveLength(1);
        const card = cards[0]!;
        if (style === 'box') find(card, 'ai-cs-mbox')[2]!.click();
        if (style === 'angpao') find(card, 'ai-cs-ang')[0]!.click();
        if (style === 'fishing') { find(card, 'ai-cs-game-btn')[0]!.click(); vi.advanceTimersByTime(3500); find(card, 'ai-cs-game-btn')[0]!.click(); }
        if (style === 'wheel') vi.advanceTimersByTime(400); // the wheel waits for transitionend or its fallback
        vi.advanceTimersByTime(8000);
        expect(done).toHaveBeenCalledTimes(1);
        expect(text(card)).toContain(segs[win]!);
        expect(find(card, 'ai-cs-confetti').length > 0).toBe(won);
      });
    }
  }
  it('slot: a win lands three equal symbols, a loss does not', () => {
    for (const won of [true, false]) {
      const { showGame, cards } = load();
      showGame({ kind: 'spin', style: 'slot', title: 'T', segments: segs, win: won ? 1 : 3, won });
      // Symbols are SVG images (2026-12-14); the symbol is the img's alt.
      const imgs = find(cards[0]!, 'ai-cs-strip').map((s) => s.children[s.children.length - 1]!.children[0] as unknown as { tag: string; alt: string; src: string });
      for (const im of imgs) { expect(im.tag).toBe('img'); expect(im.src).toMatch(/^data:image\/svg\+xml/); expect(im.alt).toBeTruthy(); }
      expect(new Set(imgs.map((im) => im.alt)).size === 1).toBe(won);
    }
  });
  it('fishing: a tap before the bite is ignored; it pulls by itself 4 s after the bite', () => {
    const { showGame, cards } = load();
    const done = vi.fn();
    showGame({ kind: 'spin', style: 'fishing', title: 'T', segments: segs, win: 2, won: true }, done);
    const btn = find(cards[0]!, 'ai-cs-game-btn')[0]!;
    btn.click(); vi.advanceTimersByTime(1000); btn.click(); // cast, then an early "pull": ignored
    vi.advanceTimersByTime(2400); expect(btn.textContent).toBe('TARIK!');
    vi.advanceTimersByTime(3900); expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3000); expect(done).toHaveBeenCalledTimes(1);
    expect(text(cards[0]!)).toContain(segs[2]!);
  });
  it('fishing: nobody taps at all — casts after 30 s and still finishes', () => {
    const { showGame } = load();
    const done = vi.fn();
    showGame({ kind: 'spin', style: 'fishing', title: 'T', segments: segs, win: 3, won: false }, done);
    vi.advanceTimersByTime(29_000); expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(12_000); expect(done).toHaveBeenCalledTimes(1);
  });
  it('box / angpao open by themselves when nobody taps', () => {
    for (const style of ['box', 'angpao']) {
      const { showGame } = load();
      const done = vi.fn();
      showGame({ kind: 'spin', style, title: 'T', segments: segs, win: 1, won: true }, done);
      vi.advanceTimersByTime(29_000); expect(done).not.toHaveBeenCalled();
      vi.advanceTimersByTime(5_000); expect(done).toHaveBeenCalledTimes(1);
    }
  });
  it('checkin and quiz cards show after the text (done first)', () => {
    const { showGame, cards } = load();
    const done = vi.fn();
    showGame({ kind: 'quiz', title: 'Q', question: '2+2?', options: ['3', '4'], idx: 0, total: 1 }, done);
    expect(done).toHaveBeenCalled();
    expect(text(cards[0]!)).toContain('2+2?');
  });
});

describe('Puzzle Sirkuit renderer', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const solveCard = async (card: El, levelIdx: number) => {
    const { CIRCUIT_LEVELS, referenceRotations } = await import('../../src/campaigns/circuit-levels.js');
    const lv = CIRCUIT_LEVELS[levelIdx]!;
    const want = referenceRotations(lv);
    const cells = find(card, 'ai-cs-circ')[0]!.children;
    lv.tiles.forEach((t, i) => { for (let k = 0; k < (want[i]! - t.initial + 4) % 4; k++) cells[i]!.click(); });
  };
  for (const [idx, won] of [[0, true], [15, false], [27, true]] as const) {
    it(`level ${idx + 1}: solving lights every bulb and reveals the drawn prize (${won ? 'win' : 'lose'})`, async () => {
      const { circuitPayload, CIRCUIT_LEVELS } = await import('../../src/campaigns/circuit-levels.js');
      const { showGame, cards } = load();
      const done = vi.fn();
      const win = won ? 0 : 3;
      showGame({ kind: 'spin', style: 'circuit', title: 'T', segments: segs, win, won, level: circuitPayload(CIRCUIT_LEVELS[idx]!) }, done);
      const card = cards[0]!;
      expect(text(card)).toMatch(/0\/\d+ lampu|\d+\/\d+ lampu/);
      expect(done).not.toHaveBeenCalled();
      await solveCard(card, idx);
      expect(text(card)).toContain('Semua lampu menyala!');
      vi.advanceTimersByTime(3000);
      expect(done).toHaveBeenCalledTimes(1);
      expect(text(card)).toContain(segs[win]!);
      expect(find(card, 'ai-cs-confetti').length > 0).toBe(won);
    });
  }
  it('a stuck customer gets "Lewati, lihat hasil" after 60 s (widget: prize already recorded)', async () => {
    const { circuitPayload, CIRCUIT_LEVELS } = await import('../../src/campaigns/circuit-levels.js');
    const { showGame, cards } = load();
    const done = vi.fn();
    showGame({ kind: 'spin', style: 'circuit', title: 'T', segments: segs, win: 1, won: true, level: circuitPayload(CIRCUIT_LEVELS[5]!) }, done);
    vi.advanceTimersByTime(59_000);
    expect(find(cards[0]!, 'ai-cs-game-btn')).toHaveLength(0);
    vi.advanceTimersByTime(2_000);
    const skip = find(cards[0]!, 'ai-cs-game-btn');
    expect(skip).toHaveLength(1);
    skip[0]!.click();
    vi.advanceTimersByTime(2000);
    expect(done).toHaveBeenCalledTimes(1);
    expect(text(cards[0]!)).toContain(segs[1]!);
  });
  it('play page gate: nothing is revealed until onSolve hands back the server result', async () => {
    const { circuitPayload, CIRCUIT_LEVELS } = await import('../../src/campaigns/circuit-levels.js');
    const { showGame, cards } = load();
    let finish: ((r: unknown) => void) | null = null;
    showGame({ kind: 'spin', style: 'circuit', title: 'T', level: circuitPayload(CIRCUIT_LEVELS[2]!), gate: true, onSolve: (f: (r: unknown) => void) => { finish = f; } }, () => {});
    vi.advanceTimersByTime(120_000);
    expect(find(cards[0]!, 'ai-cs-game-btn')).toHaveLength(0); // no skip in gate mode
    await solveCard(cards[0]!, 2);
    expect(finish).not.toBeNull();
    finish!({ segments: segs, win: 2, won: true });
    vi.advanceTimersByTime(1000);
    expect(text(cards[0]!)).toContain(segs[2]!);
  });
});

// Regression 2026-12-06: the mystery box used class `ai-cs-box`, which is the
// chat PANEL's class in src/server.ts (position:fixed; display:none) — the
// boxes were invisible inside the chat while the standalone play page worked.
// Every game class must stay disjoint from the widget's own classes.
describe('widget game CSS namespace', () => {
  it('no game class collides with a chat-widget class', () => {
    const games = readFileSync(new URL('../../src/campaigns/widget-games.client.js', import.meta.url), 'utf8');
    const widget = readFileSync(new URL('../../src/server.ts', import.meta.url), 'utf8');
    const cls = (t: string) => new Set([...t.matchAll(/\.(ai-cs-[\w-]+)/g)].map((m) => m[1]!));
    const g = cls(games), w = cls(widget);
    expect([...g].filter((c) => w.has(c))).toEqual([]);
  });
});
