// Paspor Stempel (owner 2026-12-13, scripts/AICS_Gamification.md §5) — pure,
// deterministic rules. No LLM decides a stamp, a voucher or eligibility.
//
// Stamps come from a DAILY STAMP CODE the merchant hands out (owner choice
// 2026-12-13: BO / POS are not connected, so a transaction cannot be checked).
// GUARD (rule 4c) — stamp abuse: one stamp per passport per local day (DB
// UNIQUE), wrong codes capped per customer per day (guessing), mission window
// from join date, participant quota. Protects the voucher budget. False
// trigger: a customer who really bought twice in one day gets one stamp
// (intended by the spec). Bypass: the admin raises the target / window, or
// grants a stamp from the dashboard.

export const PASSPORT_SCREENS = ['welcome', 'terms', 'play', 'success', 'voucher', 'redeemed', 'ended'] as const;
export type PassportScreen = (typeof PASSPORT_SCREENS)[number];

export interface ThemeColors { background: string; text: string; accent: string }
export const THEMES: Record<string, ThemeColors & { label: string; use: string }> = {
  heritage: { label: 'Heritage', use: 'Kopi, hotel, loyalitas', background: '#103B39', text: '#FCFAF3', accent: '#DCC18E' },
  atelier: { label: 'Atelier', use: 'Fashion, kecantikan, retail', background: '#F6F1E9', text: '#302822', accent: '#884B39' },
  midnight: { label: 'Midnight', use: 'Teknologi, membership', background: '#101827', text: '#F3F6FA', accent: '#87C9C3' },
};

export interface LogoCfg { assetId: number | null; darkAssetId?: number | null; alignment: 'left' | 'center' | 'right'; widthPx: number; visible: boolean }
export interface ScreenCfg {
  title: string; body: string; cta: string;
  heroAssetId?: number | null; focus?: [number, number]; overlay?: number; showLogo?: boolean;
  /** Per-screen colour overrides (screen > campaign > brand > template). */
  colors?: Partial<ThemeColors>;
}
export interface StampCfg { label: string; assetId: number | null }
export interface PassportConfig {
  template: 'stamp_passport';
  themeKey: string;
  theme: ThemeColors;
  logo: LogoCfg;
  backgroundAssetId: number | null;
  stamps: StampCfg[];
  screens: Record<PassportScreen, ScreenCfg>;
  rules: { target: number; dailyLimit: 1; durationDays: number; participantLimit: number | null; minimumNote: string };
  reward: { title: string; valueNote: string; validDays: number; imageAssetId: number | null };
}

export const DEFAULT_SCREENS: Record<PassportScreen, ScreenCfg> = {
  welcome: { title: 'Tiga kunjungan, satu hadiah', body: 'Kumpulkan {target} stempel untuk mendapat {hadiah}.', cta: 'Lihat syarat', showLogo: true, focus: [0.5, 0.5], overlay: 0.35 },
  terms: { title: 'Cara bermain', body: '{syarat}\nMasukkan kode stempel dari kasir. Satu stempel setiap hari, selama {durasi} hari sejak bergabung.', cta: 'Mulai paspor', showLogo: true },
  play: { title: 'Paspor kamu', body: '{jumlah} dari {target} stempel terkumpul. Lengkapi sebelum {batas_misi}.', cta: 'Masukkan kode', showLogo: true },
  success: { title: 'Paspor lengkap!', body: '{hadiah} sudah tersedia. Gunakan sebelum {batas_voucher}.', cta: 'Buka voucher', showLogo: true },
  voucher: { title: 'Voucher kamu', body: 'Tunjukkan kode ini ke kasir. Berlaku sampai {batas_voucher}, sekali pakai.', cta: 'Kembali ke chat', showLogo: true },
  redeemed: { title: 'Voucher sudah dipakai', body: 'Voucher dipakai pada {waktu_tukar}.', cta: 'Kembali ke chat', showLogo: true },
  ended: { title: 'Misi berakhir', body: 'Periode paspor ini sudah selesai. Kamu mengumpulkan {jumlah} dari {target} stempel.', cta: 'Kembali ke chat', showLogo: true },
};

export function defaultPassportConfig(): PassportConfig {
  return {
    template: 'stamp_passport', themeKey: 'heritage', theme: { ...pickTheme('heritage') },
    logo: { assetId: null, darkAssetId: null, alignment: 'left', widthPx: 112, visible: true },
    backgroundAssetId: null,
    stamps: [{ label: 'Lereng', assetId: null }, { label: 'Biji', assetId: null }, { label: 'Seduh', assetId: null }],
    screens: structuredClone(DEFAULT_SCREENS),
    rules: { target: 3, dailyLimit: 1, durationDays: 14, participantLimit: 200, minimumNote: 'Belanja minimal Rp35.000 per kunjungan.' },
    reward: { title: 'Voucher Rp15.000', valueNote: 'Untuk transaksi berikutnya minimal Rp35.000. Tidak dapat digabung.', validDays: 7, imageAssetId: null },
  };
}
function pickTheme(k: string): ThemeColors { const t = THEMES[k] ?? THEMES.heritage!; return { background: t.background, text: t.text, accent: t.accent }; }

