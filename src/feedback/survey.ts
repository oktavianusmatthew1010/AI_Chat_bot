// Post-chat rating form ("surveyCard") per market (owner 2026-12-05: "untuk
// rate chat harusnya mengikuti pilihan tipe market, dan bisa dibuat custome").
//
// The card a chat shows = the company's FILING market's saved form
// (config_overrides.feedback_survey, edited in Settings › Form rating), else a
// default built from that market's business type (Markets › jenis usaha) and
// language. Before this, every market got one English casino set
// ("Gaming Experience", "Fast Deposit / Withdrawal").
//
// GUARD (rule 4c), sanitizeSurvey():
//   Protects: rating values stay excellent|good|average and resolved values
//   yes|no (CSAT score mapping, "already rated" gates and reports depend on
//   them); each shown optional question has 2–8 options; a bad saved form never
//   breaks the widget (resolveSurvey falls back to the default).
//   False trigger: an owner wanting a one-option list.
//   Bypass: clear that question's title — an empty title hides the question.
import { db } from '../db/pool.js';
import { getConfig } from '../config/store.js';
import { localLangFor } from '../pipeline/stages/market-lang.js';

export interface SurveyOption { value: string; icon: string; label: string }
export interface SurveyTitles { rating: string; resolved: string; feature: string; positive: string }
export interface SurveyCard {
  titles: SurveyTitles; submit: string; thanks: string;
  /** Widget notes around the card (not edited in Settings; follow the market language). */
  notes?: { rateOrClose: string; ended: string; closed: string; idleClosed: string; startNew: string; restarted: string; appLinks: string };
  ratingOptions: SurveyOption[]; resolvedOptions: SurveyOption[]; featureOptions: SurveyOption[]; positiveOptions: SurveyOption[];
}
export type SurveyLang = 'en' | 'id';
export type BizKind = 'casino' | 'shop' | 'fnb' | 'finance' | 'logistics' | 'travel' | 'topup' | 'general';

// Keep in step with BUSINESS_TYPES in admin/components/markets.tsx: the
// business description is "<name>, <suffix>"; '' = online casino.
const SUFFIX_KIND: Array<[string, BizKind]> = [
  ['a futures and forex brokerage', 'finance'], ['an investment, stock and crypto trading platform', 'finance'],
  ['a bank, fintech and digital payments company', 'finance'], ['a loans, financing and leasing company', 'finance'],
  ['an insurance company', 'finance'], ['an online shop (e-commerce)', 'shop'], ['a retail store chain', 'shop'],
  ['a restaurant and food & beverage business', 'fnb'], ['a travel, airline and hotel booking company', 'travel'],
  ['a logistics, courier and delivery company', 'logistics'], ['a video game and game top-up service', 'topup'],
];
export function businessKind(desc: string | null | undefined): BizKind {
  const d = (desc ?? '').trim();
  if (!d) return 'casino';
  return SUFFIX_KIND.find(([s]) => d.endsWith(`, ${s}`))?.[1] ?? 'general';
}

