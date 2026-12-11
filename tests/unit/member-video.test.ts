import { describe, it, expect } from 'vitest';
import { parseByteRange, videoMimeFromBytes, MAX_VIDEO_BYTES, VIDEO_TOO_LARGE_TYPE, VIDEO_TOO_LARGE } from '../../src/lib/video.js';
import { normalizeTelegramUpdate } from '../../src/connectors/telegram/normalize.js';
import { attachmentRendersInline } from '../../src/admin/reports.js';

const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(20)]);
const mov = Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from('ftypqt  '), Buffer.alloc(20)]);
const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(20)]);

describe('member videos, max 10 MB (owner 2026-11-04, TKT-0676 / TKT-0752)', () => {
  it('reads the video type from the bytes, never the name', () => {
    expect(videoMimeFromBytes(mp4)).toBe('video/mp4');
    expect(videoMimeFromBytes(mov)).toBe('video/quicktime');
    expect(videoMimeFromBytes(webm)).toBe('video/webm');
    expect(videoMimeFromBytes(Buffer.from('<html><script>alert(1)</script>'))).toBeNull();
    expect(MAX_VIDEO_BYTES).toBe(10 * 1024 * 1024);
  });
  it('a Telegram video becomes a stored file; over 10 MB becomes the too-large marker', () => {
    const base = { update_id: 1, message: { message_id: 7, chat: { id: 55, type: 'private' }, date: 1 } };
    const ok = normalizeTelegramUpdate({ ...base, message: { ...base.message, video: { file_id: 'V1', file_size: 3_000_000 } } } as any, 9);
    expect(ok?.files).toEqual([{ type: 'video/mp4', url: 'telegram-file:V1', filename: 'video.mp4' }]);
    const big = normalizeTelegramUpdate({ ...base, message: { ...base.message, video: { file_id: 'V2', file_size: 11_000_000 } } } as any, 9);
    expect(big?.files?.[0]?.type).toBe(VIDEO_TOO_LARGE_TYPE);
    const note = normalizeTelegramUpdate({ ...base, message: { ...base.message, video_note: { file_id: 'N1', file_size: 500_000 } } } as any, 9);
    expect(note?.files?.[0]?.url).toBe('telegram-file:N1');
  });
  it('the console plays a video inline only when its bytes are a video', () => {
    expect(attachmentRendersInline('video/mp4', mp4)).toBe(true);
    expect(attachmentRendersInline('video/mp4', Buffer.from('<html>'))).toBe(false);
  });
  it('the too-large reply asks for a screenshot', () => {
    expect(VIDEO_TOO_LARGE.tl).toMatch(/10 MB[\s\S]*screenshot/);
  });
});

describe('byte ranges for the console <video> (TKT-0752 follow-up)', () => {
  it('reads open, closed, suffix and bad ranges', () => {
    expect(parseByteRange('bytes=0-', 1000)).toEqual({ start: 0, end: 999 });
    expect(parseByteRange('bytes=100-199', 1000)).toEqual({ start: 100, end: 199 });
    expect(parseByteRange('bytes=900-5000', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseByteRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseByteRange('bytes=2000-', 1000)).toBe('unsatisfiable');
    expect(parseByteRange(undefined, 1000)).toBeNull();
    expect(parseByteRange('items=0-1', 1000)).toBeNull();
  });
});
