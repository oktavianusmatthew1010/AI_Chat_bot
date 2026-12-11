// Mock LiveChat Agent Chat API server.
// Listens on :4040 and records every call the bot makes back.
// Used in the e2e test AND as a useful local sink during `npm run dev`.
import Fastify from 'fastify';
import { logger } from '../src/lib/logger.js';

interface Recorded {
  ts: string;
  action: string;
  body: unknown;
}

const recorded: Recorded[] = [];

export async function startMockLiveChat(port = 4040) {
  const app = Fastify({ logger: false });
  // upload_file is multipart — accept it without parsing (the body isn't needed).
  app.addContentTypeParser('multipart/form-data', (_req, payload, done) => { payload.resume(); payload.on('end', () => done(null, {})); });

  app.post<{ Params: { action: string } }>(
    '/v3.6/agent/action/:action',
    async (req, reply) => {
      const action = req.params.action;
      recorded.push({ ts: new Date().toISOString(), action, body: req.body });
      logger.info({ action, body: req.body }, '[mock-livechat] received');
      if (action === 'upload_file') {
        return reply.send({ url: `https://cdn.mock/${Math.random().toString(36).slice(2, 10)}.png` });
      }
      if (action === 'send_event') {
        return reply.send({ event_id: `MOCK-${Math.random().toString(36).slice(2, 10)}` });
      }
      return reply.send({});
    },
  );

  app.get('/__recorded', async () => recorded);
  app.delete('/__recorded', async () => {
    recorded.length = 0;
    return { cleared: true };
  });

  await app.listen({ port, host: '127.0.0.1' });
  return { app, recorded };
}

if (process.argv[1]?.endsWith('simulate-livechat-server.ts')) {
  startMockLiveChat().then(() => {
    logger.info({ port: 4040 }, '[mock-livechat] listening');
  });
}
