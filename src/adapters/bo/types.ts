// BO adapter interface (spec "two adapter layers"). One interface, one impl
// per back-office. Per-adapter capability flags; a missing/stubbed/forbidden
// capability degrades to human handoff — never an unhandled error.

export type BOCapability =
  | 'getMember'
  | 'getBalance'
  | 'getLastDeposit'
  | 'getLastTransaction'
  | 'getBonusStatus'
  | 'getLatestOtp'
  | 'getRecentWithdrawals'
  | 'getRecentDeposits'
  | 'resendOtp';

export type CapabilityState = 'live' | 'stubbed' | 'off';

export type Result<T> =
  | { supported: false; reason: string }
  | { supported: true; data: T };

export interface MemberQuery {
  username?: string;
  phone?: string;
  email?: string;
}

export interface Member {
  id: string;
  accountId?: string; // BO account id (the scoping key for wallet/funding/otp reads)
  fullName?: string | null; // registered full name (for name-match verification)
  username: string;
  /** The BO's "Username" column / System Username: brand prefix + the 12-char
   *  apiIdentifier ("luckp94100969f6b1") — what agents search and raise
   *  tickets with (ReqAI TKT-0665). Absent when the adapter can't build it. */
  systemUsername?: string;
  phone: string | null;
  email: string | null;
  status: string;
  brand: string | null; // group.group.name
  // Primary (default) wallet balance, read straight from the member record so it
  // is inherently scoped to THIS member — never a global list query.
  balance?: number | null;
  currency?: string;
  stats?: {
    totalDepositAmount?: number;
    totalDepositCount?: number;
    totalWithdrawAmount?: number;
    totalNetFunding?: number;
    totalValidBet?: number;
    totalWinLoss?: number;
  };
}

export interface Balance {
  memberId: string;
  amount: number;
  currency: string;
}

export interface Deposit {
  memberId: string;
  amount: number;
  status: string;
  method: string | null;
  reference: string | null;
  requestedAt: string;
}

// A single customer-facing transaction, of whichever kind was most recent
// (deposit / withdraw / adjustment) — used by getLastTransaction so a customer
// can ask "what was my last transaction" without specifying a kind.
export interface Transaction {
  memberId: string;
  kind: 'deposit' | 'withdraw' | 'adjustment';
  amount: number;
  status: string;
  method: string | null;
  reference: string | null;
  requestedAt: string;
}

// One withdrawal request with finance's internal note (note.content — e.g.
// "Member bank limit", "Invalid Bank account detail") and the Tagalog memo.
// Captured live 2026-10-06 (docs/captures/bo-ph/withdraw-list-2026-10-06.md).
export interface Withdrawal {
  memberId: string;
  status: string;            // pending | completed | cancelled (as seen live)
  requestedAt: string;
  note: string | null;       // note.content
  memo: string | null;
  remark: string | null;
  rejectReason: string | null;
  method: string | null;
  orderRef?: string | null;   // e.g. BAYPHFW… — the ticket's Transaction ID
  provider?: string | null;   // providerKey, e.g. apollopay / jayapay-ph
  amount?: number | null;     // reqAmount (internal — tickets only, never the chat)
}

export interface BonusStatus {
  memberId: string;
  active: boolean;
  bonuses: Array<{ name: string; amount: number; status: string }>;
}

export interface OtpResult {
  sent: boolean;
}

// READ-ONLY: the latest OTP currently on record for the member (so a KYC-verified
// member who didn't receive their SMS can be read the code). NOT an SMS send.
export interface OtpRead {
  code: string;
  createdAt: string; // ISO timestamp of when the OTP was generated/sent
  purpose?: string; // e.g. 'login', 'withdrawal' when the BO supplies it
}

export interface BOAdapter {
  readonly market: string;
  capabilities(): Record<BOCapability, CapabilityState>;
  // gamePrefix (optional): route the request through that brand workspace's
  // own access token (see src/adapters/bo/token-pool.ts) instead of the
  // adapter's default/active-workspace token. Omitted => unchanged behavior.
  getMember(q: MemberQuery, gamePrefix?: string): Promise<Result<Member>>;
  getBalance(memberId: string): Promise<Result<Balance>>;
  getLastDeposit(memberId: string): Promise<Result<Deposit>>;
  getLastTransaction(memberId: string): Promise<Result<Transaction>>;
  getBonusStatus(memberId: string): Promise<Result<BonusStatus>>;
  getLatestOtp(memberId: string, gamePrefix?: string): Promise<Result<OtpRead>>;
  // The member's latest withdrawals, newest first (READ-ONLY).
  getRecentWithdrawals(memberId: string, gamePrefix?: string, limit?: number): Promise<Result<Withdrawal[]>>;
  // The member's latest deposits, newest first (READ-ONLY). Same row shape;
  // deposit statuses seen live: processing | completed | timeout.
  getRecentDeposits(memberId: string, gamePrefix?: string, limit?: number): Promise<Result<Withdrawal[]>>;
  resendOtp(memberId: string): Promise<Result<OtpResult>>;
}

export function stubbed<T>(cap: BOCapability): Result<T> {
  return { supported: false, reason: `capability ${cap} not available (stubbed/off)` };
}
