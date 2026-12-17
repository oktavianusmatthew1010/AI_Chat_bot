// Dry-run for the dashboard "Test the AI" console.
//
// It runs the REAL production pipeline (runPipeline) against a per-market
// __sandbox__ conversation, but inside runWithLiveChatClient(capturingClient, …)
// so nothing is ever sent to a customer. Because it is the exact same code path,
// the console now reflects LIVE behaviour — conversation memory, the risk guard,
// the account/KYC branch, closing messages, everything. (The previous version
// re-implemented the pipeline here and drifted from production, which is why the
// console could show a different reply than the live LiveChat bot.)
import type { ClientInfo } from '../lib/user-agent.js';
import { db } from '../db/pool.js';
import { detectLanguage, looksClearlyEnglish } from './stages/detect.js';
import { translateToEnglish } from './stages/translate.js';
import { classifyIntent } from './stages/intent.js';
import { runWithLiveChatClient, CapturingLiveChatClient } from '../connectors/livechat/client.js';
import { isCodarySourceFile } from '../retrieval/pgvector.js';
import { logger } from '../lib/logger.js';
import { getFeedbackSurveyEnabled, feedbackSurveyConfig, type FeedbackSurveyConfig } from '../config/store.js';
import type { NormalizedInbound } from '../connectors/livechat/normalize.js';

export interface SimulateScreenshot { caption: string | null; dataUri: string; }

export interface SimulateResult {
  company?: string | null;
  conversationId: number;
  lang: string;
  englishText: string;
  intent: string;
  accountSpecific: boolean;
  risk: { category: string; source: string; severity?: string } | null;
  action: 'auto_send' | 'handoff';
  reason?: string;
  confidence: number | null;               // null = scripted reply (identity ask, handoff ack) — never model-scored
  grounded: boolean;
  source: 'codary' | 'non';                   // did the grounding chunk come from Codary?
  reply: string;                              // the actual reply the customer would receive
  paused?: boolean;
  /** The chat is with (or queued for) a human after this turn, whether or not a notice was shown. */
  withHuman?: boolean;                           // true when `reply` is a test-tool notice (ai_paused), not something the AI "said" — render as a neutral system note, not under the bot's own name/badge
  screenshots: SimulateScreenshot[] | null;   // real image bytes (as data URIs) the customer would get
  hits: Array<{ heading: string | null; source: string | null; category: string | null; score: number }>;
  visionDescription: string | null;           // what the AI's vision step read off an attached image, if any
  quickReplies: string[] | null;              // a BLOCKING question's tappable options (e.g. receipt-confirm Yes/No) — takes over the chip row
  surveyCard: FeedbackSurveyConfig | null;     // the rich rating card, shown once the CSAT prompt above has just been asked
  humanShortcutTitle: string | null;          // the shortcut card's own question — rendered as a card bubble with its buttons, NOT folded into reply
  humanShortcutClose: string | null;          // the same card's "No, close chat" label, shown before humanShortcut
  merged?: boolean;                            // folded into a later message of the same burst (its reply carries this one)
  catalog?: boolean;
  /** Campaign game card the widget animates with this reply (src/campaigns/engine.ts GamePayload). */
  game?: import('../campaigns/engine.js').GamePayload | null;
  ended?: boolean;                            // the chat was closed during this turn ("Tidak, tutup chat") — the widget shows the rating + new session                          // show the shop's product catalog card (commerce/catalog-intent.ts)
  humanShortcut: string | null;               // "Talk to a human" button label, once offered — a nudge ON TOP of the normal turn, never a replacement for quickReplies/surveyCard/the topic menu
}

export interface SimulateImage {
  dataUri: string; // data:<mime>;base64,<...> — no public URL exists for a browser upload
  filename?: string;
  /** The file's checked type when it isn't a PDF (a member video, 2026-11-04). */
  mime?: string;
}

let sandboxSeq = 0;

