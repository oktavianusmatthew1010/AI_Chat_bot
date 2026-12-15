import { describe, it, expect } from 'vitest';
import {
  commandOf, keywordCandidate, asksPromoGeneral, validKeyword, customerKeyOf, channelOf, levelOf, localDate, periodStart, nextStreak, cycleDay,
  checkinReward, drawPrize, parseQuizAnswer, quizPassed, validateConfig, inSendWindow, broadcastGapMs, type SpinPrize,
  STYLE_OF_COMMAND, STYLE_TRIGGER, styleOf, GAME_STYLES,
} from '../../src/campaigns/rules.js';
import { parseVoucherCodes } from '../../src/campaigns/store.js';
import { T, triggerOf } from '../../src/campaigns/texts.js';

describe('campaign commands', () => {
  it('only a whole message is a command', () => {
    expect(commandOf('SPIN')).toBe('spin');
    expect(commandOf(' spin! ')).toBe('spin');
    expect(commandOf('Check-in')).toBe('checkin');
    expect(commandOf('poin saya 🙏')).toBe('points');
    expect(commandOf('kuis')).toBe('quiz');
    expect(commandOf('STOP')).toBe('stop');
    expect(commandOf('saya mau stop main')).toBeNull();
    expect(commandOf('spin saya hilang')).toBeNull();
    expect(commandOf('')).toBeNull();
  });
  it('general promo asks', () => {
    for (const t of ['ada promo?', 'ada promo apa?', 'promo apa aja', 'info promo dong', 'ada event?', 'voucher', 'promo hari ini', 'any promos?']) expect(asksPromoGeneral(t), t).toBe(true);
    for (const t of ['promo saya tidak masuk', 'cara klaim promo welcome', 'ada promo buat deposit 50rb tapi gagal kenapa ya']) expect(asksPromoGeneral(t), t).toBe(false);
  });
  it('keyword candidates', () => {
    expect(keywordCandidate('hoki12')).toBe('HOKI12');
    expect(keywordCandidate('Klaim HOKI12')).toBe('HOKI12');
    expect(keywordCandidate('mau tanya deposit dong')).toBeNull();
    expect(validKeyword('HOKI12')).toBe(true);
    expect(validKeyword('SPIN')).toBe(false);
    expect(validKeyword('A B')).toBe(false);
  });
});

describe('customer keys', () => {
  it('one WhatsApp person across numbers', () => {
    expect(customerKeyOf('wa:29:19:n3:62812@c.us')).toBe('wa:62812@c.us');
    expect(customerKeyOf('wa:29:19:62812@c.us')).toBe('wa:62812@c.us');
    expect(customerKeyOf('telegram:12:34')).toBe('telegram:12:34');
    expect(channelOf('wa:29:19:n3:62812@c.us')).toBe('whatsapp');
    expect(channelOf('__sandbox__:abc')).toBe('widget');
  });
});

describe('levels', () => {
  it('thresholds', () => {
    expect(levelOf(0).name).toBe('Bronze');
    expect(levelOf(99).next).toEqual({ name: 'Silver', need: 1 });
    expect(levelOf(300).name).toBe('Gold');
    expect(levelOf(5000)).toEqual({ name: 'Platinum', next: null });
  });
});

