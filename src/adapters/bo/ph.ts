// Philippines BO adapter (boc9ph / "KZ").
// getMember: live (member/list endpoint verified in recon).
// getBalance/getLastDeposit/getLastTransaction/getBonusStatus: STUBBED until a
//   test-member capture confirms the member-scoped filter + response shape.
// resendOtp: OFF (deferred per owner).
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { boAccessToken, boRelogin } from './auth.js';
import { boAccessTokenForGamePrefix, boForceRefreshGamePrefix } from './token-pool.js';
import {
  stubbed,
  type BOAdapter,
  type BOCapability,
  type Balance,
  type BonusStatus,
  type CapabilityState,
  type Deposit,
  type Member,
  type MemberQuery,
  type OtpRead,
  type OtpResult,
  type Result,
  type Transaction,
  type Withdrawal,
} from './types.js';

// Capability matrix. Member-scoped read endpoints' PATHS are captured (verified
// 200 in docs/captures/bo-ph/discovery-summary.md); the exact response FIELD
// names are confirmed against a real member during live verification, then the
// defensive parsers below are tightened. Everything is additionally gated behind
// the default-OFF `bo_auto_answer_enabled` / `bo_otp_read_enabled` toggles in the
// pipeline, so nothing reaches a customer until the owner enables it post-verify.
// IMPORTANT (verified live): the BO list endpoints (wallet/funding/otp) do NOT
// reliably scope by ?memberId — they return GLOBAL rows. The safe, member-scoped
// data is:
//   - balance  -> read from the member record's primaryWallet (getMember.balance)
//   - deposit/otp -> must be scoped by ?accountId (confirmed) BEFORE going live
// So getBalance/getLastDeposit/getLatestOtp stay 'stubbed'/'off' here; the pipeline
// answers balance from getMember.balance. Do NOT flip deposit/otp to 'live' until
// the accountId-scoped queries + OTP value field are verified on a test member.
const CAPS: Record<BOCapability, CapabilityState> = {
  getMember: 'live',
  getBalance: 'stubbed', // balance comes from getMember.balance (inherently scoped)
  getLastDeposit: 'stubbed', // needs accountId scoping wired + verified
  getLastTransaction: 'stubbed', // same scoping gap as getLastDeposit, across deposit/withdraw/adjustment
  getBonusStatus: 'stubbed', // sharded across promo endpoints
  getLatestOtp: 'live', // READ latest OTP (value field), scoped by accountId; KYC+toggle gated in pipeline
  getRecentWithdrawals: 'live', // ?member=<memberId> scopes (captured 2026-10-06); rows re-checked client-side
  getRecentDeposits: 'live', // same ?member= filter, verified on type=deposit 2026-10-06
  resendOtp: 'off',
};

function num(v: unknown): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// BO stores PH phones as "+63XXXXXXXXXX" (10 national digits). Normalize the
// many forms a customer might type (09XX…, 9XX…, 63…, +63…, spaces/dashes) to
// that exact format so the ?phone= lookup matches.
export function toBoPhone(input: string): string {
  let d = (input || '').replace(/[^0-9]/g, '');
  if (d.startsWith('63')) d = d.slice(2);
  else if (d.startsWith('0')) d = d.slice(1);
  // d should now be the 10-digit national number (9XXXXXXXXX)
  return d ? `+63${d}` : '';
}

// A well-formed BO phone: +63 then exactly 10 digits. Real PH mobiles all
// start with 9, but some registered BO accounts carry non-standard numbers
// (confirmed live 2026-08-24: a Winmaya test member registered with a phone
// that doesn't start with 9, yet is a real account with real OTP history) —
// so the leading-9 requirement is dropped to avoid false-blocking a real,
// BO-registered member. Still reject anything that isn't +63 + 10 digits
// BEFORE it reaches the BO (defense-in-depth: never let a garbled/short/
// non-numeric customer-supplied phone drive an OTP/member lookup).
export function validBoPhone(bo: string): boolean {
  return /^\+63\d{10}$/.test(bo);
}

/** System Username = brand prefix + apiIdentifier ("luckp" + "94100969f6b1"),
 *  checked live on a LUCKPH member 2026-11-04 (TKT-0665/0696). */
export function systemUsernameOf(gamePrefix: string | undefined, apiIdentifier: string | undefined): string | undefined {
  const p = (gamePrefix ?? '').replace(/[^a-z0-9]/gi, '').toLowerCase();
  const id = (apiIdentifier ?? '').trim().toLowerCase();
  return p && /^[0-9a-f]{12}$/.test(id) ? p + id : undefined;
}

