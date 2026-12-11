// Chat links (owner request 2026-10-21, like LiveChat's "copy link" button):
// /?chat=<id> opens that conversation over whatever page the dashboard shows.
// A supervisor copies one and pastes it in an internal note; the agent clicks
// it there. Opening still goes through the normal permission checks.
export const OPEN_CHAT_EVENT = 'aics-open-chat';

export function chatLink(id: number): string {
  return `${window.location.origin}/?chat=${id}`;
}

/** The conversation id of a dashboard chat link on this site; null for any other URL. */
export function chatIdFromUrl(href: string): number | null {
  try {
    const u = new URL(href, window.location.href);
    if (u.origin !== window.location.origin) return null;
    const n = Number(u.searchParams.get('chat'));
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch { return null; }
}

/** Open a chat in place (no reload), keeping the link in the address bar. */
export function openChatLink(id: number): void {
  window.history.pushState({ chat: id }, '', `/?chat=${id}`);
  window.dispatchEvent(new CustomEvent(OPEN_CHAT_EVENT, { detail: { id } }));
}
