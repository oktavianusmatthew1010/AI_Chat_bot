// WAHA (WhatsApp HTTP API, https://waha.devlike.pro) webhook + REST shapes —
// only the fields this connector reads. Owner 2026-12-02.
export interface WahaMedia { url?: string | null; mimetype?: string | null; filename?: string | null; error?: unknown }
export interface WahaMessagePayload {
  id: string;
  timestamp?: number;
  from: string;
  fromMe?: boolean;
  /** Who sent a fromMe message: 'api' = this platform, 'app' = the linked phone. */
  source?: string;
  to?: string;
  body?: string | null;
  hasMedia?: boolean;
  media?: WahaMedia | null;
  /** WAHA puts the sender's push name here (engine-dependent). */
  _data?: { notifyName?: string; pushName?: string } & Record<string, unknown>;
}
export interface WahaSessionStatusPayload { status: string }
export interface WahaWebhookBody {
  id?: string;
  event: string;
  session: string;
  me?: { id?: string; pushName?: string } | null;
  payload: WahaMessagePayload | WahaSessionStatusPayload | Record<string, unknown>;
}
export interface WahaSession {
  name: string;
  status: 'STOPPED' | 'STARTING' | 'SCAN_QR_CODE' | 'WORKING' | 'FAILED' | string;
  me?: { id?: string; pushName?: string } | null;
}