describe('dates & streaks', () => {
  it('local date respects the timezone', () => {
    const at = new Date('2026-12-02T18:30:00Z'); // 01:30 next day in Jakarta
    expect(localDate(at, 'Asia/Jakarta')).toBe('2026-12-03');
    expect(localDate(at, 'UTC')).toBe('2026-12-02');
  });
  it('period start', () => {
    expect(periodStart('once', '2026-12-03')).toBeNull();
    expect(periodStart('day', '2026-12-03')).toBe('2026-12-03');
    expect(periodStart('week', '2026-12-03')).toBe('2026-11-30'); // Monday
    expect(periodStart('week', '2026-11-30')).toBe('2026-11-30');
    expect(periodStart('week', '2026-12-06')).toBe('2026-11-30'); // Sunday
  });
  it('streak math', () => {
    expect(nextStreak({ streak: 0, lastDate: null }, '2026-12-03')).toEqual({ kind: 'reset', streak: 1 });
    expect(nextStreak({ streak: 4, lastDate: '2026-12-02' }, '2026-12-03')).toEqual({ kind: 'next', streak: 5 });
    expect(nextStreak({ streak: 4, lastDate: '2026-12-03' }, '2026-12-03')).toEqual({ kind: 'same', streak: 4 });
    expect(nextStreak({ streak: 4, lastDate: '2026-11-30' }, '2026-12-03')).toEqual({ kind: 'reset', streak: 1 });
    expect(nextStreak({ streak: 9, lastDate: '2026-12-31' }, '2027-01-01').kind).toBe('next');
    expect(cycleDay(7, 7)).toBe(7);
    expect(cycleDay(8, 7)).toBe(1);
    expect(checkinReward({ days: [{ day: 7, label: 'Bonus', points: 50, reward: 'manual' }] }, 7, 5).label).toBe('Bonus');
    expect(checkinReward({ days: [] }, 2, 5)).toEqual({ day: 2, label: '', points: 5, reward: 'none' });
  });
});

describe('spin draw', () => {
  const prizes: SpinPrize[] = [
    { key: 'a', label: 'A', weight: 1, stock: 1, points: 0, reward: 'voucher' },
    { key: 'b', label: 'B', weight: 3, stock: null, points: 5, reward: 'none' },
    { key: 'z', label: 'Zero', weight: 0, stock: null, points: 0, reward: 'none' },
  ];
  it('respects weights', () => {
    expect(drawPrize(prizes, {}, () => 0)!.key).toBe('a');
    expect(drawPrize(prizes, {}, () => 1)!.key).toBe('b');
    expect(drawPrize(prizes, {}, () => 3)!.key).toBe('b');
  });
  it('never draws an out-of-stock or zero-weight prize', () => {
    for (let r = 0; r < 3; r++) expect(drawPrize(prizes, { a: 1 }, () => r)!.key).toBe('b');
    expect(drawPrize([prizes[0]!], { a: 1 }, () => 0)).toBeNull();
    expect(drawPrize([prizes[2]!], {}, () => 0)).toBeNull();
  });
  it('distribution roughly follows weights', () => {
    const p: SpinPrize[] = [{ key: 'x', label: 'x', weight: 1, stock: null, points: 0, reward: 'none' }, { key: 'y', label: 'y', weight: 9, stock: null, points: 0, reward: 'none' }];
    let x = 0;
    for (let i = 0; i < 10_000; i++) if (drawPrize(p, {}, (n) => Math.floor(Math.random() * n))!.key === 'x') x++;
    expect(x).toBeGreaterThan(700);
    expect(x).toBeLessThan(1300);
  });
});

describe('quiz', () => {
  const opts = ['Jakarta', 'Bandung', 'Surabaya'];
  it('parses numbered / lettered / text answers', () => {
    expect(parseQuizAnswer('2', opts)).toBe(1);
    expect(parseQuizAnswer(' 3. ', opts)).toBe(2);
    expect(parseQuizAnswer('b', opts)).toBe(1);
    expect(parseQuizAnswer('jakarta', opts)).toBe(0);
    expect(parseQuizAnswer('4', opts)).toBeNull();
    expect(parseQuizAnswer('cara deposit', opts)).toBeNull();
  });
  it('pass score', () => {
    expect(quizPassed(2, 3, 2)).toBe(true);
    expect(quizPassed(1, 3, 2)).toBe(false);
    expect(quizPassed(3, 3, undefined)).toBe(true);
    expect(quizPassed(2, 3, 99)).toBe(false);
  });
});

