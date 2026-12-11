import { expect, test } from 'vitest';
import { consoleAttachments } from '../../src/admin/reports.js';
import { normalizeIncomingEvent } from '../../src/connectors/livechat/normalize.js';

test('console attachment URLs: CDN passes through, inline/kb go via the proxy, Telegram links never reach the browser', () => {
  const out = consoleAttachments('PH', 7, 42, [
    { type: 'image/png', url: 'https://cdn.files-text.com/x/image.png', filename: 'image.png' },
    { type: 'image/png', url: 'data:image/png;base64,AAAA' },
    { type: 'image/png', url: 'kb-media:9', filename: 'guide.png' },
    { type: 'image', url: 'https://api.telegram.org/file/bot123:SECRET/photos/file_0.jpg' },
  ]);
  expect(out).toEqual([
    { type: 'image/png', url: 'https://cdn.files-text.com/x/image.png', filename: 'image.png' },
    { type: 'image/png', url: '/admin/api/markets/PH/conversation/7/attachment/42/1' },
    { type: 'image/png', url: '/admin/api/markets/PH/conversation/7/attachment/42/2', filename: 'guide.png' },
  ]);
  expect(JSON.stringify(out)).not.toContain('SECRET');
});

test('a customer PDF is kept as a file for the agent, never handed to vision as an image', () => {
  const n = normalizeIncomingEvent({
    webhook_id: 'w', secret_key: 's', action: 'incoming_event', organization_id: 'o',
    payload: { chat_id: 'c1', thread_id: 't1', event: { id: 'e1', type: 'file', author_id: 'cust', created_at: '2026-09-24T00:00:00Z', url: 'https://cdn.files-text.com/x/receipt.pdf', name: 'receipt.pdf', content_type: 'application/pdf' } },
  } as never);
  expect(n?.attachments).toBeUndefined();
  expect(n?.files).toEqual([{ type: 'application/pdf', url: 'https://cdn.files-text.com/x/receipt.pdf', filename: 'receipt.pdf' }]);
});
