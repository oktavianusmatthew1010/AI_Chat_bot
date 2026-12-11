// Posts a realistic LiveChat incoming_event webhook at the local server.
// Usage:
//   npm run sim -- --market PH --text "Hi, deposit not credited"
//   npm run sim -- --market PH --text "Test"  --chat-id ABC --thread-id XYZ
import { env } from '../src/config/env.js';

interface Args {
  market: string;
  text: string;
  chatId?: string;
  threadId?: string;
  eventId?: string;
}

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  const out: Partial<Args> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a === '--market') { out.market = v; i++; }
    else if (a === '--text') { out.text = v; i++; }
    else if (a === '--chat-id') { out.chatId = v; i++; }
    else if (a === '--thread-id') { out.threadId = v; i++; }
    else if (a === '--event-id') { out.eventId = v; i++; }
  }
  if (!out.market || !out.text) {
    console.error('usage: sim -- --market <CODE> --text "<message>" [--chat-id X --thread-id Y --event-id Z]');
    process.exit(2);
  }
  return out as Args;
}

async function main(): Promise<void> {
  const args = parseArgs();
  const e = env();
  const market = args.market.toUpperCase();
  const secret = market === 'PH' ? e.LIVECHAT_WEBHOOK_SECRET_PH : 'phase1-stub-secret';
  const nonce = args.eventId ?? `EV-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const payload = {
    webhook_id: 'wh-sim',
    secret_key: secret,
    action: 'incoming_event',
    organization_id: 'org-sim-uuid',
    payload: {
      chat_id: args.chatId ?? `CHAT-${Date.now()}`,
      thread_id: args.threadId ?? `TH-${Date.now()}`,
      event: {
        id: nonce,
        type: 'message',
        author_id: 'sim-customer@example.com',
        created_at: new Date().toISOString(),
        text: args.text,
        visibility: 'all',
      },
    },
  };

  const url = `http://127.0.0.1:${e.PORT}/livechat/webhook/${market}`;
  const t0 = Date.now();
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const dt = Date.now() - t0;
  const text = await r.text();
  console.log(`POST ${url} → ${r.status} (${dt} ms)  event_id=${nonce}`);
  console.log(text);
  if (!r.ok) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