describe('config validation', () => {
  it('spin needs two prizes and a positive weight', () => {
    expect(validateConfig('spin', { prizes: [{ label: 'A', weight: 1 }] }).ok).toBe(false);
    expect(validateConfig('spin', { prizes: [{ label: 'A', weight: 0 }, { label: 'B', weight: 0 }] }).ok).toBe(false);
    const ok = validateConfig('spin', { prizes: [{ label: 'A', weight: 1, stock: '' }, { label: 'Coba lagi', weight: 5 }] });
    expect(ok.ok && ok.config.prizes!.map((p) => p.key)).toEqual(['p1', 'p2']);
    expect(ok.ok && ok.config.prizes![0]!.stock).toBeNull();
  });
  it('quiz answers must be options', () => {
    expect(validateConfig('quiz', { questions: [{ q: 'x?', options: ['a', 'b'], answer: 2 }] }).ok).toBe(false);
    const r = validateConfig('quiz', { questions: [{ q: 'x?', options: ['a', 'b'], answer: 1 }], passScore: 5 });
    expect(r.ok && r.config.passScore).toBe(1);
  });
  it('checkin days clamp to the streak length', () => {
    const r = validateConfig('checkin', { streakDays: 7, days: [{ day: 7, label: 'Big', points: 50, reward: 'voucher' }, { day: 9, label: 'x' }] });
    expect(r.ok && r.config.days!.length).toBe(1);
  });
});

describe('broadcast guard helpers', () => {
  it('send window 08–21 local', () => {
    expect(inSendWindow(new Date('2026-12-03T01:00:00Z'), 'Asia/Jakarta')).toBe(true);  // 08:00 WIB
    expect(inSendWindow(new Date('2026-12-03T00:59:00Z'), 'Asia/Jakarta')).toBe(false); // 07:59
    expect(inSendWindow(new Date('2026-12-03T14:00:00Z'), 'Asia/Jakarta')).toBe(false); // 21:00
  });
  it('gap 8–20 s', () => {
    expect(broadcastGapMs(() => 0)).toBe(8000);
    expect(broadcastGapMs((n) => n - 1)).toBe(20000);
  });
});

describe('vouchers & texts', () => {
  it('parses pasted codes', () => {
    expect(parseVoucherCodes('code\nABC123\nDEF456, GHI789\n\nABC123\nx')).toEqual(['ABC123', 'DEF456', 'GHI789']);
  });
  it('triggers and reward lines', () => {
    expect(triggerOf({ type: 'spin', keyword: null })).toBe('SPIN');
    expect(triggerOf({ type: 'claim', keyword: 'HOKI12' })).toBe('HOKI12');
    const c = { name: 'Welcome', type: 'claim', keyword: 'HOKI12', description: '', terms: '', rewardLabel: 'Diskon 10%', limitPeriod: 'once', endsAt: null };
    expect(T.claimed.id(c, { status: 'issued', code: 'ABC123', points: 10, totalPoints: 10 })).toContain('**ABC123**');
    expect(T.claimed.id(c, { status: 'pending', code: null, points: 0, totalPoints: 0 })).toContain('menunggu verifikasi');
  });
});

describe('animated game cards & mini-game page', () => {
  it('the widget inlines the game cards and still parses', async () => {
    const { chatbotPluginJs } = await import('../../src/server.js');
    const js = chatbotPluginJs();
    expect(js).toContain('function showGame(g, done)');
    expect(js).toContain("r.game.kind === 'spin' || r.game.kind === 'scratch'");
    expect(() => new Function(js)).not.toThrow();
  }, 30_000); // cold import of server.ts takes >5 s on this box
  it('the play page script parses and never uses innerHTML', async () => {
    const { playPageHtml } = await import('../../src/campaigns/play-page.js');
    const html = playPageHtml();
    const js = html.split('<script>')[1]!.split('</script>')[0]!;
    expect(() => new Function(js)).not.toThrow();
    expect(js).not.toMatch(/\.innerHTML\s*=/);
    expect(js).toContain("'/spin', { method: 'POST' }");
  });
  it('spin-link text carries the link', () => {
    expect(T.spinLink.id('Daily Spin', 'https://x/play/abc')).toContain('https://x/play/abc');
    expect(T.spinLink.en('Daily Spin', 'https://x/play/abc')).toContain('https://x/play/abc');
  });
});

