// Chat buttons shown after each AI answer (owner 2026-12-14), set per market in
// Settings → "Tombol di chat":
//   suggestion_mode   'all'     — the whole Suggested Services grid (previous behaviour)
//                     'related' — only the questions of the topic the customer
//                                 just asked about (asked about deposit → deposit
//                                 questions); no topic match → a random few
//                     'none'    — no suggestions after an answer (the greeting
//                                 still shows the menu)
//   suggestion_count  how many 'related' buttons (default 3, 1–8)
//   end_chat_button   the "Tidak, tutup chat" button after every answer (default on)
//   live_agent_button_mode  'always' | 'smart' | 'on_request' — on_request shows
//                     "Ya, Live Agent" only on a turn where the customer asked
//                     for a human (asksForAgent below or WANTS_HUMAN_RE)
//   idle_close_message  sent to the customer when an idle chat auto-closes
import type { MenuNode } from './quick-menu.js';
import { getConfig } from '../config/store.js';

export type SuggestionMode = 'all' | 'related' | 'none';
export type LiveAgentButtonMode = 'always' | 'smart' | 'on_request';

export interface ChatButtonSettings {
  suggestionMode: SuggestionMode;
  suggestionCount: number;
  endChatButton: boolean;
  liveAgentMode: LiveAgentButtonMode;
}

export async function getChatButtonSettings(market: string): Promise<ChatButtonSettings> {
  const [mode, count, endChat, liveMode] = await Promise.all([
    getConfig<string>(market, 'suggestion_mode').catch(() => null),
    getConfig<number>(market, 'suggestion_count').catch(() => null),
    getConfig<boolean>(market, 'end_chat_button').catch(() => null),
    getConfig<string>(market, 'live_agent_button_mode').catch(() => null),
  ]);
  return {
    suggestionMode: mode === 'related' || mode === 'none' ? mode : 'all',
    suggestionCount: typeof count === 'number' && count >= 1 && count <= 8 ? Math.round(count) : 3,
    endChatButton: endChat !== false,
    liveAgentMode: liveMode === 'smart' || liveMode === 'on_request' ? liveMode : 'always',
  };
}

// ── Idle auto-close message ──
export const IDLE_CLOSE_MESSAGE: Record<'id' | 'en', string> = {
  id: 'Saya tidak menerima respons apa pun dari Anda, dan chat akan ditutup otomatis. Jika masih ada pertanyaan, silakan menghubungi kami kembali. 🙏',
  en: "I haven't received any response from you, so this chat will now be closed automatically. If you still have questions, please contact us again. 🙏",
};
/** The configured close message (sent as written), else the default in the chat's language. */
export async function idleCloseMessageOverride(market: string): Promise<string | null> {
  const own = await getConfig<string>(market, 'idle_close_message').catch(() => null);
  return typeof own === 'string' && own.trim() ? own.trim().slice(0, 1000) : null;
}
export async function getIdleCloseMessage(market: string, lang: string | null | undefined): Promise<string> {
  return (await idleCloseMessageOverride(market)) ?? (lang === 'en' ? IDLE_CLOSE_MESSAGE.en : IDLE_CLOSE_MESSAGE.id);
}

// ── "The customer asked for a human" (live_agent_button_mode = on_request) ──
// GUARD (rule 4c): decides whether the Live Agent button is offered in
// on_request mode. Protects against offering a human on every answer when the
// owner wants the AI to handle chats unless asked. False triggers: a request
// verb right before a staff word in another sense — "mau tanya ke admin soal
// biaya" (shows the button, harmless); "biaya admin" / "mau jadi agen" alone do
// NOT match (no request verb next to the word / "jadi" is not a connector).
// Bypass: set the mode to 'always' in Settings.
const STAFF = String.raw`(?:live\s*agent|live\s*chat|livechat|agen|agent|cs|customer\s*(?:service|care|support)|operator|admin|manusia|orang\s+(?:asli|beneran|sungguhan)|petugas|staff?|human|person|representative)`;
const VERB = String.raw`(?:bicara|berbicara|ngomong|ngobrol|mengobrol|chat|chatting|hubung\w*|sambung\w*|minta|mau|ingin|pengen|pingin|butuh|perlu|panggil\w*|connect|talk|speak|need|want)`;
const LINK = String.raw`(?:dengan|ke|sama|ama|kepada|pada|saya|aku|gue|dong|tolong|langsung|aja|saja|segera|seorang|bicara|berbicara|ngobrol|chat|to|with|me|a|an|the|real|live|please|pls|kak|min)`;
const ASK_RE = new RegExp(String.raw`\b${VERB}\b(?:\s+${LINK}\b){0,4}\s+${STAFF}\b`, 'i');
const BARE_RE = new RegExp(String.raw`^\s*(?:${STAFF})(?:\s+(?:dong|please|pls|ya|kak|min|aja|saja|po))*[\s!.?]*$`, 'i');
export function asksForAgent(text: string | null | undefined): boolean {
  const t = (text ?? '').trim();
  if (!t) return false;
  return ASK_RE.test(t) || BARE_RE.test(t);
}

