// Team → WhatsApp (owner 2026-12-02): every company links its OWN WhatsApp
// numbers — one or several ("1 company bisa add multiple wa no") — by scanning
// a QR code. Behind it: WAHA (self-hosted WhatsApp HTTP API).
//
// WAHA Core (free) serves ONE number per container, so each number gets its
// own small container — `aics-waha-n<number id>`, bridge network, published on
// 127.0.0.1:<3400+id> only (never public — WAHA ignores its own bind-host
// setting under host networking, verified 2026-12-02), engine NOWEB (no
// Chromium, ~260 MB measured), sessions persisted in .waha/n<id>/. The
// container calls our webhook via host.docker.internal:3000/whatsapp/webhook/n/<id>,
// signed with that number's HMAC key. Numbers linked before multi-number keep
// their `aics-waha-c<company>` container + /webhook/c/<company> route.
//
// GUARD (rule 4c): the docker command is built from integers + fixed strings
// only (no user text — the label never reaches the shell) — protects against
// command injection. Falsely triggers: never. If Docker is missing / ukidev is
// not in the docker group, connecting fails with that reason instead of a
// stack trace. Bypass: set whatsapp_numbers.url to a WAHA server you run
// yourself (WAHA Plus / another host) and container to NULL — then no
// container is started for that number.
//
// GUARD (rule 4c): at most WAHA_MAX_NUMBERS containers on this server (default
// 4 — each takes ~260 MB and the server has ~1.3 GB free, measured
// 2026-12-02). Protects the AI backend / DB from being starved of memory.
// Falsely triggers when the server gets more RAM. Bypass: raise
// WAHA_MAX_NUMBERS in .env (and re-create the process).
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { db } from '../db/pool.js';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { WahaClient } from '../connectors/whatsapp/client.js';
import { waNumberById, waNumbersOfCompany, _clearWaConfigCache, type WaNumberConfig } from '../connectors/whatsapp/config.js';

const run = promisify(execFile);
export const WAHA_IMAGE = 'devlikeapro/waha';
export const wahaPort = (numberId: number) => 3400 + numberId;
export const wahaContainer = (numberId: number) => `aics-waha-n${numberId}`;
// Our own containers reach this server through Docker's host gateway; a WAHA
// server set by hand uses WAHA_WEBHOOK_BASE.
const CONTAINER_WEBHOOK_BASE = 'http://host.docker.internal:3000';
const clean = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/WHATSAPP_API_KEY=\S+/g, 'WHATSAPP_API_KEY=***').slice(0, 240);
const CONTAINER_RE = /^aics-waha-[cn]\d+$/;

/** `docker …` — directly, or through `sg docker` when this process predates the docker group. */
async function docker(args: string[], timeoutMs = 180_000): Promise<string> {
  try {
    return (await run('docker', args, { timeout: timeoutMs })).stdout.trim();
  } catch (err) {
    const msg = String((err as { stderr?: string }).stderr ?? err);
    if (/ENOENT/.test(String(err))) throw new Error('Docker belum terpasang di server (lihat docs/whatsapp-waha.md).');
    if (!/permission denied/i.test(msg)) throw err;
    // Only integers / fixed tokens are in args (see GUARD above), so quoting is plain.
    const cmd = ['docker', ...args.map((a) => `'${a.replace(/'/g, '')}'`)].join(' ');
    try { return (await run('sg', ['docker', '-c', cmd], { timeout: timeoutMs })).stdout.trim(); }
    catch { throw new Error('User ukidev belum punya akses Docker (jalankan: usermod -aG docker ukidev).'); }
  }
}

async function containerState(name: string): Promise<'running' | 'stopped' | 'missing'> {
  try {
    const s = await docker(['inspect', '-f', '{{.State.Running}}', name], 15_000);
    return s === 'true' ? 'running' : 'stopped';
  } catch { return 'missing'; }
}

/** Starts (or creates) the number's WAHA container and waits until its API answers. */
async function ensureContainer(numberId: number): Promise<{ url: string; container: string }> {
  const key = env().WAHA_API_KEY;
  if (!key) throw new Error('WAHA_API_KEY belum diisi di .env.');
  const port = wahaPort(numberId);
  const name = wahaContainer(numberId);
  const url = `http://127.0.0.1:${port}`;
  const state = await containerState(name);
  if (state === 'stopped') await docker(['start', name]);
  if (state === 'missing') {
    const dir = resolve(process.cwd(), '.waha', `n${numberId}`);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    await docker([
      'run', '-d', '--name', name, '--restart', 'unless-stopped',
      '-p', `127.0.0.1:${port}:3000`, '--add-host', 'host.docker.internal:host-gateway',
      '--memory', '512m',
      '-e', `WHATSAPP_API_KEY=${key.replace(/[^A-Za-z0-9_-]/g, '')}`,
      '-e', 'WHATSAPP_DEFAULT_ENGINE=NOWEB', '-e', 'WHATSAPP_RESTART_ALL_SESSIONS=True',
      '-e', `WAHA_BASE_URL=${url}`, '-e', 'WAHA_PRINT_QR=False',
      '-v', `${dir}:/app/.sessions`,
      WAHA_IMAGE,
    ], 600_000);
  }
  await waitForWaha(url, name);
  return { url, container: name };
}
async function waitForWaha(url: string, name: string): Promise<void> {
  const c = new WahaClient('default', env().WAHA_API_KEY, url);
  for (let i = 0; i < 60; i++) {
    try { await c.version(); return; } catch { await new Promise((r) => setTimeout(r, 2000)); }
  }
  throw new Error('WAHA tidak merespons setelah 2 menit (cek: docker logs ' + name + ').');
}