describe('mini game styles', () => {
  it('commands map to styles; bare SLOT is never a command (iGaming)', () => {
    expect(STYLE_OF_COMMAND[commandOf('jackpot')!]).toBe('slot');
    expect(STYLE_OF_COMMAND[commandOf('Kotak misteri')!]).toBe('box');
    expect(STYLE_OF_COMMAND[commandOf('gosok!')!]).toBe('scratch');
    expect(STYLE_OF_COMMAND[commandOf('ANGPAO')!]).toBe('angpao');
    expect(STYLE_OF_COMMAND[commandOf('spin')!]).toBe('wheel');
    expect(commandOf('slot')).toBeNull();
    expect(commandOf('slot saya error')).toBeNull();
    expect(validKeyword('JACKPOT')).toBe(false);
    for (const st of GAME_STYLES) expect(STYLE_OF_COMMAND[commandOf(STYLE_TRIGGER[st])!]).toBe(st);
  });
  it('MANCING maps to the fishing style; bare FISHING / TEMBAK IKAN do not (casino fish games)', () => {
    expect(STYLE_OF_COMMAND[commandOf('mancing')!]).toBe('fishing');
    expect(STYLE_OF_COMMAND[commandOf('Lempar kail!')!]).toBe('fishing');
    expect(STYLE_TRIGGER.fishing).toBe('MANCING');
    expect(commandOf('fishing')).toBeNull();
    expect(commandOf('tembak ikan')).toBeNull();
    const r = validateConfig('spin', { game: 'fishing', prizes: [{ label: 'A', weight: 1 }, { label: 'B', weight: 1 }] });
    expect(r.ok && r.config.game).toBe('fishing');
  });
  it('style is validated and defaults to the wheel', () => {
    const prizes = [{ label: 'A', weight: 1 }, { label: 'B', weight: 1 }];
    const a = validateConfig('spin', { game: 'slot', prizes });
    expect(a.ok && a.config.game).toBe('slot');
    const b = validateConfig('spin', { game: 'roulette', prizes });
    expect(b.ok && b.config.game).toBe('wheel');
    expect(styleOf({ type: 'spin', config: {} })).toBe('wheel');
    expect(styleOf({ type: 'spin', config: { game: 'angpao' } })).toBe('angpao');
    expect(styleOf({ type: 'quiz', config: { game: 'slot' } })).toBe('wheel');
  });
  it('trigger and result text follow the style', () => {
    expect(triggerOf({ type: 'spin', keyword: null, config: { game: 'box' } })).toBe('KOTAK');
    expect(triggerOf({ type: 'spin', keyword: 'HOKI', config: { game: 'box' } })).toBe('HOKI');
    const c = { name: 'Angpao Hoki', type: 'spin', keyword: null, description: '', terms: '', rewardLabel: '', limitPeriod: 'day', endsAt: null, config: { game: 'angpao' as const } };
    const p = { key: 'p1', label: 'Bonus 88rb', weight: 1, stock: null, points: 0, reward: 'manual' as const };
    expect(T.spinResult.id(c, p, { status: 'pending', code: null, points: 0, totalPoints: 0 })).toContain('🧧 Angpao dibuka');
    expect(T.spinLink.id('Angpao Hoki', 'https://x/play/a', 'angpao')).toContain('🧧');
  });
  it('the widget renderer knows every style', async () => {
    const { readFileSync } = await import('node:fs');
    const js = readFileSync(new URL('../../src/campaigns/widget-games.client.js', import.meta.url), 'utf8');
    for (const f of ['slotCard', 'boxCard', 'angpaoCard', 'scratchCard', 'spinWheelCard', 'fishingCard']) expect(js).toContain(`function ${f}(`);
    for (const st of ['slot', 'box', 'angpao', 'scratch']) expect(js).toContain(`st === '${st}'`);
  });
});

describe('mini-game page: back to WhatsApp', () => {
  it('play page shows a back-to-chat button after the result', async () => {
    const { playPageHtml } = await import('../../src/campaigns/play-page.js');
    const h = playPageHtml();
    expect(h).toContain('Kembali ke WhatsApp');
    expect(h).toMatch(/info\.back/);
    expect(h).toContain('Tutup halaman ini untuk kembali ke chat.');
  });
  it('backUrl is null for non-WhatsApp chats (no DB hit)', async () => {
    const { backUrl } = await import('../../src/campaigns/play.js');
    expect(await backUrl('telegram:123')).toBeNull();
    expect(await backUrl('line:29:abc')).toBeNull();
  });
});