// ── Related suggestions (suggestion_mode = related) ──
const STOP = new Set(`
apa apakah bagaimana gimana gmn cara saya aku kami kita anda kamu yang dan di ke dari untuk bisa dapat mau ingin tidak gak ga nggak sudah udah belum berapa
ini itu dengan pada jika kalau kalo saja aja lagi akan atau juga ada adalah kak min gan ya dong tolong mohon halo hai hi terima kasih makasih
the a an to of for and or is are am be my me i you your we how what when where why which can could do does did please pls hello
dong deh sih kok nya kah lah info tanya nanya mohon minta perlu
`.split(/\s+/).filter(Boolean));
export function topicWords(text: string | null | undefined): string[] {
  return [...new Set((text ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ')
    .filter((w) => w.length >= 2 && !STOP.has(w)))];
}
function wordHit(q: string, w: string): boolean {
  if (q === w) return true;
  // "bayar" ↔ "pembayaran", "deposit" ↔ "depositnya": containment, only for
  // words long enough that a substring is not a coincidence.
  return q.length >= 4 && w.length >= 4 && (w.includes(q) || q.includes(w));
}
function hits(query: string[], words: string[]): number {
  return query.filter((q) => words.some((w) => wordHit(q, w))).length;
}
interface Leaf { node: MenuNode; top: number; path: string[] }
function leaves(menu: MenuNode[]): Leaf[] {
  const out: Leaf[] = [];
  const walk = (nodes: MenuNode[], top: number, path: string[]): void => {
    nodes.forEach((n, i) => {
      const t = path.length ? top : i;
      if (n.subs?.length) walk(n.subs, t, [...path, n.label]);
      else if (n.text) out.push({ node: n, top: t, path });
    });
  };
  walk(menu, 0, []);
  return out;
}
function shuffle<T>(xs: T[], rand: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; }
  return a;
}

/** Up to `count` menu questions about the topic of `query` (the customer's
 *  last message): the best-matching top-level topic's questions, best first,
 *  never the question just asked. No topic matches → `count` random questions
 *  (related: false). */
export function relatedSuggestions(menu: MenuNode[], query: string, count: number, rand: () => number = Math.random): { items: MenuNode[]; related: boolean } {
  const all = leaves(menu);
  const q = topicWords(query);
  const asked = query.trim().toLowerCase();
  const isAsked = (l: Leaf): boolean => l.node.text!.trim().toLowerCase() === asked || l.node.label.trim().toLowerCase() === asked;
  const pool = all.filter((l) => !isAsked(l));
  // The message IS a menu question (a tapped button): its own topic, even
  // when no other question there shares a word with it.
  const askedLeaf = all.find(isAsked);
  const scored = pool.map((l) => ({ l, s: 3 * hits(q, topicWords(l.path.join(' '))) + 2 * hits(q, topicWords(l.node.label)) + hits(q, topicWords(l.node.text)) }));
  const best = new Map<number, number>();
  for (const { l, s } of scored) best.set(l.top, Math.max(best.get(l.top) ?? 0, s));
  let topTopic = -1; let topScore = 0;
  for (const [t, s] of best) if (s > topScore) { topTopic = t; topScore = s; }
  if (askedLeaf && pool.some((x) => x.top === askedLeaf.top)) { topTopic = askedLeaf.top; topScore = Math.max(topScore, 1); }
  if (topScore === 0) return { items: shuffle(pool, rand).slice(0, count).map((x) => x.node), related: false };
  const inTopic = scored.filter((x) => x.l.top === topTopic);
  // Best matches first; the rest of the topic in random order (a fresh mix each turn).
  const ordered = [...inTopic.filter((x) => x.s > 0).sort((a, b) => b.s - a.s), ...shuffle(inTopic.filter((x) => x.s === 0), rand)];
  return { items: ordered.slice(0, count).map((x) => x.l.node), related: true };
}