// A client-supplied per-tab test-session id, embedded in livechat_chat_id (see
// sandboxKey below). Queries are parameterized so there's no injection risk;
// this is just a hygiene cap against garbage/oversized keys bloating the table.
export function normalizeSandboxSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  return s && s.length <= 64 && /^[A-Za-z0-9_-]+$/.test(s) ? s : null;
}

export function sandboxKey(market: string, company?: string | null, sessionId?: string | null): string {
  return `__sandbox__:${market}:${company || 'all'}${sessionId ? ':' + sessionId : ''}`;
}

export async function sandboxConversationId(marketId: number, market: string, company?: string | null, sessionId?: string | null): Promise<number> {
  const conn = await db();
  const key = sandboxKey(market, company, sessionId);
  const r = await conn.query<{ id: number }>(
    // Tagged with the company's brand in ITS market (staging 2026-11-13: a PK
    // test chat had no brand, so no PK agent could take it).
    `INSERT INTO conversations (market_id, livechat_chat_id, livechat_thread_id, brand_id)
       VALUES ($1, $2, $3, (SELECT id FROM brands WHERE market_id = $1 AND lower(name) = lower($4::text)
                              ORDER BY (name = $4::text) DESC, (assigned_team_group_id IS NOT NULL) DESC, id LIMIT 1))
     ON CONFLICT (livechat_chat_id) WHERE state = 'open' DO UPDATE SET market_id = EXCLUDED.market_id,
       brand_id = COALESCE(conversations.brand_id, EXCLUDED.brand_id)
     RETURNING id`,
    [marketId, key, key, company ?? null],
  );
  return r.rows[0]!.id;
}

// Reset the console's memory (the "Clear" button). Because the console now has
// REAL conversation memory, this wipes the sandbox conversation's messages +
// identity/CSAT state so the next test starts from a clean slate. Scoped to the
// caller's own (company, sessionId) thread — clearing one tester's test session
// must never wipe another concurrent session's conversation.
export async function clearSandbox(market: string, company?: string | null, sessionId?: string | null): Promise<void> {
  const conn = await db();
  const row = (await conn.query<{ id: number }>(
    "SELECT id FROM conversations WHERE livechat_chat_id = $1 AND state = 'open'",
    [sandboxKey(market.toUpperCase(), company, sessionId)],
  )).rows[0];
  if (!row) return;
  await conn.query('DELETE FROM messages WHERE conversation_id = $1', [row.id]);
  // Reset EVERY per-conversation flag, not just identity: a leftover pending
  // CSAT prompt makes the next message be read as a star rating (typing "1" to
  // pick item 1 from a list returned "Thank you for the 1-star feedback").
  // ai_paused/assigned_agent_id matter just as much: a case that ends in a
  // handoff (e.g. a risk or account-issue case) leaves this sandbox
  // conversation paused, and without resetting it here every case that runs
  // after it in the same suite silently short-circuits to the "this test
  // conversation is paused" notice instead of exercising the pipeline.
  // identity_status is `NOT NULL DEFAULT 'none'` (migration 003) — this whole
  // UPDATE was throwing a not-null violation on THAT column alone and being
  // swallowed by the catch below, so NONE of these fields, not just
  // ai_paused, had ever actually been reset by "Clear". Caught 2026-09-23
  // when a full `npm run regress` run showed 100/108 failures, every one
  // showing that same stale "paused" notice cascading from the first handoff
  // case onward, and the fix below re-verified against a fresh run.
  await conn.query(
    `UPDATE conversations
        SET identity_status = 'none',
            identity_status_at = NULL,
            csat_requested = FALSE,
            csat_score = NULL,
            csat_rated_at = NULL,
            csat_comment = NULL,
            clarify_count = 0,
            pending_receipt = NULL,
            pending_kyc_intent = NULL,
            pending_game_issue = NULL,
            pending_image_clarify = NULL,
            pending_username_receipt = NULL,
            pending_receipt_username = NULL,
            pending_missing_wd = NULL,
            pending_deposit = NULL,
            member_username = NULL,
            stated_username = NULL,
            stated_username_at = NULL,
            username_conflict = NULL,
            username_conflict_at = NULL,
            idle_followup_sent_at = NULL,
            human_shortcut_offered_at = NULL,
            ai_paused = FALSE,
            assigned_agent_id = NULL
      WHERE id = $1`,
    [row.id],
  ).catch((err) => { logger.warn({ err: String(err) }, 'clearSandbox reset failed'); });
}

