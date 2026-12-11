// Sneak Peek (owner request 2026-10-03): what a member is typing, before they
// press Send, so CS can prepare. EPHEMERAL BY DESIGN: memory only — never
// written to the DB, never logged, never shown to the AI. A draft is dropped
// when the member clears the box / sends, or after DRAFT_TTL_MS of silence.
// Keyed by conversations.livechat_chat_id (widget sandbox key or LiveChat id).
const DRAFT_TTL_MS = 2 * 60_000;
const MAX_KEYS = 5_000;
const MAX_LEN = 500;

const drafts = new Map<string, { text: string; at: number }>();

export function setDraft(chatKey: string, text: string): void {
  const t = (text ?? '').slice(0, MAX_LEN);
  drafts.delete(chatKey); // re-insert → Map order stays oldest-first
  if (!t.trim()) return;
  drafts.set(chatKey, { text: t, at: Date.now() });
  while (drafts.size > MAX_KEYS) drafts.delete(drafts.keys().next().value as string);
}

export function getDraft(chatKey: string): { text: string; at: number } | null {
  const d = drafts.get(chatKey);
  if (!d) return null;
  if (Date.now() - d.at > DRAFT_TTL_MS) { drafts.delete(chatKey); return null; }
  return d;
}

export function clearDraft(chatKey: string): void { drafts.delete(chatKey); }
