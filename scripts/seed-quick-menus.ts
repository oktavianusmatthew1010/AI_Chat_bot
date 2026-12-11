// Starting Suggested Services menus for the markets that borrow this server's
// AI (owner 2026-11-16). Same layout as the built-in PH tree, but each
// market's deposit methods and promotions are the ones its OWN Codary team has
// pages for (BDT: bKash / Nagad / Rocket; PKR: Easypaisa / JazzCash; MXN:
// SPEI; THB: QR code) — never GCash / PayMaya. Edit them afterwards in
// Team > Suggested Services.
//
//   tsx scripts/seed-quick-menus.ts [--market BDT] [--dry-run] [--replace]
//
// GUARD: a market that already has a saved menu is skipped unless --replace
// (so a menu the owner edited is never overwritten by a re-run).
import { db } from '../src/db/pool.js';
import { saveMenu } from '../src/lib/quick-menu-store.js';
import { validateMenu, type MenuNode } from '../src/lib/quick-menu.js';

const arg = (n: string): string | undefined => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const flag = (n: string): boolean => process.argv.includes(`--${n}`);

const REFERRAL: MenuNode[] = [
  { label: 'Referral %', text: 'What is the referral bonus percentage?' },
  { label: 'Referral Tier', text: 'What is the referral tier level?' },
  { label: 'Referral Link', text: 'How can I get my referral link?' },
];
const withdrawal: MenuNode = {
  label: 'Withdrawal', icon: '⬆️', subs: [
    { label: 'How to Withdraw?', text: 'How can I withdraw?' },
    { label: 'Min Withdrawal', text: 'What is the minimum withdrawal amount?' },
    { label: 'Turnover Requirement', text: 'What is the turnover requirement before I can withdraw?' },
    { label: 'Got Withdrawal Issue?', text: 'I made a withdrawal but it has not been received yet.' },
  ],
};
const register: MenuNode = {
  label: 'Register', icon: '📝', subs: [
    { label: 'How to Register', text: 'How do I register an account?' },
    { label: 'OTP Issue', text: 'I did not receive my OTP.' },
  ],
};
const deposit = (methods: Array<[string, string]>): MenuNode => ({
  label: 'Deposit', icon: '⬇️', subs: [
    ...methods.map(([label, how]) => ({ label: `How to Deposit-${label}`, text: `How can I deposit using ${how}?` })),
    { label: 'Min Deposit', text: 'What is the minimum deposit amount?' },
    { label: 'Got Deposit Issue?', text: 'I made a deposit but it has not been credited to my account.' },
  ],
});
const account = (wallet: string): MenuNode => ({
  label: 'Account', icon: '👤', subs: [
    { label: `Add ${wallet}`, text: `How do I add ${/^[aeiou]/i.test(wallet) ? 'an' : 'a'} ${wallet.toLowerCase()} to my account?` },
    { label: 'Forgot Password', text: 'I forgot my password, how can I reset it?' },
    { label: 'Forgot Username', text: 'I forgot my username, how can I find it?' },
  ],
});
const promotions = (names: string[]): MenuNode => ({
  label: 'Promotions', icon: '✨', subs: [
    ...names.map((n) => ({ label: n, text: `What is the ${n} promotion?` })),
    { label: 'Referral Bonus', subs: REFERRAL },
  ],
});
const menu = (dep: MenuNode, acc: MenuNode, promo: MenuNode): MenuNode[] =>
  [dep, withdrawal, register, acc, promo, { label: 'Referral Bonus', icon: '🎁', subs: REFERRAL }];

// From each market's Codary pages (staging import 2026-11-16).
const MENUS: Record<string, MenuNode[]> = {
  BDT: menu(deposit([['bKash', 'bKash'], ['Nagad', 'Nagad'], ['Rocket', 'Rocket']]), account('E-wallet'), promotions(['Lucky Dice', 'Secret Code', 'Winter Rewards'])),
  PK: menu(deposit([['Easypaisa', 'Easypaisa'], ['JazzCash', 'JazzCash']]), account('E-wallet'), promotions(['Cashback', 'Daily Free', 'Lucky Dice', 'Lucky Drop'])),
  MXN: menu(deposit([['SPEI', 'SPEI']]), account('Bank Account'), promotions(['Cashback', 'Daily Free', 'Free Spin', 'Free Credit'])),
  THB: menu(deposit([['QR Code', 'QR code']]), account('Bank Account'), promotions(['Cashback', 'Daily Free', 'Secret Code'])),
};

async function main(): Promise<void> {
  const only = arg('market')?.toUpperCase();
  const conn = await db();
  for (const [code, tree] of Object.entries(MENUS)) {
    if (only && only !== code) continue;
    const v = validateMenu(tree);
    if (!v.ok) throw new Error(`${code}: ${v.reason}`);
    const mk = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE upper(code) = $1', [code])).rows[0];
    if (!mk) { console.log(`${code}: market not on this server — skipped`); continue; }
    const has = (await conn.query('SELECT 1 FROM quick_menus WHERE market_id = $1 AND company_id IS NULL', [mk.id])).rowCount;
    if (has && !flag('replace')) { console.log(`${code}: already has a menu — skipped (--replace to overwrite)`); continue; }
    console.log(`${code}: ${tree.map((n) => `${n.label} [${(n.subs ?? []).map((s) => s.label).join(', ')}]`).join(' | ')}`);
    if (flag('dry-run')) continue;
    const r = await saveMenu(code, null, tree, 'seed-quick-menus');
    console.log(`${code}: ${r.ok ? 'saved' : r.reason}`);
  }
}
main().then(() => process.exit(0)).catch((err) => { console.error(String(err)); process.exit(1); });
