// Turns the shared QUICK_MENU tree (src/lib/quick-menu.ts) into Telegram
// inline-keyboard buttons, mirroring the web widget's tap-to-drill-down chip
// menu (src/server.ts chatbotPluginJs()) for the Telegram bot.
//
// Each button's callback_data encodes an action + a dot-separated path of
// child indices from the tree root (e.g. "4.3.0" = QUICK_MENU[4].subs[3].subs[0]):
//   "m:<path>" — menu: show the subs of the node at <path> (path "" = root)
//   "m:o"      — the "Other Concern" group (owner 2026-10-20, below)
//   "s:<path>" — select: the node at <path> is a leaf; send its `text`
// This keeps every button's callback_data well under Telegram's 64-byte cap
// regardless of tree depth.
import { QUICK_MENU, type MenuNode } from '../../lib/quick-menu.js';

export interface TelegramInlineButton {
  text: string;
  callback_data: string;
}
export interface TelegramInlineKeyboard {
  inline_keyboard: TelegramInlineButton[][];
}

function encodePath(path: number[]): string {
  return path.join('.');
}
function decodePath(s: string): number[] {
  return s ? s.split('.').map(Number) : [];
}

// Telegram top level (owner 2026-10-20): "Deposit | Withdrawal" on one row and
// "Other Concern" under it; Other Concern opens every other top-level topic
// (Register, Account, Promotions, Referral Bonus…). The web widget keeps the
// flat list. OTHER = path [-1] internally, "m:o" on the wire.
const PRIMARY_LABELS = ['Deposit', 'Withdrawal'];
export const OTHER_CONCERN_LABEL = 'Other Concern';
const OTHER = -1;
// Every function takes the chat's menu (src/lib/quick-menu-store.ts
// menuForTelegramChat — the brand's / market's own menu); the built-in tree
// is only the default. A menu without "Deposit"/"Withdrawal" shows all its
// topics on the top level (no "Other Concern" group).
const primaryIdx = (tree: MenuNode[]): number[] => PRIMARY_LABELS.map((l) => tree.findIndex((n) => n.label === l)).filter((i) => i >= 0);
const otherIdx = (tree: MenuNode[]): number[] => { const p = primaryIdx(tree); return tree.map((_, i) => i).filter((i) => !p.includes(i)); };
const isOther = (path: number[]): boolean => path.length === 1 && path[0] === OTHER;

function nodeAt(path: number[], tree: MenuNode[]): MenuNode | undefined {
  let list: MenuNode[] | undefined = tree;
  let node: MenuNode | undefined;
  for (const idx of path) {
    node = list?.[idx];
    if (!node) return undefined;
    list = node.subs;
  }
  return node;
}

function listAt(path: number[], tree: MenuNode[]): MenuNode[] {
  return path.length ? (nodeAt(path, tree)?.subs ?? []) : tree;
}

/** Whether a tapped button still exists in the current menu (it may have been
 *  edited after the buttons were sent) — a stale tap shows the top menu again. */
export function menuPathValid(path: number[], action: 'menu' | 'select', tree: MenuNode[] = QUICK_MENU): boolean {
  if (!path.length) return action === 'menu' && tree.length > 0;
  if (isOther(path)) return action === 'menu' && primaryIdx(tree).length > 0 && otherIdx(tree).length > 0;
  const n = nodeAt(path, tree);
  return !!n && (action === 'menu' ? !!n.subs?.length : !!n.text);
}

// The row of buttons for the subs of the node at `path` (or the top-level
// menu when path is empty), plus a "Back" button to the parent row when
// path is non-empty (there's nothing to go back to from the top level).
export function menuKeyboard(path: number[] = [], tree: MenuNode[] = QUICK_MENU): TelegramInlineKeyboard {
  const btn = (i: number): TelegramInlineButton => {
    const node = tree[i]!;
    return { text: node.label, callback_data: `${node.subs?.length ? 'm' : 's'}:${encodePath([i])}` };
  };
  const primary = primaryIdx(tree);
  if (!path.length) {
    if (!primary.length) return { inline_keyboard: tree.map((_, i) => [btn(i)]) };
    const rows: TelegramInlineButton[][] = [primary.map(btn)];
    if (otherIdx(tree).length) rows.push([{ text: OTHER_CONCERN_LABEL, callback_data: 'm:o' }]);
    return { inline_keyboard: rows };
  }
  if (isOther(path)) {
    return { inline_keyboard: [...otherIdx(tree).map((i) => [btn(i)]), [{ text: '◀ Back', callback_data: 'm:' }]] };
  }
  const list = listAt(path, tree);
  const rows: TelegramInlineButton[][] = list.map((node, i) => {
    const childPath = [...path, i];
    const action = node.subs?.length ? 'm' : 's';
    return [{ text: node.label, callback_data: `${action}:${encodePath(childPath)}` }];
  });
  if (path.length) {
    // A topic opened from "Other Concern" goes back there, not to the top.
    const parent = path.length === 1 && primary.length && otherIdx(tree).includes(path[0]!) ? 'o' : encodePath(path.slice(0, -1));
    rows.push([{ text: '◀ Back', callback_data: `m:${parent}` }]);
  }
  return { inline_keyboard: rows };
}

/** The top-level keyboard, or null when this chat's menu is empty (no buttons). */
export function rootMenuKeyboard(tree: MenuNode[] = QUICK_MENU): TelegramInlineKeyboard | null {
  return tree.length ? menuKeyboard([], tree) : null;
}

export interface ParsedMenuCallback {
  action: 'menu' | 'select';
  path: number[];
}

export function parseMenuCallback(data: string): ParsedMenuCallback | null {
  if (data === 'm:o') return { action: 'menu', path: [OTHER] };
  const m = /^([ms]):([0-9]+(?:\.[0-9]+)*)?$/.exec(data);
  if (!m) return null;
  return { action: m[1] === 'm' ? 'menu' : 'select', path: decodePath(m[2] ?? '') };
}

// Label of the node whose subs are being shown for a "menu" callback — used
// as the prompt text above the submenu buttons ("📋 Promotions — please choose:").
export function menuNodeLabel(path: number[], tree: MenuNode[] = QUICK_MENU): string | undefined {
  if (isOther(path)) return OTHER_CONCERN_LABEL;
  return path.length ? nodeAt(path, tree)?.label : undefined;
}

// The underlying question to send through the real pipeline for a "select"
// callback — undefined if `path` doesn't resolve to a leaf.
export function menuLeafText(path: number[], tree: MenuNode[] = QUICK_MENU): string | undefined {
  return nodeAt(path, tree)?.text;
}