describe('campaign customer list', () => {
  it('contactOf shows a readable contact per channel', async () => {
    const { contactOf } = await import('../../src/campaigns/store.js');
    expect(contactOf('wa:6281234567890@c.us')).toBe('+6281234567890');
    expect(contactOf('wa:12345@lid')).toBe('12345'); // short ids are not phone numbers
    expect(contactOf('telegram:777')).toBe('777');
    expect(contactOf('__sandbox__:abc')).toBe('widget abc');
  });
  it('customersCsv escapes and joins lists', async () => {
    const { customersCsv } = await import('../../src/campaigns/store.js');
    const csv = customersCsv([{ customerKey: 'wa:62811', contact: '+62811', channels: ['whatsapp'], displayName: 'Budi, S', username: null, campaigns: ['A', 'B'],
      plays: 3, wins: 1, pending: 1, lost: 1, prizes: ['Voucher 50rb'], points: 20, level: 'Bronze', optOut: false, firstAt: 'x', lastAt: 'y', conversationId: null, links: [] }]);
    const [head, row] = csv.split('\n');
    expect(head).toMatch(/^contact,name,username,channels,campaigns,plays,wins/);
    expect(row).toBe('+62811,"Budi, S",,whatsapp,A | B,3,1,1,1,Voucher 50rb,20,Bronze,no,x,y');
  });
});

describe('telegram broadcast', () => {
  it('blocked / deleted chats are recognised (skipped, not failures)', async () => {
    const { isTelegramUnreachable } = await import('../../src/campaigns/broadcast.js');
    expect(isTelegramUnreachable('Telegram sendMessage failed: Forbidden: bot was blocked by the user')).toBe(true);
    expect(isTelegramUnreachable('Telegram sendMessage failed: Bad Request: chat not found')).toBe(true);
    expect(isTelegramUnreachable('Telegram sendMessage failed after 3 attempts: fetch failed')).toBe(false);
  });
  it('telegram gap is 1–3 s, whatsapp stays 8–20 s', async () => {
    const { tgBroadcastGapMs, broadcastGapMs } = await import('../../src/campaigns/rules.js');
    expect(tgBroadcastGapMs(() => 0)).toBe(1000);
    expect(tgBroadcastGapMs((n) => n - 1)).toBe(3000);
    expect(broadcastGapMs(() => 0)).toBe(8000);
  });
});

describe('Puzzle Sirkuit (circuit) game', () => {
  it('all 30 ported levels: reference solves, the start does not, sizes 4/5/6', async () => {
    const { CIRCUIT_LEVELS, evaluate, referenceRotations } = await import('../../src/campaigns/circuit-levels.js');
    expect(CIRCUIT_LEVELS).toHaveLength(30);
    for (const lv of CIRCUIT_LEVELS) {
      expect(evaluate(lv, referenceRotations(lv)).solved).toBe(true);
      expect(evaluate(lv, lv.tiles.map((t) => t.initial)).solved).toBe(false);
      expect([4, 5, 6]).toContain(lv.size);
    }
  });
  it('difficulty picks from its own range and never sends the solution', async () => {
    const { pickCircuitLevel } = await import('../../src/campaigns/circuit-levels.js');
    expect(pickCircuitLevel('mudah', () => 0).size).toBe(4);
    expect(pickCircuitLevel('sedang', (n) => n - 1).size).toBe(5);
    expect(pickCircuitLevel('sulit', () => 3).size).toBe(6);
    const p = pickCircuitLevel(undefined, () => 0);
    expect(p.size).toBe(4);
    expect(JSON.stringify(p)).not.toMatch(/solution|reference/);
  });
  it('PUZZLE command maps to the circuit style; config keeps difficulty', async () => {
    const { commandOf, STYLE_OF_COMMAND, STYLE_TRIGGER, validateConfig } = await import('../../src/campaigns/rules.js');
    expect(STYLE_OF_COMMAND[commandOf('puzzle')!]).toBe('circuit');
    expect(STYLE_OF_COMMAND[commandOf('Nyalakan lampu')!]).toBe('circuit');
    expect(STYLE_TRIGGER.circuit).toBe('PUZZLE');
    const prizes = [{ key: 'a', label: 'A', weight: 1 }, { key: 'b', label: 'B', weight: 1 }];
    const r = validateConfig('spin', { game: 'circuit', difficulty: 'sulit', prizes });
    expect(r.ok && r.config.difficulty).toBe('sulit');
    const bad = validateConfig('spin', { game: 'circuit', difficulty: 'impossible', prizes });
    expect(bad.ok && bad.config.difficulty).toBe('mudah');
    const wheel = validateConfig('spin', { game: 'wheel', difficulty: 'sulit', prizes });
    expect(wheel.ok && 'difficulty' in wheel.config).toBe(false);
  });
  it('tile assets: allow-list only', async () => {
    const { circuitAsset } = await import('../../src/campaigns/assets.js');
    expect(circuitAsset('tile-elbow.webp')!.subarray(8, 12).toString()).toBe('WEBP');
    expect(circuitAsset('../../../.env')).toBeNull();
    expect(circuitAsset('tile-elbow.png')).toBeNull();
    expect(circuitAsset('logo.webp')).toBeNull();
  });
});