export interface WhatsAppNumber {
  id: number;
  label: string | null;
  enabled: boolean;
  /** WAHA session status: STOPPED / STARTING / SCAN_QR_CODE / WORKING / FAILED / OFFLINE. */
  status: string | null;
  /** The linked number + WhatsApp name ("62812… (Toko A)"). */
  me: string | null;
  error?: string;
}
export interface CompanyWhatsApp { id: number; name: string; numbers: WhatsAppNumber[] }

/** One number's live state (asks its WAHA; persists a changed status / number). */
async function liveState(c: WaNumberConfig): Promise<WhatsAppNumber> {
  const row: WhatsAppNumber = { id: c.id, label: c.label, enabled: c.enabled, status: c.status, me: c.me };
  if (!c.url) return row;
  try {
    const s = await new WahaClient(c.session, undefined, c.url).getSession();
    row.status = s?.status ?? 'STOPPED';
    if (s?.me?.id) row.me = `${s.me.id.split('@')[0]}${s.me.pushName ? ` (${s.me.pushName})` : ''}`;
    if (row.status !== c.status || (row.me && row.me !== c.me)) {
      await (await db()).query('UPDATE whatsapp_numbers SET status = $2, me = $3 WHERE id = $1', [c.id, row.status, row.me]);
      _clearWaConfigCache();
    }
  } catch (err) { row.status = 'OFFLINE'; row.error = clean(err); }
  return row;
}

async function marketOf(market: string): Promise<{ id: number; code: string } | null> {
  return (await (await db()).query<{ id: number; code: string }>('SELECT id, code FROM markets WHERE upper(code) = upper($1)', [market])).rows[0] ?? null;
}
/** The number, only when its company is in this market (else null). */
async function numberInMarket(market: string, numberId: number): Promise<WaNumberConfig | null> {
  if (!Number.isInteger(numberId) || numberId <= 0) return null;
  const c = await waNumberById(numberId);
  return c && c.marketCode.toUpperCase() === market.toUpperCase() ? c : null;
}

export async function listCompanyWhatsApp(market: string): Promise<{ market: string; max: number; used: number; companies: CompanyWhatsApp[] } | null> {
  const m = await marketOf(market);
  if (!m) return null;
  const rows = (await (await db()).query<{ id: number; name: string }>('SELECT id, name FROM companies WHERE market_id = $1 ORDER BY name', [m.id])).rows;
  const companies: CompanyWhatsApp[] = [];
  for (const r of rows) {
    const numbers: WhatsAppNumber[] = [];
    for (const n of await waNumbersOfCompany(r.id)) numbers.push(await liveState(n));
    companies.push({ id: r.id, name: r.name, numbers });
  }
  return { market: m.code, max: env().WAHA_MAX_NUMBERS, used: await containersInUse(), companies };
}

export async function whatsAppNumber(market: string, numberId: number): Promise<WhatsAppNumber | null> {
  const c = await numberInMarket(market, numberId);
  return c ? liveState(c) : null;
}

async function containersInUse(): Promise<number> {
  return Number((await (await db()).query<{ n: string }>('SELECT count(*) n FROM whatsapp_numbers WHERE container IS NOT NULL')).rows[0]?.n ?? 0);
}

