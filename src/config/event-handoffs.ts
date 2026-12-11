// Promotions/events whose reward status only a human can check (e.g. Coin
// Catch: Event Control Panel + entry-time tracker, no BO endpoint). Naming one
// routes the customer to the username ask → teammate handoff, with the event's
// SOP attached as an agents-only note. Per-market JSON in config/; a market
// without a file simply has no events.
//
// Guard context (rule 4c): protects against the bot answering an event it has
// no data for from a DIFFERENT promo's chunk/image (live 2026-10-09, #36232:
// "coin catch bonus telegram" got the Mega Share Day image). False trigger: a
// message that merely mentions the event name ("is coin catch over?") also
// gets the username ask — acceptable, a teammate answers either way. Bypass:
// remove or narrow the event's `match` regex in the JSON.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = dirname(fileURLToPath(import.meta.url));
const Lang = z.object({ en: z.string(), tl: z.string() });
const EventSchema = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/),
  match: z.string(),
  topic: Lang,
  ask: Lang,
  agentNote: z.string(),
});
const FileSchema = z.object({ events: z.array(EventSchema) });
export type EventHandoff = z.infer<typeof EventSchema> & { re: RegExp };

// The pending intent stored while the username ask is open.
export const EVENT_INTENT_PREFIX = 'event_check:';

const cache = new Map<string, EventHandoff[]>();

export function eventHandoffs(market: string): EventHandoff[] {
  const key = market.toLowerCase();
  let list = cache.get(key);
  if (!list) {
    const path = join(__dirname, '..', '..', 'config', `event-handoffs-${key}.json`);
    list = existsSync(path)
      ? FileSchema.parse(JSON.parse(readFileSync(path, 'utf8'))).events.map((e) => ({ ...e, re: new RegExp(e.match, 'i') }))
      : [];
    cache.set(key, list);
  }
  return list;
}

export function matchEventHandoff(market: string, ...texts: Array<string | undefined>): EventHandoff | undefined {
  return eventHandoffs(market).find((e) => texts.some((t) => t && e.re.test(t)));
}

export function eventForIntent(market: string, intent: string): EventHandoff | undefined {
  if (!intent.startsWith(EVENT_INTENT_PREFIX)) return undefined;
  const id = intent.slice(EVENT_INTENT_PREFIX.length);
  return eventHandoffs(market).find((e) => e.id === id);
}
