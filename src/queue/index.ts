// In-process job queue with bounded CONCURRENCY and PER-KEY serialization. The
// pipeline is I/O-bound (waiting on LLM HTTP calls), so running many jobs in
// parallel multiplies throughput. BUT two messages from the SAME conversation
// must be processed one-at-a-time and in order — otherwise a faster later
// message can reply before an earlier one, and both would read conversation
// state (history, language lock) before the other has persisted its turn.
// So: different conversations run in parallel up to QUEUE_CONCURRENCY; jobs that
// share a `key` (the chat id) run strictly FIFO.
// Phase: swap to BullMQ+Redis when we need cross-process durability.
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';

type Handler = (payload: any) => Promise<void>;

interface Job {
  name: string;
  payload: any;
  tries: number;
  key?: string; // serialization key; jobs with the same key never run concurrently
  urgent?: boolean; // may start past the concurrency cap (still FIFO per key)
}

const handlers = new Map<string, Handler>();
const buffer: Job[] = [];
const runningKeys = new Set<string>();
let inFlight = 0;

// Live concurrency: a dashboard override (refreshed every few seconds) takes
// precedence over the env default, so it can be tuned without a restart.
let liveConcurrency = 0;
let liveAt = 0;
function concurrency(): number {
  return liveConcurrency > 0 ? liveConcurrency : env().QUEUE_CONCURRENCY;
}
// Called periodically by the server to refresh the override.
export function setLiveConcurrency(n: number | null): void {
  liveConcurrency = n && n > 0 ? n : 0;
  liveAt = Date.now();
  pump();
}
export function queueStats(): { depth: number; inFlight: number; concurrency: number } {
  void liveAt;
  return { depth: buffer.length, inFlight, concurrency: concurrency() };
}

export function registerHandler(name: string, fn: Handler): void {
  handlers.set(name, fn);
}

// `key` serializes jobs for the same conversation (pass the chat id). Omit for
// jobs that may run fully in parallel.
// `urgent` (owner 2026-10-19: handoff speed): a "Yes, Live Agent" click or a
// "live agent" message must not wait behind other chats' 3–6 s AI turns when
// all QUEUE_CONCURRENCY slots are busy. Such jobs are cheap (DB + one LiveChat
// call) and may start past the cap; per-chat order still holds. Guard
// context: protects FRT. False trigger: a burst of urgent jobs runs a few over
// the cap — bounded by how many customers ask for a human at the same moment.
export function enqueue(name: string, payload: unknown, key?: string, opts: { urgent?: boolean } = {}): void {
  buffer.push({ name, payload, tries: 0, key, urgent: opts.urgent });
  pump();
}

// Start as many jobs as the concurrency budget allows, skipping any job whose
// key is currently running (so at most one job per conversation is in flight).
// A completion pumps again so the pool stays full and blocked keys get their
// turn as soon as the running same-key job finishes.
function pump(): void {
  let i = 0;
  while (i < buffer.length) {
    const job = buffer[i]!;
    // Same-conversation job already running → leave it queued, try a later job
    // for a DIFFERENT conversation. At the cap only urgent jobs may start.
    if ((job.key && runningKeys.has(job.key)) || (inFlight >= concurrency() && !job.urgent)) { i++; continue; }
    buffer.splice(i, 1); // take this job (do NOT advance i — list shifted left)
    const fn = handlers.get(job.name);
    if (!fn) { logger.warn({ job: job.name }, 'no handler for job; dropping'); continue; }
    inFlight++;
    if (job.key) runningKeys.add(job.key);
    void runJob(fn, job);
  }
}

async function runJob(fn: Handler, job: Job): Promise<void> {
  try {
    await fn(job.payload);
  } catch (err) {
    job.tries += 1;
    logger.error({ job: job.name, tries: job.tries, err: String(err) }, 'job failed');
    if (job.tries < 3) {
      const backoffMs = 200 * 2 ** (job.tries - 1);
      setTimeout(() => {
        buffer.push(job); // retry preserves the key so ordering still holds
        pump();
      }, backoffMs);
    }
  } finally {
    inFlight--;
    if (job.key) runningKeys.delete(job.key);
    pump();
  }
}

// Test helper: resolve when the queue is fully drained.
export async function flushQueue(): Promise<void> {
  const start = Date.now();
  while (buffer.length > 0 || inFlight > 0) {
    if (Date.now() - start > 30_000) throw new Error('flushQueue timeout');
    await new Promise((r) => setTimeout(r, 25));
  }
}

export function queueDepth(): number {
  return buffer.length + inFlight;
}
