// Member videos (owner 2026-11-04, ReqAI TKT-0676 / TKT-0752): accepted up to
// 10 MB so the human agent can watch them in the console; stored like PDFs (a
// data: URI in messages.attachment_meta, in `files` — the AI never reads it).
// Anything larger gets VIDEO_TOO_LARGE, never a silent drop.

// 10 MB since 2026-11-04 (owner, TKT-0752 follow-up; was 2 MB).
export const MAX_VIDEO_BYTES = 10 * 1024 * 1024;

/** The video type from the file's own bytes, or null when it isn't a video we
 *  play (MP4 / MOV "ftyp" box, WebM EBML header). Guard context: a renamed
 *  HTML / script file is never served as a video. False trigger: a rare MP4
 *  without "ftyp" at byte 4 — it is refused, and the member can send another. */
export function videoMimeFromBytes(bytes: Buffer): 'video/mp4' | 'video/quicktime' | 'video/webm' | null {
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString('latin1') === 'ftyp') {
    return bytes.subarray(8, 10).toString('latin1') === 'qt' ? 'video/quicktime' : 'video/mp4';
  }
  if (bytes.length >= 4 && bytes.readUInt32BE(0) === 0x1a45dfa3) return 'video/webm';
  return null;
}

/** The marker a channel puts in `files` for a video it could not take (over 10 MB). */
export const VIDEO_TOO_LARGE_TYPE = 'video/too-large';

export const VIDEO_TOO_LARGE: Record<string, string> = {
  en: "Sorry, videos can only be up to 10 MB here, so I couldn't receive this one. 🙏 Could you send a screenshot instead, or a shorter video?",
  tl: 'Pasensya na po, hanggang 10 MB lang po ang video na maaaring i-send dito kaya hindi ko po ito natanggap. 🙏 Maaari po bang magpadala na lang kayo ng screenshot, o ng mas maikling video?',
};

/** A "bytes=a-b" Range header → the inclusive slice to send, 'unsatisfiable'
 *  (→ 416), or null when there is no usable range (→ the whole file). The
 *  console's <video> asks for ranges to play / seek (TKT-0752 follow-up). */
export function parseByteRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? '').trim());
  if (!m || (!m[1] && !m[2])) return null;
  let start: number, end: number;
  if (!m[1]) { start = Math.max(0, size - Number(m[2])); end = size - 1; } // suffix: the last N bytes
  else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
  if (start >= size || start > end) return 'unsatisfiable';
  return { start, end };
}