describe('auto voucher codes', () => {
  it('format PREFIX-XXXXXX from unambiguous characters', async () => {
    const { generateCode, CODE_ALPHABET, cleanPrefix } = await import('../../src/campaigns/vouchers.js');
    for (let i = 0; i < 200; i++) expect(generateCode('JKP')).toMatch(/^JKP-[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{6}$/);
    expect(CODE_ALPHABET).not.toMatch(/[01OIL]/);
    expect(generateCode('VC', () => 0)).toBe('VC-AAAAAA');
    expect(cleanPrefix('jkp 2026!')).toBe('JKP202');
    expect(cleanPrefix('', 'Jackpot Harian')).toBe('JACK');
    expect(cleanPrefix(null, '')).toBe('VC');
  });
});

describe('saving & exchanging points: commands', () => {
  it('parseSave: SIMPAN POIN / SIMPAN POIN <username> / SIMPAN <code>; bare SIMPAN is not a command', async () => {
    const { parseSave, normalizeCommand } = await import('../../src/campaigns/rules.js');
    const p = (t: string) => parseSave(normalizeCommand(t));
    expect(p('simpan poin')).toEqual({ kind: 'start' });
    expect(p('Save points!')).toEqual({ kind: 'start' });
    expect(p('SIMPAN POIN Budi88')).toEqual({ kind: 'username', username: 'budi88' });
    expect(p('SIMPAN K7P2QX')).toEqual({ kind: 'code', code: 'K7P2QX' });
    expect(p('simpan')).toBeNull();
    expect(p('simpan barang')).toBeNull(); // 6 letters, no digit → not a code
    expect(p('simpan foto saya')).toBeNull();
    expect(p('SIMPAN 0O1IL2')).toBeNull(); // ambiguous characters never appear in codes
  });
  it('parseRedeem: TUKAR POIN / TUKAR 2 / REDEEM', async () => {
    const { parseRedeem } = await import('../../src/campaigns/redeem.js');
    const { normalizeCommand } = await import('../../src/campaigns/rules.js');
    const p = (t: string) => parseRedeem(normalizeCommand(t));
    expect(p('tukar poin')).toEqual({ n: null });
    expect(p('TUKAR')).toEqual({ n: null });
    expect(p('tukar 2')).toEqual({ n: 2 });
    expect(p('redeem points 3')).toEqual({ n: 3 });
    expect(p('tukar uang')).toBeNull();
    expect(p('redeem HOKI12')).toBeNull(); // still a keyword claim
  });
  it('agent merge target: phone / username / raw key', async () => {
    const { keyFromInput } = await import('../../src/campaigns/store.js');
    expect(keyFromInput('+62 812-3456-7890')).toBe('wa:6281234567890@c.us');
    expect(keyFromInput('username Budi88')).toBe('member:budi88');
    expect(keyFromInput('telegram:5:777')).toBe('telegram:5:777');
    expect(keyFromInput('hello')).toBeNull();
  });
  it('contactOf shows member accounts', async () => {
    const { contactOf } = await import('../../src/campaigns/store.js');
    expect(contactOf('member:budi88')).toBe('username budi88');
  });
});
