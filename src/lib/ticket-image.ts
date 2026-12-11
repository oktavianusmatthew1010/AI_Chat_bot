// Customer images → ticket attachments (deposit flow, 2026-10-07). The
// ticketing API takes PNG / JPG / WEBP / PDF under 1024 KB per file, while a
// phone screenshot is often 1–3 MB, so larger or other images are re-encoded
// as JPEG (max 1600 px, quality stepped down until it fits).
import { logger } from './logger.js';

const MAX_BYTES = 1000 * 1024;
const OK_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

/** The bytes behind a stored/inbound image URL: a data: URI, or an http(s)
 *  URL (LiveChat CDN, Telegram file link). Null when it can't be read — e.g.
 *  a stored Telegram link whose bot token was redacted. */
export async function fetchImageBytes(url: string | null | undefined): Promise<{ bytes: Buffer; mime: string } | null> {
  if (!url) return null;
  const data = url.match(/^data:([^;,]+);base64,(.*)$/s);
  if (data) return { mime: data[1]!.toLowerCase(), bytes: Buffer.from(data[2]!, 'base64') };
  if (!/^https?:\/\//i.test(url) || /\[redacted\]/i.test(url)) return null;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 10_000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (r.status !== 200) return null;
    const bytes = Buffer.from(await r.arrayBuffer());
    if (!bytes.length || bytes.length > 20 * 1024 * 1024) return null;
    const mime = (r.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase() || 'image/jpeg';
    return { bytes, mime };
  } catch { return null; } finally { clearTimeout(t); }
}

/** Fit an image into the ticketing limits (≤ ~1000 KB, PNG/JPG/WEBP). */
export async function toTicketImage(img: { bytes: Buffer; mime: string }, name: string): Promise<{ bytes: Buffer; mime: string; name: string } | null> {
  if (OK_TYPES.has(img.mime) && img.bytes.length <= MAX_BYTES) return { ...img, name };
  try {
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const im = await loadImage(img.bytes);
    const scale = Math.min(1, 1600 / Math.max(im.width, im.height));
    const c = createCanvas(Math.max(1, Math.round(im.width * scale)), Math.max(1, Math.round(im.height * scale)));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(im, 0, 0, c.width, c.height);
    for (const q of [85, 70, 55, 40]) {
      const out = Buffer.from(await c.encode('jpeg', q));
      if (out.length <= MAX_BYTES) return { bytes: out, mime: 'image/jpeg', name: name.replace(/\.\w+$/, '') + '.jpg' };
    }
  } catch (err) {
    logger.warn({ err: String(err) }, 'ticket image: re-encode failed');
  }
  return null;
}
