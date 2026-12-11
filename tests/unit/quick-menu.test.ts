// Suggested Services per market / brand (owner 2026-11-16).
import { describe, it, expect } from 'vitest';
import { QUICK_MENU, validateMenu, type MenuNode } from '../../src/lib/quick-menu.js';
import { menuKeyboard, menuLeafText, menuPathValid, rootMenuKeyboard } from '../../src/connectors/telegram/menu.js';
import { chatbotPluginJs } from '../../src/server.js';

const BDT: MenuNode[] = [
  { label: 'Deposit', icon: '⬇️', subs: [{ label: 'How to Deposit-bKash', text: 'How can I deposit using bKash?' }, { label: 'Min Deposit', text: 'What is the minimum deposit amount?' }] },
  { label: 'Withdrawal', subs: [{ label: 'How to Withdraw?', text: 'How can I withdraw?' }] },
  { label: 'Promotions', subs: [{ label: 'Lucky Dice', text: 'What is the Lucky Dice promotion?' }] },
];

describe('validateMenu', () => {
  it('accepts the built-in tree and a market tree (trimmed)', () => {
    expect(validateMenu(QUICK_MENU).ok).toBe(true);
    const r = validateMenu([{ label: '  Deposit ', icon: ' ⬇️ ', subs: [{ label: 'Min', text: ' What is the minimum deposit? ' }] }]);
    expect(r).toEqual({ ok: true, tree: [{ label: 'Deposit', icon: '⬇️', subs: [{ label: 'Min', text: 'What is the minimum deposit?' }] }] });
  });
  it('rejects menus a channel cannot show, naming the button', () => {
    expect(validateMenu([])).toMatchObject({ ok: false });
    expect(validateMenu([{ label: '', text: 'x' }])).toMatchObject({ ok: false, reason: expect.stringContaining('label is empty') });
    expect(validateMenu([{ label: 'Deposit' }])).toMatchObject({ ok: false, reason: expect.stringContaining('Deposit') });
    expect(validateMenu([{ label: 'A', text: 'q', subs: [{ label: 'B', text: 'q' }] }])).toMatchObject({ ok: false, reason: expect.stringContaining('not both') });
    expect(validateMenu([{ label: 'A', subs: [] }])).toMatchObject({ ok: false });
    const deep = [{ label: 'A', subs: [{ label: 'B', subs: [{ label: 'C', subs: [{ label: 'D', text: 'q' }] }] }] }];
    expect(validateMenu(deep)).toMatchObject({ ok: false, reason: expect.stringContaining('levels deep') });
    expect(validateMenu(Array.from({ length: 14 }, (_, i) => ({ label: `B${i}`, text: 'q' })))).toMatchObject({ ok: false, reason: expect.stringContaining('max 13') });
    expect(validateMenu([{ label: 'x'.repeat(41), text: 'q' }])).toMatchObject({ ok: false });
  });
});

describe('Telegram uses the chat\'s own menu', () => {
  it('builds the keyboard and leaf questions from a market tree, not the PH one', () => {
    const kb = rootMenuKeyboard(BDT)!;
    expect(kb.inline_keyboard.map((r) => r.map((b) => b.text))).toEqual([['Deposit', 'Withdrawal'], ['Other Concern']]);
    expect(menuKeyboard([0], BDT).inline_keyboard.map((r) => r[0]!.text)).toEqual(['How to Deposit-bKash', 'Min Deposit', '◀ Back']);
    expect(menuLeafText([0, 0], BDT)).toBe('How can I deposit using bKash?');
    expect(JSON.stringify(rootMenuKeyboard(BDT))).not.toContain('Gcash');
  });
  it('an empty menu sends no keyboard; a menu without Deposit/Withdrawal lists every topic', () => {
    expect(rootMenuKeyboard([])).toBeNull();
    const t: MenuNode[] = [{ label: 'Help', text: 'I need help' }, { label: 'Promos', subs: [{ label: 'X', text: 'x?' }] }];
    expect(rootMenuKeyboard(t)!.inline_keyboard.map((r) => r.map((b) => b.callback_data))).toEqual([['s:0'], ['m:1']]);
    expect(menuKeyboard([1], t).inline_keyboard.at(-1)).toEqual([{ text: '◀ Back', callback_data: 'm:' }]);
  });
  it('a button from an older menu is stale (→ top menu), never another question', () => {
    expect(menuPathValid([0, 3], 'select', QUICK_MENU)).toBe(true);
    expect(menuPathValid([0, 3], 'select', BDT)).toBe(false); // BDT Deposit has 2 buttons
    expect(menuPathValid([0], 'select', BDT)).toBe(false);    // a category, not a question
    expect(menuPathValid([0], 'menu', BDT)).toBe(true);
    expect(menuPathValid([], 'menu', [])).toBe(false);
  });
});

describe('the web widget loads its brand\'s menu', () => {
  it('fetches /chatbot/menu and uses the node icon', () => {
    const js = chatbotPluginJs();
    expect(js).toContain("fetch(origin + '/chatbot/menu?market='");
    expect(js).toContain('(item.icon || TOPIC_ICONS[item.label])');
    expect(js).not.toContain('How can I deposit using GCash?');
  });
});
