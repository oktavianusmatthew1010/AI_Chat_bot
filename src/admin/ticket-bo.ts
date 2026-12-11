// Transaction ID cross-check against the BO for every DP / WD ticket (owner
// 2026-10-20: "for any dp or wd follow up and create ticket, AI must cross
// check from BO for the transaction ID and include it in the ticket").
//
// Used by the agent "Create ticket" form (prefill a picker from the member's
// BO deposits / withdrawals, and REFUSE an ID that isn't one of them) and by
// the AI's own tickets (they already take the ID straight from a BO row; the
// no-deposit-request ticket now looks for the nearest BO request too).
// Guard context: protects Payment from a ticket with a wrong or made-up
// Transaction ID. False trigger: a transaction older than the BO window
// (TXN_LIMIT newest rows) can't be picked → raise it with the ID empty and
// say so in Remarks. Bypass: a non-DP/WD query type isn't checked; the BO
// being unreachable lets the ticket through, marked "not verified".
import { boAdapter } from '../adapters/bo/index.js';
import { gamePrefixForCompany } from '../adapters/bo/token-pool.js';
import { ticketGateway, ticketLevel } from '../pipeline/stages/withdrawal-check.js';
import type { Withdrawal } from '../adapters/bo/types.js';

export type TxnKind = 'deposit' | 'withdraw';
const TXN_LIMIT = 15;

/** Which BO list a ticket's Transaction ID must come from (null = not a DP/WD ticket). */
export function txnKindFor(queryType: string): TxnKind | null {
  const q = (queryType ?? '').toLowerCase();
  if (/^dp_|deposit/.test(q)) return 'deposit';
  if (/^wd_|_wd_|missing_wd|withdraw/.test(q)) return 'withdraw';
  return null;
}

export interface BoTxn { orderRef: string; status: string; amount: number | null; requestedAt: string; gateway: string | null; provider: string | null; method: string | null }
export type BoTxnResult =
  | { ok: true; username: string; level: string | null; rows: BoTxn[] }
  | { ok: false; reason: 'not_found' | 'unavailable'; message: string };

const toTxn = (w: Withdrawal): BoTxn | null => (w.orderRef
  ? { orderRef: w.orderRef, status: w.status, amount: w.amount ?? null, requestedAt: w.requestedAt, gateway: ticketGateway(w.provider), provider: w.provider ?? null, method: w.method ?? null }
  : null);

/** The member's newest BO deposits or withdrawals (their brand's workspace). */
export async function boTransactions(market: string, company: string | null | undefined, username: string, kind: TxnKind): Promise<BoTxnResult> {
  const bo = boAdapter(market);
  const caps = bo.capabilities();
  if (caps.getMember !== 'live' || (kind === 'deposit' ? caps.getRecentDeposits : caps.getRecentWithdrawals) !== 'live') {
    return { ok: false, reason: 'unavailable', message: 'The BO lookup is not available.' };
  }
  const gp = await gamePrefixForCompany(company).catch(() => undefined);
  const m = await bo.getMember({ username: username.trim() }, gp).catch(() => ({ supported: false as const, reason: 'error' }));
  if (!m.supported) {
    return m.reason === 'member not found'
      ? { ok: false, reason: 'not_found', message: `"${username}" was not found in ${company ?? 'this brand'}'s BO.` }
      : { ok: false, reason: 'unavailable', message: 'The BO could not be reached.' };
  }
  const r = await (kind === 'deposit' ? bo.getRecentDeposits(m.data.id, gp, TXN_LIMIT) : bo.getRecentWithdrawals(m.data.id, gp, TXN_LIMIT))
    .catch(() => ({ supported: false as const, reason: 'error' }));
  if (!r.supported) return { ok: false, reason: 'unavailable', message: 'The BO transaction list could not be read.' };
  return { ok: true, username: m.data.username || username, level: ticketLevel(m.data.brand), rows: r.data.map(toTxn).filter((x): x is BoTxn => !!x) };
}

/** The transaction the ticket is most likely about: an open one for delay /
 *  not-credited tickets, a completed one for missing WD, else the newest. */
export function suggestTxn(rows: BoTxn[], queryType: string): BoTxn | null {
  if (!rows.length) return null;
  const open = (s: string) => /^(pending|processing|open)$/i.test(s);
  const done = (s: string) => /^(completed|success|approved)$/i.test(s);
  const q = queryType.toLowerCase();
  if (q === 'missing_wd') return rows.find((r) => done(r.status)) ?? rows[0]!;
  if (/delay|not_credited|pending/.test(q)) return rows.find((r) => open(r.status)) ?? rows[0]!;
  return rows[0]!;
}

/** Is this Transaction ID one of the member's BO transactions of that kind? */
export function findTxn(rows: BoTxn[], transactionId: string): BoTxn | null {
  const t = transactionId.trim().toLowerCase();
  return rows.find((r) => r.orderRef.toLowerCase() === t) ?? null;
}

/** The nearest BO deposit request to a receipt (same amount first, else the
 *  closest in time within `withinMs`) — for the no-request DP ticket. */
export function nearestDeposit(rows: Withdrawal[], amount: number, nowMs = Date.now(), withinMs = 24 * 3_600_000): Withdrawal | null {
  const recent = rows.filter((d) => d.orderRef && Number.isFinite(Date.parse(d.requestedAt)) && nowMs - Date.parse(d.requestedAt) <= withinMs);
  const same = recent.filter((d) => d.amount != null && Math.abs(Number(d.amount) - amount) < 0.01);
  const pool = same.length ? same : recent;
  return pool.sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt))[0] ?? null;
}
