// DB-backed config override store (edit without redeploy). Loaders read the
// override here first, fall back to committed JSON file defaults. Short TTL
// cache so dashboard edits take effect within seconds without a restart.
import { AsyncLocalStorage } from 'node:async_hooks';
import { db } from '../db/pool.js';
import { DEFAULT_THRESHOLDS, type TierThresholds } from '../kyc/tier.js';

interface CacheEntry { value: unknown; at: number }
const cache = new Map<string, CacheEntry>();
const TTL_MS = 5_000;

function cacheKey(market: string, key: string): string {
  return `${market.toUpperCase()}::${key}`;
}

// Per-market settings (owner 2026-12-13: "each market its own KB and intents,
// not mixed with RRFX"). Every market but PH borrows PH's AI (markets.ai_market)
// and its chats run through the PH pipeline, so stage code asks getConfig('PH',
// …) — Tally / JAVA settings saved in the dashboard were never read. While a
// chat turn runs inside runWithConfigMarket(own, ai), a read of the AI market's
// key returns the chat's OWN market value first and falls back to the AI
// market's only when the own market has not set it.
// GUARD (rule 4c): protects one market's tuning (auto-send, thresholds, FAQ
// toggles, persona) from leaking into another's chats. False trigger: a key
// the own market saved long ago and forgot (JAVA's 15 saved keys became live
// on 2026-12-13, by owner decision) — clear it in that market's Settings to
// follow PH again. OWN_ONLY keys never fall back: a business description is a
// company identity (src/llm/business.ts — Tally must never read "RRFX, a
// futures and forex brokerage"). Bypass: none needed — outside a chat turn
// (admin, sweeps) reads are exactly as before.
const configScope = new AsyncLocalStorage<{ own: string; ai: string }>();
const OWN_ONLY = new Set(['business_description']);
export function runWithConfigMarket<T>(own: string | null | undefined, ai: string, fn: () => Promise<T>): Promise<T> {
  const o = (own ?? '').toUpperCase(); const a = ai.toUpperCase();
  return o && o !== a ? configScope.run({ own: o, ai: a }, fn) : fn();
}
export function configMarketScope(): { own: string; ai: string } | undefined { return configScope.getStore(); }

export async function getConfig<T>(market: string, key: string): Promise<T | null> {
  const scope = configScope.getStore();
  if (scope && market.toUpperCase() === scope.ai) {
    const own = await readConfig<T>(scope.own, key);
    if (own !== null || OWN_ONLY.has(key)) return own;
  }
  return readConfig<T>(market, key);
}

async function readConfig<T>(market: string, key: string): Promise<T | null> {
  const ck = cacheKey(market, key);
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as T | null;
  const conn = await db();
  const { rows } = await conn.query<{ value: unknown }>(
    'SELECT value FROM config_overrides WHERE market = $1 AND key = $2',
    [market.toUpperCase(), key],
  );
  const value = rows[0]?.value ?? null;
  cache.set(ck, { value, at: Date.now() });
  return value as T | null;
}

