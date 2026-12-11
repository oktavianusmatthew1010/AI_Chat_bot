import { expect, test } from 'vitest';
import { QUICK_MENU } from '../../src/lib/quick-menu.js';
import { menuKeyboard, menuLeafText, menuNodeLabel, parseMenuCallback, rootMenuKeyboard } from '../../src/connectors/telegram/menu.js';

test('rootMenuKeyboard (owner 2026-10-20): "Deposit | Withdrawal" on one row, "Other Concern" under it; Other Concern lists the rest + Back', () => {
  const kb = rootMenuKeyboard()!;
  expect(kb.inline_keyboard.map((r) => r.map((b) => b.text))).toEqual([['Deposit', 'Withdrawal'], ['Other Concern']]);
  expect(kb.inline_keyboard.map((r) => r.map((b) => b.callback_data))).toEqual([['m:0', 'm:1'], ['m:o']]);
  const other = parseMenuCallback('m:o')!;
  expect(other.action).toBe('menu');
  expect(menuNodeLabel(other.path)).toBe('Other Concern');
  const okb = menuKeyboard(other.path);
  const rest = QUICK_MENU.slice(2);
  expect(okb.inline_keyboard.map((r) => r[0]!.text)).toEqual([...rest.map((n) => n.label), '◀ Back']);
  okb.inline_keyboard.slice(0, -1).forEach((row, j) => {
    const node = QUICK_MENU[j + 2]!;
    expect(row[0]!.callback_data).toBe(`${node.subs?.length ? 'm' : 's'}:${j + 2}`);
  });
  expect(okb.inline_keyboard.at(-1)![0]!.callback_data).toBe('m:');
});

test('drilling into a category (Promotions, index 4) returns its subs plus a Back button to Other Concern', () => {
  const promotionsIdx = QUICK_MENU.findIndex((n) => n.label === 'Promotions');
  const kb = menuKeyboard([promotionsIdx]);
  const subs = QUICK_MENU[promotionsIdx]!.subs!;
  expect(kb.inline_keyboard.length).toBe(subs.length + 1); // + Back row
  const back = kb.inline_keyboard[kb.inline_keyboard.length - 1]![0]!;
  expect(back.text).toBe('◀ Back');
  expect(back.callback_data).toBe('m:o'); // back to "Other Concern" (Promotions lives there)
});

test('three-level drill-down: Promotions -> Referral Bonus -> its leaf subs, Back returns to Promotions path', () => {
  const promotionsIdx = QUICK_MENU.findIndex((n) => n.label === 'Promotions');
  const referralIdx = QUICK_MENU[promotionsIdx]!.subs!.findIndex((n) => n.label === 'Referral Bonus');
  const path = [promotionsIdx, referralIdx];
  const kb = menuKeyboard(path);
  const leafSubs = QUICK_MENU[promotionsIdx]!.subs![referralIdx]!.subs!;
  expect(kb.inline_keyboard.length).toBe(leafSubs.length + 1);
  kb.inline_keyboard.slice(0, -1).forEach((row, i) => {
    expect(row[0]!.callback_data).toBe(`s:${promotionsIdx}.${referralIdx}.${i}`); // every 3rd-level node is a leaf
  });
  const back = kb.inline_keyboard[kb.inline_keyboard.length - 1]![0]!;
  expect(back.callback_data).toBe(`m:${promotionsIdx}`);
});

test('parseMenuCallback round-trips select/menu callback_data, rejects garbage', () => {
  expect(parseMenuCallback('s:4.3.0')).toEqual({ action: 'select', path: [4, 3, 0] });
  expect(parseMenuCallback('m:4')).toEqual({ action: 'menu', path: [4] });
  expect(parseMenuCallback('m:')).toEqual({ action: 'menu', path: [] });
  expect(parseMenuCallback('bogus')).toBeNull();
  expect(parseMenuCallback('x:4')).toBeNull();
});

test('menuLeafText resolves a leaf\'s underlying question; menuNodeLabel resolves a branch\'s label', () => {
  const depositIdx = QUICK_MENU.findIndex((n) => n.label === 'Deposit');
  const minDepositIdx = QUICK_MENU[depositIdx]!.subs!.findIndex((n) => n.label === 'Min Deposit');
  expect(menuLeafText([depositIdx, minDepositIdx])).toBe('What is the minimum deposit amount?');
  expect(menuLeafText([depositIdx])).toBeUndefined(); // Deposit itself is a branch, not a leaf
  expect(menuNodeLabel([depositIdx])).toBe('Deposit');
  expect(menuNodeLabel([])).toBeUndefined(); // root has no single label
});