// /account/member/search row (captured 2026-10-06): accessKey = login username.
interface MemberSearchEntry { id?: string; accountId?: string; apiIdentifier?: string; accessKey?: string; fullname?: string | null; firstname?: string | null; lastname?: string | null; status?: string }
interface MemberListEntry {
  id?: string;
  accountId?: string;
  apiIdentifier?: string;
  fullname?: string | null;
  firstname?: string | null;
  lastname?: string | null;
  phone?: string | null;
  email?: string | null;
  status?: string;
  group?: { group?: { name?: string } };
  stats?: Member['stats'];
  primaryWallet?: { balance?: unknown; type?: string }; // default/spendable wallet
}

interface WalletEntry { balance?: unknown; amount?: unknown; availableBalance?: unknown; currency?: string }
interface TxEntry { amount?: unknown; requestedAmount?: unknown; status?: string; method?: string | null; channel?: string | null; paymentMethod?: string | null; reference?: string | null; refNo?: string | null; referenceNo?: string | null; requestedAt?: string; createdAt?: string }
interface WithdrawEntry { orderRef?: unknown; providerKey?: unknown; reqAmount?: unknown; memberId?: string; status?: string; requestedAt?: string; createdAt?: string; note?: unknown; memo?: unknown; remark?: unknown; rejectReason?: unknown; paymentMethod?: unknown; method?: unknown }
interface OtpEntry { value?: unknown; code?: unknown; otp?: unknown; createdAt?: string; expiredAt?: string; consumedAt?: string | null; accountId?: string; type?: string; status?: string }

export class PhBoAdapter implements BOAdapter {
  readonly market = 'PH';

  capabilities(): Record<BOCapability, CapabilityState> {
    return { ...CAPS };
  }

  async getMember(q: MemberQuery, gamePrefix?: string): Promise<Result<Member>> {
    if (CAPS.getMember !== 'live') return stubbed('getMember');
    // Reject a malformed phone before it can drive a lookup (a short/garbled
    // number must never fetch a member, even if the BO were lenient).
    if (q.phone && !validBoPhone(toBoPhone(q.phone))) return { supported: false, reason: 'invalid phone' };
    // USERNAME (owner-supplied endpoint, captured 2026-10-06): the login
    // username a member types is `accessKey`, NOT `apiIdentifier` (a 12-char
    // internal id such as "a99a99a9a999"). /account/member/list neither
    // returns accessKey nor filters on it (accessKey= is ignored → unrelated
    // rows), so: GET /account/member/search?search=<u> (scoped to the brand
    // workspace; fuzzy over accessKey / fullname / firstname) → keep ONLY the
    // row whose accessKey equals the username (case-insensitive) → load the
    // full record by its exact apiIdentifier. A name-only match never counts.
    let entry: MemberListEntry | undefined;
    let loginName: string | undefined;
    if (q.username) {
      const u = q.username.trim().replace(/^@/, '');
      const sr = await this.get<{ result?: { entries?: MemberSearchEntry[] } | MemberSearchEntry[] }>(
        `/account/member/search?search=${encodeURIComponent(u)}`, gamePrefix,
      );
      if (!sr.supported) return sr;
      const rows = Array.isArray(sr.data.result) ? sr.data.result : sr.data.result?.entries ?? [];
      const hit = rows.find((r) => typeof r.accessKey === 'string' && r.accessKey.toLowerCase() === u.toLowerCase());
      if (hit?.apiIdentifier) {
        const full = await this.get<{ result?: { entries?: MemberListEntry[] } }>(
          `/account/member/list?limit=1&offset=0&deleted=null&apiIdentifier=${encodeURIComponent(hit.apiIdentifier)}`, gamePrefix,
        );
        if (!full.supported) return full;
        const e = full.data.result?.entries?.[0];
        // Same member or nothing — never a different row.
        if (e && (!hit.id || String(e.id) === String(hit.id))) { entry = e; loginName = hit.accessKey; }
      }
      // The BO's "Username" column is the brand prefix + the 12-char
      // apiIdentifier ("rollp61e13d1a4d27") — what a member who signed up with
      // Google / email sees as their username, while their login (accessKey)
      // is the email, so the search above misses it (owner 2026-10-26, #70888).
      // Same list endpoint as above, by that exact apiIdentifier; the row must
      // carry it back.
      const sys = !entry && gamePrefix ? new RegExp(`^${gamePrefix.replace(/[^a-z0-9]/gi, '')}([0-9a-f]{12})$`, 'i').exec(u) : null;
      if (sys) {
        const apiId = sys[1]!.toLowerCase();
        const full = await this.get<{ result?: { entries?: MemberListEntry[] } }>(
          `/account/member/list?limit=1&offset=0&deleted=null&apiIdentifier=${encodeURIComponent(apiId)}`, gamePrefix,
        );
        if (!full.supported) return full;
        const e = full.data.result?.entries?.[0];
        if (e && String((e as { apiIdentifier?: string }).apiIdentifier ?? '').toLowerCase() === apiId) { entry = e; loginName = u; }
      }
    } else {
      // Phone / email: direct query params, exact match (the
      // `search=field:value` form returns 0 — verified live).
      const param = q.phone
        ? `phone=${encodeURIComponent(toBoPhone(q.phone))}` // normalize to +63 form
        : q.email
          ? `email=${encodeURIComponent(q.email)}`
          : null;
      if (!param) return { supported: false, reason: 'no identifier provided' };
      const res = await this.get<{ result?: { entries?: MemberListEntry[] } }>(`/account/member/list?limit=1&offset=0&deleted=null&${param}`, gamePrefix);
      if (!res.supported) return res;
      entry = res.data.result?.entries?.[0];
    }
    if (!entry) return { supported: false, reason: 'member not found' };
    return {
      supported: true,
      data: {
        id: String(entry.id ?? entry.accountId ?? ''),
        accountId: entry.accountId ? String(entry.accountId) : undefined,
        fullName: entry.fullname ?? [entry.firstname, entry.lastname].filter(Boolean).join(' ') ?? null,
        username: loginName ?? entry.apiIdentifier ?? '',
        systemUsername: systemUsernameOf(gamePrefix, entry.apiIdentifier),
        phone: entry.phone ?? null,
        email: entry.email ?? null,
        status: entry.status ?? 'unknown',
        brand: entry.group?.group?.name ?? null,
        balance: num(entry.primaryWallet?.balance),
        currency: 'PHP',
        stats: entry.stats,
      },
    };
  }