const o = (value: string, icon: string, label: string): SurveyOption => ({ value, icon, label });
const TEXT: Record<SurveyLang, { titles: SurveyTitles; submit: string; thanks: string; rating: string[]; resolved: string[]; positive: string[] }> = {
  en: {
    titles: { rating: 'How would you rate this chat?', resolved: 'Was your inquiry resolved today?', feature: 'Which feature do you enjoy the most?', positive: 'What made your experience positive?' },
    submit: 'Submit', thanks: 'Thanks for your feedback! 💛',
    rating: ['Excellent', 'Good', 'Average'], resolved: ['Yes', 'No'],
    positive: ['Quick assistance', 'Friendly interaction', 'Issue resolved', 'Easy-to-understand explanation', 'Felt valued as a customer'],
  },
  id: {
    titles: { rating: 'Bagaimana penilaian Anda untuk chat ini?', resolved: 'Apakah pertanyaan Anda terselesaikan hari ini?', feature: 'Apa yang paling Anda sukai dari layanan kami?', positive: 'Apa yang membuat pengalaman Anda menyenangkan?' },
    submit: 'Kirim', thanks: 'Terima kasih atas penilaian Anda! 💛',
    rating: ['Sangat baik', 'Baik', 'Cukup'], resolved: ['Ya', 'Tidak'],
    positive: ['Bantuan cepat', 'Ramah', 'Masalah terselesaikan', 'Penjelasan mudah dipahami', 'Merasa dihargai'],
  },
};
// "Which feature do you enjoy the most?" per business type: [value, icon, en, id].
const FEATURES: Record<BizKind, Array<[string, string, string, string]>> = {
  casino: [['fast_deposit_withdrawal', '💰', 'Fast Deposit / Withdrawal', 'Deposit / penarikan cepat'], ['gaming_experience', '🎰', 'Gaming Experience', 'Pengalaman bermain'],
    ['promotions_bonuses', '🎁', 'Promotions & Bonuses', 'Promo & bonus'], ['display_navigation', '🖼️', 'Display & Navigation', 'Tampilan & navigasi']],
  shop: [['fast_delivery', '🚚', 'Fast delivery', 'Pengiriman cepat'], ['product_quality', '📦', 'Product quality', 'Kualitas produk'],
    ['prices_promos', '🏷️', 'Prices & promos', 'Harga & promo'], ['easy_shopping', '🛒', 'Easy shopping', 'Kemudahan belanja']],
  fnb: [['food_taste', '🍽️', 'Food taste', 'Rasa makanan'], ['service', '🤝', 'Service', 'Pelayanan'],
    ['prices_promos', '🏷️', 'Prices & promos', 'Harga & promo'], ['delivery', '🛵', 'Delivery', 'Pesan antar']],
  finance: [['fast_deposit_withdrawal', '💰', 'Fast deposit / withdrawal', 'Deposit / penarikan cepat'], ['platform_app', '📱', 'Platform & app', 'Platform & aplikasi'],
    ['education_info', '📚', 'Education & info', 'Edukasi & info'], ['promotions', '🎁', 'Promotions', 'Promo']],
  logistics: [['delivery_speed', '🚚', 'Delivery speed', 'Kecepatan kirim'], ['tracking', '📍', 'Parcel tracking', 'Lacak paket'],
    ['prices', '🏷️', 'Prices', 'Harga'], ['courier_service', '🤝', 'Courier service', 'Pelayanan kurir']],
  travel: [['easy_booking', '🧾', 'Easy booking', 'Kemudahan booking'], ['prices', '🏷️', 'Prices', 'Harga'],
    ['destinations', '🗺️', 'Choice of destinations', 'Pilihan tujuan'], ['service', '🤝', 'Service', 'Pelayanan']],
  topup: [['fast_topup', '⚡', 'Fast top-up', 'Top-up cepat'], ['prices_promos', '🏷️', 'Prices & promos', 'Harga & promo'],
    ['payment_options', '💳', 'Payment options', 'Pilihan pembayaran'], ['easy_app', '📱', 'Easy to use', 'Mudah digunakan']],
  general: [['fast_service', '⚡', 'Fast service', 'Kecepatan layanan'], ['quality', '⭐', 'Product / service quality', 'Kualitas produk / layanan'],
    ['prices_promos', '🏷️', 'Prices & promos', 'Harga & promo'], ['easy_app', '📱', 'Easy to use', 'Kemudahan aplikasi']],
};
const RATING_VALUES = ['excellent', 'good', 'average'] as const;
const RATING_ICONS = ['🤩', '👍', '😊'];
const RESOLVED_VALUES = ['yes', 'no'] as const;
const POSITIVE_VALUES = ['quick_assistance', 'friendly_interaction', 'issue_resolved', 'easy_explanation', 'felt_valued'];
const POSITIVE_ICONS = ['⚡', '😊', '💯', '💬', '❤️'];