/** "+ Tambah nomor": a new number row for the company, then connect it (QR ready to scan). */
export async function addCompanyWhatsAppNumber(market: string, companyId: number, label: string | null): Promise<{ ok: true; number: WhatsAppNumber } | { ok: false; reason: string }> {
  const m = await marketOf(market);
  if (!m || !Number.isInteger(companyId)) return { ok: false, reason: 'company not found' };
  const conn = await db();
  const co = (await conn.query<{ id: number }>('SELECT id FROM companies WHERE id = $1 AND market_id = $2', [companyId, m.id])).rows[0];
  if (!co) return { ok: false, reason: 'company not found' };
  const max = env().WAHA_MAX_NUMBERS;
  if ((await containersInUse()) >= max) {
    return { ok: false, reason: `Batas ${max} nomor WhatsApp di server ini sudah tercapai (tiap nomor ±260 MB RAM). Putuskan nomor yang tidak dipakai, atau naikkan WAHA_MAX_NUMBERS jika RAM server ditambah.` };
  }
  const cleanLabel = (label ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || null;
  const id = (await conn.query<{ id: number }>(
    'INSERT INTO whatsapp_numbers (company_id, label, webhook_secret, enabled, status) VALUES ($1, $2, $3, TRUE, $4) RETURNING id',
    [companyId, cleanLabel, randomBytes(32).toString('hex'), 'STARTING'],
  )).rows[0]!.id;
  // The container is reserved now, so two quick clicks can't both pass the limit.
  await conn.query('UPDATE whatsapp_numbers SET container = $2, url = $3 WHERE id = $1', [id, wahaContainer(id), `http://127.0.0.1:${wahaPort(id)}`]);
  _clearWaConfigCache();
  logger.info({ companyId, numberId: id }, 'whatsapp: number added');
  const r = await connectWhatsAppNumber(market, id);
  return r.ok ? { ok: true, number: r.number } : r;
}

/** "Hubungkan / tampilkan QR": container up, session (re)started with the signed webhook. */
export async function connectWhatsAppNumber(market: string, numberId: number): Promise<{ ok: true; number: WhatsAppNumber } | { ok: false; reason: string }> {
  const c = await numberInMarket(market, numberId);
  if (!c) return { ok: false, reason: 'number not found' };
  const conn = await db();
  try {
    let url = c.url;
    let webhook: string;
    if (c.container && CONTAINER_RE.test(c.container)) {
      if (c.legacy) {
        // Linked before multi-number: its own container + route stay as they were.
        if ((await containerState(c.container)) === 'stopped') await docker(['start', c.container]);
        if (!url) throw new Error('number has no WAHA url');
        await waitForWaha(url, c.container);
        webhook = `${CONTAINER_WEBHOOK_BASE}/whatsapp/webhook/c/${c.companyId}`;
      } else {
        url = (await ensureContainer(c.id)).url;
        webhook = `${CONTAINER_WEBHOOK_BASE}/whatsapp/webhook/n/${c.id}`;
      }
    } else {
      if (!url) throw new Error('number has no WAHA url');
      webhook = `${env().WAHA_WEBHOOK_BASE.replace(/\/+$/, '')}/whatsapp/webhook/n/${c.id}`;
    }
    await conn.query('UPDATE whatsapp_numbers SET url = $2, enabled = TRUE WHERE id = $1', [c.id, url]);
    _clearWaConfigCache();
    const s = await new WahaClient(c.session, undefined, url).startSession(webhook, c.secret);
    await conn.query('UPDATE whatsapp_numbers SET status = $2 WHERE id = $1', [c.id, s.status]);
    _clearWaConfigCache();
    logger.info({ companyId: c.companyId, numberId: c.id, status: s.status }, 'whatsapp: session started');
    return { ok: true, number: (await whatsAppNumber(market, c.id))! };
  } catch (err) {
    await conn.query("UPDATE whatsapp_numbers SET status = 'FAILED' WHERE id = $1", [c.id]).catch(() => {});
    _clearWaConfigCache();
    logger.warn({ numberId: c.id, err: clean(err) }, 'whatsapp: connect failed');
    return { ok: false, reason: clean(err) };
  }
}

/** The QR to scan (PNG), while the session waits for it. */
export async function whatsAppNumberQr(market: string, numberId: number): Promise<Buffer | null> {
  const c = await numberInMarket(market, numberId);
  if (!c?.url) return null;
  return new WahaClient(c.session, undefined, c.url).qrPng().catch(() => null);
}

export async function updateWhatsAppNumber(market: string, numberId: number, patch: { enabled?: boolean; label?: string | null }): Promise<boolean> {
  const c = await numberInMarket(market, numberId);
  if (!c) return false;
  const label = patch.label === undefined ? c.label : ((patch.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || null);
  const enabled = patch.enabled === undefined ? c.enabled : !!patch.enabled;
  await (await db()).query('UPDATE whatsapp_numbers SET enabled = $2, label = $3 WHERE id = $1', [numberId, enabled, label]);
  _clearWaConfigCache();
  return true;
}

/** "Hapus nomor": logs the number out of WhatsApp, removes its container (folder kept) and its row. */
export async function removeWhatsAppNumber(market: string, numberId: number): Promise<{ ok: boolean; reason?: string }> {
  const c = await numberInMarket(market, numberId);
  if (!c) return { ok: false, reason: 'number not found' };
  if (c.url) await new WahaClient(c.session, undefined, c.url).logout().catch(() => {});
  if (c.container && CONTAINER_RE.test(c.container)) await docker(['rm', '-f', c.container], 60_000).catch(() => {});
  await (await db()).query('DELETE FROM whatsapp_numbers WHERE id = $1', [numberId]);
  if (c.legacy) await (await db()).query("UPDATE companies SET wa_session = NULL, wa_enabled = FALSE, wa_status = 'STOPPED', wa_me = NULL, wa_url = NULL WHERE id = $1", [c.companyId]).catch(() => {});
  _clearWaConfigCache();
  logger.info({ companyId: c.companyId, numberId }, 'whatsapp: number removed');
  return { ok: true };
}