// ── validation (dashboard input) ─────────────────────────────────────────────
const HEX = /^#[0-9a-fA-F]{6}$/;
const s = (v: unknown, max: number, d = '') => (typeof v === 'string' ? v.trim().slice(0, max) : d);
const n = (v: unknown, lo: number, hi: number, d: number) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.floor(Number(v)))) : d);
const assetRef = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
const color = (v: unknown, d: string) => (typeof v === 'string' && HEX.test(v) ? v.toUpperCase() : d);

/** Every asset id the config points at (checked against the market's own assets by the caller). */
export function assetIdsOf(c: PassportConfig): number[] {
  const ids = [c.logo.assetId, c.logo.darkAssetId ?? null, c.backgroundAssetId, c.reward.imageAssetId, ...c.stamps.map((x) => x.assetId),
    ...PASSPORT_SCREENS.map((k) => c.screens[k]?.heroAssetId ?? null)];
  return [...new Set(ids.filter((x): x is number => typeof x === 'number'))];
}

export function validatePassportConfig(raw: unknown): { ok: true; config: PassportConfig } | { ok: false; reason: string } {
  const d = defaultPassportConfig();
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const themeKey = typeof c.themeKey === 'string' && (THEMES[c.themeKey] || c.themeKey === 'custom') ? c.themeKey : d.themeKey;
  const base = themeKey === 'custom' ? d.theme : pickTheme(themeKey);
  const theme: ThemeColors = { background: color(c.theme?.background, base.background), text: color(c.theme?.text, base.text), accent: color(c.theme?.accent, base.accent) };
  const logo: LogoCfg = {
    assetId: assetRef(c.logo?.assetId), darkAssetId: assetRef(c.logo?.darkAssetId),
    alignment: (['left', 'center', 'right'] as const).find((a) => a === c.logo?.alignment) ?? 'left',
    widthPx: n(c.logo?.widthPx, 64, 160, 112), visible: c.logo?.visible !== false,
  };
  const stampsIn = Array.isArray(c.stamps) ? c.stamps : d.stamps;
  const stamps: StampCfg[] = stampsIn.slice(0, 10).map((x: any, i: number) => ({ label: s(x?.label, 24) || `Stempel ${i + 1}`, assetId: assetRef(x?.assetId) }));
  const target = n(c.rules?.target, 2, 10, stamps.length || 3);
  while (stamps.length < target) stamps.push({ label: `Stempel ${stamps.length + 1}`, assetId: null });
  stamps.length = target;
  const screens = {} as Record<PassportScreen, ScreenCfg>;
  for (const k of PASSPORT_SCREENS) {
    const x = c.screens?.[k] ?? {};
    const df = DEFAULT_SCREENS[k];
    const colors: Partial<ThemeColors> = {};
    for (const ck of ['background', 'text', 'accent'] as const) if (typeof x.colors?.[ck] === 'string' && HEX.test(x.colors[ck])) colors[ck] = x.colors[ck].toUpperCase();
    const fx = Array.isArray(x.focus) && x.focus.length === 2 ? [Math.min(1, Math.max(0, Number(x.focus[0]) || 0)), Math.min(1, Math.max(0, Number(x.focus[1]) || 0))] as [number, number] : df.focus;
    screens[k] = {
      title: s(x.title, 80) || df.title, body: s(x.body, 400) || df.body, cta: s(x.cta, 30) || df.cta,
      heroAssetId: assetRef(x.heroAssetId), ...(fx ? { focus: fx } : {}),
      overlay: n(Math.round(Number(x.overlay ?? df.overlay ?? 0) * 100), 0, 90, 0) / 100,
      showLogo: x.showLogo !== false, ...(Object.keys(colors).length ? { colors } : {}),
    };
  }
  const durationDays = n(c.rules?.durationDays, 1, 365, d.rules.durationDays);
  const pl = c.rules?.participantLimit;
  const participantLimit = pl === null || pl === '' || pl === undefined ? null : n(pl, 1, 1_000_000, 200);
  const reward = {
    title: s(c.reward?.title, 80) || d.reward.title, valueNote: s(c.reward?.valueNote, 300),
    validDays: n(c.reward?.validDays, 1, 365, d.reward.validDays), imageAssetId: assetRef(c.reward?.imageAssetId),
  };
  return { ok: true, config: {
    template: 'stamp_passport', themeKey, theme, logo, backgroundAssetId: assetRef(c.backgroundAssetId), stamps, screens,
    rules: { target, dailyLimit: 1, durationDays, participantLimit, minimumNote: s(c.rules?.minimumNote, 200) },
    reward,
  } };
}

