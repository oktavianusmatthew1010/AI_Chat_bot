// ReqAI auto-fix queue (docs/reqai-auto-fix.md, owner 2026-10-30).
// syncReqAiTickets(): every 5 min, Open tickets on "Chat Bot AI CS Platform"
// assigned to us go into reqai_tickets as 'queued' (once; later sightings only
// refresh reqai_status / last_seen_at). The Claude Code worker takes them one
// at a time with claimNextReqAiTicket() and records the outcome with
// finishReqAiTicket(). Paused (config reqai_autofix_paused) → nothing is claimed.
// Guard context: protects against working a ticket twice (claim is atomic and
// only one 'working' row may exist) and against tickets outside the owner's
// scope (reqAiInScope). False trigger: a ticket re-opened in ReqAI after we
// resolved it stays 'resolved' here → it is re-queued when its ReqAI status is
// Open again after we finished (see below).
import { db } from '../db/pool.js';
import { env } from '../config/env.js';
import { getConfig, setConfig } from '../config/store.js';
import { logger } from '../lib/logger.js';
import { listTickets, reqAiCapabilities, type ReqAiTicket } from '../connectors/reqai/client.js';
import { parseReqAiReport, reqAiHtmlToText, reqAiInScope } from '../connectors/reqai/parse.js';

const PAUSE_KEY = 'reqai_autofix_paused';
const CONFIG_MARKET = 'PH';

export async function reqAiPaused(): Promise<boolean> {
  return (await getConfig<boolean>(CONFIG_MARKET, PAUSE_KEY)) === true;
}
export async function setReqAiPaused(paused: boolean, by: string): Promise<void> {
  await setConfig(CONFIG_MARKET, PAUSE_KEY, paused, by);
}

export interface SyncResult { capability: 'live' | 'off'; seen: number; inScope: number; queued: number; requeued: number; dropped?: number; error?: string }

/** Pull the ticket list into the queue. Off (no list endpoint) → nothing, no error. */
export async function syncReqAiTickets(fetchList: () => ReturnType<typeof listTickets> = listTickets): Promise<SyncResult> {
  if (reqAiCapabilities().listTickets === 'off' && fetchList === listTickets) return { capability: 'off', seen: 0, inScope: 0, queued: 0, requeued: 0 };
  const r = await fetchList();
  if (!r.ok) return { capability: 'live', seen: 0, inScope: 0, queued: 0, requeued: 0, error: `${r.status} ${r.error}` };
  const e = env();
  const mine = r.data.filter((t) => reqAiInScope(t, e.REQAI_PROJECT_TITLE, e.REQAI_ASSIGNEE_ID));
  const conn = await db();
  let queued = 0, requeued = 0;
  for (const t of mine) {
    const rep = parseReqAiReport(t.title, t.description);
    const ins = await conn.query(
      `INSERT INTO reqai_tickets (id, code, title, description, chat_id, brand, ticket_type, priority, reqai_status, reqai_created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE SET reqai_status = EXCLUDED.reqai_status, last_seen_at = now()
       RETURNING (xmax = 0) AS inserted, state, finished_at`,
      [t.id, t.code ?? null, t.title.slice(0, 500), reqAiHtmlToText(t.description).slice(0, 8000), rep.chatId, rep.brand, t.type ?? null, t.priority ?? null, t.status, t.createdAt ?? null],
    );
    const row = ins.rows[0] as { inserted: boolean; state: string; finished_at: Date | null } | undefined;
    if (row?.inserted) { queued++; continue; }
    // Re-opened in ReqAI after we finished it → work it again.
    if (row && ['resolved', 'rolled_back'].includes(row.state) && row.finished_at && (!t.updatedAt || new Date(t.updatedAt) > row.finished_at)) {
      await conn.query(`UPDATE reqai_tickets SET state = 'queued', note = 'Re-opened in ReqAI', started_at = NULL, finished_at = NULL WHERE id = $1`, [t.id]);
      requeued++;
    }
  }
  // Queued but already Resolved / Closed (or moved out of scope) in ReqAI —
  // e.g. handled by hand → leave the queue, never worked again.
  const inScope = new Set(mine.map((t) => t.id));
  const byId = new Map(r.data.map((t) => [t.id, t]));
  let dropped = 0;
  const waiting = (await conn.query<{ id: string }>(`SELECT id FROM reqai_tickets WHERE state = 'queued'`)).rows;
  for (const { id } of waiting) {
    const t = byId.get(id);
    if (!t || inScope.has(id)) continue;
    await conn.query(
      `UPDATE reqai_tickets SET state = 'resolved', reqai_status = $2, note = $3, finished_at = now() WHERE id = $1 AND state = 'queued'`,
      [id, t.status, `Already ${t.status} in ReqAI — not worked again`]);
    dropped++;
  }
  return { capability: 'live', seen: r.data.length, inScope: mine.length, queued, requeued, dropped };
}

export interface QueueRow {
  id: string; code: string | null; title: string; description: string; chatId: number | null; brand: string | null;
  state: string; attempts: number; version: string | null; commitSha: string | null; note: string | null;
  reqaiStatus: string; firstSeenAt: string; startedAt: string | null; finishedAt: string | null;
}
const COLS = `id, code, title, description, chat_id "chatId", brand, state, attempts, version, commit_sha "commitSha", note, reqai_status "reqaiStatus",
  first_seen_at "firstSeenAt", started_at "startedAt", finished_at "finishedAt"`;

export async function reqAiQueue(limit = 100): Promise<QueueRow[]> {
  return (await (await db()).query<QueueRow>(`SELECT ${COLS} FROM reqai_tickets ORDER BY first_seen_at DESC LIMIT $1`, [limit])).rows;
}

/** The oldest queued ticket → 'working' (one at a time). null when paused, busy or empty. */
export async function claimNextReqAiTicket(): Promise<QueueRow | null> {
  if (await reqAiPaused()) return null;
  const conn = await db();
  // A ticket left 'working' for 3 h (the worker died) goes back to the queue.
  await conn.query(`UPDATE reqai_tickets SET state = 'queued', note = 'Worker timed out — retried' WHERE state = 'working' AND started_at < now() - interval '3 hours'`);
  const r = await conn.query<QueueRow>(
    `UPDATE reqai_tickets SET state = 'working', attempts = attempts + 1, started_at = now()
      WHERE id = (SELECT id FROM reqai_tickets WHERE state = 'queued' AND NOT EXISTS (SELECT 1 FROM reqai_tickets w WHERE w.state = 'working')
                  ORDER BY first_seen_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING ${COLS}`,
  );
  return r.rows[0] ?? null;
}

export async function finishReqAiTicket(id: string, state: 'resolved' | 'needs_human' | 'rolled_back' | 'skipped', f: { version?: string; commitSha?: string; note?: string } = {}): Promise<boolean> {
  const r = await (await db()).query(
    `UPDATE reqai_tickets SET state = $2, version = COALESCE($3, version), commit_sha = COALESCE($4, commit_sha), note = COALESCE($5, note), finished_at = now() WHERE id = $1`,
    [id, state, f.version ?? null, f.commitSha ?? null, f.note ?? null],
  );
  return (r.rowCount ?? 0) > 0;
}

/** The 5-minute timer body: sync, log only when something happened. */
export async function runReqAiSync(): Promise<void> {
  try {
    const r = await syncReqAiTickets();
    if (r.error) logger.warn(r, 'ReqAI sync failed');
    else if (r.queued || r.requeued) logger.info(r, 'ReqAI sync: new tickets queued');
  } catch (err) {
    logger.warn({ err: String(err).slice(0, 200) }, 'ReqAI sync error');
  }
}
