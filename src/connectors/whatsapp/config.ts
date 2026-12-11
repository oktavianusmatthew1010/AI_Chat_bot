// WhatsApp (WAHA) numbers — table whatsapp_numbers (migration 115). A company
// can link several numbers; each is one WAHA session, webhook
// /whatsapp/webhook/n/<number id> (legacy per-company numbers keep
// /whatsapp/webhook/c/<company id>). Cached briefly so a busy chat doesn't hit
// the DB on every send. The HMAC secret is never logged or returned by the API.
import { getConfig } from '../../config/store.js';
import { db } from '../../db/pool.js';
import { WahaClient } from './client.js';
import { waCompanyIdOf, waNumberIdOf } from './normalize.js';

export interface WaNumberConfig {
  id: number;
  companyId: number;
  company: string;
  marketId: number;
  marketCode: string;
  label: string | null;
  session: string;
  secret: string;
  enabled: boolean;
  me: string | null;
  status: string | null;
  /** The WAHA server of this number (its own container, or one set by hand). */
  url: string | null;
  /** Docker container we manage for it (null = a WAHA server we don't run). */
  container: string | null;
  /** Linked before multi-number (container aics-waha-c<company>): chat keys without n<id>. */
  legacy: boolean;
}

interface Row { id: number; company_id: number; name: string; market_id: number; code: string; label: string | null; session: string; webhook_secret: string; enabled: boolean; me: string | null; status: string | null; url: string | null; container: string | null }
const SELECT = `SELECT w.id, w.company_id, c.name, c.market_id, m.code, w.label, w.session, w.webhook_secret, w.enabled, w.me, w.status, w.url, w.container
                  FROM whatsapp_numbers w JOIN companies c ON c.id = w.company_id JOIN markets m ON m.id = c.market_id`;
const toCfg = (r: Row): WaNumberConfig => ({
  id: r.id, companyId: r.company_id, company: r.name, marketId: r.market_id, marketCode: r.code, label: r.label,
  session: r.session, secret: r.webhook_secret, enabled: !!r.enabled, me: r.me, status: r.status, url: r.url,
  container: r.container, legacy: r.container === `aics-waha-c${r.company_id}`,
});

const cache = new Map<string, { at: number; cfg: WaNumberConfig | null }>();
const TTL_MS = 30_000;
async function cached(key: string, load: () => Promise<WaNumberConfig | null>): Promise<WaNumberConfig | null> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.cfg;
  const cfg = await load();
  cache.set(key, { at: Date.now(), cfg });
  return cfg;
}

export function waNumberById(id: number): Promise<WaNumberConfig | null> {
  return cached(`n${id}`, async () => {
    const r = (await (await db()).query<Row>(`${SELECT} WHERE w.id = $1`, [id])).rows[0];
    return r ? toCfg(r) : null;
  });
}
/** The number linked with the old per-company layout (webhook /c/<id>, keys without n<id>). */
export function waLegacyNumberOf(companyId: number): Promise<WaNumberConfig | null> {
  return cached(`c${companyId}`, async () => {
    const r = (await (await db()).query<Row>(`${SELECT} WHERE w.company_id = $1 AND w.container = $2 ORDER BY w.id LIMIT 1`, [companyId, `aics-waha-c${companyId}`])).rows[0];
    return r ? toCfg(r) : null;
  });
}
export async function waNumbersOfCompany(companyId: number): Promise<WaNumberConfig[]> {
  return (await (await db()).query<Row>(`${SELECT} WHERE w.company_id = $1 ORDER BY w.id`, [companyId])).rows.map(toCfg);
}
export function _clearWaConfigCache(): void { cache.clear(); }

/** The number a WhatsApp chat is on (wa:<m>:<c>:n<id>:<waId>, or the legacy wa:<m>:<c>:<waId>). */
export async function waNumberForChat(chatKey: string): Promise<WaNumberConfig | null> {
  const n = waNumberIdOf(chatKey);
  if (n != null) return waNumberById(n);
  const c = waCompanyIdOf(chatKey);
  return c == null ? null : waLegacyNumberOf(c);
}
/** The WAHA client for a WhatsApp chat (null = its number was removed). */
export async function waClientForChat(chatKey: string): Promise<WahaClient | null> {
  const c = await waNumberForChat(chatKey);
  return c?.url ? waClientFor(c) : null;
}
export function waClientFor(c: Pick<WaNumberConfig, 'session' | 'url'>): WahaClient {
  return new WahaClient(c.session || 'default', undefined, c.url ?? undefined);
}

export async function waFeatureEnabled(market: string, key: 'wa_ask_contact' | 'wa_feedback_survey'): Promise<boolean> {
  return (await getConfig<boolean>(market, key)) ?? (market === 'JAVA' || market === 'JAVAFX');
}