export async function setConfig(market: string, key: string, value: unknown, updatedBy: string): Promise<void> {
  const conn = await db();
  await conn.query(
    `INSERT INTO config_overrides (market, key, value, updated_by, updated_at)
     VALUES ($1, $2, $3::jsonb, $4, NOW())
     ON CONFLICT (market, key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [market.toUpperCase(), key, JSON.stringify(value), updatedBy],
  );
  cache.delete(cacheKey(market, key));
}

export async function listConfig(market: string): Promise<Array<{ key: string; value: unknown; updated_by: string | null; updated_at: string }>> {
  const conn = await db();
  const { rows } = await conn.query<{ key: string; value: unknown; updated_by: string | null; updated_at: string }>(
    'SELECT key, value, updated_by, updated_at FROM config_overrides WHERE market = $1 ORDER BY key',
    [market.toUpperCase()],
  );
  return rows;
}

// ── Typed accessors wiring specific config through the store (file defaults) ──

export async function getTierThresholds(market: string): Promise<TierThresholds> {
  const o = await getConfig<Partial<TierThresholds>>(market, 'tier_thresholds');
  return { ...DEFAULT_THRESHOLDS, ...(o ?? {}) };
}

// Phase 4d: per-market auto-send rate (0..1). Production default 0 = fully
// human until the operator ramps it; tests default 1 so the auto-send path is
// exercised unless a test sets a rate explicitly.
export async function getAutoSendRate(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'auto_send_rate');
  if (typeof o === 'number') return Math.max(0, Math.min(1, o));
  return process.env.NODE_ENV === 'test' ? 1 : 0;
}

// Dashboard-adjustable persona settings ───────────────────────────────────

export type TonePreset = 'professional' | 'standard' | 'warmer' | 'very_warm';

// Warmth dial injected into the reply system prompt (on top of the voice pack).
// Examples are language-neutral (JavaFX QA 2026-12-08, CLI-007 / CLI-011): the
// Tagalog samples ("Sige po", "Wala pong problema", "Nandito lang ako") in the
// default preset leaked word-for-word into Indonesian replies ("Nandito lang ako
// untuk membantu!", "wala pong"). PH replies keep their Taglish warmth — the
// reply-language instruction decides the language, these lines only the warmth.
export const TONE_PRESETS: Record<TonePreset, string> = {
  professional:
    'Tone: polite and professional. Friendly but efficient — get to the point, minimal small talk, light or no emoji.',
  standard:
    'Tone: warm and friendly, like a helpful local agent. Natural and approachable. Occasional light emoji is fine.',
  warmer:
    'Tone: extra warm, caring, and reassuring. Make the customer feel genuinely looked after — acknowledge their feelings, use friendly reassuring phrasing (the equivalent of "sure", "no problem", "I am here to help" — always written in the reply language, never borrowed from another language), and a warm emoji where it fits. Still concise.',
  very_warm:
    'Tone: very warm and personable, almost like talking to a kind friend. Lots of reassurance and empathy, encouraging phrasing, warm emojis — but never fake or over-the-top, and never sacrifice clarity.',
};

export async function getTonePreset(market: string): Promise<TonePreset> {
  const o = await getConfig<string>(market, 'tone_preset');
  if (o && o in TONE_PRESETS) return o as TonePreset;
  return 'warmer';
}

export function toneInstruction(preset: TonePreset): string {
  return TONE_PRESETS[preset] ?? TONE_PRESETS.warmer;
}

// Adaptive-language sensitivity: how many CONSECUTIVE English customer
// messages flip the conversation to English. 1 = switch on the first English
// message; 2 = needs two; higher = stickier Taglish. Default 2.
export async function getLangSwitchThreshold(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'lang_switch_threshold');
  if (typeof o === 'number' && o >= 1 && o <= 5) return Math.round(o);
  return 2;
}

// Guard level: how much conversational latitude the bot has before it hands
// off. This tunes HELPFULNESS only — the hard safety rails (never invent
// money/policy facts, fraud/disputes → human, account data → identity-gated,
// RISK GATE) are ALWAYS enforced regardless of level (CLAUDE.md 4c).
export type GuardLevel = 'strict' | 'balanced' | 'flexible' | 'open';

export const GUARD_LEVELS: Record<GuardLevel, { allowGeneral: boolean; instruction: string }> = {
  strict: {
    // Most conservative: answer ONLY from SOP docs; everything else → human.
    allowGeneral: false,
    instruction: '',
  },
  balanced: {
    allowGeneral: true,
    instruction:
      'Answer general and common-knowledge questions briefly. Be conservative: if you are unsure, or the question needs brand-specific info you do not have, set needHuman=true.',
  },
  flexible: {
    allowGeneral: true,
    instruction:
      'Be helpful and willing to answer general questions and give reasonable general guidance before handing off. Only set needHuman=true when the question truly needs specific account data, brand-specific facts you do not have, or is a complaint/dispute.',
  },
  open: {
    allowGeneral: true,
    instruction:
      'Be maximally helpful and conversational. Answer general questions, small talk, and give general guidance freely. Set needHuman=true ONLY for account-specific data, complaints/disputes, or risk situations.',
  },
};

export async function getGuardLevel(market: string): Promise<GuardLevel> {
  const o = await getConfig<string>(market, 'guard_level');
  if (o && o in GUARD_LEVELS) return o as GuardLevel;
  return 'balanced';
}

// Capacity / tuning settings (dashboard-editable, live) ─────────────────────

// Concurrent chats one human agent can handle — drives the "agents needed"
// estimate on the health page.
export async function getAgentCapacity(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'agent_capacity');
  if (typeof o === 'number' && o >= 1 && o <= 50) return Math.round(o);
  return 4;
}

// Live queue concurrency override (falls back to env QUEUE_CONCURRENCY).
// Market-agnostic in practice; stored under the instance market.
export async function getQueueConcurrencyOverride(market: string): Promise<number | null> {
  const o = await getConfig<number>(market, 'queue_concurrency');
  if (typeof o === 'number' && o >= 1 && o <= 200) return Math.round(o);
  return null;
}

// Intents this market may auto-answer on top of the built-in FAQ allowlist
// (decide.ts safeExtraIntents filters out account/dispute intents). Default none.
export async function getExtraFaqIntents(market: string): Promise<string[]> {
  // faq_general_auto = the dashboard toggle "Answer general questions from the FAQ" → 'other'.
  const [o, general] = await Promise.all([getConfig<unknown>(market, 'extra_faq_intents'), getConfig<unknown>(market, 'faq_general_auto')]);
  const list = Array.isArray(o) ? o.filter((x): x is string => typeof x === 'string') : [];
  // The toggle also covers small talk / greeting LABELS: a real question the
  // classifier filed there ("hari ini ada market" → small_talk, RRFX chat 4244)
  // was held back although the KB answered it. decide() still requires a
  // non-empty retrieval and a grounded draft, so pure chit-chat never auto-sends
  // from here.
  return general === true ? [...new Set([...list, 'other', 'small_talk', 'greeting'])] : list;
}

export async function getConfidenceThreshold(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'confidence_threshold');
  if (typeof o === 'number' && o >= 0 && o <= 1) return o;
  return 0.7;
}

export async function getRetrievalScoreFloor(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'retrieval_score_floor');
  if (typeof o === 'number' && o >= 0 && o <= 1) return o;
  return 0.3; // was 0.25 — 0.25 admitted weakly-related chunks as "grounded"
}

// LLM reranker: after vector search, re-score the top candidates by actual
// relevance to the question and drop the off-topic ones. Boosts accuracy at the
// cost of one cheap classify call per answered message. Default ON; owner can
// switch to OFF (Economy mode) from the dashboard.
export async function getRerankerEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'reranker_enabled');
  return typeof o === 'boolean' ? o : true;
}

export async function getDailyBudgetUsd(market: string, envDefault: number): Promise<number> {
  const o = await getConfig<number>(market, 'daily_budget_usd');
  if (typeof o === 'number' && o > 0) return o;
  return envDefault;
}

// Response-time SLA targets (seconds). FRT = first response time (customer's
// first message → AI's first reply). ART = average response time across all
// AI replies. Drives SLA % and the "performance during peak" verdict.
// Agent FRT target (handoff → the CS agent's first message) and the silent-gap
// threshold shown in the chat view (owner request 2026-10-15: CS must answer
// within 10 s; flag any 1-minute silence). Separate from sla_frt_target, which
// times the BOT's first reply in Reports.
export async function getAgentFrtTargets(market: string): Promise<{ frtTargetSec: number; silentGapSec: number }> {
  const f = await getConfig<number>(market, 'agent_frt_target_sec');
  const g = await getConfig<number>(market, 'silent_gap_sec');
  return {
    frtTargetSec: typeof f === 'number' && f > 0 && f <= 600 ? f : 10,
    silentGapSec: typeof g === 'number' && g >= 10 && g <= 3600 ? g : 60,
  };
}
export async function getSlaTargets(market: string): Promise<{ frtSec: number; artSec: number }> {
  const frt = await getConfig<number>(market, 'sla_frt_target');
  const art = await getConfig<number>(market, 'sla_art_target');
  return {
    frtSec: typeof frt === 'number' && frt > 0 && frt <= 120 ? frt : 12,
    artSec: typeof art === 'number' && art > 0 && art <= 120 ? art : 15,
  };
}

// Whether to show the customer a "typing…" indicator while the AI composes a
// reply (makes the bot feel like a real agent). Default on; owner-toggleable.
export async function getTypingIndicator(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'typing_indicator');
  return typeof o === 'boolean' ? o : true;
}

// Proactive opening greeting: send a warm welcome the moment a customer opens
// a chat, before they type anything (LiveChat's `incoming_chat` event). Default
// on; owner-toggleable, since some markets may prefer the human-staffed
// auto-welcome LiveChat already sends instead of a second one from the AI.
export async function getProactiveGreetingEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'proactive_greeting_enabled');
  return typeof o === 'boolean' ? o : true;
}

// VIP / skill-based handoff routing: escalations from VIP/high-tier verified
// members go to this LiveChat group instead of the default. Null = disabled.
export async function getVipGroupId(market: string): Promise<number | null> {
  const o = await getConfig<number>(market, 'vip_group_id');
  return typeof o === 'number' && o > 0 ? Math.round(o) : null;
}

// Owner decision 2026-09-24: the admin console is the agent workspace. When
// on, a handoff goes to the console's own queue/assignment and is NOT
// transferred to a LiveChat human group (the bot stays in the LiveChat chat,
// so messages keep flowing through RTM). Default OFF = today's behaviour
// (every handoff also transfer_chat's to LiveChat). Turning it off is the
// instant revert. See transferToHumans (pipeline/index.ts) for the guards.
export async function getConsoleAgentRouting(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'console_agent_routing');
  return o === true;
}
// Auto FRT (ReqAI TKT-1013, owner 2026-11-12): when ON ("Active"), the moment
// a handed-off chat is assigned to a human agent the AI sends ONE welcome in
// that agent's name. Default OFF ("Not active") = today's behaviour (the agent
// greets by hand). Owner / manager only (canEditConfig). Turning it off is the
// instant revert.
export async function getAutoFrtEnabled(market: string): Promise<boolean> {
  return (await getConfig<boolean>(market, 'auto_frt_enabled')) === true;
}
// With console routing on: a handed-off chat still unclaimed in the console
// queue after this many minutes is transferred to LiveChat as a fallback, so
// it's never left unattended. 0 = never fall back.
export async function getConsoleQueueFallbackMinutes(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'console_queue_fallback_minutes');
  return typeof o === 'number' && o >= 0 ? o : 5;
}

// Read customer screenshots/images (deposit slips, error screens) via a vision
// model. Default on; owner-toggleable.
export async function getVisionEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'vision_enabled');
  return typeof o === 'boolean' ? o : true;
}

// Before acting on a screenshot that reads as a payment/transaction receipt,
// ask the customer to confirm the transaction no./amount/method the AI read
// off it. Default on; owner-toggleable.
export async function getReceiptConfirmEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'receipt_confirm_enabled');
  return typeof o === 'boolean' ? o : true;
}

// AI-judged CX quality score on auto-sent replies. Default on; owner-toggleable.
export async function getCxScoreEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'cx_score_enabled');
  return typeof o === 'boolean' ? o : true;
}

// Conversation orchestration: when a customer message raises more than one
// distinct problem, decide which to answer first and track the rest as
// pending instead of glomming/dropping them. Default OFF — new pipeline
// behaviour, owner opts in per market after checking it in the sandbox.
export async function getMultiIssueEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'multi_issue_enabled');
  return typeof o === 'boolean' ? o : false;
}

// Context-switch classifier: when a customer's message is a high-confidence
// topic switch, trim the conversation history passed to answer generation
// for that one turn (never persisted, and the RAG-query-anchoring heuristics
// in pipeline/index.ts are unaffected either way). Default OFF — the
// classifier itself always runs and logs its verdict via metrics_events
// regardless of this flag, so the owner can review real verdicts before
// opting in to the behavior change.
export async function getContextSwitchEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'context_switch_enabled');
  return typeof o === 'boolean' ? o : false;
}

// Independent evidence-grounding check (stages/evidence-check.ts): a second
// opinion on whether a drafted reply's specific facts are actually supported
// by the retrieved chunks, separate from the answer-generation call's own
// self-reported `grounded` flag. The check itself always runs and its
// verdict is always logged (metrics_events: pipeline.evidence_check); this
// flag controls only whether a grounded=false verdict is allowed to block a
// send (same recovery-then-handoff path answersTheQuestion already uses).
// Default OFF — review logged verdicts before opting in per market.
export async function getEvidenceCheckEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'evidence_check_enabled');
  return typeof o === 'boolean' ? o : false;
}

// Reply style: how closely the AI mirrors the house CS-transcript shape.
//   'concise'    — short, factual answer (default).
//   'full_agent' — acknowledge → answer/steps → safety block → closing check,
//                  like the uploaded transcripts (but never copies Chat IDs,
//                  agent names, or the customer's own messages).
export type ReplyStyle = 'concise' | 'full_agent';
export async function getReplyStyle(market: string): Promise<ReplyStyle> {
  const o = await getConfig<string>(market, 'reply_style');
  return o === 'full_agent' ? 'full_agent' : 'concise';
}

// Closing message appended to the END of every AI reply (e.g. an anti-scam /
// official-channels footer + a closing line). Default EMPTY — nothing is added
// unless the owner sets it in Settings.
export async function getClosingMessage(market: string): Promise<string> {
  const o = await getConfig<string>(market, 'closing_message');
  return typeof o === 'string' ? o.trim() : '';
}

// Session idle window (minutes). If the SAME chat is reused after this much
// silence, the AI treats it as a new session and drops the old topic. Default
// 60 min. (A direct back-reference like "I told you earlier" still recalls older
// messages regardless — see the pipeline.)
export async function getSessionGapMinutes(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'session_gap_minutes');
  if (typeof o === 'number' && o >= 5 && o <= 720) return Math.round(o);
  return 60;
}

// AI persona/identity: present as a transparent 'ai' assistant (default), or as
// a 'female' / 'male' agent (optionally with a name). Owner's choice.
export type AiPersona = 'ai' | 'female' | 'male';
export async function getAiPersona(market: string): Promise<AiPersona> {
  const o = await getConfig<string>(market, 'ai_persona');
  return o === 'female' || o === 'male' ? o : 'ai';
}
// With a company: that company's own AI name (Companies page) when set, else
// the global Settings name (owner request 2026-10-05).
export async function getAiName(market: string, company?: string | null): Promise<string> {
  if (company) {
    const { getCompanyAiName } = await import('../admin/companies.js');
    const own = await getCompanyAiName(market, company);
    if (own) return own.slice(0, 40);
  }
  const o = await getConfig<string>(market, 'ai_name');
  return typeof o === 'string' ? o.trim().slice(0, 40) : '';
}

// Active CSAT: ask the customer for a 1–5 star rating (comment optional) when
// they're wrapping up the chat. Toggle + editable prompt. The default follows
// the chat's reply language (TKT-0589, #101669: the one mixed Tagalog/English
// default broke a Tagalog chat); an owner-edited prompt is sent as written.
export const DEFAULT_CSAT_PROMPT: Record<'en' | 'tl', string> = {
  en: 'Thank you! 😊 Before you go — how would you rate this chat? Reply 1–5 ⭐ (5 = excellent). A comment is welcome but totally optional 💛',
  tl: 'Salamat po! 😊 Bago po kayo umalis — paano po ninyo ire-rate ang chat na ito? Mag-reply lang po ng 1–5 ⭐ (5 = napakahusay). Puwede rin po kayong mag-iwan ng comment, pero optional lang po 💛',
};
export async function getCsatEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'csat_enabled');
  return typeof o === 'boolean' ? o : true;
}
export async function getCsatPrompt(market: string, lang = 'tl'): Promise<string> {
  const o = await getConfig<string>(market, 'csat_prompt');
  return typeof o === 'string' && o.trim() ? o.trim() : DEFAULT_CSAT_PROMPT[lang === 'en' ? 'en' : 'tl'];
}

// Rich post-chat feedback survey — the widget-only card shown alongside the
// CSAT prompt text above (see src/pipeline/simulate.ts's surveyCard field and
// src/server.ts's renderSurveyCard). Since 2026-12-05 the card per market
// (business type + language, editable) comes from src/feedback/survey.ts;
// feedbackSurveyConfig() below is the original casino set, kept as the fallback.
export interface SurveyOption { value: string; icon: string; label: string }
export interface FeedbackSurveyConfig {
  ratingOptions: SurveyOption[];
  resolvedOptions: SurveyOption[];
  featureOptions: SurveyOption[];
  positiveOptions: SurveyOption[];
  /** Per-market card (src/feedback/survey.ts, owner 2026-12-05). */
  titles?: { rating: string; resolved: string; feature: string; positive: string };
  submit?: string; thanks?: string; notes?: { rateOrClose: string; ended: string };
}
const FEEDBACK_SURVEY_RATING_OPTIONS: SurveyOption[] = [
  { value: 'excellent', icon: '🤩', label: 'Excellent' },
  { value: 'good', icon: '👍', label: 'Good' },
  { value: 'average', icon: '😊', label: 'Average' },
];
const FEEDBACK_SURVEY_RESOLVED_OPTIONS: SurveyOption[] = [
  { value: 'yes', icon: '✅', label: 'Yes' },
  { value: 'no', icon: '❌', label: 'No' },
];
const FEEDBACK_SURVEY_FEATURE_OPTIONS: SurveyOption[] = [
  { value: 'fast_deposit_withdrawal', icon: '💰', label: 'Fast Deposit / Withdrawal' },
  { value: 'gaming_experience', icon: '🎰', label: 'Gaming Experience' },
  { value: 'promotions_bonuses', icon: '🎁', label: 'Promotions & Bonuses' },
  { value: 'display_navigation', icon: '🖼️', label: 'Display & Navigation' },
];
const FEEDBACK_SURVEY_POSITIVE_OPTIONS: SurveyOption[] = [
  { value: 'quick_assistance', icon: '⚡', label: 'Quick assistance' },
  { value: 'friendly_interaction', icon: '😊', label: 'Friendly interaction' },
  { value: 'issue_resolved', icon: '💯', label: 'Issue resolved' },
  { value: 'easy_explanation', icon: '💬', label: 'Easy-to-understand explanation' },
  { value: 'felt_valued', icon: '❤️', label: 'Felt valued as a customer' },
];
export async function getFeedbackSurveyEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'feedback_survey_enabled');
  return typeof o === 'boolean' ? o : true;
}
export function feedbackSurveyConfig(): FeedbackSurveyConfig {
  return {
    ratingOptions: FEEDBACK_SURVEY_RATING_OPTIONS,
    resolvedOptions: FEEDBACK_SURVEY_RESOLVED_OPTIONS,
    featureOptions: FEEDBACK_SURVEY_FEATURE_OPTIONS,
    positiveOptions: FEEDBACK_SURVEY_POSITIVE_OPTIONS,
  };
}

// BACK-OFFICE self-service — master switch for letting the AI answer
// account-specific questions (balance / last deposit / bonus / OTP) from the
// live BO after a code-verified identity check. Default OFF: until the owner
// turns it on, verified members are still handed to a human (today's behaviour).
export async function getBoAutoAnswerEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'bo_auto_answer_enabled');
  return typeof o === 'boolean' ? o : false;
}
// Allow the AI to READ a member's latest OTP and provide it in chat AFTER KYC
// (phone-matched) passes. Default OFF — this bypasses the SMS 2FA channel, so it
// stays an explicit operator opt-in, separate from the master switch above.
export async function getBoOtpReadEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'bo_otp_read_enabled');
  return typeof o === 'boolean' ? o : false;
}
// Bypass for the registered-member OTP guard (runOtpProvision): when true, a
// REGISTERED member who passes phone + name KYC gets their OTP from the AI, as
// before 2026-09-29. Default OFF: the owner wants every OTP for a registered
// phone handled by a human, because an OTP lets whoever holds it reset the
// password (account takeover with just a leaked name + phone). Sign-up OTPs
// for a phone with no account yet are not affected by this switch.
export async function getOtpRegisteredMemberAutoEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'otp_registered_member_auto_enabled');
  return typeof o === 'boolean' ? o : false;
}
// Bypass for "verify first" on sign-up OTPs (owner 2026-11-03, ReqAI
// TKT-0647, replaces the 2026-08-24 "phone alone" rule): default OFF = the AI
// never gives an OTP itself — it asks for the verification details
// (OTP_DETAILS_ASK) and a teammate takes it from there. true = the old
// automatic sign-up OTP for a phone with no account yet. Guard context:
// protects against an OTP handed out on a bare phone number. False trigger:
// a genuine new member waits for a teammate. Bypass: this switch.
export async function getOtpSignupAutoEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'otp_signup_auto_enabled');
  return typeof o === 'boolean' ? o : false;
}
// Allow the AI to read & disclose a member's most recent transaction (deposit /
// withdraw / adjustment) after KYC. Default OFF, and separate from the master
// switch above — both must be true, same pattern as bo_otp_read_enabled. Also
// requires the BO adapter's getLastTransaction capability to be promoted to
// 'live' (still 'stubbed' as of 2026-08-25 — no memberId-scoping capture yet,
// see docs/bo-capabilities.md); until then this toggle has no effect.
// Withdrawal-delay check (owner request 2026-10-06): after the username is
// confirmed in the BO, the AI reads the member's latest withdrawal and sends
// the matching Codary script (delay / bank limit / invalid details). Default
// ON (owner asked for it); OFF = the old "ask username → teammate" handoff.
// WD-delay ticket (owner request 2026-10-06): on a normal delay the AI raises
// a ticket to Payment and gives the member its number. Default ON; OFF = the
// delay answer without a ticket.
export async function getWdTicketEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'wd_ticket_enabled');
  return typeof o === 'boolean' ? o : true;
}
export async function getBoWithdrawalCheckEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'bo_withdrawal_check_enabled');
  return typeof o === 'boolean' ? o : true;
}
// Delayed deposit (already approved) check — owner flow 2026-10-07. ON by default.
export async function getBoDepositCheckEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'bo_deposit_check_enabled');
  return typeof o === 'boolean' ? o : true;
}
// Deposit check: reject the e-wallet's transaction-history detail screen
// (GCash "Transaction Details") as deposit proof. Default ON; false = bypass.
export async function getDepositRejectHistoryScreen(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'deposit_reject_history_screen');
  return typeof o === 'boolean' ? o : true;
}
// Deposit "Timeout" on the casino site's own Transaction History → explain the
// expired QR instead of the wrong-receipt guides (owner 2026-10-15). Default
// ON; false = bypass (the screenshot goes through the receipt gates as before).
// Site Transaction History showing a Completed deposit/withdrawal → answer it
// from the screenshot, no ticket / teammate (owner 2026-10-20). ON by default.
export async function getSiteHistoryCompletedAnswer(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'site_history_completed_answer');
  return typeof o === 'boolean' ? o : true;
}
/** Missing WD: after the receipt, "still not received" → ask the e-wallet
 *  transaction history (#79308). Bypass: mwd_history_ask=false. */
export async function getMwdHistoryAsk(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'mwd_history_ask');
  return typeof o === 'boolean' ? o : true;
}
export async function getDepositSiteTimeoutExplain(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'deposit_site_timeout_explain');
  return typeof o === 'boolean' ? o : true;
}
// "Already linked to another account" on the Add E-Wallet screen → the Codary
// "registered under other Username" script (owner 2026-10-15). Default ON;
// false = bypass (the screenshot goes through the normal image handling).
export async function getEwalletLinkedExplain(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'ewallet_linked_elsewhere_explain');
  return typeof o === 'boolean' ? o : true;
}
export async function getBoTransactionAutoAnswerEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'bo_transaction_auto_answer_enabled');
  return typeof o === 'boolean' ? o : false;
}
// Allow the AI to read & disclose a member's balance (from getMember's primary
// wallet — already 'live', not a separate stubbed capability) after KYC.
// Default OFF, same two-switch pattern as the OTP/transaction toggles above:
// this AND the master switch must both be true.
export async function getBoBalanceAutoAnswerEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'bo_balance_auto_answer_enabled');
  return typeof o === 'boolean' ? o : false;
}

// AI MEMORY — a short, owner-curated list of standing house rules / corrections
// the assistant keeps in mind on EVERY reply (e.g. "always reply in the
// customer's language", "Daily Free max ₱888", "never promise payout times").
// Toggle on/off; capped so it stays a tight rulebook (not a knowledge dump —
// big content belongs in the Knowledge upload / RAG).
export async function getAiMemoryEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'ai_memory_enabled');
  return typeof o === 'boolean' ? o : true; // on by default (empty memory = no effect)
}
export async function getAiMemory(market: string): Promise<string> {
  const o = await getConfig<string>(market, 'ai_memory');
  return typeof o === 'string' ? o.trim().slice(0, 2500) : '';
}

// RISK GATE categories the owner has turned OFF for this market (comma-separated
// ids in config). self_harm and underage can NEVER be disabled — duty-of-care /
// legal (CLAUDE.md 4c: a guard with a documented, intentional bypass that still
// protects the non-negotiable cases).
const UNDISABLEABLE_RISK = new Set(['self_harm', 'underage']);
// GUARD (rule 4c) — responsible gambling only on casino markets (owner
// 2026-12-05: "judi hanya untuk market kasino, kategori resiko lain tetap
// berlaku"). Protects against: a shop / broker / F&B customer's closing line
// "terima kasih, sudah cukup" ("thanks, that's all") judged "I've had enough
// gambling" → the RG script + a human takeover on OptiShop (live 2026-12-05).
// A turn of a company whose market has a business description (non-casino,
// src/llm/business.ts isNonCasinoChat) gets 'responsible_gambling' added to its
// disabled list — the regex AND the LLM judge both skip it. Every other
// category (dispute, threat, regulator, chargeback, self_harm, underage…)
// still applies. False trigger: a non-casino market whose customers do raise
// gambling problems. Bypass: clear that market's business type in Markets
// (back to "iGaming").
export async function getDisabledRiskCategories(market: string): Promise<string[]> {
  const o = await getConfig<string>(market, 'disabled_risk_categories');
  const own = typeof o === 'string' && o.trim()
    ? o.split(',').map((s) => s.trim().toLowerCase()).filter((s) => s && !UNDISABLEABLE_RISK.has(s))
    : [];
  const { isNonCasinoChat } = await import('../llm/business.js');
  return isNonCasinoChat() && !own.includes('responsible_gambling') ? [...own, 'responsible_gambling'] : own;
}

// How many prior turns of the chat the AI remembers per reply. Range 4..200,
// where 200 (the max) effectively = the WHOLE chat for any realistic
// conversation. Floored at 4 on purpose: below that the AI loses the thread of
// the conversation and becomes useless. Always also bounded by a char-budget.
export const MEM_TURNS_MIN = 4;
export const MEM_TURNS_MAX = 200; // == "whole chat"
export async function getMemoryMaxTurns(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'memory_max_turns');
  if (typeof o === 'number') return Math.min(MEM_TURNS_MAX, Math.max(MEM_TURNS_MIN, Math.round(o)));
  return MEM_TURNS_MAX; // default: whole chat
}

// AI cleanup/restructure of uploaded SOP/handbook/BO-flow documents on upload
// (facts preserved). Default on; owner-toggleable.
export async function getKnowledgeAutoclean(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'knowledge_autoclean');
  return typeof o === 'boolean' ? o : true;
}

// On upload, generate a few realistic customer questions per chunk and embed them
// alongside the answer, so retrieval matches how customers really phrase things.
// Adds LLM calls at upload time only (not per message). Default on; toggleable.
export async function getKnowledgeSynthQuestions(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'knowledge_synth_questions');
  return typeof o === 'boolean' ? o : true;
}

// Cosine score at/above which a matching reply template/banner is delivered
// (language-adapted, facts kept exact) instead of a freshly generated answer.
export async function getTemplateMatchThreshold(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'template_match_threshold');
  if (typeof o === 'number' && o > 0 && o <= 1) return o;
  return 0.7;
}

// Alerting/monitoring config — push health notifications to Lark / Telegram.
export interface AlertConfig {
  enabled: boolean;
  larkWebhook: string | null;
  telegramToken: string | null;
  telegramChatId: string | null;
  slowSec: number;            // alert when a single reply takes longer than this
}
export async function getAlertConfig(market: string): Promise<AlertConfig> {
  const enabled = await getConfig<boolean>(market, 'alerts_enabled');
  const lark = await getConfig<string>(market, 'alert_lark_webhook');
  const tgTok = await getConfig<string>(market, 'alert_telegram_token');
  const tgChat = await getConfig<string>(market, 'alert_telegram_chat_id');
  const slow = await getConfig<number>(market, 'alert_slow_threshold_sec');
  return {
    enabled: enabled === true,
    larkWebhook: typeof lark === 'string' && lark.trim() ? lark.trim() : null,
    telegramToken: typeof tgTok === 'string' && tgTok.trim() ? tgTok.trim() : null,
    telegramChatId: typeof tgChat === 'string' && tgChat.trim() ? tgChat.trim() : null,
    slowSec: typeof slow === 'number' && slow > 0 ? slow : 15,
  };
}

// Idle follow-up: minutes of customer silence (after the bot's last message)
// before the AI proactively nudges "anything else I can help with?". Owner-
// tunable per market (Settings → "Nudge after this many minutes of
// silence"). Default 5 (owner 2026-09-26; was 10).
export async function getIdleFollowupMinutes(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'idle_followup_minutes');
  if (typeof o === 'number' && o >= 1 && o <= 1440) return Math.round(o);
  return 5;
}

// Minutes after the idle follow-up (with still no customer reply) before an
// AI-handled conversation auto-closes. Default 30 (owner 2026-10-14; was 5).
export async function getIdleCloseAfterMinutes(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'idle_close_after_minutes');
  if (typeof o === 'number' && o >= 1 && o <= 1440) return Math.round(o);
  return 30;
}

// Minutes an AI-only chat may sit with the AI's reply unanswered before it
// auto-archives (owner request 2026-10-03). Default 30 (owner 2026-10-14; was 5).
export async function getAiIdleArchiveMinutes(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'ai_idle_archive_minutes');
  if (typeof o === 'number' && o >= 1 && o <= 1440) return Math.round(o);
  return 30;
}

// Minutes a human-handled chat may sit with the agent's last message
// unanswered before it auto-ends (owner 2026-10-14). Default 5.
export async function getHumanIdleCloseMinutes(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'human_idle_close_minutes');
  if (typeof o === 'number' && o >= 1 && o <= 1440) return Math.round(o);
  return 5;
}

// Minutes a human-paused open chat may go without an agent message before the
// bot auto-resumes (owner 2026-10-16). Default 30; 0 = off (agents resume by
// hand with "Resume bot").
export async function getHumanIdleResumeMinutes(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'human_idle_resume_minutes');
  if (typeof o === 'number' && o >= 0 && o <= 1440) return Math.round(o);
  return 30;
}

// Minutes a human-paused open chat that an agent has answered may sit with
// NOBODY writing (customer or agent) before the bot auto-resumes (owner
// 2026-10-16). Default 5; 0 = off.
export async function getHumanChatIdleResumeMinutes(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'human_chat_idle_resume_minutes');
  if (typeof o === 'number' && o >= 0 && o <= 1440) return Math.round(o);
  return 5;
}

// Minutes a customer may wait for their FIRST agent reply after a handoff
// (the console's red reply timer) before the AI takes the chat back and tells
// them CS is serving a queue (owner 2026-12-12). Default 2; 0 = off.
export async function getQueueWaitResumeMinutes(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'queue_wait_resume_minutes');
  if (typeof o === 'number' && o >= 0 && o <= 120) return Math.round(o);
  return 2;
}

export function _clearConfigCacheForTest(): void {
  cache.clear();
}