export function defaultSurvey(kind: BizKind, lang: SurveyLang): SurveyCard {
  const t = TEXT[lang];
  return {
    titles: { ...t.titles }, submit: t.submit, thanks: t.thanks,
    ratingOptions: RATING_VALUES.map((v, i) => o(v, RATING_ICONS[i]!, t.rating[i]!)),
    resolvedOptions: RESOLVED_VALUES.map((v, i) => o(v, i ? '❌' : '✅', t.resolved[i]!)),
    featureOptions: FEATURES[kind].map(([v, ic, en, id]) => o(v, ic, lang === 'id' ? id : en)),
    positiveOptions: POSITIVE_VALUES.map((v, i) => o(v, POSITIVE_ICONS[i]!, t.positive[i]!)),
  };
}

const str = (x: unknown, max: number): string => (typeof x === 'string' ? x.trim().slice(0, max) : '');
export const slugOf = (label: string): string =>
  label.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'option';
function cleanList(list: unknown): SurveyOption[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: SurveyOption[] = [];
  for (const x of list.slice(0, 8)) {
    const label = str((x as any)?.label, 60);
    if (!label) continue;
    let value = str((x as any)?.value, 40);
    if (!/^[a-z0-9_]{1,40}$/.test(value)) value = slugOf(label);
    let v = value, n = 2;
    while (seen.has(v)) v = `${value.slice(0, 37)}_${n++}`;
    seen.add(v);
    out.push({ value: v, icon: [...str((x as any)?.icon, 16)].slice(0, 2).join(''), label });
  }
  return out;
}
/** Fixed-value list (rating / resolved): only icon + label come from the input. */
function fixedList(list: unknown, values: readonly string[], base: SurveyOption[]): SurveyOption[] {
  const arr = Array.isArray(list) ? list : [];
  return values.map((v, i) => {
    const x = arr.find((y: any) => y?.value === v) ?? {};
    return { value: v, icon: [...str((x as any).icon, 16)].slice(0, 2).join('') || base[i]!.icon, label: str((x as any).label, 60) || base[i]!.label };
  });
}
/** Validates an admin-edited form (see GUARD above). `base` fills blanks. */
export function sanitizeSurvey(input: unknown, base: SurveyCard): { ok: true; card: SurveyCard } | { ok: false; reason: string } {
  if (!input || typeof input !== 'object') return { ok: false, reason: 'Form kosong.' };
  const i = input as any;
  const titles: SurveyTitles = {
    rating: str(i.titles?.rating, 120) || base.titles.rating,
    resolved: str(i.titles?.resolved, 120) || base.titles.resolved,
    feature: str(i.titles?.feature, 120),
    positive: str(i.titles?.positive, 120),
  };
  const featureOptions = titles.feature ? cleanList(i.featureOptions) : [];
  const positiveOptions = titles.positive ? cleanList(i.positiveOptions) : [];
  if (titles.feature && featureOptions.length < 2) return { ok: false, reason: `"${titles.feature}" butuh minimal 2 pilihan (atau kosongkan judulnya untuk menyembunyikan pertanyaan ini).` };
  if (titles.positive && positiveOptions.length < 2) return { ok: false, reason: `"${titles.positive}" butuh minimal 2 pilihan (atau kosongkan judulnya untuk menyembunyikan pertanyaan ini).` };
  return {
    ok: true,
    card: {
      titles, submit: str(i.submit, 30) || base.submit, thanks: str(i.thanks, 160) || base.thanks,
      ratingOptions: fixedList(i.ratingOptions, RATING_VALUES, base.ratingOptions),
      resolvedOptions: fixedList(i.resolvedOptions, RESOLVED_VALUES, base.resolvedOptions),
      featureOptions, positiveOptions,
    },
  };
}

/** The market a chat for `company` is filed under (falls back to the instance market). */
export async function companyMarket(market: string, company?: string | null): Promise<{ code: string; lang: string; desc: string } | null> {
  const r = (await (await db()).query<{ code: string; name: string; default_lang: string | null }>(
    `SELECT m.code, m.name, m.default_lang FROM markets m
      WHERE m.id = COALESCE(
        (SELECT c.market_id FROM companies c JOIN markets mk ON mk.id = c.market_id
          WHERE $2::text <> '' AND lower(c.name) = lower($2)
          ORDER BY (upper(mk.code) = upper($1)) DESC, (upper(COALESCE(mk.ai_market, '')) = upper($1)) DESC, c.id LIMIT 1),
        (SELECT id FROM markets WHERE upper(code) = upper($1)))`, [market, company ?? ''])).rows[0];
  if (!r) return null;
  const desc = await getConfig<string>(r.code, 'business_description').catch(() => null);
  return { code: r.code, lang: localLangFor(r.code, r.name, r.default_lang).code, desc: typeof desc === 'string' ? desc : '' };
}
/** Survey language: Indonesian markets → id; everything else (English, PH) → en, as before. */
export const surveyLangOf = (local: string): SurveyLang => (local === 'id' ? 'id' : 'en');