  // GET /account/wallet/list?search=memberId:<id> → sum the member's wallet(s).
  async getBalance(memberId: string): Promise<Result<Balance>> {
    if (CAPS.getBalance !== 'live') return stubbed('getBalance');
    const search = encodeURIComponent(`memberId:${memberId}`);
    const res = await this.get<{ result?: { entries?: WalletEntry[] } }>(
      `/account/wallet/list?limit=50&offset=0&search=${search}`,
    );
    if (!res.supported) return res;
    const entries = res.data.result?.entries ?? [];
    if (entries.length === 0) return { supported: false, reason: 'no wallet for member' };
    let amount = 0;
    let currency = 'PHP';
    for (const w of entries) {
      const b = num(w.balance ?? w.amount ?? w.availableBalance);
      if (b != null) amount += b;
      if (w.currency) currency = w.currency;
    }
    return { supported: true, data: { memberId, amount, currency } };
  }

  // GET /account/funding/tx/list?type=deposit&...&limit=1&sort=requestedAt:desc
  async getLastDeposit(memberId: string): Promise<Result<Deposit>> {
    if (CAPS.getLastDeposit !== 'live') return stubbed('getLastDeposit');
    const search = encodeURIComponent(`memberId:${memberId}`);
    const res = await this.get<{ result?: { entries?: TxEntry[] } }>(
      `/account/funding/tx/list?type=deposit&limit=1&offset=0&sort=requestedAt:desc&search=${search}`,
    );
    if (!res.supported) return res;
    const e = res.data.result?.entries?.[0];
    if (!e) return { supported: false, reason: 'no deposit found' };
    return {
      supported: true,
      data: {
        memberId,
        amount: num(e.amount ?? e.requestedAmount) ?? 0,
        status: e.status ?? 'unknown',
        method: e.method ?? e.channel ?? e.paymentMethod ?? null,
        reference: e.reference ?? e.refNo ?? e.referenceNo ?? null,
        requestedAt: e.requestedAt ?? e.createdAt ?? '',
      },
    };
  }

