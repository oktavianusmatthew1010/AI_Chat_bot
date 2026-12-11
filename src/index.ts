import dns from 'node:dns';
import net from 'node:net';
import { startServer } from './server.js';
import { logger } from './lib/logger.js';

// Outbound connect timeouts (QA 2026-12-08: per-brand Telegram bots never
// linked — every getMe / setWebhook / sendMessage failed with "fetch failed").
// Node's fetch gives each resolved address only 250 ms to connect before trying
// the next (Happy Eyeballs); from this host a TCP connect to api.telegram.org
// takes longer, and its IPv6 route is dead, so every attempt ended in
// ETIMEDOUT after ~256 ms while curl worked. 2.5 s per address (the value
// src/ingest/web-fetch.ts already uses) and IPv4 first fix it; a host that
// answers fast is unaffected.
net.setDefaultAutoSelectFamilyAttemptTimeout(2500);
dns.setDefaultResultOrder('ipv4first');

startServer().catch((err) => {
  logger.fatal({ err: String(err) }, 'boot failed');
  process.exit(1);
});