// ── value layering (spec §3: screen > campaign > brand default > template) ───
export type ValueSource = 'screen' | 'campaign' | 'brand' | 'template';
export function resolveColor(key: keyof ThemeColors, screen: ScreenCfg | undefined, campaign: Partial<ThemeColors> | undefined, brand: Partial<ThemeColors> | null | undefined, template: ThemeColors): { value: string; source: ValueSource } {
  if (screen?.colors?.[key]) return { value: screen.colors[key]!, source: 'screen' };
  if (campaign?.[key]) return { value: campaign[key]!, source: 'campaign' };
  if (brand?.[key]) return { value: brand[key]!, source: 'brand' };
  return { value: template[key], source: 'template' };
}

// ── contrast (WCAG 2.x, spec §4: ≥ 4.5:1 for body text) ─────────────────────
function lum(hex: string): number {
  const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
}
export function contrastRatio(a: string, b: string): number {
  if (!HEX.test(a) || !HEX.test(b)) return 1;
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return Math.round(((x! + 0.05) / (y! + 0.05)) * 100) / 100;
}
/** Readable text on a background: the theme text if ≥ 4.5:1, else black or white (whichever is higher). */
export function readableOn(bg: string, preferred: string): string {
  if (contrastRatio(bg, preferred) >= 4.5) return preferred;
  return contrastRatio(bg, '#000000') >= contrastRatio(bg, '#FFFFFF') ? '#111111' : '#FFFFFF';
}

// ── the passport state machine ───────────────────────────────────────────────
export interface PassportState {
  joinedDate: string; // local YYYY-MM-DD
  expiresAt: string;  // ISO
  stampDates: string[]; // local dates, unique
  completedAt: string | null;
  voucherUsedAt: string | null;
}
export type StampVerdict =
  | { ok: true; count: number; completed: boolean }
  | { ok: false; reason: 'same-day' | 'expired' | 'completed' };
export function stampDecision(p: PassportState, today: string, now: Date, target: number): StampVerdict {
  if (p.completedAt) return { ok: false, reason: 'completed' };
  if (now.getTime() > new Date(p.expiresAt).getTime()) return { ok: false, reason: 'expired' };
  if (p.stampDates.includes(today)) return { ok: false, reason: 'same-day' };
  const count = p.stampDates.length + 1;
  return { ok: true, count, completed: count >= target };
}
/** Mission end: joinedAt + durationDays (end of that local day is NOT used — a plain 24 h × N window, shown to the customer). */
export function missionEnd(joinedAt: Date, durationDays: number): Date { return new Date(joinedAt.getTime() + durationDays * 86_400_000); }

export function screenFor(p: PassportState | null, now: Date, voucher: { usedAt: string | null } | null): PassportScreen {
  if (!p) return 'welcome';
  if (p.completedAt) return voucher?.usedAt ? 'redeemed' : 'voucher';
  if (now.getTime() > new Date(p.expiresAt).getTime()) return 'ended';
  return 'play';
}

// ── stamp codes ──────────────────────────────────────────────────────────────
export const STAMP_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const WRONG_CODE_DAILY_LIMIT = 5;
/** "STEMPEL K7Q2M" / "stamp k7q2m" / a bare 5-char code with a digit → the code. */
export function stampCodeCandidate(norm: string): { code: string; explicit: boolean } | null {
  const m = /^(?:STEMPEL|STAMP|STEMPEL KODE|KODE STEMPEL)\s+([A-Z0-9]{4,8})$/.exec(norm);
  if (m) return { code: m[1]!, explicit: true };
  if (/^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{5}$/.test(norm) && /\d/.test(norm) && /[A-Z]/.test(norm)) return { code: norm, explicit: false };
  return null;
}
export function isPlayCommand(norm: string): boolean { return /^(MAIN|MAIN PASPOR|PASPOR|PASPOR SAYA|BUKA PASPOR|PLAY)$/.test(norm); }
export function isProgressCommand(norm: string): boolean { return /^(PROGRES|PROGRESS|PROGRES SAYA|CEK PROGRES|STEMPEL SAYA|CEK STEMPEL)$/.test(norm); }

// ── text variables ───────────────────────────────────────────────────────────
export function fillVars(t: string, v: Record<string, string | number>): string {
  return t.replace(/\{([a-z_]+)\}/g, (all, k: string) => (k in v ? String(v[k]) : all));
}
export function fmtDate(iso: string | null | undefined, tz: string): string {
  if (!iso) return '-';
  return new Intl.DateTimeFormat('id-ID', { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));
}