export async function simulateReply(
  market: string,
  text: string,
  _langOverride?: 'auto' | 'en' | 'tl', // the real pipeline decides language from the message + ai_memory rules
  company?: string | null,
  image?: SimulateImage | null,
  sessionId?: string | null,
  // A real LiveChat customer never sees an internal agent-only note (e.g. the
  // AI handoff summary, sent with visibility:'agents') — only human agents do.
  // The internal Admin Test Console deliberately keeps showing them (staff
  // testing the pipeline want to see what the agent would see); the public
  // per-company shareable link (/chatbot-:company, src/server.ts) does not,
  // since real visitors use it. Defaults to showing everything, matching
  // existing behavior for every caller that doesn't pass this.
  hideInternalNotes?: boolean,
  // A customer PDF (already checked for %PDF- by the route). Stored for the
  // human agent as a file; the AI never reads it (same as LiveChat/Telegram).
  file?: SimulateImage | null,
  // A topic-menu subcategory tap (see PipelineInput.fromMenu).
  fromMenu?: boolean,
  // Where the visitor is chatting from (desktop / mobile / in-app), shown to agents.
  client?: ClientInfo | null,
): Promise<SimulateResult> {
  // Dynamic import avoids a static import cycle (index.ts is the big pipeline module).
  const { runPipeline } = await import('./index.js');
  const conn = await db();
  const marketUC = market.toUpperCase();
  const marketId = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code = $1', [marketUC])).rows[0]?.id;
  if (marketId == null) throw new Error(`unknown market ${market}`);
  const companyName = company?.trim() || null;
  // A company of a market borrowing this market's AI (Market menu) is filed
  // under its own market; the pipeline below still runs as `market`.
  const { filingMarketId } = await import('../admin/companies.js');
  const convId = await sandboxConversationId(await filingMarketId(marketUC, companyName, marketId), marketUC, companyName, sessionId);
  const chatKey = sandboxKey(marketUC, companyName, sessionId);
  if (client) {
    await conn.query('UPDATE conversations SET client_info = $2 WHERE id = $1 AND client_info IS DISTINCT FROM $2::jsonb', [convId, JSON.stringify(client)])
      .catch((err) => { logger.warn({ err: String(err) }, 'client_info update failed'); });
  }

  // Run the REAL pipeline; the capturing client records everything it would send.
  const capturing = new CapturingLiveChatClient();
  let groundingSource: string | null = null;
  const inbound: NormalizedInbound = {
    livechat_chat_id: chatKey,
    livechat_thread_id: chatKey,
    livechat_event_id: `${chatKey}:${Date.now()}:${(sandboxSeq += 1)}`,
    author_id: 'sandbox-customer',
    text,
    created_at: new Date().toISOString(),
    visibility: 'all',
    // A data: URI works exactly like a real LiveChat CDN URL to the vision
    // stage (describeImage just forwards `url` to the provider) — a browser
    // upload has no public URL, so this is the natural transport.
    ...(image ? { attachments: [{ type: 'image', url: image.dataUri, filename: image.filename }] } : {}),
    // A PDF or, since 2026-11-04, a member video (its type checked from the bytes by the route).
    ...(file ? { files: [{ type: file.mime ?? 'application/pdf', url: file.dataUri, filename: file.filename || (file.mime ? 'video.mp4' : 'document.pdf') }] } : {}),
  };
  const pipelineStatus = await runWithLiveChatClient(capturing, () => runPipeline({
    market: marketUC,
    inbound,
    company: companyName || undefined,
    fromMenu: !!fromMenu,
    onGroundingSource: (sourceFile) => { groundingSource = sourceFile; },
  }));

  const msgs = capturing.events.filter((e) => e.kind === 'message' && e.text && !(hideInternalNotes && e.visibility === 'agents'));
  const imgs = capturing.events.filter((e) => e.kind === 'image' && e.b64);
  const transferred = capturing.events.some((e) => e.kind === 'transfer');
  // rich_message cards (the queue "Continue with AI" button, the "Talk to a
  // human" shortcut) previously vanished entirely from the console — captured
  // upstream as a generic 'image' with no title/buttons, so a tester could
  // never see them without a real LiveChat chat. Fold the card's title into
  // the visible reply; its button surfaces separately as humanShortcut below
  // (NOT merged into quickReplies) — unlike a pending receipt yes/no,
  // this is a nudge on top of the normal turn, not a replacement for it, so
  // the widget needs to tell the two apart to keep showing its topic menu
  // alongside it (tapping it re-sends its text as the next customer message,
  // same as any other quick reply — good enough to preview the flow even
  // though a real customer's tap fires the actual postback instead).
  const richCards = capturing.events.filter((e) => e.kind === 'rich_message' && !(hideInternalNotes && e.visibility === 'agents'));
  const humanShortcut = richCards.flatMap((c) => c.buttons ?? []).find((b) => b.postback_id.startsWith('talk_to_human:'))?.text ?? null;
  const humanShortcutClose = richCards.flatMap((c) => c.buttons ?? []).find((b) => b.postback_id.startsWith('close_chat:'))?.text ?? null;
  // The shortcut card renders as its own card bubble (title + buttons inside,
  // like LiveChat shows it), so its title stays OUT of the reply text.
  // A card with only "No, close chat" (Live Agent hidden) is the same card.
  const isShortcutCard = (c: (typeof richCards)[number]) => (c.buttons ?? []).some((b) => b.postback_id.startsWith('talk_to_human:') || b.postback_id.startsWith('close_chat:'));
  const humanShortcutTitle = richCards.find(isShortcutCard)?.title ?? null;
  const reply = [...msgs.map((m) => m.text as string), ...richCards.filter((c) => !isShortcutCard(c)).map((c) => c.title).filter((t): t is string => !!t)].join('\n\n');
  const screenshots: SimulateScreenshot[] | null = imgs.length
    ? imgs.map((i) => ({ caption: i.caption ?? null, dataUri: `data:${i.mime ?? 'image/png'};base64,${i.b64 ?? ''}` }))
    : null;

  // The vision stage (pipeline/index.ts) mutates inbound.text IN PLACE to fold
  // in "[Image the customer sent: <description>]" when it ran — pull it back
  // out here so the caller/UI can show what the AI actually read off the image.
  const visionMatch = image ? inbound.text.match(/\[Image the customer sent: ([\s\S]*)\]$/) : null;
  const visionDescription = visionMatch ? (visionMatch[1] ?? null) : null;

  // Display metadata: language + intent, and the real confidence the pipeline
  // persisted on the reply it just wrote. Use the (possibly vision-augmented)
  // text so an image-only message (no typed text) still gets meaningful
  // lang/intent metadata instead of running detection on an empty string.
  // This lang/intent metadata is a debug aid for the console only — the `reply`
  // above already reflects whatever runPipeline actually produced (including a
  // graceful handoff if the LLM was unavailable). A metadata-only LLM call must
  // never turn an already-succeeded/degraded pipeline run into a 500 for the
  // test console, so failures here fall back to placeholders instead of throwing.
  const textForMeta = (inbound.text || text || '').trim();
  let lang = 'en';
  let englishText = '';
  let intent: { intent: string; confidence: number; accountSpecific: boolean } = { intent: 'other', confidence: 0, accountSpecific: false };
  // A locked per-company production link (hideInternalNotes) never shows this
  // debug line (server.ts chatbotPluginJs), so the two LLM calls behind it are
  // skipped there — the visitor was waiting ~1-2 s on them after the reply
  // was already written (owner 2026-11-17: reply under 3 s).
  if (textForMeta && !hideInternalNotes) {
    try {
      const det = await detectLanguage(convId, textForMeta);
      lang = looksClearlyEnglish(textForMeta) ? 'en' : det.lang === 'en' ? 'en' : 'tl';
      englishText = await translateToEnglish(convId, textForMeta, det.lang);
      // Show the intent the PIPELINE itself classified and persisted for this
      // turn (with conversation history), not a fresh context-blind re-run —
      // re-classifying "Back to my issue, why is it still pending?" alone
      // showed testers prize_claim_general while the pipeline had actually
      // used withdrawal_delayed (QA 2026-09-28). Turns that a pre-classification
      // gate answered (pending-slot asks, receipt confirm) have no persisted
      // intent; those still fall back to the standalone classification.
      const persisted = (await conn.query<{ intent: string | null; confidence: number | null }>(
        "SELECT intent, confidence FROM messages WHERE conversation_id = $1 AND livechat_event_id = $2 AND role = 'customer' LIMIT 1",
        [convId, inbound.livechat_event_id],
      )).rows[0];
      // accountSpecific isn't persisted, so it still comes from the standalone
      // call (same single call as before — no extra cost).
      intent = await classifyIntent(convId, englishText);
      if (persisted?.intent) intent = { ...intent, intent: persisted.intent, confidence: persisted.confidence ?? 0 };
    } catch (err) {
      logger.error({ err: String(err), convId }, 'simulate: lang/intent metadata failed; showing reply without it');
    }
  }
  // The language the pipeline actually replied in (en / id / tl / …), not a
  // fresh English-or-Taglish guess (owner 2026-11-23: Indonesian chats showed "Taglish").
  const actualLang = (await conn.query<{ l: string | null }>('SELECT reply_lang l FROM conversations WHERE id = $1', [convId]).catch(() => ({ rows: [] as Array<{ l: string | null }> }))).rows[0]?.l;
  if (actualLang) lang = actualLang;
  // The scored reply of THIS turn — not simply the last bot row, which is
  // often an unscored follow-up line ("Is there anything else…?") sent right
  // after a scored answer, and made that answer show as "not scored".
  const lastBot = (await conn.query<{ confidence: number | null }>(
    `SELECT MAX(b.confidence) AS confidence FROM messages b
      WHERE b.conversation_id = $1 AND b.role = 'bot'
        AND b.id > COALESCE((SELECT MAX(c.id) FROM messages c WHERE c.conversation_id = $1 AND c.livechat_event_id = $2), 0)`,
    [convId, inbound.livechat_event_id],
  )).rows[0];

  // The receipt-confirmation gate (pipeline/index.ts) persists pending_receipt
  // exactly while it's waiting on the customer's yes/no — surface that as
  // tappable quick replies for the widget/Test Console to render as chips.
  const pendingReceipt = (await conn.query<{ pending_receipt: unknown }>(
    'SELECT pending_receipt FROM conversations WHERE id = $1', [convId],
  )).rows[0]?.pending_receipt;
  // A clarify-with-buttons turn (stages/clarify-options.ts) offers its choices here too.
  const { takeChoices } = await import('./stages/clarify-options.js');
  const choices = takeChoices(convId);
  const quickReplies = pendingReceipt ? ["Yes, that's correct", "No, that's wrong"] : choices;

  // handleCsat (pipeline/index.ts) just set csat_requested=TRUE and sent the
  // text prompt above the exact turn the closing message was detected — surface
  // the rich rating card for the SAME turn, same "post-hoc state read" pattern
  // as pendingReceipt/quickReplies above. Once csat_score is set (rated), never
  // show it again — matches handleCsat's own "already rated" gate.
  const csatState = (await conn.query<{ csat_requested: boolean; csat_score: number | null }>(
    'SELECT csat_requested, csat_score FROM conversations WHERE id = $1', [convId],
  )).rows[0];
  const surveyCard = (csatState?.csat_requested && csatState.csat_score == null && await getFeedbackSurveyEnabled(marketUC))
    ? await (await import('../feedback/survey.js')).resolveSurvey(marketUC, company)
    : null;

  // A conversation that's ai_paused (handed off, or a human already replied
  // to it — see sendAgentReplyToConversation) makes runPipeline return
  // immediately with NO message/transfer event at all, which otherwise shows
  // up here as a bare, unexplained "(no reply captured)" — confusing for a
  // tester who doesn't know this sandbox session was ever paused. Give them
  // an actionable reason instead of silence.
  let pausedNotice: string | null = null;
  if (!reply && !transferred) {
    const pausedRow = (await conn.query<{ ai_paused: boolean }>(
      'SELECT ai_paused FROM conversations WHERE id = $1', [convId],
    )).rows[0];
    if (pausedRow?.ai_paused) {
      pausedNotice = "This test conversation is paused — it was handed off to a human (or a human already replied here), so the AI won't answer on it anymore. Press Clear to start a fresh test.";
    }
  }

  // A real visitor (per-company page, API) never reads a console placeholder as
  // an answer (JAVA QA ADM-047: "(no reply captured)"); a card-only turn has none either.
  const placeholder = hideInternalNotes || humanShortcutTitle || (file && !text.trim() && !image) ? ''
    : transferred ? '(handed off — a human agent takes over)' : '(no reply captured)';
  const { takeCatalogTurn } = await import('../commerce/catalog-intent.js');
  const catalog = takeCatalogTurn(convId);
  const { takeGameTurn } = await import('../campaigns/engine.js');
  const game = takeGameTurn(convId);
  const after = (await conn.query<{ s: string; p: boolean }>("SELECT state s, (ai_paused AND state = 'open') p FROM conversations WHERE id = $1", [convId])).rows[0];
  const ended = after?.s !== 'open';
  return {
    catalog,
    game,
    ended,
    company: companyName,
    conversationId: convId,
    lang,
    englishText,
    intent: intent.intent,
    accountSpecific: intent.accountSpecific,
    risk: null,
    action: transferred ? 'handoff' : 'auto_send',
    reason: transferred ? 'handed to a human agent' : undefined,
    // Only what the pipeline actually scored and grounded. Scripted replies
    // (identity asks, handoff acks) carry no score, so they report null ("not
    // scored") instead of the old invented 0.9 / 0.5 — and "grounded" means a knowledge chunk
    // actually backed the reply, not merely that a reply exists (the old
    // `reply.length > 0` made every reply look grounded, QA 2026-09-28).
    confidence: lastBot?.confidence ?? null,
    grounded: groundingSource !== null,
    source: isCodarySourceFile(groundingSource) ? 'codary' : 'non',
    // A PDF-only turn replies with the received-file card only (its title and
    // buttons ride in humanShortcut*) — an empty reply, so no extra bubble.
    // 'merged': this message was folded into a later one of the same burst,
    // which carries the reply — nothing to show for this one.
    merged: pipelineStatus === 'merged',
    reply: pipelineStatus === 'merged' ? '' : (reply || pausedNotice || placeholder),
    paused: !!pausedNotice,
    withHuman: !transferred && !!after?.p,
    screenshots,
    hits: [],
    visionDescription,
    quickReplies,
    surveyCard,
    humanShortcutTitle,
    humanShortcutClose,
    humanShortcut,
  };
}
