import { describe, it, expect } from 'vitest';
import { normalizeWahaMessage, WA_MEDIA_PREFIX, MEDIA_UNAVAILABLE_TYPE } from '../../src/connectors/whatsapp/normalize.js';
import { attachmentRendersInline } from '../../src/admin/reports.js';

const base = { id: 'ABC', from: '6281234567@c.us', fromMe: false, timestamp: 1765000000 } as any;
describe('WhatsApp customer media (JavaFX QA ADMWA-014)', () => {
  it('keeps a voice note as an audio file', () => {
    const n = normalizeWahaMessage({ ...base, body: '', hasMedia: true, media: { mimetype: 'audio/ogg; codecs=opus', url: 'http://waha/api/files/x.oga' } }, 3, 10, 10)!;
    expect(n.files).toEqual([{ type: 'audio/ogg', url: `${WA_MEDIA_PREFIX}http://waha/api/files/x.oga`, filename: 'voice-note.ogg' }]);
  });
  it('keeps any other document', () => {
    const n = normalizeWahaMessage({ ...base, body: '', hasMedia: true, media: { mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', url: 'http://waha/api/files/y.docx', filename: 'KTP.docx' } }, 3, 10, 10)!;
    expect(n.files?.[0]?.filename).toBe('KTP.docx');
  });
  it('media without a URL becomes a not-received marker instead of nothing', () => {
    const n = normalizeWahaMessage({ ...base, body: '', hasMedia: true, media: { mimetype: 'image/jpeg' } }, 3, 10, 10)!;
    expect(n.files).toEqual([{ type: MEDIA_UNAVAILABLE_TYPE, url: '', filename: 'image' }]);
  });
  it('voice notes play inline in the console', () => {
    expect(attachmentRendersInline('audio/ogg', Buffer.from('OggS'))).toBe(true);
    expect(attachmentRendersInline('text/html', Buffer.from('<html>'))).toBe(false);
  });
});

import { waAltPhone } from '../../src/connectors/whatsapp/normalize.js';
describe('real number behind a hidden @lid sender (JavaFX QA ADMWA-016)', () => {
  it('reads remoteJidAlt / senderPn', () => {
    expect(waAltPhone({ from: '123456789012345@lid', _data: { key: { remoteJidAlt: '6281234567890@s.whatsapp.net' } } })).toBe('+6281234567890');
    expect(waAltPhone({ from: '123456789012345@lid', _data: { key: { senderPn: '6281234567890@s.whatsapp.net' } } })).toBe('+6281234567890');
  });
  it('null when absent or not a lid chat', () => {
    expect(waAltPhone({ from: '123456789012345@lid', _data: { key: {} } })).toBeNull();
    expect(waAltPhone({ from: '6281234567890@c.us', _data: { key: { remoteJidAlt: '1@lid' } } })).toBeNull();
  });
});

it('keeps document uploads with a missing MIME type, and preserves the attachment marker alongside a caption', () => {
  const base = { id: 'wa-doc', from: '628123456789@c.us', hasMedia: true };
  const document = normalizeWahaMessage({ ...base, body: 'null', media: { url: 'https://test.invalid/media/document', filename: 'document' } }, 1, 2);
  expect(document?.text).toBe('');
  expect(document?.files?.[0]).toMatchObject({ type: 'application/octet-stream', filename: 'document' });
  const failed = normalizeWahaMessage({ ...base, body: 'Ini dokumennya', media: { filename: 'dokumen.pdf' } }, 1, 2);
  expect(failed?.text).toBe('Ini dokumennya');
  expect(failed?.files?.[0]).toMatchObject({ type: 'media/unavailable', filename: 'dokumen.pdf' });
});
