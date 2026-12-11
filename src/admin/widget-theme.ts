// Plugin design per company (owner 2026-11-23: "design plugin-nya sesuai
// color tone customer"). Stored in companies.widget_theme; read by the public
// widget (/chatbot/theme → chatbotPluginJs applyTheme) and edited on the
// Companies page (🔌 Plugin & API).
//
// GUARD (rule 4c): every field is validated to a closed shape — colours must
// be #rrggbb, the font one of FONTS, texts plain and short. The theme is
// injected into the customer's own website as CSS variables / textContent, so
// nothing free-form (url(), expressions, HTML) can ever reach it.
// False trigger: a colour typed as "red" or "#f00" — the editor's colour picker
// always sends #rrggbb.
import { db } from '../db/pool.js';

export const FONTS = ['system', 'inter', 'poppins', 'roboto', 'nunito', 'georgia'] as const;
export interface WidgetTheme {
  primaryColor: string;           // buttons, launcher, customer bubbles
  headerStyle: 'brand' | 'light'; // brand = header in the primary colour
  position: 'right' | 'left';
  radius: number;                 // chat window corner radius, 0–24 px
  launcherText: string;           // floating button text ('' = icon only)
  title: string;                  // header title ('' = "<Company> Support")
  subtitle: string;               // header subtitle
  font: typeof FONTS[number];
  prechatForm: boolean;           // ask name / email / account no. before each new chat (UAT QA-CLI-036)
  /** App download links shown when a chat ends (JavaFX QA ADM-010); '' = not shown. */
  playStoreUrl: string;
  appStoreUrl: string;
}
export const DEFAULT_THEME: WidgetTheme = {
  primaryColor: '#4f46e5', headerStyle: 'light', position: 'right', radius: 12,
  launcherText: 'Chat with us', title: '', subtitle: '', font: 'system', prechatForm: false,
  playStoreUrl: '', appStoreUrl: '',
};
// App links (ADM-010) GUARD: https on the official store host only — the link
// is put into the customer's page. False trigger: a short/redirect link
// (onelink, bit.ly) is refused; bypass: paste the store's own URL.
const STORE_HOST = { playStoreUrl: 'play.google.com', appStoreUrl: 'apps.apple.com' } as const;
export function cleanStoreUrl(v: unknown, host: string): string | null {
  if (v === '' || v == null) return '';
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'https:' && u.hostname === host && v.trim().length <= 300 ? u.toString() : null;
  } catch { return null; }
}

const HEX = /^#[0-9a-f]{6}$/i;
const cleanText = (v: unknown, max: number): string | null =>
  typeof v === 'string' ? v.replace(/[<>\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max) : null;

export function validateTheme(input: unknown): { ok: true; theme: WidgetTheme } | { ok: false; reason: string } {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const t: WidgetTheme = { ...DEFAULT_THEME };
  if (o.primaryColor !== undefined) {
    if (typeof o.primaryColor !== 'string' || !HEX.test(o.primaryColor)) return { ok: false, reason: 'Primary colour must be #rrggbb.' };
    t.primaryColor = o.primaryColor.toLowerCase();
  }
  if (o.headerStyle !== undefined) {
    if (o.headerStyle !== 'brand' && o.headerStyle !== 'light') return { ok: false, reason: 'Header style must be brand or light.' };
    t.headerStyle = o.headerStyle;
  }
  if (o.position !== undefined) {
    if (o.position !== 'right' && o.position !== 'left') return { ok: false, reason: 'Position must be right or left.' };
    t.position = o.position;
  }
  if (o.radius !== undefined) {
    const r = Number(o.radius);
    if (!Number.isFinite(r) || r < 0 || r > 24) return { ok: false, reason: 'Corner radius must be 0–24.' };
    t.radius = Math.round(r);
  }
  if (o.font !== undefined) {
    if (!FONTS.includes(o.font as typeof FONTS[number])) return { ok: false, reason: 'Unknown font.' };
    t.font = o.font as typeof FONTS[number];
  }
  if (o.prechatForm !== undefined) t.prechatForm = o.prechatForm === true;
  for (const k of ['playStoreUrl', 'appStoreUrl'] as const) {
    if (o[k] === undefined) continue;
    const v = cleanStoreUrl(o[k], STORE_HOST[k]);
    if (v === null) return { ok: false, reason: `Link ${k === 'playStoreUrl' ? 'Play Store' : 'App Store'} harus https://${STORE_HOST[k]}/…` };
    t[k] = v;
  }
  for (const [k, max] of [['launcherText', 30], ['title', 40], ['subtitle', 60]] as const) {
    if (o[k] !== undefined) {
      const v = cleanText(o[k], max);
      if (v === null) return { ok: false, reason: `${k} must be text.` };
      t[k] = v;
    }
  }
  return { ok: true, theme: t };
}

async function companyId(market: string, company: string): Promise<number | null> {
  const r = await (await db()).query<{ id: number }>(
    `SELECT c.id FROM companies c JOIN markets m ON m.id = c.market_id
      WHERE (upper(m.code) = upper($1) OR upper(COALESCE(m.ai_market, '')) = upper($1)) AND lower(c.name) = lower($2)
      ORDER BY (upper(m.code) = upper($1)) DESC LIMIT 1`, [market, company]);
  return r.rows[0]?.id ?? null;
}

export async function getWidgetTheme(market: string, company: string | null | undefined): Promise<WidgetTheme> {
  if (!company) return DEFAULT_THEME;
  const r = await (await db()).query<{ t: unknown }>(
    `SELECT c.widget_theme t FROM companies c JOIN markets m ON m.id = c.market_id
      WHERE (upper(m.code) = upper($1) OR upper(COALESCE(m.ai_market, '')) = upper($1)) AND lower(c.name) = lower($2)
      ORDER BY (upper(m.code) = upper($1)) DESC LIMIT 1`, [market, company]).catch(() => ({ rows: [] as Array<{ t: unknown }> }));
  const v = validateTheme(r.rows[0]?.t ?? {});
  return v.ok ? v.theme : DEFAULT_THEME;
}

export async function saveWidgetTheme(market: string, company: string, input: unknown): Promise<{ ok: true; theme: WidgetTheme } | { ok: false; reason: string }> {
  const v = validateTheme(input);
  if (!v.ok) return v;
  const id = await companyId(market, company);
  if (id == null) return { ok: false, reason: `Unknown company ${company}.` };
  await (await db()).query('UPDATE companies SET widget_theme = $2 WHERE id = $1', [id, JSON.stringify(v.theme)]);
  return v;
}

export { companyId as widgetCompanyId };