/** Default + saved form of a market (by market code). */
export async function marketSurvey(code: string, lang: string, desc: string): Promise<{ card: SurveyCard; base: SurveyCard; custom: boolean }> {
  const base = defaultSurvey(businessKind(desc), surveyLangOf(lang));
  const saved = await getConfig<unknown>(code, 'feedback_survey').catch(() => null);
  if (saved) {
    const s = sanitizeSurvey(saved, base);
    if (s.ok) return { card: s.card, base, custom: true };
  }
  return { card: base, base, custom: false };
}
/** A market's form by its code (admin: Settings editor, MTD report). */
export async function surveyForMarketCode(code: string): Promise<SurveyCard> {
  return (await marketSurveyByCode(code)).card;
}
export async function marketSurveyByCode(code: string): Promise<{ card: SurveyCard; base: SurveyCard; custom: boolean; lang: SurveyLang; kind: BizKind }> {
  const m = await companyMarket(code, null);
  const lang = surveyLangOf(m?.lang ?? 'en');
  const kind = businessKind(m?.desc);
  const r = await marketSurvey(m?.code ?? code.toUpperCase(), m?.lang ?? 'en', m?.desc ?? '');
  return { ...r, lang, kind };
}
/** The card a chat for `company` shows. */
// closed / idleClosed / startNew: JavaFX QA CLI-028 (2026-12-08) — the widget's
// own system lines were English ("auto-closed after 11m of no reply (simulated)").
const NOTES: Record<SurveyLang, { rateOrClose: string; ended: string; closed: string; idleClosed: string; startNew: string; restarted: string; appLinks: string }> = {
  en: { rateOrClose: 'Please rate this chat, or tap × again to close it.', ended: 'This chat has ended. Please rate our service.',
    closed: 'This chat has ended. Thank you for contacting us!', idleClosed: 'This chat was closed because there was no reply for a while.', startNew: 'Start a new chat', restarted: 'Your previous chat has ended. Starting a new chat.', appLinks: 'Get our app' },
  id: { rateOrClose: 'Mohon beri penilaian untuk chat ini, atau ketuk × lagi untuk menutupnya.', ended: 'Chat telah berakhir. Mohon beri penilaian Anda untuk layanan kami.',
    closed: 'Chat telah berakhir. Terima kasih telah menghubungi kami!', idleClosed: 'Chat ditutup karena tidak ada balasan dalam beberapa waktu.', startNew: 'Mulai chat baru', restarted: 'Chat sebelumnya telah berakhir. Memulai chat baru.', appLinks: 'Unduh aplikasi kami' },
};
export async function resolveSurvey(market: string, company?: string | null): Promise<SurveyCard> {
  const m = await companyMarket(market, company);
  if (!m) return { ...defaultSurvey('casino', 'en'), notes: NOTES.en };
  return { ...(await marketSurvey(m.code, m.lang, m.desc)).card, notes: NOTES[surveyLangOf(m.lang)] };
}
/** The label shown for a submitted value (null if the value is not on the card). */
export function optionLabel(list: SurveyOption[], value: string | null | undefined): string | null {
  if (!value) return null;
  return list.find((x) => x.value === value)?.label ?? null;
}

/** Idle nudge ("anything else?") in the market language. */
export const IDLE_FOLLOWUP: Record<SurveyLang, string> = {
  en: 'Thank you for contacting us! Is there anything else I can help you with?',
  id: 'Terima kasih telah menghubungi kami! Ada lagi yang bisa kami bantu?',
};
