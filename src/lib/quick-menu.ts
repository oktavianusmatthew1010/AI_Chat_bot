// QUICK_MENU below is the BUILT-IN tree: the home market's menu until one is
// saved in Team > Suggested Services. Per-market menus and per-brand copies
// live in quick_menus (src/lib/quick-menu-store.ts, owner 2026-11-16).
//
// Shared shortcut-menu tree: the "topic chips" a customer can tap instead of
// typing. Single source of truth for BOTH the web chat widget (src/server.ts
// chatbotPluginJs(), which JSON-embeds this into the client-side script) and
// the Telegram bot (src/connectors/telegram/menu.ts, which turns it into
// inline-keyboard buttons). Keeping one tree means the two channels can never
// drift out of sync on what topics/questions are offered.
//
// A node with `subs` is a category — tapping it drills into another row
// (any depth, e.g. Promotions -> Referral Bonus -> Referral %). A node with
// `text` is a leaf — tapping it sends that exact question through the real
// pipeline, phrased as a full question (a bare keyword like "Event" reads as
// ambiguous to the pipeline, especially mid-conversation).
export interface MenuNode {
  label: string;
  text?: string;
  subs?: MenuNode[];
  /** Emoji shown on a top-level card in the web widget (optional). */
  icon?: string;
}

// Shared by the top-level "Referral Bonus" category AND the "Referral Bonus"
// leaf under Promotions, so tapping either one opens the same 3rd-level row
// instead of duplicating it.
const REFERRAL_SUBS: MenuNode[] = [
  { label: 'Referral %', text: 'What is the referral bonus percentage?' },
  { label: 'Referral Tier', text: 'What is the referral tier level?' },
  { label: 'Referral Link', text: 'How can I get my referral link?' },
];

export const QUICK_MENU: MenuNode[] = [
  {
    label: 'Deposit', subs: [
      { label: 'How to Deposit-Maya', text: 'How can I deposit using PayMaya?' },
      { label: 'How to Deposit-Gcash', text: 'How can I deposit using GCash?' },
      { label: 'How to Deposit-Other', text: 'Can I deposit using a payment method other than GCash or PayMaya?' },
      { label: 'Min Deposit', text: 'What is the minimum deposit amount?' },
      { label: 'Got Deposit Issue?', text: 'I made a deposit but it has not been credited to my account.' },
    ],
  },
  {
    label: 'Withdrawal', subs: [
      { label: 'How to Withdraw?', text: 'How can I withdraw?' },
      { label: 'Min Withdrawal', text: 'What is the minimum withdrawal amount?' },
      { label: 'Turnover Requirement', text: 'What is the turnover requirement before I can withdraw?' },
      { label: 'Got Withdrawal Issue?', text: 'I made a withdrawal but it has not been received yet.' },
    ],
  },
  {
    label: 'Register', subs: [
      { label: 'How to Register', text: 'How do I register an account?' },
      { label: 'OTP Issue', text: 'I did not receive my OTP.' },
    ],
  },
  {
    label: 'Account', subs: [
      { label: 'Add E-WALLET', text: 'How do I add an e-wallet to my account?' },
      { label: 'Forgot Password', text: 'I forgot my password, how can I reset it?' },
      { label: 'Android App Download', text: 'How can I download the Android app?' },
      { label: 'iOS App Download', text: 'How can I download the iOS app?' },
    ],
  },
  {
    label: 'Promotions', subs: [
      { label: 'Daily Free', text: 'What is the Daily Free promotion?' },
      { label: 'Cashback', text: 'What is the Cashback promotion?' },
      { label: 'Free Spin', text: 'What is the Free Spin promotion?' },
      { label: 'Referral Bonus', subs: REFERRAL_SUBS },
      { label: 'Free Ball', text: 'What is the Free Ball promotion?' },
    ],
  },
  { label: 'Referral Bonus', subs: REFERRAL_SUBS },
];

// ── Validation of an edited menu (Team > Suggested Services) ──
// GUARD (rule 4c): protects the widget and Telegram from a menu they cannot
// show (empty categories, a button that does nothing, 100 buttons in a row,
// a Telegram callback path that grows too deep). False trigger: a long label
// the web widget could still show (> MENU_LABEL_MAX) — shorten it. Bypass:
// none needed; every limit is reported with the button's place in the menu.
export const MENU_MAX_DEPTH = 3;
export const MENU_MAX_ROW = 13;
export const MENU_LABEL_MAX = 40;
export const MENU_TEXT_MAX = 300;
export function validateMenu(tree: unknown): { ok: true; tree: MenuNode[] } | { ok: false; reason: string } {
  const walk = (nodes: unknown, depth: number, where: string): MenuNode[] | string => {
    if (!Array.isArray(nodes) || !nodes.length) return `${where || 'The menu'} needs at least one button`;
    if (nodes.length > MENU_MAX_ROW) return `${where || 'The menu'} has ${nodes.length} buttons (max ${MENU_MAX_ROW})`;
    const out: MenuNode[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i] as Record<string, unknown> | null;
      const label = typeof n?.label === 'string' ? n.label.trim() : '';
      const at = `${where ? `${where} › ` : ''}${label || `button ${i + 1}`}`;
      if (!n || typeof n !== 'object') return `${at}: not a button`;
      if (!label) return `${at}: the label is empty`;
      if (label.length > MENU_LABEL_MAX) return `${at}: the label is longer than ${MENU_LABEL_MAX} characters`;
      const node: MenuNode = { label };
      if (depth === 1 && typeof n.icon === 'string' && n.icon.trim()) {
        if ([...n.icon.trim()].length > 4) return `${at}: the icon must be one emoji`;
        node.icon = n.icon.trim();
      }
      const hasSubs = Array.isArray(n.subs) && n.subs.length > 0;
      const text = typeof n.text === 'string' ? n.text.trim() : '';
      if (hasSubs && text) return `${at}: a button opens more buttons OR sends a question, not both`;
      if (hasSubs) {
        if (depth >= MENU_MAX_DEPTH) return `${at}: menus can go ${MENU_MAX_DEPTH} levels deep at most`;
        const subs = walk(n.subs, depth + 1, at);
        if (typeof subs === 'string') return subs;
        node.subs = subs;
      } else {
        if (!text) return `${at}: add the question this button sends, or buttons under it`;
        if (text.length > MENU_TEXT_MAX) return `${at}: the question is longer than ${MENU_TEXT_MAX} characters`;
        node.text = text;
      }
      out.push(node);
    }
    return out;
  };
  const r = walk(tree, 1, '');
  return typeof r === 'string' ? { ok: false, reason: r } : { ok: true, tree: r };
}
