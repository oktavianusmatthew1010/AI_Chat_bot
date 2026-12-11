// Deterministic mock BO adapter for tests + keyless dev. Unlike the PH
// adapter, the mock has getBalance/getLastDeposit/getBonusStatus LIVE so the
// full identity→data path is testable end-to-end.
import {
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
import { env } from '../../config/env.js';

interface Fixture extends Member {
  balance: number;
  lastDeposit: Deposit;
  lastTransaction: Transaction;
  bonuses: BonusStatus['bonuses'];
  latestOtp: OtpRead | null;
}

// Phones with NO member record but a pending sign-up OTP (keyed by normalizePhone).
const PENDING_SIGNUP_OTPS: Record<string, OtpRead> = {
  [normalizePhone('+639990001111')]: { code: '118822', createdAt: '2026-05-27T10:06:00Z', purpose: 'register' },
};

const FIXTURES: Fixture[] = [
  {
    id: 'M1001',
    accountId: 'ACC-1001',
    fullName: 'Juan Dela Cruz',
    username: 'juandelacruz',
    phone: '+639171234567',
    email: 'juan@example.com',
    status: 'active',
    brand: 'ph-stub-1',
    balance: 1520.5,
    lastDeposit: { memberId: 'M1001', amount: 500, status: 'credited', method: 'GCash', reference: 'FA240808', requestedAt: '2026-05-27T10:00:00Z' },
    lastTransaction: { memberId: 'M1001', kind: 'withdraw', amount: 300, status: 'completed', method: 'GCash', reference: 'FW240901', requestedAt: '2026-06-01T09:00:00Z' },
    bonuses: [{ name: 'Welcome Bonus', amount: 100, status: 'active' }],
    latestOtp: { code: '457821', createdAt: '2026-05-27T10:05:00Z', purpose: 'login' },
  },
  {
    id: 'M1002',
    accountId: 'ACC-1002',
    fullName: 'Maria Santos',
    username: 'mariasantos',
    phone: '+639281112233',
    email: 'maria@example.com',
    status: 'locked',
    brand: 'ph-stub-1',
    balance: 0,
    lastDeposit: { memberId: 'M1002', amount: 0, status: 'none', method: null, reference: null, requestedAt: '' },
    lastTransaction: { memberId: 'M1002', kind: 'deposit', amount: 0, status: 'none', method: null, reference: null, requestedAt: '' },
    bonuses: [],
    latestOtp: null,
  },
  // Withdrawal-delay flow (2026-10-06): one member per BO outcome.
  ...(['wdpending01', 'wdlimit01', 'wdinvalid01'] as const).map((u, k) => ({
    id: `M20${k + 1}`, accountId: `ACC-20${k + 1}`, fullName: `WD Test ${k + 1}`, username: u, phone: `+6391700000${k + 1}`, email: null,
    status: 'active', brand: 'ph-stub-1', balance: 0,
    lastDeposit: { memberId: `M20${k + 1}`, amount: 0, status: 'none', method: null, reference: null, requestedAt: '' },
    lastTransaction: { memberId: `M20${k + 1}`, kind: 'withdraw' as const, amount: 0, status: 'none', method: null, reference: null, requestedAt: '' },
    bonuses: [], latestOtp: null,
  })),
  // Special account group (TKT-0612): influencer → a teammate, never an auto WD ticket.
  {
    id: 'M240', accountId: 'ACC-240', fullName: 'Influencer Test', username: 'influencer01', phone: '+63917000040', email: null,
    status: 'active', brand: 'PH INFLUENCER SALARY', balance: 0,
    lastDeposit: { memberId: 'M240', amount: 0, status: 'none', method: null, reference: null, requestedAt: '' },
    lastTransaction: { memberId: 'M240', kind: 'withdraw' as const, amount: 0, status: 'none', method: null, reference: null, requestedAt: '' },
    bonuses: [], latestOtp: null,
  },
  // Login failed (2026-10-21): the BO says "suspended" (real PH BO status, seen live).
  {
    id: 'M230', accountId: 'ACC-230', fullName: 'Suspended Test', username: 'suspended01', phone: '+63917000030', email: null,
    status: 'suspended', brand: 'ph-stub-1', balance: 0,
    lastDeposit: { memberId: 'M230', amount: 0, status: 'none', method: null, reference: null, requestedAt: '' },
    lastTransaction: { memberId: 'M230', kind: 'deposit' as const, amount: 0, status: 'none', method: null, reference: null, requestedAt: '' },
    bonuses: [], latestOtp: null,
  },
  // Deposit flow (2026-10-07): 500 COMPLETED 20 min ago (approved), 300 PROCESSING (pending → ticket).
  {
    id: 'M205', accountId: 'ACC-205', fullName: 'Dep Test 5', username: 'depok01', phone: '+63917000005', email: null,
    status: 'active', brand: 'FTD', balance: 500,
    lastDeposit: { memberId: 'M205', amount: 500, status: 'credited', method: 'GCash', reference: null, requestedAt: '' },
    lastTransaction: { memberId: 'M205', kind: 'deposit' as const, amount: 500, status: 'completed', method: 'GCash', reference: null, requestedAt: '' },
    bonuses: [], latestOtp: null,
  },
  // Phone number as the USERNAME (owner 2026-10-14): pending withdrawal.
  {
    id: 'M206', accountId: 'ACC-206', fullName: 'Phone User 6', username: '09171230206', phone: '+639171230206', email: null,
    status: 'active', brand: 'ph-stub-1', balance: 0,
    lastDeposit: { memberId: 'M206', amount: 0, status: 'none', method: null, reference: null, requestedAt: '' },
    lastTransaction: { memberId: 'M206', kind: 'withdraw' as const, amount: 0, status: 'none', method: null, reference: null, requestedAt: '' },
    bonuses: [], latestOtp: null,
  },
  // Prod #42153 (2026-10-15): the bare-username reply the real model misread; pending withdrawal.
  {
    id: 'M207', accountId: 'ACC-207', fullName: 'WD Test 7', username: 'winmae02799567b19', phone: '+63917000007', email: null,
    status: 'active', brand: 'ph-stub-1', balance: 0,
    lastDeposit: { memberId: 'M207', amount: 0, status: 'none', method: null, reference: null, requestedAt: '' },
    lastTransaction: { memberId: 'M207', kind: 'withdraw' as const, amount: 0, status: 'none', method: null, reference: null, requestedAt: '' },
    bonuses: [], latestOtp: null,
  },
  // Missing WD (2026-10-07): latest withdrawal COMPLETED, member group VIP.
  {
    id: 'M204', accountId: 'ACC-204', fullName: 'WD Test 4', username: 'wdmissing01', phone: '+63917000004', email: null,
    status: 'active', brand: 'VIP', balance: 0,
    lastDeposit: { memberId: 'M204', amount: 0, status: 'none', method: null, reference: null, requestedAt: '' },
    lastTransaction: { memberId: 'M204', kind: 'withdraw' as const, amount: 0, status: 'none', method: null, reference: null, requestedAt: '' },
    bonuses: [], latestOtp: null,
  },
];

// Any-username member (staging, BO_MOCK_ANY_USERNAME=true — owner 2026-10-13).
// Testers type any username ("ferrari"); with only the fixtures above every
// one was "not found" → teammate, so the deposit / withdrawal TICKET flows
// could not be tried. With the flag, an unknown username is a member whose
// withdrawal is PENDING (→ WD DELAY ticket) and whose deposits of common
// receipt amounts are PROCESSING (→ DP NOT CREDITED ticket right after the
// receipt; any other amount → "no request" → QR code → ticket).
// Guard context: protects the "username not found" paths, which tests and
// prod rely on — so it is OFF unless the flag is set, and never touches the
// live PH adapter. Bypass for testing "not found" on staging: a username
// starting with "notfound" stays not found.
const ANY_PREFIX = 'MX:';
export const ANY_USERNAME_DEPOSIT_AMOUNTS = [50, 100, 150, 200, 250, 300, 500, 1000, 1500, 2000, 3000, 5000, 10000];
// Never under NODE_ENV=test: the suite loads staging's .env, and its "not found" cases must stay not found.
const anyUsernameOn = (): boolean => { try { const e = env(); return e.BO_MOCK_ANY_USERNAME && e.NODE_ENV !== 'test'; } catch { return false; } };
function anyUsernameFixture(username: string): Fixture {
  const id = `${ANY_PREFIX}${username.toLowerCase()}`;
  const none = { memberId: id, amount: 0, status: 'none', method: null, reference: null, requestedAt: '' };
  return {
    id, accountId: id, fullName: `Test ${username}`, username, phone: '', email: null,
    status: 'active', brand: 'FTD', balance: 0,
    lastDeposit: none, lastTransaction: { ...none, kind: 'deposit' as const }, bonuses: [], latestOtp: null,
  };
}

const CAPS: Record<BOCapability, CapabilityState> = {
  getMember: 'live',
  getRecentWithdrawals: 'live',
  getRecentDeposits: 'live',
  getBalance: 'live',
  getLastDeposit: 'live',
  getLastTransaction: 'live',
  getBonusStatus: 'live',
  getLatestOtp: 'live',
  resendOtp: 'off',
};

export class MockBoAdapter implements BOAdapter {
  readonly market: string;
  constructor(market = 'PH') {
    this.market = market;
  }
  capabilities(): Record<BOCapability, CapabilityState> {
    return { ...CAPS };
  }
  private find(q: MemberQuery): Fixture | undefined {
    const f = FIXTURES.find(
      (f) =>
        (q.username && f.username.toLowerCase() === q.username.toLowerCase()) ||
        (q.phone && normalizePhone(f.phone) === normalizePhone(q.phone)) ||
        (q.email && f.email?.toLowerCase() === q.email.toLowerCase()),
    );
    if (f || !q.username || /^notfound/i.test(q.username) || !anyUsernameOn()) return f;
    return anyUsernameFixture(q.username);
  }
  private byId(memberId: string): Fixture | undefined {
    const f = FIXTURES.find((x) => x.id === memberId);
    if (f || !memberId.startsWith(ANY_PREFIX) || !anyUsernameOn()) return f;
    return anyUsernameFixture(memberId.slice(ANY_PREFIX.length));
  }
  async getMember(q: MemberQuery): Promise<Result<Member>> {
    const f = this.find(q);
    if (!f) return { supported: false, reason: 'member not found' };
    // Keep `balance` on the member (mirrors live: balance is read from the member
    // record). Strip the mock-only sub-objects used by the other capabilities.
    const { lastDeposit: _d, lastTransaction: _t, bonuses: _z, latestOtp: _o, ...member } = f;
    return { supported: true, data: { ...member, currency: 'PHP' } };
  }
  async getBalance(memberId: string): Promise<Result<Balance>> {
    const f = this.byId(memberId);
    if (!f) return { supported: false, reason: 'member not found' };
    return { supported: true, data: { memberId, amount: f.balance, currency: 'PHP' } };
  }
  async getLastDeposit(memberId: string): Promise<Result<Deposit>> {
    const f = this.byId(memberId);
    if (!f) return { supported: false, reason: 'member not found' };
    return { supported: true, data: f.lastDeposit };
  }
  async getLastTransaction(memberId: string): Promise<Result<Transaction>> {
    const f = this.byId(memberId);
    if (!f) return { supported: false, reason: 'member not found' };
    return { supported: true, data: f.lastTransaction };
  }
  async getBonusStatus(memberId: string): Promise<Result<BonusStatus>> {
    const f = this.byId(memberId);
    if (!f) return { supported: false, reason: 'member not found' };
    return { supported: true, data: { memberId, active: f.bonuses.some((b) => b.status === 'active'), bonuses: f.bonuses } };
  }
  async getLatestOtp(scopeId: string): Promise<Result<OtpRead>> {
    // Live PH scopes OTP by the member's PHONE; match phone (or id/accountId).
    const f = FIXTURES.find(
      (x) => normalizePhone(x.phone) === normalizePhone(scopeId) || x.id === scopeId || x.accountId === scopeId,
    );
    if (!f) {
      // A sign-up OTP waiting on a phone that has no member yet (live BO: the
      // member row only exists after the sign-up OTP is verified).
      const pending = PENDING_SIGNUP_OTPS[normalizePhone(scopeId)];
      return pending ? { supported: true, data: pending } : { supported: false, reason: 'member not found' };
    }
    if (!f.latestOtp) return { supported: false, reason: 'no otp on record' };
    return { supported: true, data: f.latestOtp };
  }
  async getRecentWithdrawals(memberId: string): Promise<Result<Withdrawal[]>> {
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const w = (status: string, min: number, note: string | null, memo: string | null = null): Withdrawal =>
      ({ memberId, status, requestedAt: ago(min), note, memo, remark: null, rejectReason: null, method: 'gcash', orderRef: `MOCKFW${memberId}`, provider: 'apollopay', amount: 500 });
    const byId: Record<string, Withdrawal[]> = {
      M201: [w('pending', 3, null)],
      M240: [w('pending', 3, null)], // TKT-0612: would be a WD ticket without the group rule
      M202: [w('cancelled', 20, 'Member bank limit', 'Limitasyon ng miyembrong bangko')],
      M206: [w('pending', 3, null)],
      M207: [w('pending', 3, null)],
      M203: [w('cancelled', 15, 'Invalid Bank account detail', 'Mali ang bank account info ni member')],
      M1001: [w('completed', 600, null)],
      M204: [{ ...w('completed', 30, null), orderRef: 'MOCKFWM204A', amount: 500 }, { ...w('completed', 2 * 24 * 60, null), orderRef: 'MOCKFWM204B', amount: 1200 }],
    };
    if (!this.byId(memberId)) return { supported: false, reason: 'member not found' };
    if (memberId.startsWith(ANY_PREFIX)) return { supported: true, data: [{ ...w('pending', 3, null), orderRef: `MOCKFW${memberId.slice(ANY_PREFIX.length)}` }] };
    return { supported: true, data: byId[memberId] ?? [] };
  }
  async getRecentDeposits(memberId: string): Promise<Result<Withdrawal[]>> {
    if (!this.byId(memberId)) return { supported: false, reason: 'member not found' };
    if (memberId.startsWith(ANY_PREFIX)) {
      const u = memberId.slice(ANY_PREFIX.length);
      const at = new Date(Date.now() - 10 * 60_000).toISOString();
      return { supported: true, data: ANY_USERNAME_DEPOSIT_AMOUNTS.map((amount) => ({ memberId, status: 'processing', requestedAt: at, note: null, memo: null, remark: null, rejectReason: null, method: 'gcash', orderRef: `MOCKFD${u}${amount}`, provider: 'apollopay', amount })) };
    }
    const at = new Date(Date.now() - 25 * 60_000).toISOString();
    if (memberId === 'M205') return { supported: true, data: [{ memberId, status: 'processing', requestedAt: new Date(Date.now() - 10 * 60_000).toISOString(), note: null, memo: null, remark: null, rejectReason: null, method: 'gcash', orderRef: 'MOCKFD205P', provider: 'apollopay', amount: 300 }, { memberId, status: 'completed', requestedAt: new Date(Date.now() - 20 * 60_000).toISOString(), note: null, memo: null, remark: null, rejectReason: null, method: 'gcash', orderRef: 'MOCKFD205', provider: 'apollopay', amount: 500 }] };
    return { supported: true, data: memberId === 'M1001' ? [{ memberId, status: 'timeout', requestedAt: at, note: null, memo: null, remark: null, rejectReason: null, method: 'gcash', orderRef: 'MOCKFD1', provider: 'apollopay', amount: 500 }] : [] };
  }
  async resendOtp(_memberId: string): Promise<Result<OtpResult>> {
    return { supported: false, reason: 'capability resendOtp off' };
  }
}

export function normalizePhone(p: string | null | undefined): string {
  if (!p) return '';
  return p.replace(/[^0-9]/g, '').replace(/^0/, '63');
}
