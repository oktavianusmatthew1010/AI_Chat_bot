// Bridges Postgres NOTIFY 'aics_traffic' (migration 080: a message, handoff,
// assignment, close, supervise …) to the console's event stream, so every open
// dashboard refreshes its chat list at once instead of on its next 5–15 s poll
// (owner 2026-10-19: new chats / handovers showed ~5 s late).
//
// One dedicated pg connection (LISTEN can't share the pool). Notifications are
// batched for FLUSH_MS, so a burst (message + handoff + assignment of one
// handoff) is one push and every tab refetches at most ~4×/s.
// Guard context: if the LISTEN connection drops, it reconnects after
// RECONNECT_MS; meanwhile the consoles' own polls still refresh them — a
// lost push is only slower, never wrong. No DATABASE_URL (pglite dev/test) →
// not started; polls only.
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { publishTraffic } from './agent-events.js';

const CHANNEL = 'aics_traffic';
const FLUSH_MS = 250;
const RECONNECT_MS = 3_000;

let started = false;
const pending = new Set<number>();
let flushTimer: NodeJS.Timeout | null = null;

function queue(convId: number): void {
  if (Number.isFinite(convId)) pending.add(convId);
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    const ids = [...pending];
    pending.clear();
    publishTraffic(ids);
  }, FLUSH_MS);
}

export function startTrafficNotify(): void {
  const url = env().DATABASE_URL;
  if (started || !url) return;
  started = true;
  const connect = async (): Promise<void> => {
    const { Client } = await import('pg');
    const client = new Client({ connectionString: url });
    let retried = false;
    const retry = (err: unknown) => {
      if (retried) return;
      retried = true;
      logger.warn({ err: String(err) }, 'traffic notify: LISTEN connection lost; reconnecting');
      client.end().catch(() => {});
      setTimeout(() => void connect(), RECONNECT_MS).unref();
    };
    client.on('error', retry);
    client.on('end', () => retry('connection ended'));
    client.on('notification', (n) => { if (n.channel === CHANNEL) queue(Number(n.payload)); });
    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
      logger.info('traffic notify: listening');
    } catch (err) {
      retry(err);
    }
  };
  void connect();
}