  // GET /account/funding/tx/list?type=deposit|withdraw|adjustment — query all
  // three kinds (each verified 200, per docs/bo-ph-api.md) and return whichever
  // single entry is most recent, so a customer can ask "what was my last
  // transaction" without specifying a kind. Same status as getLastDeposit:
  // capability stays 'stubbed' (never reaches a customer) until a capture
  // confirms memberId actually scopes these lists to one member.
  async getLastTransaction(memberId: string): Promise<Result<Transaction>> {
    if (CAPS.getLastTransaction !== 'live') return stubbed('getLastTransaction');
    const search = encodeURIComponent(`memberId:${memberId}`);
    const kinds: Array<Transaction['kind']> = ['deposit', 'withdraw', 'adjustment'];
    const results = await Promise.all(
      kinds.map(async (kind) => ({
        kind,
        res: await this.get<{ result?: { entries?: TxEntry[] } }>(
          `/account/funding/tx/list?type=${kind}&limit=1&offset=0&sort=requestedAt:desc&search=${search}`,
        ),
      })),
    );
    let best: { kind: Transaction['kind']; e: TxEntry; at: number } | null = null;
    for (const { kind, res } of results) {
      if (!res.supported) continue;
      const e = res.data.result?.entries?.[0];
      if (!e) continue;
      const at = Date.parse(e.requestedAt ?? e.createdAt ?? '') || 0;
      if (!best || at > best.at) best = { kind, e, at };
    }
    if (!best) return { supported: false, reason: 'no transaction found' };
    return {
      supported: true,
      data: {
        memberId,
        kind: best.kind,
        amount: num(best.e.amount ?? best.e.requestedAmount) ?? 0,
        status: best.e.status ?? 'unknown',
        method: best.e.method ?? best.e.channel ?? best.e.paymentMethod ?? null,
        reference: best.e.reference ?? best.e.refNo ?? best.e.referenceNo ?? null,
        requestedAt: best.e.requestedAt ?? best.e.createdAt ?? '',
      },
    };
  }

  // READ-ONLY: the member's latest withdrawals, newest first, with finance's
  // internal note. Captured live 2026-10-06: `member=<memberId>` is the filter
  // that scopes this list (`memberId=` and `search=memberId:` do NOT — the
  // first is silently ignored and returns EVERY member's rows).
  // GUARD: rows are re-checked client-side and any row of another member is
  // dropped; if the BO returned rows but none are this member's, the scoping
  // is broken → unsupported (the caller hands off), never someone else's data.
  async getRecentWithdrawals(memberId: string, gamePrefix?: string, limit = 5): Promise<Result<Withdrawal[]>> {
    if (CAPS.getRecentWithdrawals !== 'live') return stubbed('getRecentWithdrawals');
    return this.recentFunding('withdraw', memberId, gamePrefix, limit);
  }

  // READ-ONLY: the member's latest deposits (2026-10-06). `member=` scopes
  // type=deposit exactly like type=withdraw (verified: 50/50 rows one member).
  async getRecentDeposits(memberId: string, gamePrefix?: string, limit = 5): Promise<Result<Withdrawal[]>> {
    if (CAPS.getRecentDeposits !== 'live') return stubbed('getRecentDeposits');
    return this.recentFunding('deposit', memberId, gamePrefix, limit);
  }

  private async recentFunding(type: 'withdraw' | 'deposit', memberId: string, gamePrefix: string | undefined, limit: number): Promise<Result<Withdrawal[]>> {
    if (!memberId) return { supported: false, reason: 'no member id' };
    const n = Math.min(Math.max(limit, 1), 20);
    const res = await this.get<{ result?: { entries?: WithdrawEntry[] } }>(
      `/account/funding/tx/list?type=${type}&member=${encodeURIComponent(memberId)}&limit=${n}&offset=0&sort=requestedAt:desc`, gamePrefix,
    );
    if (!res.supported) return res;
    const raw = res.data.result?.entries ?? [];
    const mine = raw.filter((e) => String(e.memberId ?? '') === memberId);
    if (raw.length && !mine.length) return { supported: false, reason: `${type} list not scoped to member` };
    const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
    return {
      supported: true,
      data: mine.map((e) => ({
        memberId,
        status: e.status ?? 'unknown',
        requestedAt: e.requestedAt ?? e.createdAt ?? '',
        note: str(e.note && typeof e.note === 'object' ? (e.note as { content?: unknown }).content : e.note),
        memo: str(e.memo),
        remark: str(e.remark),
        rejectReason: str(e.rejectReason),
        method: str(e.paymentMethod) ?? str(e.method),
        orderRef: str(e.orderRef),
        provider: str(e.providerKey),
        amount: num(e.reqAmount),
      })),
    };
  }

