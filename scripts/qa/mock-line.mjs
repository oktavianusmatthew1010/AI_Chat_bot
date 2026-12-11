// Stand-in LINE Messaging API for STAGING (owner 2026-11-11: everything
// outside is mocked on staging). Listens on 127.0.0.1:4047 (MOCK_LINE_PORT; 4045 is a port fetch() refuses),
// answers what src/connectors/line/client.ts calls, and appends every call to
// logs/mock-line.jsonl so a test can read what the bot "sent" on LINE.
// Content downloads return a 1×1 PNG. Never forwards anything to LINE.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const logFile = path.join(root, 'logs', 'mock-line.jsonl');
fs.mkdirSync(path.dirname(logFile), { recursive: true });
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a7e40000000049454e44ae426082', 'hex');
const port = Number(process.env.MOCK_LINE_PORT || 4047);

http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 2_000_000) req.destroy(); });
  req.on('end', () => {
    const url = req.url ?? '';
    let body;
    try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw.slice(0, 500); }
    // The bearer token is never written to the log.
    fs.appendFileSync(logFile, JSON.stringify({ at: new Date().toISOString(), method: req.method, path: url, body }) + '\n');
    if (/\/v2\/bot\/message\/[^/]+\/content$/.test(url)) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG); }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (url === '/v2/bot/info') return res.end(JSON.stringify({ userId: 'Umockbot', basicId: '@mock-th', displayName: 'TH LINE (staging mock)' }));
    if (url === '/v2/bot/channel/webhook/endpoint' && req.method === 'GET') return res.end(JSON.stringify({ endpoint: mockState.endpoint ?? '', active: true }));
    if (url === '/v2/bot/channel/webhook/endpoint' && req.method === 'PUT') { mockState.endpoint = body?.endpoint; return res.end('{}'); }
    if (url.startsWith('/v2/bot/profile/')) return res.end(JSON.stringify({ displayName: 'Staging Member' }));
    res.end('{}');
  });
}).listen(port, '127.0.0.1', () => console.log(`mock LINE API on 127.0.0.1:${port}, log ${logFile}`));
const mockState = { endpoint: undefined };
