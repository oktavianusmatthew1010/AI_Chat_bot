// Separate notification sounds per event (owner request 2026-10-05), like
// LiveChat's list: Incoming Chat / New Visitor / Returning Visitor / New
// Visitor in Queue / New Message Notification. Files live in admin/public/sounds.
// Decoded once per AudioContext and played through it, so the existing
// "unlock on first click" (browsers block audio before a user gesture) covers
// them. Per-browser on/off + volume in localStorage.
export type AlertSound = 'incomingChat' | 'newVisitor' | 'returningVisitor' | 'queue' | 'message' | 'agentIdle' | 'chatHandover';

export const SOUND_EVENTS: Array<{ kind: AlertSound; label: string; file: string; hint: string; ownerOnly?: boolean }> = [
  { kind: 'incomingChat', label: 'Incoming Chat', file: '/sounds/incoming-chat.wav', hint: 'Agents (CS / Senior): the AI hands a chat to you. Supervisors: every hand-over to human CS. Also repeats after a missed chat' },
  { kind: 'newVisitor', label: 'New Visitor', file: '/sounds/new-visitor.wav', hint: 'A new chat starts with a first-time customer' },
  { kind: 'returningVisitor', label: 'Returning Visitor', file: '/sounds/returning-visitor.wav', hint: 'A new chat from someone who chatted before' },
  { kind: 'queue', label: 'New Visitor in Queue', file: '/sounds/new-visitor-in-queue.wav', hint: 'All CS are full and a member waits in "Waiting for human" with no agent — repeats until an agent gets the chat' },
  { kind: 'message', label: 'New Message Notification', file: '/sounds/new-message-notification.wav', hint: 'The member writes in a chat handed to you (agents: CS and Senior)' },
  // Spoken "Agent idle" in a female voice (owner request 2026-10-07; OpenAI TTS
  // "nova", generated once). Admin (owner) only — see AgentIdleAlerts.
  { kind: 'agentIdle', label: 'Agent Idle (voice)', file: '/sounds/agent-idle.wav', hint: 'An agent has been idle past the Agent Log limit — a woman’s voice says “Agent idle”', ownerOnly: true },
  // Same voice (owner request 2026-10-21): an agent didn't reply in time and
  // the chat went to another agent. Played to the agent who gets it (instead of
  // the Incoming Chat chime) and to the admin.
  { kind: 'chatHandover', label: 'Chat Handover (voice)', file: '/sounds/chat-handover.wav', hint: 'An agent didn’t reply in time and the chat went to another agent — a woman’s voice says “Agent idle, chat handover”' },
];

export interface SoundPrefs { volume: number; off: Partial<Record<AlertSound, boolean>> }
const PREFS_KEY = 'aics_sound_prefs_v1';
export function getSoundPrefs(): SoundPrefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<SoundPrefs>;
    return { volume: typeof p.volume === 'number' ? Math.min(1, Math.max(0, p.volume)) : 1, off: p.off ?? {} };
  } catch { return { volume: 1, off: {} }; }
}
export function setSoundPrefs(p: SoundPrefs): void {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* storage blocked */ }
}

const cache = new WeakMap<AudioContext, Map<AlertSound, Promise<AudioBuffer | null>>>();
function bufferFor(ctx: AudioContext, kind: AlertSound): Promise<AudioBuffer | null> {
  let m = cache.get(ctx);
  if (!m) { m = new Map(); cache.set(ctx, m); }
  let p = m.get(kind);
  if (!p) {
    const file = SOUND_EVENTS.find((e) => e.kind === kind)!.file;
    p = fetch(file).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((ab) => ctx.decodeAudioData(ab)).catch(() => null);
    m.set(kind, p);
  }
  return p;
}
/** Decode every sound up front (call right after the context is unlocked). */
export function preloadSounds(ctx: AudioContext | null): void {
  if (!ctx) return;
  for (const e of SOUND_EVENTS) void bufferFor(ctx, e.kind);
}

/** Fallback without an AudioContext: a plain <audio> element. */
async function playWithAudioElement(kind: AlertSound, volume: number): Promise<boolean> {
  try {
    const a = new Audio(SOUND_EVENTS.find((e) => e.kind === kind)!.file);
    a.volume = Math.min(1, Math.max(0, volume));
    await a.play();
    return true;
  } catch { return false; } // the browser still blocks sound until the page is clicked
}

/** Has this page been clicked / typed in since it loaded? Browsers keep every
 *  sound off until then. */
export function soundsUnlocked(): boolean {
  const ua = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
  return ua ? ua.hasBeenActive : true;
}

/**
 * Play the event's sound. Resolves false when it could not play the file
 * (context locked, file missing) so the caller can fall back to a synth tone;
 * resolves true when played OR when the user turned this sound off.
 */
export async function playAlertFile(ctx: AudioContext | null, kind: AlertSound, opts: { force?: boolean } = {}): Promise<boolean> {
  const prefs = getSoundPrefs();
  if (!opts.force && (prefs.off[kind] || prefs.volume <= 0)) return true;
  // Chrome suspends a page's audio (device sleep, long background) — resume it
  // first; it works once the page has been clicked since loading (owner
  // 2026-10-22: Incoming Chat was only heard 25 s later, at the missed-chat
  // reminder, i.e. after the agent had clicked the chat).
  if (ctx && ctx.state === 'suspended') { try { await ctx.resume(); } catch { /* still locked */ } }
  if (!ctx || ctx.state !== 'running') return playWithAudioElement(kind, prefs.volume || 1);
  const buf = await bufferFor(ctx, kind);
  if (!buf) return playWithAudioElement(kind, prefs.volume || 1);
  const src = ctx.createBufferSource();
  const gain = ctx.createGain();
  gain.gain.value = prefs.volume || 1;
  src.buffer = buf;
  src.connect(gain).connect(ctx.destination);
  src.start();
  return true;
}