  // STUBBED: bonus data is sharded across multiple promo endpoints
  // (compensation / cash-back / mega-share / play-spin / skinner-box); the
  // correct member-scoped shard + aggregation isn't pinned yet. Flip to 'live'
  // after a capture confirms it. Degrades to handoff meanwhile.
  async getBonusStatus(_memberId: string): Promise<Result<BonusStatus>> {
    if (CAPS.getBonusStatus !== 'live') return stubbed('getBonusStatus');
    return stubbed('getBonusStatus');
  }

  // READ-ONLY: the latest OTP on record for the member. NOT an SMS send.
  // Scoped by the member's PHONE via ?search=<+63 phone> (verified live: this is the
  // only filter the BO OTP list honours — accountId is the shared BRAND account and
  // returns other members' OTPs). The OTP code is the `code` field (6-digit); the
  // `value` field is the recipient phone. Pass the member's phone.
  // Endpoint registry entry + owner decision (read instead of resendOtp):
  // docs/bo-ph-api.md, `resendOtp(memberId)` section. Caller (KYC + audit +
  // send-to-chat): runOtpProvision in src/pipeline/index.ts.
  async getLatestOtp(phone: string, gamePrefix?: string): Promise<Result<OtpRead>> {
    if (CAPS.getLatestOtp !== 'live') return stubbed('getLatestOtp');
    const bo = toBoPhone(phone);
    if (!bo) return { supported: false, reason: 'no phone for otp scope' };
    // Hard-reject a malformed phone before querying OTPs (belt-and-braces with
    // the recipient-phone scope guard below).
    if (!validBoPhone(bo)) return { supported: false, reason: 'invalid phone for otp scope' };
    const res = await this.get<{ result?: { entries?: OtpEntry[] } }>(
      `/account/otp/list?limit=1&offset=0&sort=createdAt:desc&search=${encodeURIComponent(bo)}`,
      gamePrefix,
    );
    if (!res.supported) return res;
    const e = res.data.result?.entries?.[0];
    if (!e) return { supported: false, reason: 'no otp on record' };
    // HARD scope guard: the OTP's recipient phone (`value`) MUST equal the queried
    // phone. If the filter were ever ignored, this blocks a wrong-member disclosure.
    if (toBoPhone(String(e.value ?? '')) !== bo) {
      return { supported: false, reason: 'otp scope mismatch' };
    }
    // Only provide an ACTIVE code (not expired/used) — else tell them to re-request.
    const status = String(e.status ?? '').toLowerCase();
    if (status && status !== 'active') return { supported: false, reason: `otp ${status}` };
    const code = String(e.code ?? e.otp ?? '');
    if (!/^\d{4,8}$/.test(code)) return { supported: false, reason: 'otp code invalid' };
    return { supported: true, data: { code, createdAt: e.createdAt ?? '', purpose: e.type } };
  }

  async resendOtp(_memberId: string): Promise<Result<OtpResult>> {
    return stubbed('resendOtp'); // SMS write intentionally OFF (read-only policy)
  }

  // GET with bearer auth, one re-login retry on 401, 403 → capability-off result.
  // gamePrefix (optional): use that brand workspace's own token (token-pool.ts)
  // instead of the adapter's default/active-workspace token.
  private async get<T>(path: string, gamePrefix?: string): Promise<Result<T>> {
    const base = env().BO_PH_BASE_URL;
    let token: string;
    try {
      token = gamePrefix ? await boAccessTokenForGamePrefix(gamePrefix) : await boAccessToken();
    } catch (err) {
      logger.warn({ err: String(err), gamePrefix }, 'BO auth failed; degrading');
      return { supported: false, reason: 'bo-auth-failed' };
    }
    let res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 401) {
      token = gamePrefix ? await boForceRefreshGamePrefix(gamePrefix) : await boRelogin();
      res = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    }
    if (res.status === 403) {
      logger.warn({ path }, 'BO 403 — privilege missing; degrading');
      return { supported: false, reason: 'bo-forbidden' };
    }
    if (!res.ok) {
      logger.warn({ path, status: res.status }, 'BO request failed');
      return { supported: false, reason: `bo-http-${res.status}` };
    }
    return { supported: true, data: (await res.json()) as T };
  }
}
