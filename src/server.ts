import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { logger } from './lib/logger.js';
import { env, instanceMarket } from './config/env.js';
import { db } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { reconcileMarketsToDb } from './config/markets.js';
import { verifyWebhookBody } from './connectors/livechat/webhook-verify.js';
import { normalizeIncomingEvent } from './connectors/livechat/normalize.js';
import type { AnyWebhook, ChatDeactivatedWebhook, IncomingChatWebhook, IncomingEventWebhook, IncomingRichMessagePostbackWebhook } from './connectors/livechat/types.js';
import { enqueue, registerHandler, queueDepth } from './queue/index.js';
import { runPipeline, runChatOpened, runChatClosed, runQueuePostback, renderInLang, greetingPreview, WANTS_HUMAN_RE } from './pipeline/index.js';
/** A short "talk to a human" message skips the queue's concurrency cap (queue/index.ts `urgent`). */
const isUrgentHumanAsk = (text: string | null | undefined): boolean => !!text && text.trim().length <= 80 && WANTS_HUMAN_RE.test(text);
import { registerAdminApi } from './admin/api.js';
import { registerMonitoring } from './admin/monitoring.js';
import { normalizeCompanyDb, getCompanyAvatar } from './admin/companies.js';
import { liveChatClient } from './connectors/livechat/client.js';
import { getIdleFollowupMinutes, getIdleCloseAfterMinutes, getAiIdleArchiveMinutes, getHumanIdleCloseMinutes, getHumanIdleResumeMinutes, getHumanChatIdleResumeMinutes, getQueueWaitResumeMinutes, getAiPersona, getAiName, getFeedbackSurveyEnabled, feedbackSurveyConfig } from './config/store.js';
import { verifyTelegramSecret } from './connectors/telegram/webhook-verify.js';
import { normalizeTelegramUpdate, telegramChatKey } from './connectors/telegram/normalize.js';
import { telegramClient } from './connectors/telegram/client.js';
import type { TelegramUpdate } from './connectors/telegram/types.js';
import { menuKeyboard, menuLeafText, menuNodeLabel, menuPathValid, parseMenuCallback } from './connectors/telegram/menu.js';
import type { NormalizedInbound } from './connectors/livechat/normalize.js';
import { MAX_VIDEO_BYTES, VIDEO_TOO_LARGE_TYPE, videoMimeFromBytes } from './lib/video.js';

const PIPELINE_JOB = 'pipeline.run';
const CHAT_OPENED_JOB = 'pipeline.chat_opened';
const CHAT_CLOSED_JOB = 'pipeline.chat_closed';
const QUEUE_POSTBACK_JOB = 'pipeline.queue_postback';
const IDLE_FOLLOWUP_TEXT_EN = 'Thank you for contacting us! Is there anything else I can help you with?';

function chatbotPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>AI-CS Chatbot Test</title>
  <style>
    body { margin: 0; min-height: 100vh; font-family: Inter, system-ui, -apple-system, Segoe UI, sans-serif; background: #f8fafc; color: #0f172a; }
    .wrap { min-height: 100vh; display: grid; place-items: center; padding: 24px; }
    .panel { width: min(920px, 100%); display: grid; grid-template-columns: 1fr 380px; gap: 24px; align-items: center; }
    h1 { font-size: clamp(30px, 5vw, 58px); line-height: 1; margin: 0 0 14px; letter-spacing: 0; }
    p { font-size: 16px; line-height: 1.6; color: #475569; margin: 0; max-width: 56ch; }
    .code { margin-top: 22px; padding: 14px; border: 1px solid #dbe3ef; border-radius: 8px; background: #fff; font-size: 13px; color: #334155; overflow-x: auto; }
    @media (max-width: 820px) { .panel { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="panel">
      <main>
        <h1>AI-CS Chatbot</h1>
        <p>Use the chat bubble in the bottom-right corner to test the same bot pipeline from the web. It uses the sandbox conversation, so it will not send anything to LiveChat customers.</p>
        <div class="code">&lt;script src="${'/chatbot-plugin.js'}" data-market="${instanceMarket()}" data-company="Winmaya"&gt;&lt;/script&gt;</div>
      </main>
    </div>
  </div>
  <script src="/chatbot-plugin.js" data-market="${instanceMarket()}"></script>
</body>
</html>`;
}

// A shareable link for one company's own AI support chat — /chatbot-:company
// below. Unlike chatbotPage() (the internal multi-brand test page), this
// locks the widget to ONE brand (data-lock-company hides its company
// dropdown) and drops the "test/sandbox" framing from the customer-facing
// copy. `company` is always a value already validated against the
// companies registry (normalizeCompanyDb, src/admin/companies.ts) by the
// caller, never raw user input, so no HTML-escaping is needed here.
function chatbotCompanyPage(company: string, avatarUrl?: string | null): string {
  // The chat itself renders fullscreen (data-fullscreen, see chatbotPluginJs)
  // and covers this body entirely as soon as the script runs — this markup
  // is only what's visible for the instant before that, so it's kept
  // minimal. overflow:hidden avoids a scrollbar flash behind the fixed box.
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${company} Support</title>
  <style>
    body { margin: 0; height: 100vh; overflow: hidden; font-family: Inter, system-ui, -apple-system, Segoe UI, sans-serif; background: #f8fafc; color: #0f172a; display: grid; place-items: center; }
    p { font-size: 14px; color: #94a3b8; }
  </style>
</head>
<body>
  <p>Loading ${company} Support…</p>
  <script src="/chatbot-plugin.js" data-market="${instanceMarket()}" data-company="${company}" data-lock-company="true" data-fullscreen="true"${avatarUrl ? ` data-avatar="${avatarUrl}"` : ''}></script>
</body>
</html>`;
}

function chatbotSamplePage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Winmaya Support Demo</title>
  <style>
    :root { color-scheme: light; --ink:#14213d; --muted:#5f6c7b; --line:#d7dee8; --brand:#0f766e; --gold:#f4b740; --bg:#f5f7fb; }
    * { box-sizing: border-box; }
    body { margin:0; min-height:100vh; font-family: Inter, system-ui, -apple-system, Segoe UI, sans-serif; background:var(--bg); color:var(--ink); }
    header { height:68px; display:flex; align-items:center; justify-content:space-between; padding:0 clamp(18px,4vw,56px); background:#ffffff; border-bottom:1px solid var(--line); }
    .brand { display:flex; align-items:center; gap:10px; font-weight:800; letter-spacing:0; }
    .mark { width:34px; height:34px; border-radius:8px; display:grid; place-items:center; background:var(--brand); color:white; font-weight:900; }
    nav { display:flex; gap:18px; color:var(--muted); font-size:14px; }
    main { min-height:calc(100vh - 68px); }
    .hero { display:grid; grid-template-columns:minmax(0,1.05fr) minmax(320px,.95fr); gap:38px; align-items:center; padding:clamp(34px,6vw,72px) clamp(18px,4vw,56px) 30px; }
    h1 { margin:0 0 14px; font-size:clamp(34px,5vw,66px); line-height:1.02; letter-spacing:0; max-width:11ch; }
    .lead { margin:0; max-width:58ch; color:var(--muted); font-size:17px; line-height:1.65; }
    .actions { display:flex; gap:12px; flex-wrap:wrap; margin-top:24px; }
    .button { border:0; border-radius:8px; padding:12px 16px; font-weight:800; font-size:14px; cursor:pointer; }
    .primary { background:var(--brand); color:white; }
    .secondary { background:#ffffff; color:var(--ink); border:1px solid var(--line); }
    .preview { min-height:380px; border-radius:8px; overflow:hidden; background:#112233; position:relative; box-shadow:0 22px 60px rgba(20,33,61,.18); }
    .preview::before { content:""; position:absolute; inset:0; background:linear-gradient(140deg, rgba(15,118,110,.94), rgba(244,183,64,.82)), url("https://images.unsplash.com/photo-1556745757-8d76bdb6984b?auto=format&fit=crop&w=1200&q=80"); background-size:cover; background-position:center; }
    .screen { position:absolute; left:28px; right:28px; bottom:28px; top:28px; background:rgba(255,255,255,.92); border:1px solid rgba(255,255,255,.7); border-radius:8px; padding:20px; display:grid; align-content:end; gap:12px; }
    .row { height:12px; border-radius:999px; background:#dbe7ea; }
    .row.short { width:58%; }
    .row.med { width:78%; }
    .sample-chat { width:78%; padding:12px 14px; border-radius:8px; background:#0f766e; color:#fff; font-size:14px; line-height:1.45; justify-self:end; }
    .bot-chat { width:84%; padding:12px 14px; border-radius:8px; background:#fff; border:1px solid var(--line); color:var(--ink); font-size:14px; line-height:1.45; }
    .band { padding:22px clamp(18px,4vw,56px) 58px; }
    .steps { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:14px; }
    .step { background:#fff; border:1px solid var(--line); border-radius:8px; padding:16px; min-height:112px; }
    .step strong { display:block; margin-bottom:8px; }
    .step span { color:var(--muted); line-height:1.5; font-size:14px; }
    code { display:block; margin-top:14px; padding:12px; border-radius:8px; background:#101827; color:#e2e8f0; white-space:pre-wrap; overflow-wrap:anywhere; font-size:12px; }
    @media (max-width: 840px) {
      nav { display:none; }
      .hero { grid-template-columns:1fr; }
      .preview { min-height:320px; }
      .steps { grid-template-columns:1fr; }
    }
  </style>
</head>
<body>
  <header>
    <div class="brand"><div class="mark">W</div><span>Winmaya</span></div>
    <nav><span>Promotions</span><span>Wallet</span><span>Support</span></nav>
  </header>
  <main>
    <section class="hero">
      <div>
        <h1>Winmaya Support</h1>
        <p class="lead">A sample customer website with the AI-CS chat plugin installed. Open the chat bubble to test English or Tagalog questions, OTP flows, promotions, deposit help, and company-specific knowledge.</p>
        <div class="actions">
          <button class="button primary" type="button" onclick="document.querySelector('.ai-cs-toggle')?.click()">Open Chat</button>
          <button class="button secondary" type="button" onclick="navigator.clipboard?.writeText(document.querySelector('code')?.innerText || '')">Copy Embed</button>
        </div>
        <code>&lt;script src="${'/chatbot-plugin.js'}" data-market="${instanceMarket()}" data-company="Winmaya"&gt;&lt;/script&gt;</code>
      </div>
      <div class="preview" aria-hidden="true">
        <div class="screen">
          <div class="row med"></div>
          <div class="row short"></div>
          <div class="sample-chat">Paano po makuha ang OTP?</div>
          <div class="bot-chat">Sige po, tutulungan ko kayo. Pakibigay po ang registered full name at phone number para ma-verify muna natin ang account.</div>
        </div>
      </div>
    </section>
    <section class="band">
      <div class="steps">
        <div class="step"><strong>Company Menu</strong><span>The plugin can switch between Winmaya, YesPH, Luckon, BayPH, LuckPH, BigPH, ProPH, SpinHQ, RollPH, C9, or all companies.</span></div>
        <div class="step"><strong>Live Pipeline</strong><span>Messages use the same sandbox simulation path, so no LiveChat customer receives test replies.</span></div>
        <div class="step"><strong>Language Aware</strong><span>Tagalog questions get Taglish replies, and English questions get English replies.</span></div>
      </div>
    </section>
  </main>
  <script src="/chatbot-plugin.js" data-market="${instanceMarket()}" data-company="Winmaya"></script>
</body>
</html>`;
}

// Companies whose chats must NOT get the topic menu: the menu is PH content
// (GCash / PayMaya / PH promotions), wrong for a Thailand (THB) member (owner
// 2026-11-11). Thai-language markets only, per markets.name / code
// (market-lang.ts); other markets keep the menu as before.
// The widget's shop UI (catalog / cart / checkout / payment proof), plain JS
// inlined into the plugin's IIFE below — kept in its own file so it needs no
// template-literal escaping (owner 2026-11-27).
const SHOP_JS = readFileSync(new URL('./commerce/widget-shop.client.js', import.meta.url), 'utf8');
// Campaign game cards (spin wheel / scratch / check-in / quiz), same inlining.
const GAMES_JS = readFileSync(new URL('./campaigns/widget-games.client.js', import.meta.url), 'utf8');

export function chatbotPluginJs(): string {
  return `(function () {
  if (window.__aiCsChatbotPluginLoaded) return;
  window.__aiCsChatbotPluginLoaded = true;
  var script = document.currentScript || {};
  var market = (script.getAttribute && script.getAttribute('data-market')) || 'PH';
  var company = (script.getAttribute && script.getAttribute('data-company')) || '';
  // A per-company shareable link (see /chatbot-:company) pins the visitor to
  // ONE brand — they must never see a dropdown offering every other brand's
  // chat. The internal test pages (/chatbot, /chatbot-sample) still set
  // data-company (for a sensible default) WITHOUT this flag, so their
  // dropdown stays fully switchable for testing every brand.
  var lockCompany = !!(script.getAttribute && script.getAttribute('data-lock-company'));
  // The per-company shareable link (/chatbot-:company) shows the chat as a
  // fullscreen page (no floating bubble/toggle, no collapse) instead of the
  // small bottom-right box the internal test pages use — a real visitor
  // lands on a page that IS the chat, not a widget bolted onto one.
  var fullscreenMode = !!(script.getAttribute && script.getAttribute('data-fullscreen'));
  // Opened inside Telegram's in-app browser? iOS Telegram leaves the User-Agent
  // unchanged, but injects one of these objects — sent as a hint so agents can
  // see "in Telegram" (src/lib/user-agent.ts). Display only.
  var inApp = (window.TelegramWebviewProxy || window.TelegramWebview) ? 'telegram' : '';
  // The brand's own bot avatar (brands.chat_avatar, passed by /chatbot-:company)
  // in place of the 🤖 — header, toggle and every bot message.
  var avatarSrc = (script.getAttribute && script.getAttribute('data-avatar')) || '';
  function avatarInner() {
    if (!avatarSrc) return '🤖';
    return '<img src="' + avatarSrc.replace(/"/g, '') + '" alt="" style="width:100%;height:100%;border-radius:inherit;object-fit:cover;display:block">';
  }
  var origin = new URL((script.src || window.location.href), window.location.href).origin;
  // Browser-wide session id (localStorage, ReqAI TKT-0625): a second tab or
  // window continues the member's open chat instead of starting another one
  // that went to a second agent (#111400 / #111414). Was per tab
  // (sessionStorage); an id already in this tab's sessionStorage is adopted
  // so an open chat survives the switch. No storage (private mode) → per page.
  function genSandboxId() { return (crypto.randomUUID ? crypto.randomUUID() : (Math.random().toString(36).slice(2) + Date.now().toString(36))); }
  function saveSessionId(id) { try { localStorage.setItem('aics_sandbox_session_id', id); } catch (e) { /* private mode */ } try { sessionStorage.setItem('aics_sandbox_session_id', id); } catch (e) { /* private mode */ } }
  var sessionId;
  try { sessionId = localStorage.getItem('aics_sandbox_session_id'); } catch (e) { sessionId = null; }
  if (!sessionId) { try { sessionId = sessionStorage.getItem('aics_sandbox_session_id'); } catch (e) { sessionId = null; } }
  if (!sessionId) sessionId = genSandboxId();
  saveSessionId(sessionId);
  var style = document.createElement('style');
  style.textContent = [
    '.ai-cs-toggle{position:fixed;right:20px;bottom:20px;z-index:2147483000;display:flex;align-items:center;gap:8px;border:0;border-radius:999px;background:var(--aics-p,#4f46e5);color:var(--aics-on,#fff);padding:11px 16px 11px 12px;font:700 14px system-ui;box-shadow:0 18px 40px rgba(var(--aics-rgb,79,70,229),.32);cursor:pointer}',
    '.ai-cs-avatar{width:26px;height:26px;flex-shrink:0;border-radius:999px;background:var(--aics-p,#4f46e5);color:white;display:flex;align-items:center;justify-content:center;font-size:15px;line-height:1}',
    '.ai-cs-toggle .ai-cs-avatar{background:rgba(255,255,255,.22)}',
    // In-chat confirm (owner 2026-10-05): replaces window.confirm, whose browser dialog showed "The page at https://cs-chat… says:".
    '.ai-cs-confirm{position:absolute;inset:0;z-index:30;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(15,23,42,.45);animation:ai-cs-fade .15s ease-out}.ai-cs-confirm-card{width:100%;max-width:300px;background:#fff;border-radius:14px;box-shadow:0 18px 50px rgba(15,23,42,.3);padding:20px 18px 14px;text-align:center}.ai-cs-confirm-title{font-size:16px;font-weight:700;color:#0f172a}.ai-cs-confirm-text{margin-top:6px;font-size:13px;color:#64748b;line-height:1.4}.ai-cs-confirm-btns{margin-top:16px;display:flex;gap:8px}.ai-cs-confirm-btns button{flex:1;border-radius:10px;padding:10px 12px;font-size:14px;font-weight:600;cursor:pointer;border:1px solid #cbd5e1;background:#fff;color:#334155}.ai-cs-confirm-btns .ai-cs-confirm-ok{border-color:#e11d48;background:#e11d48;color:#fff}@keyframes ai-cs-fade{from{opacity:0}to{opacity:1}}',
    '.ai-cs-box{position:fixed;right:20px;bottom:78px;z-index:2147483000;width:min(380px,calc(100vw - 32px));height:min(620px,calc(100vh - 104px));display:none;flex-direction:column;background:white;border:1px solid #dbe3ef;border-radius:var(--aics-radius,12px);box-shadow:0 24px 70px rgba(15,23,42,.22);overflow:hidden;font-family:var(--aics-font,system-ui,-apple-system,Segoe UI,sans-serif);color:#0f172a}',
    // A per-company shareable link fills the whole viewport instead of the
    // small bottom-right box — same on mobile, since position:fixed;inset:0
    // tracks the visual viewport regardless of screen size. env() padding
    // keeps the input clear of an iOS home-indicator/notch.
    '.ai-cs-box.ai-cs-fullscreen{right:0;bottom:0;inset:0;width:100%;height:100%;max-width:none;border-radius:0;border:0;box-shadow:none}',
    // Mobile "×" that ends the chat on the per-company page (owner request 2026-10-03);
    // phones only — a desktop visitor just closes the tab.
    '.ai-cs-end{display:none;border:0;background:#eef1f5;color:#475569;width:36px;height:36px;border-radius:999px;font-size:22px;line-height:1;cursor:pointer;align-items:center;justify-content:center;flex-shrink:0}.ai-cs-end:active{background:#e2e8f0}',
    '@media (max-width:768px){.ai-cs-box.ai-cs-fullscreen .ai-cs-end{display:inline-flex}}',
    '.ai-cs-box.ai-cs-fullscreen .ai-cs-log{padding-bottom:calc(14px + env(safe-area-inset-bottom,0px))}',
    '.ai-cs-box.ai-cs-fullscreen .ai-cs-form{padding-bottom:calc(10px + env(safe-area-inset-bottom,0px))}',
    '.ai-cs-box.ai-cs-fullscreen .ai-cs-user{max-width:min(640px,84%)}.ai-cs-box.ai-cs-fullscreen .ai-cs-col{max-width:min(640px,84%)}',
    '.ai-cs-box.open{display:flex}.ai-cs-head{min-height:72px;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 14px;background:#f8fafc;border-bottom:1px solid #e2e8f0}.ai-cs-head-id{display:flex;align-items:center;gap:10px}.ai-cs-title{font-weight:750;font-size:14px}.ai-cs-sub{font-size:11px;color:#64748b}.ai-cs-controls{display:flex;align-items:center;gap:8px;margin-top:7px}.ai-cs-select{height:30px;border:1px solid #cbd5e1;border-radius:8px;background:white;color:#0f172a;font:12px system-ui;padding:0 8px;max-width:170px}.ai-cs-close{border:0;background:transparent;font-size:22px;color:#64748b;cursor:pointer}',
    '.ai-cs-log{flex:1;overflow:auto;padding:14px;background:#f8fafc;display:flex;flex-direction:column;gap:10px}.ai-cs-row{display:flex;align-items:flex-start;gap:8px;align-self:flex-start;max-width:100%}.ai-cs-msg{white-space:pre-wrap;border-radius:16px;padding:10px 13px;font-size:14px;line-height:1.42}.ai-cs-user{align-self:flex-end;max-width:84%;background:var(--aics-p,#4f46e5);color:var(--aics-on,#fff);border-bottom-right-radius:4px}.ai-cs-bot{align-self:flex-start;background:white;box-shadow:0 1px 2px rgba(15,23,42,.06),0 4px 10px rgba(15,23,42,.05)}.ai-cs-meta{font-size:10px;color:#94a3b8;margin-top:4px}',
    // Per-message avatar: rounded square + gradient (distinct from the round
    // header/toggle avatars) with a small "online" dot, matching the agent
    // identity card look above each bot bubble.
    '.ai-cs-avatar-msg{position:relative;width:32px;height:32px;flex-shrink:0;border-radius:10px;background:linear-gradient(135deg,var(--aics-p1,#6366f1),var(--aics-p,#4f46e5));color:white;display:flex;align-items:center;justify-content:center;font-size:16px;line-height:1}',
    '.ai-cs-online-dot{position:absolute;right:-2px;bottom:-2px;width:10px;height:10px;border-radius:999px;background:#22c55e;border:2px solid #f8fafc}',
    // The name/badge/time strip above every bot bubble, and the column that
    // stacks it with the bubble next to the avatar.
    '.ai-cs-col{display:flex;flex-direction:column;gap:4px;max-width:84%}',
    '.ai-cs-bot-head{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px 8px}.ai-cs-bot-name{font-weight:750;font-size:13px;color:#0f172a}.ai-cs-bot-badge{font-size:10px;font-weight:700;color:#6d28d9;background:#ede9fe;border-radius:999px;padding:2px 8px}.ai-cs-bot-time{font-size:11px;color:#94a3b8}',
    // WhatsApp-style timestamp for the customer's own bubbles (bottom-right,
    // small and muted) — the bot's equivalent lives in the head strip above.
    '.ai-cs-time{font-size:10px;margin-top:4px;text-align:right;color:rgba(255,255,255,.72)}',
    // Date divider: a centered "Today"/"Yesterday"/date pill breaking a
    // full-width hairline, same convention as WhatsApp's day separators.
    '.ai-cs-date-row{display:flex;align-items:center;gap:10px;margin:2px 0}.ai-cs-date-row::before,.ai-cs-date-row::after{content:"";flex:1;height:1px;background:#e2e8f0}',
    '.ai-cs-date-divider{background:#eef1f5;color:#94a3b8;font:700 10px system-ui;letter-spacing:.06em;text-transform:uppercase;white-space:nowrap;padding:4px 12px;border-radius:999px}',
    '.ai-cs-form{border-top:1px solid #e2e8f0;background:white;padding:10px;display:flex;gap:8px}.ai-cs-input{flex:1;resize:none;border:1px solid #cbd5e1;border-radius:10px;padding:9px 10px;font:14px system-ui;outline:none}.ai-cs-send{border:0;border-radius:10px;background:var(--aics-p,#4f46e5);color:white;font:700 13px system-ui;padding:0 13px;cursor:pointer}.ai-cs-send:disabled{opacity:.45;cursor:not-allowed}',
    '.ai-cs-attach{border:0;background:transparent;font-size:19px;line-height:1;cursor:pointer;padding:0 2px;align-self:center;color:#64748b}.ai-cs-attach:disabled{opacity:.45;cursor:not-allowed}',
    '.ai-cs-emoji-wrap{position:relative;align-self:center}.ai-cs-emoji-btn{border:0;background:transparent;font-size:19px;line-height:1;cursor:pointer;padding:0 2px;color:#64748b}.ai-cs-emoji-btn:disabled{opacity:.45;cursor:not-allowed}',
    '.ai-cs-emoji-panel{display:none;position:absolute;bottom:calc(100% + 8px);left:0;width:216px;background:white;border:1px solid #e2e8f0;border-radius:10px;box-shadow:0 12px 30px rgba(15,23,42,.16);padding:8px;grid-template-columns:repeat(6,1fr);gap:2px;z-index:1}.ai-cs-emoji-panel.show{display:grid}.ai-cs-emoji-panel button{border:0;background:transparent;font-size:18px;line-height:1;padding:5px;border-radius:6px;cursor:pointer}.ai-cs-emoji-panel button:hover{background:#f1f5f9}',
    '.ai-cs-preview{display:none;align-items:center;gap:8px;padding:8px 10px;background:var(--aics-soft,#eef2ff);border-top:1px solid #e2e8f0}.ai-cs-preview.show{display:flex}.ai-cs-preview-img{width:34px;height:34px;object-fit:cover;border-radius:6px;border:1px solid var(--aics-border,#c7d2fe)}.ai-cs-preview-name{flex:1;font-size:12px;color:var(--aics-p2,#4338ca);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ai-cs-preview-remove{border:0;background:transparent;color:#64748b;font-size:14px;cursor:pointer}',
    '.ai-cs-dropzone{position:absolute;inset:0;z-index:5;display:none;align-items:center;justify-content:center;background:rgba(var(--aics-rgb,79,70,229),.08);border:2px dashed var(--aics-p,#4f46e5);border-radius:12px;pointer-events:none;color:var(--aics-p2,#4338ca);font:700 13px system-ui;text-align:center;padding:20px}.ai-cs-box.dragover .ai-cs-dropzone{display:flex}',
    '.ai-cs-msg img{max-width:100%;border-radius:8px;display:block;cursor:zoom-in}.ai-cs-msg .ai-cs-text{margin-top:6px}.ai-cs-msg .ai-cs-text:first-child{margin-top:0}',
    '.ai-cs-lightbox{display:none;position:fixed;inset:0;z-index:2147483001;background:rgba(15,23,42,.86);align-items:center;justify-content:center;padding:28px;cursor:zoom-out}.ai-cs-lightbox.show{display:flex}.ai-cs-lightbox img{max-width:100%;max-height:100%;border-radius:8px;box-shadow:0 24px 70px rgba(0,0,0,.45);cursor:default}.ai-cs-lightbox-close{position:absolute;top:16px;right:20px;border:0;background:rgba(255,255,255,.14);color:white;width:34px;height:34px;border-radius:999px;font-size:20px;line-height:1;cursor:pointer}',
    '.ai-cs-quick{align-self:flex-start;max-width:84%;display:flex;flex-wrap:wrap;gap:6px;margin-top:-2px}.ai-cs-chip{border:1px solid var(--aics-border,#c7d2fe);background:var(--aics-soft,#eef2ff);color:var(--aics-p2,#4338ca);border-radius:999px;padding:6px 12px;font:600 12px system-ui;cursor:pointer}.ai-cs-chip:hover{background:var(--aics-soft2,#e0e7ff)}.ai-cs-chip:disabled{opacity:.45;cursor:not-allowed}',
    // The top-level topic menu (only) renders as a labeled "Suggested
    // Services" card grid instead of the plain pill chips used by every
    // deeper drill-down row and the yes/no quick-reply prompts.
    '.ai-cs-quick-label{align-self:stretch;font:700 10px system-ui;letter-spacing:.06em;text-transform:uppercase;color:#94a3b8;margin:2px 2px -2px}',
    '.ai-cs-quick-top{align-self:stretch;max-width:none;display:flex;flex-wrap:wrap;gap:8px}',
    '.ai-cs-chip-top{display:flex;align-items:center;gap:8px;flex:1 1 calc(33.333% - 8px);min-width:118px;border:1px solid #e2e8f0;background:white;color:#334155;border-radius:12px;padding:10px 12px;font:600 13px system-ui;cursor:pointer;box-shadow:0 1px 2px rgba(15,23,42,.04)}.ai-cs-chip-top:hover{border-color:var(--aics-border,#c7d2fe);background:#f5f6ff}.ai-cs-chip-top:disabled{opacity:.45;cursor:not-allowed}',
    '.ai-cs-card-btns{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}.ai-cs-card-btn{border:0;background:#e5e7eb;color:#374151;border-radius:999px;padding:8px 16px;font:700 13px system-ui;cursor:pointer}.ai-cs-card-btn:hover{background:#d1d5db}.ai-cs-card-btn:disabled{opacity:.5;cursor:not-allowed}',
    '.ai-cs-chip-icon{font-size:15px;line-height:1;color:var(--aics-p,#4f46e5)}',
    '.ai-cs-typing{display:flex;align-items:center;gap:4px;padding:4px 2px}.ai-cs-typing span{width:6px;height:6px;border-radius:50%;background:#94a3b8;animation:ai-cs-blink 1.4s infinite both}.ai-cs-typing span:nth-child(2){animation-delay:.2s}.ai-cs-typing span:nth-child(3){animation-delay:.4s}@keyframes ai-cs-blink{0%,80%,100%{opacity:.3;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}',
    // Post-chat rating card (renderSurveyCard) — a self-contained panel with
    // its own option-pill rows per question, distinct from the plain chip rows
    // above since a survey answer SELECTS rather than SENDS immediately.
    '.ai-cs-survey{align-self:stretch;max-width:100%;display:flex;flex-direction:column;gap:12px;background:white;border:1px solid #e2e8f0;border-radius:14px;padding:14px;box-shadow:0 1px 2px rgba(15,23,42,.06),0 4px 10px rgba(15,23,42,.05)}',
    '.ai-cs-survey-title{font:700 12.5px system-ui;color:#334155;margin-bottom:6px}',
    '.ai-cs-survey-opts{display:flex;flex-wrap:wrap;gap:6px}',
    '.ai-cs-survey-opt{display:flex;align-items:center;gap:6px;border:1px solid #e2e8f0;background:#f8fafc;color:#334155;border-radius:999px;padding:7px 12px;font:600 12.5px system-ui;cursor:pointer}.ai-cs-survey-opt:hover{border-color:var(--aics-border,#c7d2fe);background:#f5f6ff}.ai-cs-survey-opt.selected{border-color:var(--aics-p,#4f46e5);background:var(--aics-soft,#eef2ff);color:var(--aics-p2,#4338ca)}',
    '.ai-cs-survey-opt-icon{font-size:14px;line-height:1}',
    // Like / Dislike in the header (owner 2026-10-23): only while the chat is active.
    '.ai-cs-rate{display:none;align-items:center;gap:6px;margin-left:auto}.ai-cs-rate.show{display:flex}.ai-cs-rate-btn{border:1px solid #e2e8f0;background:#fff;width:34px;height:34px;border-radius:999px;font-size:16px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;filter:grayscale(1);opacity:.7}.ai-cs-rate-btn:hover{opacity:1;filter:none}.ai-cs-rate-btn.on{filter:none;opacity:1;border-color:var(--aics-p,#4f46e5);background:var(--aics-soft,#eef2ff);box-shadow:0 0 0 2px rgba(var(--aics-rgb,79,70,229),.15)}',
    '.ai-cs-rate-comment{width:100%;box-sizing:border-box;margin-top:12px;resize:vertical;min-height:72px;border:1px solid #cbd5e1;border-radius:10px;padding:9px 10px;font:14px system-ui;outline:none;color:#0f172a}.ai-cs-rate-comment:focus{border-color:var(--aics-p,#4f46e5)}.ai-cs-confirm-btns .ai-cs-rate-send{border-color:var(--aics-p,#4f46e5);background:var(--aics-p,#4f46e5);color:#fff}',
    '.ai-cs-survey-submit{align-self:flex-start;border:0;border-radius:10px;background:var(--aics-p,#4f46e5);color:white;font:700 13px system-ui;padding:9px 18px;cursor:pointer}.ai-cs-survey-submit:disabled{opacity:.4;cursor:not-allowed}',
      // Per-company design (owner 2026-11-23, /chatbot/theme): brand-coloured
    // header, left-side placement, and the font for every part of the chat.
    '.ai-cs-box.ai-cs-head-brand .ai-cs-head{background:linear-gradient(135deg,var(--aics-p1,#6366f1),var(--aics-p2,#4338ca));color:var(--aics-on,#fff);border-bottom:0}.ai-cs-box.ai-cs-head-brand .ai-cs-sub,.ai-cs-box.ai-cs-head-brand .ai-cs-close{color:var(--aics-on,#fff);opacity:.85}.ai-cs-box.ai-cs-head-brand .ai-cs-head .ai-cs-avatar{background:rgba(255,255,255,.22)}',
    '.ai-cs-toggle.ai-cs-left{right:auto;left:20px}.ai-cs-box.ai-cs-left{right:auto;left:20px}',
    '.ai-cs-box.ai-cs-themed *{font-family:inherit}.ai-cs-toggle.ai-cs-themed{font-family:var(--aics-font,system-ui)}',
    '.ai-cs-toggle.ai-cs-icon-only{padding:11px}',
    '.ai-cs-prechat{align-self:stretch;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:9px;box-shadow:0 1px 2px rgba(15,23,42,.05)}.ai-cs-prechat-title{font-weight:700;font-size:14px;color:#0f172a}.ai-cs-prechat label{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:600;color:#334155}.ai-cs-prechat input{border:1px solid #cbd5e1;border-radius:10px;padding:9px 10px;font-size:14px;font-family:inherit}.ai-cs-prechat-err{color:#e11d48;font-size:12px;min-height:0}.ai-cs-prechat-btn{border:0;border-radius:10px;background:var(--aics-p,#4f46e5);color:var(--aics-on,#fff);font-weight:700;font-size:14px;padding:10px;cursor:pointer}.ai-cs-prechat-btn:disabled{opacity:.6}',
].join('');
  document.head.appendChild(style);
  var box = document.createElement('section');
  box.className = 'ai-cs-box';
  box.innerHTML = '<div class="ai-cs-head"><div class="ai-cs-head-id"><div class="ai-cs-avatar" aria-hidden="true">🤖</div><div><div class="ai-cs-title">AI-CS Chatbot</div><div class="ai-cs-sub">Web test · sandbox only</div><div class="ai-cs-controls"><select class="ai-cs-select" aria-label="Active company"><option value="">All companies</option><option>Winmaya</option><option>YesPH</option><option>Luckon</option><option>BayPH</option><option>LuckPH</option><option>BigPH</option><option>ProPH</option><option>SpinHQ</option><option>RollPH</option><option>C9</option></select></div></div></div><div class="ai-cs-rate" role="group" aria-label="Rate this chat"><button type="button" class="ai-cs-rate-btn" data-r="like" title="Like this chat" aria-label="Like">👍</button><button type="button" class="ai-cs-rate-btn" data-r="dislike" title="Dislike this chat" aria-label="Dislike">👎</button></div><button class="ai-cs-close" type="button">×</button><button class="ai-cs-end" type="button" aria-label="End chat" title="End chat">×</button></div><div class="ai-cs-log"></div><div class="ai-cs-dropzone">Drop an image or PDF to attach 📎</div><div class="ai-cs-preview"><img class="ai-cs-preview-img" alt=""><span class="ai-cs-preview-name"></span><button type="button" class="ai-cs-preview-remove" title="Remove image">✕</button></div><form class="ai-cs-form"><input type="file" accept="image/*,application/pdf,.pdf,video/mp4,video/quicktime,video/webm" class="ai-cs-file" style="display:none"><button type="button" class="ai-cs-attach" title="Attach an image or PDF">📎</button><div class="ai-cs-emoji-wrap"><button type="button" class="ai-cs-emoji-btn" title="Choose an emoji" aria-label="Choose an emoji">☺</button><div class="ai-cs-emoji-panel"></div></div><textarea class="ai-cs-input" rows="2" placeholder="Write a message"></textarea><button class="ai-cs-send" type="submit">Send</button></form>';
  // A locked, per-company link (/chatbot-:company) gets a customer-facing
  // header instead of the internal "AI-CS Chatbot / Web test · sandbox only"
  // framing meant for the shared multi-brand test pages.
  if (avatarSrc) { var headAv = box.querySelector('.ai-cs-avatar'); if (headAv) { headAv.innerHTML = avatarInner(); headAv.style.background = 'transparent'; } }
  if (lockCompany && company) {
    box.querySelector('.ai-cs-title').textContent = company + ' Support';
    box.querySelector('.ai-cs-sub').textContent = 'We usually reply in a few seconds';
  }
  var toggle = document.createElement('button');
  toggle.className = 'ai-cs-toggle';
  toggle.type = 'button';
  toggle.innerHTML = '<span class="ai-cs-avatar" aria-hidden="true">' + avatarInner() + '</span><span>Chat with AI</span>';
  // Per-company design (owner 2026-11-23): colours, header style, position,
  // corner radius, font and launcher text from /chatbot/theme — edited on the
  // dashboard's Companies page, so a change reaches every site that embeds
  // the plugin without touching its code. data-primary-color on the script
  // tag overrides the colour (sites that want to pin it). Values are
  // validated server-side (src/admin/widget-theme.ts) and checked again here.
  var AICS_FONTS = { system: 'system-ui,-apple-system,Segoe UI,sans-serif', inter: 'Inter,system-ui,sans-serif', poppins: 'Poppins,system-ui,sans-serif', roboto: 'Roboto,system-ui,sans-serif', nunito: 'Nunito,system-ui,sans-serif', georgia: 'Georgia,serif' };
  function aicsMix(hex, to, w) {
    var n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    var t = to === 'w' ? 255 : 0;
    function c(v) { var x = Math.round(v + (t - v) * w).toString(16); return x.length < 2 ? '0' + x : x; }
    return '#' + c(r) + c(g) + c(b);
  }
  var prechatOn = false;
  var appLinks = null;
  var themeReadyResolve; var themeReady = new Promise(function (r) { themeReadyResolve = r; });
  function applyTheme(t, avatarUrl) {
    t = t || {};
    prechatOn = t.prechatForm === true;
    // App download links for the end of a chat (JavaFX QA ADM-010) — official store hosts only.
    var pl = typeof t.playStoreUrl === 'string' && t.playStoreUrl.indexOf('https://play.google.com/') === 0 ? t.playStoreUrl : '';
    var ap = typeof t.appStoreUrl === 'string' && t.appStoreUrl.indexOf('https://apps.apple.com/') === 0 ? t.appStoreUrl : '';
    appLinks = pl || ap ? { play: pl, ios: ap } : null;
    if (themeReadyResolve) { themeReadyResolve(); themeReadyResolve = null; }
    var attrColor = script.getAttribute && script.getAttribute('data-primary-color');
    var p = /^#[0-9a-fA-F]{6}$/.test(attrColor || '') ? attrColor : (/^#[0-9a-fA-F]{6}$/.test(t.primaryColor || '') ? t.primaryColor : null);
    var targets = [box, toggle];
    if (p) {
      var n = parseInt(p.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
      var lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      var vars = { '--aics-p': p, '--aics-p1': aicsMix(p, 'w', 0.15), '--aics-p2': aicsMix(p, 'b', 0.18), '--aics-soft': aicsMix(p, 'w', 0.92), '--aics-soft2': aicsMix(p, 'w', 0.86), '--aics-border': aicsMix(p, 'w', 0.72), '--aics-rgb': r + ',' + g + ',' + b, '--aics-on': lum > 0.62 ? '#0f172a' : '#ffffff' };
      targets.forEach(function (el) { for (var k in vars) el.style.setProperty(k, vars[k]); });
    }
    if (typeof t.radius === 'number' && t.radius >= 0 && t.radius <= 24) box.style.setProperty('--aics-radius', t.radius + 'px');
    if (AICS_FONTS[t.font]) { targets.forEach(function (el) { el.style.setProperty('--aics-font', AICS_FONTS[t.font]); el.classList.add('ai-cs-themed'); }); }
    if (t.headerStyle === 'brand') box.classList.add('ai-cs-head-brand');
    if (t.position === 'left') { box.classList.add('ai-cs-left'); toggle.classList.add('ai-cs-left'); }
    if (typeof t.launcherText === 'string') {
      var lt = toggle.querySelector('span:last-child');
      if (lt) { lt.textContent = t.launcherText; if (!t.launcherText) { lt.style.display = 'none'; toggle.classList.add('ai-cs-icon-only'); } }
    }
    // Title: the Plugin Studio title, else the bot name from Settings (JavaFX QA
    // ADM-009, 2026-12-08: the name changed in Settings never reached the widget),
    // else "<Company> Support".
    if (lockCompany && (t.title || t.botName)) box.querySelector('.ai-cs-title').textContent = t.title || t.botName;
    if (lockCompany && t.subtitle) box.querySelector('.ai-cs-sub').textContent = t.subtitle;
    if (!avatarSrc && avatarUrl && avatarUrl.indexOf('/chatbot/brand-avatar?') === 0) {
      avatarSrc = origin + avatarUrl;
      var ta = toggle.querySelector('.ai-cs-avatar'); if (ta) ta.innerHTML = avatarInner();
      var ha = box.querySelector('.ai-cs-head .ai-cs-avatar'); if (ha) { ha.innerHTML = avatarInner(); ha.style.background = 'transparent'; }
    }
  }
  if (company) {
    fetch(origin + '/chatbot/theme?company=' + encodeURIComponent(company)).then(function (r) { return r.json(); })
      .then(function (d) { if (d && d.ok) applyTheme(d.theme, d.avatarUrl); }).catch(function () { applyTheme(null); });
  } else { applyTheme(null); }
  document.body.appendChild(box);
  if (fullscreenMode) {
    // The page IS the chat — no floating bubble to open it from, and no
    // collapse target to close it back to.
    box.classList.add('ai-cs-fullscreen', 'open');
    box.querySelector('.ai-cs-close').style.display = 'none';
  } else {
    document.body.appendChild(toggle);
  }
  // Click-to-zoom: any image sent in the chat (customer upload or bot
  // screenshot) opens full-size in an overlay so the customer can see detail
  // (e.g. a promo screenshot) that's cropped down at chat-bubble width.
  var lightbox = document.createElement('div');
  lightbox.className = 'ai-cs-lightbox';
  lightbox.innerHTML = '<button type="button" class="ai-cs-lightbox-close" aria-label="Close" title="Close">×</button><img alt="">';
  document.body.appendChild(lightbox);
  var lightboxImg = lightbox.querySelector('img');
  function openLightbox(src) { lightboxImg.src = src; lightbox.classList.add('show'); }
  function closeLightbox() { lightbox.classList.remove('show'); lightboxImg.src = ''; }
  lightbox.onclick = function () { closeLightbox(); };
  lightbox.querySelector('.ai-cs-lightbox-close').onclick = function (e) { e.stopPropagation(); closeLightbox(); };
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeLightbox(); });
  var log = box.querySelector('.ai-cs-log');
  var input = box.querySelector('.ai-cs-input');
  var send = box.querySelector('.ai-cs-send');
  var companySelect = box.querySelector('.ai-cs-select');
  companySelect.value = company;
  companySelect.onchange = function () { company = companySelect.value; };
  if (lockCompany) { companySelect.style.display = 'none'; }
  var greeted = false;
  // Sender name shown above every bot bubble — the market's configured
  // ai_persona/ai_name (see /chatbot/greeting), so it matches the "Jess"-style
  // name the greeting text itself already uses. Falls back to a generic label
  // until that fetch resolves, or when ai_persona is 'ai' (no human name).
  var botDisplayName = '';
  // Image attach: the customer picks an image, we preview it, and it rides
  // along with the next send as multipart/form-data (see sendText). The AI
  // "verifies" it via the same vision step real LiveChat file attachments use.
  var fileInput = box.querySelector('.ai-cs-file');
  var attachBtn = box.querySelector('.ai-cs-attach');
  var preview = box.querySelector('.ai-cs-preview');
  var previewImg = box.querySelector('.ai-cs-preview-img');
  var previewName = box.querySelector('.ai-cs-preview-name');
  var previewRemove = box.querySelector('.ai-cs-preview-remove');
  var pendingImage = null, previewObjectUrl = null;
  function clearPendingImage() {
    pendingImage = null;
    if (previewObjectUrl) { URL.revokeObjectURL(previewObjectUrl); previewObjectUrl = null; }
    preview.classList.remove('show');
    previewImg.src = '';
    previewImg.style.display = '';
  }
  // Emoji picker: a small popover of common emojis, matching the emoticon
  // button LiveChat's own widget shows next to its send button. Clicking one
  // inserts it at the cursor (falls back to appending, for browsers where
  // selectionStart isn't available on a detached/readonly-styled textarea).
  var EMOJIS = ['😀', '😂', '😍', '😘', '🙏', '👍', '👎', '😢', '😡', '🎉', '❤️', '🔥', '💰', '🎰', '🍀', '😎', '🤔', '😅', '🙌', '👏', '💯', '😴', '🥳', '😇'];
  var emojiBtn = box.querySelector('.ai-cs-emoji-btn');
  var emojiPanel = box.querySelector('.ai-cs-emoji-panel');
  EMOJIS.forEach(function (e) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = e;
    b.onclick = function () {
      var start = input.selectionStart, end = input.selectionEnd;
      if (typeof start === 'number' && typeof end === 'number') {
        input.value = input.value.slice(0, start) + e + input.value.slice(end);
        input.selectionStart = input.selectionEnd = start + e.length;
      } else {
        input.value += e;
      }
      emojiPanel.classList.remove('show');
      input.focus();
    };
    emojiPanel.appendChild(b);
  });
  emojiBtn.onclick = function (e) { e.stopPropagation(); emojiPanel.classList.toggle('show'); };
  document.addEventListener('click', function (e) {
    if (!emojiPanel.contains(e.target) && e.target !== emojiBtn) emojiPanel.classList.remove('show');
  });

  // Shared by all three ways to attach an image (file picker, clipboard
  // paste, drag-and-drop) so the same type/size validation and preview
  // wiring applies no matter how the image arrived.
  // A PDF is accepted too (stored for the human agent; the AI doesn't read
  // it) — max 10 MB, same as agent-sent PDFs. The server re-checks the bytes.
  function isPdfFile(f) { return f.type === 'application/pdf' || /\\.pdf$/i.test(f.name || ''); }
  // A video (owner 2026-11-04): max 10 MB, for the human agent; the server re-checks the bytes.
  function isVideoFile(f) { return !!f.type && f.type.indexOf('video/') === 0; }
  function handleImageFile(f) {
    if (!f) return;
    var pdf = isPdfFile(f) || isVideoFile(f);
    if (isVideoFile(f) && f.size > 10 * 1024 * 1024) { add('bot', 'That video is too large (max 10MB). Please send a screenshot or a shorter video.'); return; }
    if (!pdf && (!f.type || f.type.indexOf('image/') !== 0)) { add('bot', 'Please attach an image, PDF or video file.'); return; }
    if (pdf && f.size > 10 * 1024 * 1024) { add('bot', 'That PDF is too large (max 10MB).'); return; }
    if (!pdf && f.size > 15 * 1024 * 1024) { add('bot', 'That image is too large (max 15MB).'); return; }
    pendingImage = f;
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = null;
    if (pdf) {
      previewImg.src = '';
      previewImg.style.display = 'none';
      previewName.textContent = '📄 ' + f.name;
    } else {
      previewObjectUrl = URL.createObjectURL(f);
      previewImg.src = previewObjectUrl;
      previewImg.style.display = '';
      previewName.textContent = f.name;
    }
    preview.classList.add('show');
  }
  attachBtn.onclick = function () { fileInput.click(); };
  fileInput.onchange = function () {
    var f = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    handleImageFile(f);
  };
  previewRemove.onclick = function () { clearPendingImage(); };
  // Clipboard paste: a customer who screenshots something and hits Ctrl+V
  // (instead of saving the file first) gets the same attach flow as the
  // 📎 picker. Only intercepted when the clipboard actually carries an
  // image — a normal text paste into the textarea is left alone.
  input.addEventListener('paste', function (e) {
    var items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === 'file' && (items[i].type.indexOf('image/') === 0 || items[i].type === 'application/pdf')) {
        var f = items[i].getAsFile();
        if (f) { e.preventDefault(); handleImageFile(f); }
        break;
      }
    }
  });
  // Drag-and-drop: dropping an image file anywhere on the widget attaches
  // it, same as the picker/paste paths. dragover must preventDefault or
  // the browser rejects the drop entirely.
  var dragDepth = 0;
  box.addEventListener('dragover', function (e) { e.preventDefault(); });
  box.addEventListener('dragenter', function (e) {
    e.preventDefault();
    if (!e.dataTransfer || (e.dataTransfer.types && e.dataTransfer.types.indexOf('Files') === -1)) return;
    dragDepth++;
    box.classList.add('dragover');
  });
  box.addEventListener('dragleave', function () {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) box.classList.remove('dragover');
  });
  box.addEventListener('drop', function (e) {
    e.preventDefault();
    dragDepth = 0;
    box.classList.remove('dragover');
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) handleImageFile(f);
  });
  // Client-side simulation of the real idle-nudge/auto-close feature — the
  // real server-side sweep can never reach this sandbox chat (no real
  // LiveChat chat_id to send to), so this mirrors its timing/text locally,
  // reading the actual configured minutes so it stays in sync with Settings.
  var idleCfg = { followupMs: 5 * 60000, closeAfterMs: 5 * 60000, followupText: 'Thank you for contacting us! Is there anything else I can help you with?' };
  var lastBotAt = null, idleFollowupSent = false, idleClosed = false;
  (async function loadIdleConfig() {
    try {
      var res = await fetch(origin + '/chatbot/idle-config?market=' + encodeURIComponent(market) + (company ? '&company=' + encodeURIComponent(company) : ''));
      var json = await res.json();
      if (json.ok) {
        idleCfg.followupMs = json.followupMinutes * 60000;
        idleCfg.closeAfterMs = json.closeAfterMinutes * 60000;
        if (json.followupText) idleCfg.followupText = json.followupText;
      }
    } catch (e) { /* keep defaults above */ }
  })();
  function markBotTurn() { lastBotAt = Date.now(); idleFollowupSent = false; idleClosed = false; }
  function markUserTurn() { lastBotAt = null; idleFollowupSent = false; idleClosed = false; }
  // If an admin picks up this sandbox chat from the Conversations queue / the
  // handoff dock and replies there, this widget has no live thread of its
  // own to deliver it through — poll for new agent-role messages so the
  // tester actually sees the human's reply instead of the chat going silent.
  var agentPollStarted = false, lastAgentId = 0;
  function agentRepliesUrl() {
    return origin + '/chatbot/agent-replies?market=' + encodeURIComponent(market) + '&sinceId=' + lastAgentId + '&sessionId=' + encodeURIComponent(sessionId) + (company ? '&company=' + encodeURIComponent(company) : '');
  }
  setInterval(function () {
    if (!agentPollStarted || !box.classList.contains('open')) return;
    fetch(agentRepliesUrl()).then(function (res) { return res.json(); }).then(function (json) {
      if (json.ok && json.ended) { onServerEnded(); return; }
      if (json.ok) applyRate(json.rate);
      if (!json.ok || !json.messages || !json.messages.length) return;
      json.messages.forEach(function (m) { if (m.role === 'bot') addWithAttachments('bot', m, null, m.createdAt ? new Date(m.createdAt) : null); else { curAgentAvatar = typeof m.agentAvatar === 'string' && m.agentAvatar.indexOf('/chatbot/agent-avatar?') === 0 ? m.agentAvatar : null; addWithAttachments('agent', m, m.authorName || 'Human agent', m.createdAt ? new Date(m.createdAt) : null); } });
      lastAgentId = json.messages[json.messages.length - 1].id;
      markBotTurn();
    }).catch(function (e) { /* transient network hiccup — next poll retries */ });
  }, 6000);
  // A message's text plus each image / PDF it carries (served by
  // /chatbot/attachment). An image-only message used to render as an empty
  // bubble or "📎 Attachment sent".
  function addWithAttachments(kind, m, meta, when) {
    var atts = (m && m.attachments) || [];
    // Customer uploads are stored as type 'image', agent sends as 'image/png' etc.
    var isImage = function (a) { var t = String(a.type || '').toLowerCase(); return t === 'image' || t.indexOf('image/') === 0; };
    var images = atts.filter(isImage);
    var files = atts.filter(function (a) { return !isImage(a); });
    var firstImg = images.length ? origin + images[0].url : null;
    var fileLinks = null;
    if (files.length) {
      fileLinks = document.createElement('div');
      files.forEach(function (f) {
        var a = document.createElement('a');
        a.href = origin + f.url;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = '📄 ' + (f.filename || 'document.pdf');
        a.style.cssText = 'display:block;color:inherit;text-decoration:underline';
        fileLinks.appendChild(a);
      });
    }
    if (m.text || firstImg || fileLinks) add(kind, m.text || '', meta, firstImg, fileLinks, when);
    images.slice(1).forEach(function (im) { add(kind, '', meta, origin + im.url, null, when); });
  }
  function addSystemNote(text) {
    var note = document.createElement('div');
    note.style.cssText = 'align-self:center;font-size:11px;color:#94a3b8;text-align:center;padding:4px 0';
    note.textContent = text;
    log.appendChild(note);
    log.scrollTop = log.scrollHeight;
  }
  // Widget system lines in the market language (survey card notes; English fallback).
  function uiNote(key, fallback) { return (surveyCardConfig && surveyCardConfig.notes && surveyCardConfig.notes[key]) || fallback; }
  function showClosedNote(text) {
    idleClosed = true;
    addSystemNote(text);
    showAppLinks();
  }
  // "Get our app" under the chat-ended note (ADM-010), once per ended chat.
  function showAppLinks() {
    if (!appLinks || log.querySelector('.ai-cs-applinks:last-child')) return;
    var wrap = document.createElement('div');
    wrap.className = 'ai-cs-applinks';
    wrap.style.cssText = 'align-self:center;display:flex;flex-direction:column;align-items:center;gap:6px;padding:6px 0 2px';
    var cap = document.createElement('div');
    cap.style.cssText = 'font-size:11px;color:#64748b';
    cap.textContent = uiNote('appLinks', 'Get our app');
    wrap.appendChild(cap);
    var row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;justify-content:center';
    [[appLinks.play, 'Google Play'], [appLinks.ios, 'App Store']].forEach(function (x) {
      if (!x[0]) return;
      var a = document.createElement('a');
      a.href = x[0]; a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.textContent = x[1] === 'Google Play' ? '▶ Google Play' : '⬇ App Store';
      a.style.cssText = 'display:inline-block;padding:6px 12px;border-radius:8px;background:#0f172a;color:#fff;font-size:12px;font-weight:600;text-decoration:none';
      row.appendChild(a);
    });
    wrap.appendChild(row);
    log.appendChild(wrap);
    log.scrollTop = log.scrollHeight;
  }
  var idleCloseText = null;
  async function markIdle(action) {
    var id = sessionId;
    var response = await fetch(origin + '/chatbot/idle', { method: 'POST', headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ market: market, company: company || undefined, sessionId: id, action: action }) });
    var result = await response.json();
    if (result && result.closeText) idleCloseText = result.closeText;
    return id === sessionId && result.ok && result.recorded;
  }
  setInterval(async function () {
    if (!box.classList.contains('open') || lastBotAt == null || idleClosed) return;
    var elapsed = Date.now() - lastBotAt;
    if (!idleFollowupSent && elapsed >= idleCfg.followupMs) {
      idleFollowupSent = true;
      var nudgeTurn = lastBotAt;
      if (!(await markIdle('nudge').catch(function () { return false; })) || lastBotAt !== nudgeTurn) {
        if (lastBotAt === nudgeTurn) idleFollowupSent = false;
        return;
      }
      // Shown like any other bot message — no "idle nudge (simulated)" caption
      // (owner 2026-09-26: /chatbot-:company is a real customer-facing page).
      add('bot', idleCfg.followupText);
      // A customer who's gone quiet for the full idle window is treated the
      // same as one wrapping up the chat — offer the rating card right away
      // instead of waiting for an explicit "End Chat" tap, so a silent
      // customer still gets a chance to rate the service before the auto-close
      // timer above closes the chat out from under them.
      if (surveyCardConfig && !surveyShown) {
        surveyShown = true;
        renderSurveyCard(surveyCardConfig, submitSurvey);
      } else {
        await refreshMenu();
        if (lastBotAt !== nudgeTurn) return;
        var idleLive = liveSupport && !(buttonCfg && buttonCfg.liveAgentMode === 'on_request');
        renderChips(idleLive ? IDLE_FOLLOWUP_CHIPS : IDLE_FOLLOWUP_CHIPS.slice(0, 1), function (item) {
          if (item.action === 'close') {
            clearQuickReplies();
            finishChat();
          } else {
            sendText(item.text);
          }
        });
      }
    } else if (idleFollowupSent && elapsed >= idleCfg.followupMs + idleCfg.closeAfterMs) {
      // JavaFX QA CLI-028 (2026-12-08): a real end, not just a note — the chat
      // closes server-side, the composer locks, and "start a new chat" opens a
      // NEW session, so the name / email form is asked again.
      idleClosed = true;
      var closeTurn = lastBotAt;
      if (!(await markIdle('close').catch(function () { return false; })) || lastBotAt !== closeTurn) {
        if (lastBotAt === closeTurn) idleClosed = false;
        return;
      }
      // The configured auto-close message as a bot message (owner 2026-12-14).
      if (idleCloseText) add('bot', idleCloseText);
      else addSystemNote(uiNote('idleClosed', 'This chat was closed because there was no reply for a while.'));
      onServerEnded();
    }
  }, 5000);
  async function greetingText() {
    try {
      var q = 'market=' + encodeURIComponent(market) + (company ? '&company=' + encodeURIComponent(company) : '');
      var res = await fetch(origin + '/chatbot/greeting?' + q);
      var json = await res.json();
      if (json.ok && json.agentName) botDisplayName = json.agentName;
      if (json.ok && json.text) return json.text;
    } catch (e) { /* fall through to the static fallback below */ }
    var brand = company && company.trim();
    return brand
      ? 'Hi, thank you for contacting ' + brand + " Support, and I'm happy to help you today."
      : "Hi, thank you for contacting Our Support, and I'm happy to help you today.";
  }
  // Two-level menu. Top level = main topic chips; each carries 'subs', a second
  // row of more specific chips shown after tapping it (tap Register -> shows
  // How to Register / OTP Issue, etc.) instead of sending immediately. Leaf
  // 'text' = the actual message sent, phrased as a full question — a bare
  // keyword like "Event" reads as ambiguous to the pipeline (especially
  // mid-conversation, e.g. right after a pending verification request) and
  // derails into a clarifying question instead of FAQ retrieval.
  // Shared by the top-level "Referral Bonus" category AND the "Referral Bonus"
  // leaf under Promotions, so tapping either one opens the same 3rd-level row
  // instead of duplicating it.
  // The Suggested Services menu of THIS chat's brand / market (Team >
  // Suggested Services; src/lib/quick-menu-store.ts — the brand's copy, else
  // its market's menu, else the built-in tree for the home market only).
  // Loaded once when the widget starts; an empty menu shows no grid.
  // buttonCfg / turnSuggestions: Settings → Tombol di chat (owner 2026-12-14).
  // 'q' = the customer's message, so the server can pick the questions of
  // that topic (suggestion_mode 'related').
  var QUICK_REPLIES = [], menuLoaded = false, liveSupport = false, buttonCfg = null, turnSuggestions = null;
  function refreshMenu(q) {
    return fetch(origin + '/chatbot/menu?market=' + encodeURIComponent(market) + (company ? '&company=' + encodeURIComponent(company) : '') + (q ? '&q=' + encodeURIComponent(String(q).slice(0, 500)) : ''))
    .then(function (res) { return res.json(); })
    .then(function (json) {
      if (!json || !json.ok) return;
      if (Array.isArray(json.menu)) QUICK_REPLIES = json.menu;
      liveSupport = json.liveSupport === true;
      if (json.buttons) buttonCfg = json.buttons;
      turnSuggestions = json.suggestions || null;
      var buttons = log.querySelectorAll('[data-live-agent-button]');
      for (var i = 0; i < buttons.length; i++) buttons[i].hidden = !liveSupport;
    })
    .catch(function () { /* typing still works when the menu request fails */ })
    .then(function () { menuLoaded = true; });
  }
  var menuReady = refreshMenu();
  // Shown under the idle-nudge follow-up ("Is there anything else I can help
  // you with?") instead of the main topic menu — a customer who's gone quiet
  // gets a quick way to say "no" (close out) or ask for a human, rather than
  // being funneled back into the FAQ topics. 'Live Agent' is plain customer
  // text (not a client-side shortcut) so it runs through the REAL pipeline —
  // this is the "Test the AI" console, so it should exercise actual handoff
  // behavior (empty-retrieval-for-"talk to a live agent" already hands off
  // per decide.ts), not fake one locally.
  var IDLE_FOLLOWUP_CHIPS = [
    { label: 'End Chat', action: 'close' },
    { label: 'Talk to Customer Service', text: 'I want to talk to a live agent, please connect me to a human.' }
  ];
  // Matches the WhatsApp convention: "Today" / "Yesterday" for the last two
  // days, otherwise the full date — shown once per calendar day, not on
  // every message.
  function formatDayLabel(d) {
    var startOfDay = function (x) { return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
    var diffDays = Math.round((startOfDay(new Date()) - startOfDay(d)) / 86400000);
    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    return d.toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
  }
  function formatTime(d) { return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  var lastDateKey = null;
  function maybeInsertDateDivider(d) {
    var key = d.toDateString();
    if (key === lastDateKey) return;
    lastDateKey = key;
    var row = document.createElement('div');
    row.className = 'ai-cs-date-row';
    var pill = document.createElement('span');
    pill.className = 'ai-cs-date-divider';
    pill.textContent = formatDayLabel(d);
    row.appendChild(pill);
    log.appendChild(row);
  }
  // A rounded-square gradient avatar with a small "online" dot — shared by
  // every bot-turn row (real messages and the typing placeholder) so the two
  // look like the same sender.
  var curAgentAvatar = null;
  // An agent message with the agent's own photo (ADM-012); else the bot avatar.
  function senderAvatar(kind) {
    if (kind !== 'agent' || !curAgentAvatar) return botAvatar();
    var av = document.createElement('div');
    av.className = 'ai-cs-avatar-msg';
    av.setAttribute('aria-hidden', 'true');
    av.style.background = 'transparent'; av.style.borderRadius = '999px'; av.style.overflow = 'hidden';
    var im = document.createElement('img');
    im.src = origin + curAgentAvatar; im.alt = '';
    im.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:999px';
    av.appendChild(im);
    return av;
  }
  function botAvatar() {
    var av = document.createElement('div');
    av.className = 'ai-cs-avatar-msg';
    av.setAttribute('aria-hidden', 'true');
    // A brand image already carries its own online dot.
    av.innerHTML = avatarSrc ? avatarInner() : '🤖<span class="ai-cs-online-dot"></span>';
    if (avatarSrc) { av.style.background = 'transparent'; av.style.borderRadius = '999px'; }
    return av;
  }
  // 'extra' (optional): a node appended inside the bubble, below the text —
  // used for the shortcut card's in-bubble buttons (addShortcutCard).
  // 'when' (optional): the message's real send time (e.g. an agent reply
  // fetched by the 6s poll) — defaults to now for messages rendered live.
  // **bold** in bot / agent messages (owner 2026-11-27: knowledge answers
  // with headings and highlighted points). Built from text nodes — never
  // innerHTML — so message text can't inject markup. Unpaired ** stays as is.
  // [label](https://…) → a clickable link (JavaFX QA CLI-010, 2026-12-08: the
  // knowledge writes [url](url) and it showed raw). Text nodes + an <a> with
  // textContent — never innerHTML; only http(s) links; a label that is the link
  // itself shows the link once.
  function linkify(el, text) {
    var s = String(text), i = 0;
    // A bare https://… is a link too: answers arrive as "Google Play: https://…"
    // (JAVA QA CLI-005/030). Closing punctuation stays outside the link.
    function txt(t) {
      var re = /https?:[/][/][^ <>"']+/gi, m, at = 0;
      t = String(t || '').split(String.fromCharCode(10));
      for (var n = 0; n < t.length; n++) {
        var line = (n ? String.fromCharCode(10) : '') + t[n];
        re.lastIndex = 0; at = 0;
        while ((m = re.exec(line))) {
          var u = m[0].replace(/[.,;:!?)*]+$/, '');
          if (m.index > at) el.appendChild(document.createTextNode(line.slice(at, m.index)));
          var a = document.createElement('a');
          a.href = u; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = u;
          a.style.color = 'inherit'; a.style.textDecoration = 'underline'; a.style.wordBreak = 'break-all';
          el.appendChild(a);
          at = m.index + u.length;
        }
        if (at < line.length) el.appendChild(document.createTextNode(line.slice(at)));
      }
    }
    while (i < s.length) {
      var a = s.indexOf('[', i); if (a < 0) break;
      var b = s.indexOf('](', a); if (b < 0) break;
      var c = s.indexOf(')', b + 2); if (c < 0) break;
      var label = s.slice(a + 1, b), url = s.slice(b + 2, c);
      if (!label || label.indexOf('[') >= 0 || label.indexOf(String.fromCharCode(10)) >= 0 || !/^https?:[/][/][^ ]+$/i.test(url)) { txt(s.slice(i, a + 1)); i = a + 1; continue; }
      txt(s.slice(i, a));
      var link = document.createElement('a');
      link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer';
      link.style.color = 'inherit'; link.style.textDecoration = 'underline'; link.style.wordBreak = 'break-all';
      var bare = function (u) { return u.toLowerCase().replace(/^https?:[/][/]/, '').replace(/^www[.]/, '').replace(/[/]+$/, ''); };
      link.textContent = bare(label.trim()) === bare(url) ? url : label;
      el.appendChild(link);
      i = c + 1;
    }
    txt(s.slice(i));
  }
  function richText(el, text) {
    var parts = String(text).split('**');
    if (parts.length < 3 || parts.length % 2 === 0) { linkify(el, text); return; }
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      if (i % 2 === 1 && parts[i].indexOf(String.fromCharCode(10)) === -1) { var b = document.createElement('strong'); b.textContent = parts[i]; el.appendChild(b); }
      else linkify(el, i % 2 === 1 ? '**' + parts[i] + '**' : parts[i]);
    }
  }
  function add(kind, text, meta, imageUrl, extra, when) {
    var now = when instanceof Date && !isNaN(when.getTime()) ? when : new Date();
    maybeInsertDateDivider(now);
    var msg = document.createElement('div');
    msg.className = 'ai-cs-msg ' + (kind === 'user' ? 'ai-cs-user' : 'ai-cs-bot');
    if (imageUrl) {
      var img = document.createElement('img');
      img.src = imageUrl;
      img.onclick = function (e) { e.stopPropagation(); openLightbox(imageUrl); };
      msg.appendChild(img);
    }
    if (text) { var t = document.createElement('div'); t.className = 'ai-cs-text'; if (kind === 'user') t.textContent = text; else richText(t, text); msg.appendChild(t); }
    // For an 'agent' message, meta is the human agent's display name (shown
    // in the header below instead), not a bubble caption.
    if (extra) msg.appendChild(extra);
    if (meta && kind !== 'agent') { var m = document.createElement('div'); m.className = 'ai-cs-meta'; m.textContent = meta; msg.appendChild(m); }
    if (kind === 'user') {
      var time = document.createElement('div');
      time.className = 'ai-cs-time';
      time.textContent = formatTime(now);
      msg.appendChild(time);
      log.appendChild(msg);
    } else {
      // Agent identity strip (name · "Support AI · Verified" · time) above the
      // bubble, matching the sandbox's configured ai_persona/ai_name — the
      // per-bubble time from the WhatsApp-style timestamp lives here instead
      // of inside the bubble for bot turns.
      var row = document.createElement('div');
      row.className = 'ai-cs-row';
      row.appendChild(senderAvatar(kind));
      var col = document.createElement('div');
      col.className = 'ai-cs-col';
      var head = document.createElement('div');
      head.className = 'ai-cs-bot-head';
      var nameEl = document.createElement('span');
      nameEl.className = 'ai-cs-bot-name';
      nameEl.textContent = kind === 'agent' ? (meta || 'Human agent') : (botDisplayName || 'AI Assistant');
      var badgeEl = document.createElement('span');
      badgeEl.className = 'ai-cs-bot-badge';
      badgeEl.textContent = kind === 'agent' ? 'Human Agent' : 'Support AI • Verified';
      var timeEl = document.createElement('span');
      timeEl.className = 'ai-cs-bot-time';
      timeEl.textContent = formatTime(now);
      head.appendChild(nameEl);
      head.appendChild(badgeEl);
      head.appendChild(timeEl);
      col.appendChild(head);
      col.appendChild(msg);
      row.appendChild(col);
      log.appendChild(row);
    }
    log.scrollTop = log.scrollHeight;
  }
  // Bot-turn placeholder shown while waiting on /chatbot/simulate — a
  // 3-dot pulse in the same bubble style as a real bot message, replacing
  // the old literal "Thinking..." text.
  function addTyping() {
    var row = document.createElement('div');
    row.className = 'ai-cs-row';
    row.appendChild(botAvatar());
    var msg = document.createElement('div');
    msg.className = 'ai-cs-msg ai-cs-bot';
    msg.innerHTML = '<div class="ai-cs-typing"><span></span><span></span><span></span></div>';
    row.appendChild(msg);
    log.appendChild(row);
    log.scrollTop = log.scrollHeight;
    return row;
  }
  // The "No, close chat" / "Yes, Live Agent" shortcut, drawn the way LiveChat
  // renders a cards rich_message: one bot bubble with the question and its
  // buttons inside. Tapping one disables the whole card (it's a one-shot
  // choice) and sends the label as the next message, like any chip.
  function addShortcutCard(title, labels, humanLabel) {
    var btns = document.createElement('div');
    btns.className = 'ai-cs-card-btns';
    labels.forEach(function (label) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'ai-cs-card-btn';
      b.textContent = label;
      if (label === humanLabel) b.setAttribute('data-live-agent-button', '');
      b.onclick = function () {
        var all = btns.querySelectorAll('button');
        for (var i = 0; i < all.length; i++) all[i].disabled = true;
        sendText(label);
      };
      btns.appendChild(b);
    });
    add('bot', title || null, null, null, btns);
  }
  function clearQuickReplies() {
    var rows = log.querySelectorAll('.ai-cs-quick, .ai-cs-quick-label');
    for (var i = 0; i < rows.length; i++) rows[i].remove();
  }
  // Icons for the top-level "Suggested Services" card grid only — deeper
  // drill-down rows (and the yes/no quick-reply prompts) stay plain pill
  // chips with no icon lookup. Keyed by the QUICK_MENU top-level labels.
  var TOPIC_ICONS = { 'Deposit': '⬇️', 'Withdrawal': '⬆️', 'Register': '📝', 'Account': '👤', 'Promotions': '✨', 'Referral Bonus': '🎁' };
  // Renders one row of chips. 'onSelect' fires with the tapped item; pass
  // 'backFn' to prepend a "Back" chip that returns to the previous row.
  // 'topLevel' switches the row to the icon-card "Suggested Services" style —
  // only ever true for the outermost QUICK_REPLIES row (see showRow). 'noClear'
  // skips the usual "wipe every existing chip row first" so this row can be
  // stacked under one already rendered this same turn (the "Talk to a human"
  // shortcut above the normal Suggested Services grid) instead of erasing it —
  // interactive drill-down (tapping a category) always still clears normally.
  function renderChips(items, onSelect, backFn, topLevel, noClear) {
    if (!noClear) clearQuickReplies();
    if (topLevel) {
      var label = document.createElement('div');
      label.className = 'ai-cs-quick-label';
      label.textContent = 'Suggested Services';
      log.appendChild(label);
    }
    var row = document.createElement('div');
    row.className = topLevel ? 'ai-cs-quick ai-cs-quick-top' : 'ai-cs-quick';
    if (backFn) {
      var back = document.createElement('button');
      back.type = 'button';
      back.className = 'ai-cs-chip ai-cs-chip-back';
      back.textContent = '◀ Back';
      back.onclick = backFn;
      row.appendChild(back);
    }
    items.forEach(function (item) {
      var chip = document.createElement('button');
      chip.type = 'button';
      var icon = topLevel ? (item.icon || TOPIC_ICONS[item.label]) : null;
      if (icon) {
        chip.className = 'ai-cs-chip-top';
        var iconEl = document.createElement('span');
        iconEl.className = 'ai-cs-chip-icon';
        iconEl.setAttribute('aria-hidden', 'true');
        iconEl.textContent = icon;
        var labelEl = document.createElement('span');
        labelEl.textContent = item.label;
        chip.appendChild(iconEl);
        chip.appendChild(labelEl);
      } else {
        chip.className = topLevel ? 'ai-cs-chip-top' : 'ai-cs-chip';
        chip.textContent = item.label;
      }
      chip.onclick = function () { onSelect(item); };
      row.appendChild(chip);
    });
    log.appendChild(row);
    log.scrollTop = log.scrollHeight;
  }
  // Renders 'items' as a row; tapping an item with its own 'subs' drills into
  // another row (any depth — e.g. Promotions -> Referral Bonus -> Referral %),
  // with Back always returning to the row that was showing before (restoring
  // its 'topLevel' styling too, since Back from a first-level drill-down
  // returns to the icon-card main menu).
  function showRow(items, backFn, topLevel, noClear) {
    renderChips(items, function (item) {
      if (item.subs && item.subs.length) {
        showRow(item.subs, function () { showRow(items, backFn, topLevel); }, false);
      } else {
        sendText(item.text, true);
      }
    }, backFn, topLevel, noClear);
  }
  // After an AI answer: the whole menu, only the related questions, or none.
  function addAnswerSuggestions() {
    var mode = buttonCfg && buttonCfg.suggestionMode;
    if (mode === 'none') return;
    if (mode === 'related' && turnSuggestions && turnSuggestions.items && turnSuggestions.items.length) {
      renderChips(turnSuggestions.items, function (item) { sendText(item.text, true); }, undefined, false, true);
      return;
    }
    addQuickReplies(true);
  }
  function addQuickReplies(noClear) {
    var show = function () { if (QUICK_REPLIES.length) showRow(QUICK_REPLIES, undefined, true, noClear); };
    // Normally loaded long before the first reply; drawn at once then, so the
    // row keeps its place among whatever this turn renders next.
    if (menuLoaded) show(); else menuReady.then(show);
  }
  // The rich post-chat rating card: one option-pill group per question,
  // single-select within a group (radio-like), Submit enabled once both
  // required questions (rating, resolved) are answered. 'onSubmit' fires with
  // { overallRating, resolved, featureEnjoyed, positiveReason } (string values;
  // resolved is 'yes'/'no', converted to boolean by the caller).
  var surveyThanks = 'Thanks for your feedback! 💛';
  function renderSurveyCard(card, onSubmit, noClear) {
    if (!noClear) clearQuickReplies();
    var wrap = document.createElement('div');
    wrap.className = 'ai-cs-survey';
    var chosen = { overallRating: null, resolved: null, featureEnjoyed: null, positiveReason: null };
    var submit;
    function updateSubmit() { submit.disabled = !(chosen.overallRating && chosen.resolved); }
    function group(title, required, options, field) {
      if (!title || !options || !options.length) return; // a question the market hid (empty title)
      var g = document.createElement('div');
      var h = document.createElement('div');
      h.className = 'ai-cs-survey-title';
      h.textContent = title + (required ? ' *' : '');
      g.appendChild(h);
      var opts = document.createElement('div');
      opts.className = 'ai-cs-survey-opts';
      options.forEach(function (o) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ai-cs-survey-opt';
        var iconEl = document.createElement('span');
        iconEl.className = 'ai-cs-survey-opt-icon';
        iconEl.setAttribute('aria-hidden', 'true');
        iconEl.textContent = o.icon;
        var labelEl = document.createElement('span');
        labelEl.textContent = o.label;
        btn.appendChild(iconEl);
        btn.appendChild(labelEl);
        btn.onclick = function () {
          chosen[field] = o.value;
          var siblings = opts.querySelectorAll('.ai-cs-survey-opt');
          for (var i = 0; i < siblings.length; i++) siblings[i].classList.remove('selected');
          btn.classList.add('selected');
          updateSubmit();
        };
        opts.appendChild(btn);
      });
      g.appendChild(opts);
      wrap.appendChild(g);
    }
    var tt = card.titles || {};
    surveyThanks = card.thanks || 'Thanks for your feedback! 💛';
    group(tt.rating || 'How would you rate this chat?', true, card.ratingOptions, 'overallRating');
    group(tt.resolved || 'Was your inquiry resolved today?', true, card.resolvedOptions, 'resolved');
    group(card.titles ? tt.feature : 'Which feature do you enjoy the most?', false, card.featureOptions, 'featureEnjoyed');
    group(card.titles ? tt.positive : 'What made your experience positive?', false, card.positiveOptions, 'positiveReason');
    submit = document.createElement('button');
    submit.type = 'button';
    submit.className = 'ai-cs-survey-submit';
    submit.textContent = card.submit || 'Submit';
    submit.disabled = true;
    submit.onclick = function () {
      submit.disabled = true;
      onSubmit(chosen);
      wrap.remove();
    };
    wrap.appendChild(submit);
    log.appendChild(wrap);
    log.scrollTop = log.scrollHeight;
  }
  function submitSurvey(chosen) {
    fetch(origin + '/chatbot/survey', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        market: market, company: company || undefined, sessionId: sessionId,
        overallRating: chosen.overallRating, resolved: chosen.resolved === 'yes',
        featureEnjoyed: chosen.featureEnjoyed, positiveReason: chosen.positiveReason,
      }),
    }).catch(function (e) { /* best-effort — the customer already saw their card disappear */ });
    showClosedNote(surveyThanks);
  }
  // Loaded once (mirrors loadIdleConfig below) so the client-only idle nudge/
  // "End Chat" chip — which has no pipeline round-trip to piggyback a
  // surveyCard onto — can still show the same card. surveyShown is a
  // session-local "already offered" latch shared across all three render
  // sites (idle nudge, End Chat tap, and the real r.surveyCard turn below) so
  // a customer who already rated (or is mid-rating) never gets the card
  // pushed at them twice in one page load.
  var surveyCardConfig = null;
  var surveyShown = false;
  (async function loadSurveyConfig() {
    try {
      var res = await fetch(origin + '/chatbot/survey-config?market=' + encodeURIComponent(market) + (company ? '&company=' + encodeURIComponent(company) : ''));
      var json = await res.json();
      if (json.ok && json.card) surveyCardConfig = json.card;
    } catch (e) { /* keep null — End Chat just won't show the card */ }
  })();
  // Session continuity: a refresh keeps the same sessionStorage id, so redraw
  // this session's saved messages instead of starting the chat over. See
  // /chatbot/history and /chatbot/leave on the server for the close/refresh
  // handling.
  function historyUrl() {
    return origin + '/chatbot/history?market=' + encodeURIComponent(market) + '&sessionId=' + encodeURIComponent(sessionId) + (company ? '&company=' + encodeURIComponent(company) : '');
  }
  async function fetchHistory() {
    try {
      var res = await fetch(historyUrl());
      var json = await res.json();
      return json && json.ok ? json : null;
    } catch (e) { return null; }
  }
  // The previous chat was ended (tab hidden past the grace window): start a
  // clean session rather than continue on a new, memory-less conversation.
  function startNewSession() {
    sessionId = genSandboxId();
    saveSessionId(sessionId);
    log.innerHTML = '';
    lastDateKey = null;
    lastAgentId = 0;
    agentPollStarted = false;
    greeted = false;
    applyRate(null);
  }
  async function restoreHistory() {
    var h = await fetchHistory();
    if (!h) return false;
    if (h.ended) { startNewSession(); return false; }
    applyRate(h.rate);
    var msgs = h.messages || [];
    if (!msgs.length) return false;
    add('bot', await greetingText(), null, null, null, new Date(msgs[0].createdAt));
    var rateAt = h.rate && h.rate.rating && h.rate.at ? new Date(h.rate.at).getTime() : null;
    var rateShown = rateAt == null;
    msgs.forEach(function (m) {
      var when = m.createdAt ? new Date(m.createdAt) : null;
      if (!rateShown && when && when.getTime() > rateAt) { rateShown = true; addRateNotes(h.rate.rating, h.rate.comment); }
      if (m.role === 'customer') addWithAttachments('user', m, null, when);
      else if (m.role === 'agent') { curAgentAvatar = typeof m.agentAvatar === 'string' && m.agentAvatar.indexOf('/chatbot/agent-avatar?') === 0 ? m.agentAvatar : null; addWithAttachments('agent', m, m.authorName || 'Human agent', when); if (m.id > lastAgentId) lastAgentId = m.id; }
      else { addWithAttachments('bot', m, null, when); if (m.id > lastAgentId) lastAgentId = m.id; }
    });
    if (!rateShown) addRateNotes(h.rate.rating, h.rate.comment);
    agentPollStarted = true;
    // The file-received card's title is also a saved bot message: drop that
    // plain copy so the card isn't shown twice.
    if (h.card) {
      var bubbles = log.querySelectorAll('.ai-cs-msg .ai-cs-text');
      var lastBubble = bubbles.length ? bubbles[bubbles.length - 1] : null;
      if (lastBubble && lastBubble.textContent === h.card.title) { var rowEl = lastBubble.closest('.ai-cs-row'); if (rowEl) rowEl.remove(); }
      addShortcutCard(h.card.title, h.card.buttons, h.card.human || (h.card.buttons.length > 1 ? h.card.buttons[1] : null));
    }
    if (msgs[msgs.length - 1].role === 'customer') markUserTurn(); else markBotTurn();
    return true;
  }
  // Pre-chat form (UAT QA-CLI-028/036): before a NEW chat, when the company
  // turned it on. Remembered per session id, so a refresh doesn't ask again;
  // every new session (chat ended, "Start a new chat") asks again.
  function prechatDone() { try { return localStorage.getItem('aics_prechat_' + sessionId) === '1'; } catch (e) { return false; } }
  function showPrechatForm() {
    return new Promise(function (resolve) {
      setComposerEnabled(false);
      var card = document.createElement('form'); card.className = 'ai-cs-prechat';
      var title = document.createElement('div'); title.className = 'ai-cs-prechat-title'; title.textContent = 'Sebelum memulai chat, mohon isi data Anda';
      card.appendChild(title);
      function field(label, type, required, ph) {
        var l = document.createElement('label'); l.textContent = label + (required ? ' *' : ' (opsional)');
        var i = document.createElement('input'); i.type = type; i.required = required; i.placeholder = ph || ''; i.maxLength = type === 'email' ? 254 : 80;
        l.appendChild(i); card.appendChild(l); return i;
      }
      var saved = {}; try { saved = JSON.parse(localStorage.getItem('aics_visitor') || '{}') || {}; } catch (e) { saved = {}; }
      var fName = field('Nama', 'text', true, 'Nama lengkap'); fName.value = saved.name || '';
      var fEmail = field('Email', 'email', true, 'nama@email.com'); fEmail.value = saved.email || '';
      var fAcc = field('No. akun', 'text', false, 'Jika sudah punya akun'); fAcc.value = saved.accountNo || '';
      var err = document.createElement('div'); err.className = 'ai-cs-prechat-err'; card.appendChild(err);
      var btn = document.createElement('button'); btn.type = 'submit'; btn.className = 'ai-cs-prechat-btn'; btn.textContent = 'Mulai chat'; card.appendChild(btn);
      card.onsubmit = function (e) {
        e.preventDefault();
        if (!card.reportValidity()) return;
        btn.disabled = true; btn.textContent = 'Memulai…'; err.textContent = '';
        var v = { name: fName.value.trim(), email: fEmail.value.trim(), accountNo: fAcc.value.trim() };
        fetch(origin + '/chatbot/visitor', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ company: company, sessionId: sessionId, name: v.name, email: v.email, accountNo: v.accountNo }) })
          .then(function (r) { return r.json(); }).then(function (d) {
            if (!d || !d.ok) { err.textContent = (d && d.reason) || 'Gagal, coba lagi.'; btn.disabled = false; btn.textContent = 'Mulai chat'; return; }
            try { localStorage.setItem('aics_prechat_' + sessionId, '1'); localStorage.setItem('aics_visitor', JSON.stringify(v)); } catch (e2) { /* private mode */ }
            card.remove(); setComposerEnabled(true); input.focus(); resolve(v);
          }).catch(function () { err.textContent = 'Koneksi bermasalah, coba lagi.'; btn.disabled = false; btn.textContent = 'Mulai chat'; });
      };
      log.appendChild(card); log.scrollTop = log.scrollHeight; fName.focus();
    });
  }
  async function greetIfNeeded() {
    input.focus();
    if (box.classList.contains('open') && !greeted) {
      greeted = true;
      if (await restoreHistory()) return;
      if (company && lockCompany) await Promise.race([themeReady, new Promise(function (r) { setTimeout(r, 1500); })]);
      if (prechatOn && company && !prechatDone()) await showPrechatForm();
      add('bot', await greetingText());
      addQuickReplies();
      markBotTurn();
    }
  }
  // Leaving the page (refresh OR close): ask the server to end the chat after
  // a grace period. A refresh cancels it by fetching history on load; a closed
  // tab never does, so its chat ends. text/plain keeps sendBeacon preflight-free.
  window.addEventListener('pagehide', function () {
    try {
      var payload = JSON.stringify({ market: market, company: company || undefined, sessionId: sessionId });
      navigator.sendBeacon(origin + '/chatbot/leave', new Blob([payload], { type: 'text/plain' }));
    } catch (e) { /* best effort */ }
  });
  // Back from the background / bfcache without a reload: cancel the pending
  // end, and if the chat already ended meanwhile, start a new session cleanly.
  async function resumeCheck() {
    if (!greeted) return;
    var h = await fetchHistory();
    if (h && h.ended) {
      startNewSession();
      addSystemNote(uiNote('restarted', 'Your previous chat has ended. Starting a new chat.'));
      await greetIfNeeded();
    }
  }
  window.addEventListener('pageshow', function (e) { if (e.persisted) resumeCheck(); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') resumeCheck(); });
  toggle.onclick = async function () {
    box.classList.toggle('open');
    await greetIfNeeded();
  };
${SHOP_JS}
${GAMES_JS}
  box.querySelector('.ai-cs-close').onclick = function () { box.classList.remove('open'); };
  if (fullscreenMode) { greetIfNeeded(); }
  // Mobile "×" (fullscreen page only): end the chat for real. If the rating
  // card hasn't been offered yet, offer it first — it needs the chat still
  // open to save — and a second tap closes without rating.
  var chatEnded = false;
  function setComposerEnabled(on) { input.disabled = !on; send.disabled = !on; attachBtn.disabled = !on; }
  async function endChat() {
    if (chatEnded) return;
    if (surveyCardConfig && !surveyShown) {
      surveyShown = true;
      clearQuickReplies();
      renderSurveyCard(surveyCardConfig, function (chosen) { submitSurveyThenEnd(chosen); });
      addSystemNote((surveyCardConfig.notes && surveyCardConfig.notes.rateOrClose) || 'Please rate this chat, or tap × again to close it.');
      return;
    }
    if (!(await confirmInChat('End this chat?', 'You can start a new chat any time.', 'End chat', 'Cancel'))) return;
    await finishChat();
  }
  // In-chat confirm dialog — drawn inside the chat window instead of the
  // browser's own popup ("The page at https://cs-chat.96ghq.com says:").
  // Resolves true on the confirm button; false on Cancel, a tap outside, or Esc.
  function confirmInChat(title, text, okLabel, cancelLabel) {
    return new Promise(function (resolve) {
      var wrap = document.createElement('div');
      wrap.className = 'ai-cs-confirm';
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-modal', 'true');
      var card = document.createElement('div'); card.className = 'ai-cs-confirm-card';
      var h = document.createElement('div'); h.className = 'ai-cs-confirm-title'; h.textContent = title;
      var t = document.createElement('div'); t.className = 'ai-cs-confirm-text'; t.textContent = text || '';
      var btns = document.createElement('div'); btns.className = 'ai-cs-confirm-btns';
      var cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = cancelLabel || 'Cancel';
      var ok = document.createElement('button'); ok.type = 'button'; ok.className = 'ai-cs-confirm-ok'; ok.textContent = okLabel || 'OK';
      btns.appendChild(cancel); btns.appendChild(ok);
      card.appendChild(h); if (text) card.appendChild(t); card.appendChild(btns);
      wrap.appendChild(card);
      var done = function (v) { document.removeEventListener('keydown', onKey); if (wrap.parentNode) wrap.parentNode.removeChild(wrap); resolve(v); };
      var onKey = function (e) { if (e.key === 'Escape') done(false); };
      cancel.onclick = function () { done(false); };
      ok.onclick = function () { done(true); };
      wrap.onclick = function (e) { if (e.target === wrap) done(false); };
      document.addEventListener('keydown', onKey);
      box.appendChild(wrap);
      ok.focus();
    });
  }
  async function submitSurveyThenEnd(chosen) {
    try {
      await fetch(origin + '/chatbot/survey', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ market: market, company: company || undefined, sessionId: sessionId,
          overallRating: chosen.overallRating, resolved: chosen.resolved === 'yes',
          featureEnjoyed: chosen.featureEnjoyed, positiveReason: chosen.positiveReason }),
      });
    } catch (e) { /* best effort */ }
    addSystemNote(surveyThanks);
    await finishChat();
  }
  // The server ended the chat (CS closed it, "Tidak, tutup chat", idle
  // timeout): the rating card first if it hasn't been shown, then the
  // closed note + "Start a new chat" (UAT QA-CLI-013/027/028/036).
  function onServerEnded() {
    if (chatEnded) return;
    if (surveyCardConfig && !surveyShown) {
      surveyShown = true;
      clearQuickReplies();
      setComposerEnabled(false);
      renderSurveyCard(surveyCardConfig, function (chosen) { submitSurveyThenEnd(chosen); });
      addSystemNote((surveyCardConfig.notes && surveyCardConfig.notes.ended) || 'Chat telah berakhir. Mohon beri penilaian Anda untuk layanan kami.');
      return;
    }
    finishChat();
  }
  async function finishChat() {
    chatEnded = true;
    applyRate(null);
    try {
      await fetch(origin + '/chatbot/end', { method: 'POST', headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ market: market, company: company || undefined, sessionId: sessionId }) });
    } catch (e) { /* the server still ends it after the leave grace window */ }
    clearQuickReplies();
    showClosedNote(uiNote('closed', 'This chat has ended. Thank you for contacting us!'));
    setComposerEnabled(false);
    renderChips([{ label: uiNote('startNew', 'Start a new chat') }], async function () {
      clearQuickReplies();
      chatEnded = false;
      surveyShown = false;
      startNewSession();
      setComposerEnabled(true);
      await greetIfNeeded();
    });
  }
  box.querySelector('.ai-cs-end').onclick = function () { endChat(); };
  // Like / Dislike (owner request 2026-10-23). The server says whether the
  // chat is active (On chatbot / With human) on every poll; a tap saves the
  // rating at once, then a comment box (optional) opens. A later tap or
  // comment replaces the earlier one.
  var rateState = { active: false, rating: null, comment: null };
  function applyRate(r) {
    rateState = r || { active: false, rating: null, comment: null };
    var bar = box.querySelector('.ai-cs-rate');
    if (!bar) return;
    bar.classList.toggle('show', !!rateState.active && !chatEnded);
    bar.querySelectorAll('.ai-cs-rate-btn').forEach(function (b) {
      var on = b.getAttribute('data-r') === rateState.rating;
      b.classList.toggle('on', on);
      // One choice per chat (UAT QA-CLI-027): the other button is locked once rated.
      b.disabled = !!rateState.rating && !on;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function rateBody(extra) {
    var b = { market: market, company: company || undefined, sessionId: sessionId };
    for (var k in extra) b[k] = extra[k];
    return JSON.stringify(b);
  }
  function refreshRate() {
    fetch(origin + '/chatbot/rate?market=' + encodeURIComponent(market) + '&sessionId=' + encodeURIComponent(sessionId) + (company ? '&company=' + encodeURIComponent(company) : ''))
      .then(function (res) { return res.json(); }).then(function (json) { if (json.ok) applyRate(json.rate); })
      .catch(function () { /* next poll retries */ });
  }
  async function postRate(rating, comment) {
    try {
      var res = await fetch(origin + '/chatbot/rate', { method: 'POST', headers: { 'Content-Type': 'text/plain' },
        body: rateBody(comment === undefined ? { rating: rating } : { rating: rating, comment: comment }) });
      var json = await res.json();
      if (json.ok) { applyRate(json.rate); return true; }
      if (res.status === 409 || res.status === 404) applyRate(null);
    } catch (e) { /* network */ }
    return false;
  }
  // LiveChat-style lines in the chat after rating (owner 2026-10-23):
  // "You rated our customer service as good." + "You left the following comment: …".
  function addRateNotes(rating, comment) {
    addSystemNote('You rated our customer service as ' + (rating === 'like' ? 'good' : 'bad') + '.');
    if (comment) addSystemNote('You left the following comment: ' + comment);
  }
  function rateComment(rating) {
    var wrap = document.createElement('div');
    wrap.className = 'ai-cs-confirm';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    var card = document.createElement('div'); card.className = 'ai-cs-confirm-card';
    var h = document.createElement('div'); h.className = 'ai-cs-confirm-title';
    h.textContent = rating === 'like' ? '👍 Thanks for the like!' : '👎 Sorry to hear that';
    var t = document.createElement('div'); t.className = 'ai-cs-confirm-text';
    t.textContent = rating === 'like' ? 'Anything you liked? Leave a comment (optional).' : 'Tell us what went wrong so we can do better (optional).';
    var ta = document.createElement('textarea'); ta.className = 'ai-cs-rate-comment'; ta.maxLength = 1000; ta.placeholder = 'Write a comment…';
    ta.value = rateState.comment || '';
    var btns = document.createElement('div'); btns.className = 'ai-cs-confirm-btns';
    var skip = document.createElement('button'); skip.type = 'button'; skip.textContent = 'Skip';
    var ok = document.createElement('button'); ok.type = 'button'; ok.className = 'ai-cs-rate-send'; ok.textContent = 'Send';
    btns.appendChild(skip); btns.appendChild(ok);
    card.appendChild(h); card.appendChild(t); card.appendChild(ta); card.appendChild(btns);
    wrap.appendChild(card);
    // The rating is already saved by the tap — closing without a comment
    // (Skip, Esc, a tap outside) still shows the "You rated…" line.
    var closed = false;
    var close = function () { if (closed) return false; closed = true; document.removeEventListener('keydown', onKey); if (wrap.parentNode) wrap.parentNode.removeChild(wrap); return true; };
    var skipNow = function () { if (close()) addRateNotes(rating, null); };
    var onKey = function (e) { if (e.key === 'Escape') skipNow(); };
    skip.onclick = skipNow;
    ok.onclick = async function () {
      var text = ta.value.trim();
      ok.disabled = true; skip.disabled = true;
      var saved = await postRate(rating, text);
      if (!close()) return;
      if (saved) addRateNotes(rating, text);
      else { addRateNotes(rating, null); addSystemNote('Sorry, your comment could not be saved — the chat is no longer active.'); }
    };
    wrap.onclick = function (e) { if (e.target === wrap) skipNow(); };
    document.addEventListener('keydown', onKey);
    box.appendChild(wrap);
    ta.focus();
  }
  box.querySelectorAll('.ai-cs-rate-btn').forEach(function (b) {
    b.onclick = async function () {
      var rating = b.getAttribute('data-r');
      if (await postRate(rating)) rateComment(rating);
      else addSystemNote('Rating is available while the chat is active.');
    };
  });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); box.querySelector('form').requestSubmit(); }
  });
  // Sneak Peek: CS sees the draft before it is sent (memory-only on the
  // server). Throttled to one ping per 400ms; text/plain = no CORS preflight.
  var peekTimer = null, peekLast = '';
  function pushPeek() {
    peekTimer = null;
    var t = (input.value || '').slice(0, 500);
    if (t === peekLast) return;
    peekLast = t;
    try {
      fetch(origin + '/chatbot/typing', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, keepalive: true,
        body: JSON.stringify({ market: market, company: company || undefined, sessionId: sessionId, text: t }) }).catch(function () {});
    } catch (e) { /* best effort */ }
  }
  function schedulePeek() { if (!peekTimer) peekTimer = setTimeout(pushPeek, 400); }
  input.addEventListener('input', schedulePeek);
  // fromMenu: the text came from a subcategory chip tap (see showRow) — the
  // server then follows the answer with the "anything else?" card.
  // Bursts (docs/AICS_Issue_30092026.md ISSUE-23): each Enter used to get its
  // own "thinking" bubble and its own reply. Messages are still sent right
  // away — the SERVER merges a burst into one turn (runPipeline) and answers
  // the folded-in ones with merged:true — but the widget keeps ONE shared
  // typing bubble and never re-sends an exact repeat of a message that is
  // still pending ("how to deposit" ×4 → sent once).
  var pendingTexts = [], sharedTyping = null;
  // The request died before the reply came back — the phone switched apps or
  // lost signal (nginx 499), or the server was restarting (502). The server
  // usually still answered and saved it (owner 2026-10-21: "the AICS gets
  // stuck"): read it back from the history instead of showing an error. Only
  // when our own message is the newest customer message there; false = the
  // message never arrived (or no reply within ~20 s).
  function sleepMs(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  async function recoverReply(text) {
    if (!text) return false;
    for (var i = 0; i < 8; i++) {
      await sleepMs(i === 0 ? 1500 : 2500);
      var h = await fetchHistory();
      if (!h || !h.messages) continue;
      var msgs = h.messages, idx = -1;
      for (var j = msgs.length - 1; j >= 0; j--) {
        if (msgs[j].role !== 'customer') continue;
        if ((msgs[j].text || '').trim() === text) idx = j;
        break;
      }
      if (idx === -1) { if (i >= 3) return false; continue; }
      var after = msgs.slice(idx + 1);
      if (!after.length) continue;
      after.forEach(function (m) {
        var when = m.createdAt ? new Date(m.createdAt) : null;
        if (m.role === 'agent') { curAgentAvatar = typeof m.agentAvatar === 'string' && m.agentAvatar.indexOf('/chatbot/agent-avatar?') === 0 ? m.agentAvatar : null; addWithAttachments('agent', m, m.authorName || 'Human agent', when); }
        else addWithAttachments('bot', m, null, when);
        if (m.id > lastAgentId) lastAgentId = m.id;
      });
      clearQuickReplies();
      addQuickReplies(true);
      return true;
    }
    return false;
  }
  async function sendText(text, fromMenu, alreadyShown) {
    text = (text || '').trim();
    var img = pendingImage;
    if (!text && !img) return;
    if (!img && pendingTexts.some(function (q) { return q.toLowerCase() === text.toLowerCase(); })) {
      input.value = '';
      add('user', text);
      return;
    }
    pendingTexts.push(text);
    clearQuickReplies();
    input.value = '';
    schedulePeek();
    // A video travels like a PDF: the 'file' field, shown as a file line (owner 2026-11-04).
    var sentVideo = !!img && isVideoFile(img);
    var sentPdf = !!img && (isPdfFile(img) || sentVideo);
    var userImageUrl = img && !sentPdf ? URL.createObjectURL(img) : null;
    if (!alreadyShown) add('user', sentPdf ? ((text ? text + '\\n' : '') + (sentVideo ? '🎬 ' : '📄 ') + (img.name || (sentVideo ? 'video.mp4' : 'document.pdf'))) : text, null, userImageUrl);
    clearPendingImage();
    markUserTurn();
    send.disabled = true;
    attachBtn.disabled = true;
    if (!sharedTyping) sharedTyping = addTyping();
    var thinking = { remove: function () { if (pendingTexts.length <= 1 && sharedTyping) { sharedTyping.remove(); sharedTyping = null; } } };
    try {
      var refreshedMenu = refreshMenu(text);
      var res;
      if (img) {
        var fd = new FormData();
        fd.append('market', market);
        if (company) fd.append('company', company);
        fd.append('sessionId', sessionId);
        fd.append('text', text);
        fd.append('locked', String(lockCompany));
        if (inApp) fd.append('inApp', inApp);
        if (sentPdf) fd.append('file', img, img.name || 'document.pdf');
        else fd.append('image', img, img.name || 'image.png');
        res = await fetch(origin + '/chatbot/simulate', { method: 'POST', body: fd });
      } else {
        res = await fetch(origin + '/chatbot/simulate', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ market: market, text: text, company: company || undefined, sessionId: sessionId, locked: lockCompany, fromMenu: !!fromMenu, inApp: inApp || undefined })
        });
      }
      var json = await res.json();
      thinking.remove();
      if (!json.ok) throw new Error(json.reason || 'request failed');
      var r = json.result || {};
      // Folded into a later message of the same burst: that one carries the reply.
      if (r.merged) return;
      // The action/lang/confidence debug line is an internal testing aid —
      // never shown to a real visitor on a locked, per-company production link.
      var meta = null;
      if (!lockCompany) {
        meta = (r.action || 'unknown') + ' · ' + (r.lang || 'auto') + ' · ' + (r.company || 'all companies') + (r.confidence == null ? ' · not scored' : ' · confidence ' + Math.round(r.confidence * 100) + '%');
        if (r.visionDescription) meta += ' · 🖼️ saw: ' + r.visionDescription;
      }
      if (r.paused) {
        // Once a human has taken over this test conversation (ai_paused),
        // a real customer's follow-up message would get NO reply here at
        // all — the human handles it from the real dashboard, not this
        // widget. Showing anything (even a neutral system note) for this
        // turn misrepresents that: the widget should just stay quiet,
        // exactly like production would.
      } else {
        // A PDF-only turn: the AI stays silent (the file waits for a human
        // agent), so show no bot bubble rather than a bogus "(no reply)".
        var showText = function () { if (r.reply || (!sentPdf && !lockCompany)) add('bot', r.reply || '(no reply)', meta); };
        // Campaign game card: spin / scratch animate first and the result text
        // follows the reveal; check-in / quiz cards come after the text.
        if (r.game && (r.game.kind === 'spin' || r.game.kind === 'scratch')) showGame(r.game, showText);
        else { showText(); if (r.game) showGame(r.game); }
        // Scenario screenshots (e.g. the Slothack "how to access" guide) ride
        // along with the text reply on real LiveChat — mirror that here so the
        // sandbox shows exactly what the customer would actually receive.
        (r.screenshots || []).forEach(function (s) { add('bot', null, s.caption || null, s.dataUri); });
        // The shop's catalog card ("lihat produk" / "mau order", commerce/catalog-intent.ts).
        if (r.catalog) showCatalogCard();
        if (r.ended) { onServerEnded(); return; }
        // The "Talk to a human" shortcut (after enough AI replies) is a nudge
        // ON TOP of whatever else this turn shows, never a replacement for it —
        // unlike a pending yes/no or the survey card below, which each take
        // over the chip row because they're a blocking question the AI is
        // actually waiting on an answer to.
        clearQuickReplies();
        // Either button alone is a card too (Settings → Tombol di chat can
        // switch End Chat off, or show Live Agent only when asked for).
        if (r.humanShortcut || r.humanShortcutClose) {
          addShortcutCard(r.humanShortcutTitle, [r.humanShortcutClose, r.humanShortcut].filter(Boolean), r.humanShortcut);
        }
        // A pending yes/no (e.g. "is this receipt detail correct?") takes over
        // the chip row for this turn instead of the normal topic menu — tapping
        // either option sends its label as plain text, same as every other chip.
        if (r.quickReplies && r.quickReplies.length) {
          renderChips(r.quickReplies.map(function (label) { return { label: label, text: label }; }), function (item) { sendText(item.text); }, undefined, false, true);
        } else if (r.surveyCard && !surveyShown) {
          surveyShown = true;
          renderSurveyCard(r.surveyCard, submitSurvey, true);
        } else {
          await refreshedMenu;
          addAnswerSuggestions();
        }
      }
      markBotTurn();
      refreshRate();
      if (!agentPollStarted) {
        // Prime the cursor at the CURRENT latest agent-message id (without
        // displaying it) so a past tester's leftover reply on this shared
        // sandbox chat doesn't burst in as if it just arrived — only agent
        // replies posted after this point should ever show up.
        agentPollStarted = true;
        fetch(agentRepliesUrl()).then(function (res) { return res.json(); }).then(function (json) {
          if (json.ok && json.messages && json.messages.length) lastAgentId = json.messages[json.messages.length - 1].id;
        }).catch(function (e) { /* leave lastAgentId at 0 — worst case one old backlog burst */ });
      }
    } catch (err) {
      var recovered = !img ? await recoverReply(text) : false;
      thinking.remove();
      if (recovered) markBotTurn();
      else {
        add('bot', "Sorry, your message didn't go through. Please check your connection and send it again.");
        if (text && !input.value) input.value = text;
      }
    } finally {
      send.disabled = false;
      attachBtn.disabled = false;
      input.focus();
      var pi = pendingTexts.indexOf(text);
      if (pi !== -1) pendingTexts.splice(pi, 1);
      if (!pendingTexts.length && sharedTyping) { sharedTyping.remove(); sharedTyping = null; }
    }
  }
  box.querySelector('form').onsubmit = function (e) {
    e.preventDefault();
    sendText(input.value);
  };
})();`;
}

// GUARD (rule 4c): forwards only a request whose LINE signature verified, so a
// forged one is never relayed. Failure (the owner's URL down / slow): one retry,
// then logged + metric line.forward_failed — that copy is lost, the AI reply is
// unaffected. Bypass: clear the copy URL in Team → LINE.
async function forwardLineEvent(url: string, raw: Buffer, signature: string, marketId: number, companyId: number | null): Promise<void> {
  let last = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Line-Signature': signature },
        body: new Uint8Array(raw),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) return;
      last = `HTTP ${res.status}`;
    } catch (err) { last = String(err).slice(0, 120); }
  }
  logger.warn({ companyId, err: last }, 'line: copy to the forward URL failed');
  void (await db()).query("INSERT INTO metrics_events (kind, market_id, value) VALUES ('line.forward_failed', $1, $2::jsonb)", [marketId, JSON.stringify({ companyId, err: last })]).catch(() => {});
}

// LINE jobs: the market's LINE client for this chat (line:<marketId>:<user>),
// and whatever the turn queued is sent before the job ends (one reply call
// with the member's reply token where possible — src/connectors/line/client.ts).
async function runOnLine(chatKey: string, fn: () => Promise<unknown>): Promise<void> {
  const { lineClientForChat } = await import('./connectors/line/config.js');
  const { runWithLiveChatClient } = await import('./connectors/livechat/client.js');
  const client = await lineClientForChat(chatKey);
  if (!client) throw new Error(`LINE channel not configured for ${chatKey.split(':').slice(0, 2).join(':')}`);
  try {
    await runWithLiveChatClient(client, fn);
  } finally {
    await client.flush(chatKey);
  }
}

// WhatsApp (WAHA) jobs: the company's WAHA session for this chat
// (wa:<marketId>:<companyId>:<waId>) — src/connectors/whatsapp/.
async function runOnWhatsApp(chatKey: string, fn: () => Promise<unknown>): Promise<void> {
  const { waClientForChat } = await import('./connectors/whatsapp/config.js');
  const { runWithLiveChatClient } = await import('./connectors/livechat/client.js');
  const client = await waClientForChat(chatKey);
  if (!client) throw new Error(`WhatsApp not configured for ${chatKey.split(':').slice(0, 3).join(':')}`);
  await runWithLiveChatClient(client, fn);
}

// Wrap the pipeline so any unhandled error pushes a health alert (Lark/Telegram)
// before bubbling up for the queue's normal retry/logging.
registerHandler(PIPELINE_JOB, async (input) => {
  // channel is carried on the queue payload (not on PipelineInput itself, to
  // avoid touching that interface / anything else that destructures it) —
  // it's the only way to route sends to a different outbound API per job,
  // since runWithLiveChatClient's AsyncLocalStorage injection is the only
  // seam that exists for this.
  const { channel, telegramToken, waPhone: altPhone, ...rest } = input as { channel?: 'livechat' | 'telegram' | 'line' | 'whatsapp'; telegramToken?: string; waPhone?: string } & import('./pipeline/index.js').PipelineInput;
  try {
    if (channel === 'telegram') {
      const { telegramClient, telegramClientForToken } = await import('./connectors/telegram/client.js');
      const { runWithLiveChatClient } = await import('./connectors/livechat/client.js');
      await runWithLiveChatClient(telegramToken ? telegramClientForToken(telegramToken) : telegramClient(), () => runPipeline(rest));
    } else if (channel === 'line') {
      await runOnLine(rest.inbound.livechat_chat_id, () => runPipeline(rest));
    } else if (channel === 'whatsapp') {
      await runOnWhatsApp(rest.inbound.livechat_chat_id, async () => {
        await runPipeline(rest);
        // ADMWA-011: ask Name / Email / Account no. once, read them from replies. Never fails the turn.
        const { waContactStep } = await import('./pipeline/index.js');
        await waContactStep(rest.inbound.livechat_chat_id, altPhone).catch((err) => logger.warn({ err: String(err) }, 'wa contact step failed'));
      });
    } else {
      await runPipeline(rest);
    }
  } catch (err) {
    const market = (input as { market?: string })?.market ?? instanceMarket();
    const { notifyError } = await import('./lib/alerts.js');
    void notifyError(market, 'pipeline', String(err instanceof Error ? err.message : err));
    throw err;
  }
});

registerHandler(CHAT_OPENED_JOB, async (input) => {
  // Same channel-routing seam PIPELINE_JOB uses above — Telegram's "/start"
  // reuses runChatOpened (conversation upsert, ramp gate, greeting) but its
  // send must go out through TelegramBotClient, not the default LiveChat one.
  const { channel, telegramToken, ...rest } = input as { channel?: 'livechat' | 'telegram' | 'line' | 'whatsapp'; telegramToken?: string } & { market: string; chatId: string; threadId?: string; company?: string };
  try {
    if (channel === 'telegram') {
      const { telegramClient, telegramClientForToken } = await import('./connectors/telegram/client.js');
      const { runWithLiveChatClient } = await import('./connectors/livechat/client.js');
      await runWithLiveChatClient(telegramToken ? telegramClientForToken(telegramToken) : telegramClient(), () => runChatOpened(rest));
    } else if (channel === 'line') {
      await runOnLine(rest.chatId, () => runChatOpened(rest));
    } else if (channel === 'whatsapp') {
      await runOnWhatsApp(rest.chatId, () => runChatOpened(rest));
    } else {
      await runChatOpened(rest);
    }
  } catch (err) {
    const market = (input as { market?: string })?.market ?? instanceMarket();
    const { notifyError } = await import('./lib/alerts.js');
    void notifyError(market, 'pipeline', String(err instanceof Error ? err.message : err));
    throw err;
  }
});

registerHandler(CHAT_CLOSED_JOB, async (input) => {
  try {
    await runChatClosed(input as { market: string; chatId: string; userId?: string });
  } catch (err) {
    const market = (input as { market?: string })?.market ?? instanceMarket();
    const { notifyError } = await import('./lib/alerts.js');
    void notifyError(market, 'pipeline', String(err instanceof Error ? err.message : err));
    throw err;
  }
});

registerHandler(QUEUE_POSTBACK_JOB, async (input) => {
  // Same channel-routing seam as CHAT_OPENED_JOB: a Telegram card tap must
  // reply through that bot's TelegramBotClient, not the default LiveChat one.
  const { channel, telegramToken, ...rest } = input as { channel?: 'livechat' | 'telegram' | 'line' | 'whatsapp'; telegramToken?: string } & { market: string; chatId: string; postbackId: string };
  try {
    if (channel === 'telegram') {
      const { telegramClient, telegramClientForToken } = await import('./connectors/telegram/client.js');
      const { runWithLiveChatClient } = await import('./connectors/livechat/client.js');
      await runWithLiveChatClient(telegramToken ? telegramClientForToken(telegramToken) : telegramClient(), () => runQueuePostback(rest));
    } else if (channel === 'line') {
      await runOnLine(rest.chatId, () => runQueuePostback(rest));
    } else if (channel === 'whatsapp') {
      await runOnWhatsApp(rest.chatId, () => runQueuePostback(rest));
    } else {
      await runQueuePostback(rest);
    }
  } catch (err) {
    const market = (input as { market?: string })?.market ?? instanceMarket();
    const { notifyError } = await import('./lib/alerts.js');
    void notifyError(market, 'pipeline', String(err instanceof Error ? err.message : err));
    throw err;
  }
});

// The name shown for an agent reply: the linked agent profile's name ("Maria")
// rather than the login that sent it ("Marian"); falls back to the login.
// After a take-over the customer keeps seeing the ORIGINAL agent's name
// (conversations.customer_agent_name, owner request 2026-10-01).
const AGENT_DISPLAY_NAME_SQL = `COALESCE((SELECT cc.customer_agent_name FROM conversations cc WHERE cc.id = m.conversation_id), (SELECT ta.name FROM admin_users u JOIN team_agents ta ON ta.admin_user_id = u.id WHERE u.username = m.author_name LIMIT 1), m.author_name)`;
// The photo of the agent whose name the customer sees on an agent message
// (JavaFX QA ADM-012) — a versioned public URL, never the image itself (an
// avatar is a data URI of up to ~1 MB; the poll runs every few seconds).
const AGENT_AVATAR_SQL = `(SELECT '/chatbot/agent-avatar?id=' || ta.id || '&v=' || floor(extract(epoch FROM ta.updated_at))::bigint
     FROM team_agents ta JOIN conversations ac ON ac.id = m.conversation_id
    WHERE m.role = 'agent' AND ta.market_id = ac.market_id AND ta.avatar_url IS NOT NULL AND ta.avatar_url <> ''
      AND ta.name = ${AGENT_DISPLAY_NAME_SQL} LIMIT 1)`;
// The widget's Like / Dislike bar: shown while the chat is On chatbot / With human.
// The widget chat a rating / survey belongs to: the open one, or the latest
// one that ended within 2 hours — the rating card appears exactly when a chat
// ends (idle timeout, "Tidak, tutup chat", agent close), UAT QA-CLI-027/028.
async function ratableConversation(key: string): Promise<number | null> {
  return (await (await db()).query<{ id: number }>(
    `SELECT id FROM conversations WHERE livechat_chat_id = $1 AND (state = 'open' OR closed_at > NOW() - interval '2 hours')
      ORDER BY (state = 'open') DESC, id DESC LIMIT 1`, [key])).rows[0]?.id ?? null;
}
async function widgetRateState(conn: Awaited<ReturnType<typeof db>>, conversationId: number): Promise<{ active: boolean; rating: string | null; comment: string | null; at: string | null }> {
  const { chatState, currentRating } = await import('./admin/chat-ratings.js');
  const [state, cur] = await Promise.all([chatState(conn, conversationId), currentRating(conn, conversationId)]);
  return { active: state === 'chatbot' || state === 'human', rating: cur?.rating ?? null, comment: cur?.comment ?? null, at: cur?.at ?? null };
}
type WidgetAttachmentMeta = Array<{ type?: string; url?: string; filename?: string }> | null;
// Widget-side links for a message's attachments (served by /chatbot/attachment).
function widgetAttachments(market: string, company: string | null | undefined, sessionId: string | undefined, messageId: number, meta: WidgetAttachmentMeta): Array<{ url: string; type: string; filename: string | null }> {
  if (!Array.isArray(meta) || !sessionId) return [];
  return meta.flatMap((a, i) => (a?.url ? [{
    url: `/chatbot/attachment?market=${encodeURIComponent(market)}${company ? `&company=${encodeURIComponent(company)}` : ''}&sessionId=${encodeURIComponent(sessionId)}&m=${messageId}&i=${i}`,
    type: a.type || '',
    filename: a.filename ?? null,
  }] : []));
}

export async function buildServer(): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: logger as any,
    requestIdHeader: 'x-request-id',
    genReqId: () => crypto.randomUUID(),
  });

  // Multipart for knowledge-file uploads (SOPs/handbooks/transcripts).
  const { default: multipart } = await import('@fastify/multipart');
  await app.register(multipart, { limits: { fileSize: 15 * 1024 * 1024, files: 1 } });
  // The plugin embedded on a customer's own website (owner 2026-11-23) calls
  // the /chatbot/* endpoints cross-origin. They are public already (no
  // cookies, no auth), so any origin may call them. /api/v1 and /admin are NOT
  // opened: the API is server-to-server with a secret key, never browser JS.
  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith('/chatbot')) return;
    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      reply.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      reply.header('Access-Control-Allow-Headers', 'Content-Type');
      reply.header('Access-Control-Max-Age', '86400');
      return reply.code(204).send();
    }
  });

  registerAdminApi(app);
  registerMonitoring(app);

  // Campaign mini-game (SPIN link on WhatsApp / Telegram / LINE, src/campaigns/play.ts).
  // Public: the 32-hex single-use token IS the authorisation.
  app.get<{ Params: { file: string } }>('/play/assets/circuit/:file', async (req, reply) => {
    const { circuitAsset } = await import('./campaigns/assets.js');
    const b = circuitAsset(req.params.file);
    if (!b) return reply.code(404).send({ ok: false });
    return reply.header('content-type', 'image/webp').header('cache-control', 'public, max-age=31536000, immutable').header('access-control-allow-origin', '*').send(b);
  });
  // Admin preview of Puzzle Sirkuit (/play/demo?g=circuit): a random level, nothing awarded.
  app.get<{ Querystring: { d?: string } }>('/play/demo/level', async (req, reply) => {
    const { pickCircuitLevel } = await import('./campaigns/circuit-levels.js');
    const d = req.query.d === 'sedang' || req.query.d === 'sulit' ? req.query.d : 'mudah';
    return reply.header('cache-control', 'no-store').send(pickCircuitLevel(d));
  });
  app.get<{ Params: { token: string } }>('/play/:token', async (_req, reply) => {
    const { playPageHtml } = await import('./campaigns/play-page.js');
    return reply.header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store').send(playPageHtml());
  });
  app.get<{ Params: { token: string } }>('/play/:token/info', async (req, reply) => {
    const { playInfo } = await import('./campaigns/play.js');
    const i = await playInfo(req.params.token);
    return reply.header('cache-control', 'no-store').code(i ? 200 : 404).send(i ?? { ok: false, reason: 'not found' });
  });
  app.post<{ Params: { token: string } }>('/play/:token/spin', async (req, reply) => {
    const { playSpin } = await import('./campaigns/play.js');
    const r = await playSpin(req.params.token);
    return reply.header('cache-control', 'no-store').code(r.ok || r.state ? 200 : 404).send(r);
  });

  // Paspor Stempel page (/g/<token>, src/campaigns/passport-routes.ts).
  (await import('./campaigns/passport-routes.js')).registerPassportPageRoutes(app);

  app.get('/chatbot', async (_req, reply) => {
    return reply.header('content-type', 'text/html; charset=utf-8').send(chatbotPage());
  });

  app.get('/chatbot-sample', async (_req, reply) => {
    return reply.header('content-type', 'text/html; charset=utf-8').send(chatbotSamplePage());
  });

  // Shareable per-company production link: https://cs-chat.96ghq.com/chatbot-{company}
  // (e.g. /chatbot-YesPH, /chatbot-Acemaya) — a real AI-answered chat locked
  // to that one brand. Fastify's router matches the static /chatbot-sample
  // and /chatbot-plugin.js routes above before ever falling through to this
  // parametric one, so those two keep working unchanged.
  app.get<{ Params: { company: string } }>('/chatbot-:company', async (req, reply) => {
    const company = await normalizeCompanyDb(instanceMarket(), req.params.company);
    if (!company) return reply.code(404).send('Unknown company');
    // The brand's own bot avatar, if one is set (migration 051). ?v= changes
    // with the image, so a new avatar is never stuck behind the browser cache.
    // Set per company on the admin Companies page (companies.chat_avatar, migration 062).
    const av = await getCompanyAvatar(instanceMarket(), company);
    const avatarUrl = av ? `/chatbot/brand-avatar?company=${encodeURIComponent(company)}&v=${createHash('md5').update(av).digest('hex').slice(0, 10)}` : null;
    return reply.header('content-type', 'text/html; charset=utf-8').send(chatbotCompanyPage(company, avatarUrl));
  });

  // The image behind data-avatar (brands.chat_avatar, a data URI).
  app.get<{ Querystring: { company?: string } }>('/chatbot/brand-avatar', async (req, reply) => {
    const company = await normalizeCompanyDb(instanceMarket(), req.query.company);
    if (!company) return reply.code(404).send({ ok: false });
    const m = /^data:(image\/(?:png|jpe?g|webp|gif));base64,(.+)$/s.exec((await getCompanyAvatar(instanceMarket(), company)) ?? '');
    if (!m) return reply.code(404).send({ ok: false });
    reply.header('Cache-Control', 'public, max-age=86400');
    reply.header('X-Content-Type-Options', 'nosniff');
    return reply.type(m[1]!).send(Buffer.from(m[2]!, 'base64'));
  });

  // An agent's photo on their widget messages (ADM-012). Uploaded images
  // (data: URI) are served from here; an https URL set on the profile is
  // redirected to. Agent photos are customer-facing by design.
  // Marketplace OAuth callback (Katalog & Order ↔ Shopee / TikTok Shop-Tokopedia,
  // owner 2026-12-09). Public: the seller's browser lands here after approving
  // our app. Only a state this server signed in the last 15 min is accepted
  // (connections.ts verifyState). Tokens are sealed; nothing secret is echoed.
  app.get<{ Params: { platform: string }; Querystring: Record<string, string | undefined> }>('/commerce/oauth/:platform/callback', async (req, reply) => {
    const page = (ok: boolean, msg: string) => reply.code(ok ? 200 : 400).type('text/html; charset=utf-8').header('cache-control', 'no-store')
      .send(`<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${ok ? 'Toko terhubung' : 'Gagal menghubungkan'}</title></head>`
        + `<body style="font-family:system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 20px;text-align:center;color:#0f172a">`
        + `<div style="font-size:48px">${ok ? '✅' : '⚠️'}</div><h1 style="font-size:20px">${ok ? 'Toko berhasil terhubung' : 'Gagal menghubungkan toko'}</h1>`
        + `<p style="color:#475569">${msg.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]!))}</p>`
        + `<p style="color:#94a3b8;font-size:13px">Tab ini boleh ditutup. Kembali ke dashboard › Katalog &amp; Order › Pengaturan, lalu tekan Refresh.</p></body></html>`);
    const { isPlatform, adapterFor } = await import('./commerce/marketplace/index.js');
    const platform = req.params.platform;
    if (!isPlatform(platform)) return page(false, 'Platform tidak dikenal.');
    const { verifyState, saveConnection, callbackUrl } = await import('./commerce/marketplace/connections.js');
    const st = verifyState(req.query.state, platform);
    if (!st) return page(false, 'Link otorisasi tidak valid atau sudah kedaluwarsa (15 menit). Silakan klik "Hubungkan" lagi dari dashboard.');
    try {
      const { appCredsForCompany } = await import('./commerce/marketplace/connections.js');
      const app = await appCredsForCompany(st.companyId, platform); // the company's own market app (L-268)
      if (!adapterFor(platform).configured(app)) return page(false, 'Kredensial app marketplace untuk market ini belum lengkap. Isi di dashboard lalu coba lagi.');
      const t = await adapterFor(platform).exchangeCode(req.query, callbackUrl(platform), app!);
      const id = await saveConnection(st.companyId, platform, t, st.user);
      const { logTeamChange } = await import('./admin/team-log.js');
      const c = (await (await db()).query<{ name: string; code: string }>('SELECT c.name, m.code FROM companies c JOIN markets m ON m.id = c.market_id WHERE c.id = $1', [st.companyId])).rows[0];
      await logTeamChange(c?.code ?? null, st.user, 'Hubungkan marketplace', `${c?.name ?? st.companyId} · ${platform}`, t.shopName ?? t.shopId).catch(() => {});
      logger.info({ companyId: st.companyId, platform, connectionId: id }, 'marketplace connected');
      // First product sync right away (background; the admin sees the result on Refresh).
      void import('./commerce/marketplace/sync.js').then((m) => m.syncConnection(id)).catch((err) => logger.warn({ err: String(err), id }, 'first marketplace sync failed'));
      return page(true, `${t.shopName ?? 'Toko'} terhubung. Produk sedang disinkronkan ke Katalog.`);
    } catch (err) {
      logger.warn({ err: String(err), platform, companyId: st.companyId }, 'marketplace connect failed');
      return page(false, `Platform menolak otorisasi: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
    }
  });

  app.get<{ Querystring: { id?: string } }>('/chatbot/agent-avatar', async (req, reply) => {
    const id = Number(req.query.id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(404).send({ ok: false });
    const url = (await (await db()).query<{ u: string | null }>('SELECT avatar_url u FROM team_agents WHERE id = $1', [id])).rows[0]?.u ?? '';
    reply.header('Cache-Control', 'public, max-age=86400');
    const m = /^data:(image\/(?:png|jpe?g|webp|gif));base64,(.+)$/s.exec(url);
    if (m) { reply.header('X-Content-Type-Options', 'nosniff'); return reply.type(m[1]!).send(Buffer.from(m[2]!, 'base64')); }
    if (/^https:\/\//i.test(url)) return reply.redirect(url, 302);
    return reply.code(404).send({ ok: false });
  });

  app.get('/chatbot-plugin.js', async (_req, reply) => {
    return reply
      .header('content-type', 'application/javascript; charset=utf-8')
      .header('cache-control', 'no-store')
      .send(chatbotPluginJs());
  });

  // The widget's Suggested Services menu for its brand (public, no member data).
  app.get<{ Querystring: { market?: string; company?: string; q?: string } }>('/chatbot/menu', async (req, reply) => {
    const { menuForCompany } = await import('./lib/quick-menu-store.js');
    const { companyMarket } = await import('./feedback/survey.js');
    const { getConfig } = await import('./config/store.js');
    const { businessHoursForMarket, isOpenAt } = await import('./config/business-hours.js');
    const company = req.query.company?.slice(0, 80) || null;
    const market = (req.query.market || instanceMarket()).slice(0, 10).toUpperCase();
    const own = (await companyMarket(market, company))?.code ?? market;
    const { companyTeamHasAcceptingAgent } = await import('./admin/team.js');
    const { getChatButtonSettings, relatedSuggestions } = await import('./lib/chat-buttons.js');
    const [menu, live, hours, acceptingAgent, buttons] = await Promise.all([
      menuForCompany(company, market), getConfig<boolean>(own, 'live_support_enabled'), businessHoursForMarket(own, company),
      company ? companyTeamHasAcceptingAgent(own, company) : false, getChatButtonSettings(own),
    ]);
    const liveSupport = acceptingAgent && live !== false && (!hours?.aiOutsideHours || isOpenAt(hours));
    const hideLiveAgent = (nodes: typeof menu): typeof menu => nodes.flatMap((node) => {
      if (node.subs?.length) {
        const subs = hideLiveAgent(node.subs);
        return subs.length ? [{ ...node, subs }] : [];
      }
      return /\blive agent\b|\b(talk to|connect me to) (?:a |the )?(?:human|customer service)\b|\b(?:hubungkan|bicara|mengobrol)\b.*\b(?:agen|cs|operator)\b/i
        .test(`${node.label} ${node.text ?? ''}`) ? [] : [node];
    });
    reply.header('cache-control', 'no-store');
    // Live Agent "only when asked" also keeps live-agent questions out of the menu.
    const shown = liveSupport && buttons.liveAgentMode !== 'on_request' ? menu : hideLiveAgent(menu);
    // suggestion_mode 'related': the questions of the topic the customer just
    // asked about (q = their last message), else a random few.
    const q = (req.query.q ?? '').slice(0, 500);
    const suggestions = buttons.suggestionMode === 'related' && q.trim()
      ? relatedSuggestions(shown, q, buttons.suggestionCount) : null;
    return { ok: true, menu: shown, liveSupport, buttons, suggestions };
  });

  // Lets the widget's instant open-chat greeting reflect the configured
  // persona/agent name (ai_persona/ai_name) instead of a hardcoded string —
  // sandbox-only, no auth needed, no customer/account data involved.
  // `agentName` also drives the per-message sender name shown above every bot
  // bubble (see chatbotPluginJs's `add()`) — empty when ai_persona is 'ai'
  // (transparent, no human name), same rule as englishGreeting's own fallback.
  app.get<{ Querystring: { market?: string; company?: string } }>('/chatbot/greeting', async (req, reply) => {
    const market = (req.query.market || instanceMarket()).toUpperCase();
    if (market !== instanceMarket()) return reply.code(404).send({ ok: false, reason: 'wrong-market-for-this-instance' });
    const persona = await getAiPersona(market);
    const agentName = persona !== 'ai' ? await getAiName(market, req.query.company || undefined) : '';
    return { ok: true, text: await greetingPreview(market, req.query.company || undefined), agentName };
  });

  // Lets the sandbox widget simulate the real idle-nudge/auto-close timing
  // client-side (it has no real LiveChat chat_id, so the real server-side
  // sweep in runIdleFollowups() can never act on it — see that function's
  // sandbox exclusion). Read-only timing config, no auth needed.
  app.get<{ Querystring: { market?: string; company?: string } }>('/chatbot/idle-config', async (req, reply) => {
    const market = (req.query.market || instanceMarket()).toUpperCase();
    if (market !== instanceMarket()) return reply.code(404).send({ ok: false, reason: 'wrong-market-for-this-instance' });
    // The nudge in the company's market language (owner 2026-12-05).
    const { companyMarket, surveyLangOf, IDLE_FOLLOWUP } = await import('./feedback/survey.js');
    const cm = await companyMarket(market, req.query.company?.slice(0, 80) || null).catch(() => null);
    return {
      ok: true,
      followupMinutes: await getIdleFollowupMinutes(cm?.code ?? market),
      closeAfterMinutes: await getIdleCloseAfterMinutes(cm?.code ?? market),
      followupText: cm ? IDLE_FOLLOWUP[surveyLangOf(cm.lang)] : IDLE_FOLLOWUP_TEXT_EN,
    };
  });

  // Accepts either a JSON body (text-only, the original shape) or
  // multipart/form-data (adds an optional "image" file part) — a browser
  // upload has no public URL, so the image travels as base64 and gets turned
  // into a data: URI, which the vision stage accepts exactly like a real
  // LiveChat CDN URL (see simulate.ts).
  app.post('/chatbot/simulate', async (req, reply) => {
    let market: string, text: string, companyRaw: string | undefined, sessionIdRaw: string | undefined, locked: boolean;
    let fromMenu = false;
    let inApp: string | undefined;
    let image: { dataUri: string; filename?: string } | null = null;
    let pdf: { dataUri: string; filename?: string; mime?: string } | null = null;
    if (req.isMultipart()) {
      const fields: Record<string, string> = {};
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          if (part.fieldname === 'image') {
            const buf = await part.toBuffer();
            image = { dataUri: `data:${part.mimetype || 'image/png'};base64,${buf.toString('base64')}`, filename: part.filename };
          } else if (part.fieldname === 'file') {
            // A customer PDF for the human agent. GUARD: must really start
            // with %PDF- and be <= 10 MB (same as agent-sent PDFs). False
            // trigger: a PDF with junk before its header — rejected with 400,
            // and the customer can re-save/resend it.
            const buf = await part.toBuffer();
            // A member video (owner 2026-11-04): max 10 MB, and its bytes must be MP4 / MOV / WebM.
            const vm = videoMimeFromBytes(buf);
            if (vm) {
              if (buf.length > MAX_VIDEO_BYTES) return reply.code(400).send({ ok: false, reason: 'Video too large (max 10 MB)' });
              pdf = { dataUri: `data:${vm};base64,${buf.toString('base64')}`, filename: part.filename || 'video.mp4', mime: vm };
              continue;
            }
            if (buf.length > 10 * 1024 * 1024) return reply.code(400).send({ ok: false, reason: 'PDF too large (max 10 MB)' });
            if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') return reply.code(400).send({ ok: false, reason: 'only PDF or video files can be attached' });
            pdf = { dataUri: `data:application/pdf;base64,${buf.toString('base64')}`, filename: part.filename || 'document.pdf' };
          }
        } else {
          fields[part.fieldname] = String(part.value ?? '');
        }
      }
      market = (fields.market || instanceMarket()).toUpperCase();
      text = (fields.text || '').trim();
      companyRaw = fields.company;
      sessionIdRaw = fields.sessionId;
      locked = fields.locked === 'true';
      inApp = fields.inApp;
    } else {
      const body = req.body as { market?: string; text?: string; company?: string; sessionId?: string; locked?: boolean; fromMenu?: boolean; inApp?: string } | undefined;
      inApp = typeof body?.inApp === 'string' ? body.inApp : undefined;
      fromMenu = body?.fromMenu === true;
      market = (body?.market || instanceMarket()).toUpperCase();
      text = (body?.text || '').trim();
      companyRaw = body?.company;
      sessionIdRaw = body?.sessionId;
      locked = !!body?.locked;
    }
    if (market !== instanceMarket()) return reply.code(404).send({ ok: false, reason: 'wrong-market-for-this-instance' });
    if (!text && !image && !pdf) return reply.code(400).send({ ok: false, reason: 'text, an image or a PDF is required' });
    const company = await normalizeCompanyDb(market, companyRaw);
    if (companyRaw && !company) return reply.code(400).send({ ok: false, reason: 'unknown company' });
    try {
      const { simulateReply, normalizeSandboxSessionId } = await import('./pipeline/simulate.js');
      // `locked` = the request came from a per-company shareable link
      // (/chatbot-:company, data-lock-company="true" on its widget), a real
      // visitor — never show them an internal agent-only note. The internal
      // multi-brand test pages (/chatbot, /chatbot-sample) never send this
      // flag, so they keep showing everything, unchanged.
      // Desktop / mobile / in-app browser — a display hint for agents only (src/lib/user-agent.ts).
      const { parseClient } = await import('./lib/user-agent.js');
      const client = parseClient(req.headers['user-agent'], inApp);
      // A message from any tab of this session keeps the chat: another tab's
      // close must not end it under the member (TKT-0625, shared session).
      const sidM = normalizeSandboxSessionId(sessionIdRaw);
      if (sidM) cancelLeave((await import('./pipeline/simulate.js')).sandboxKey(market, company, sidM));
      const result = await simulateReply(market, text, 'auto', company, image, sidM, locked, pdf, fromMenu, client);
      return { ok: true, result };
    } catch (err) {
      req.log.error({ err: String(err) }, 'chatbot simulate failed');
      return reply.code(500).send({ ok: false, reason: 'simulation failed' });
    }
  });

  // If the sandbox chat got handed off, an admin can pick it up from the
  // Conversations queue / handoff dock and reply from there — but this widget
  // is otherwise a one-shot dry-run with no live thread, so without this the
  // tester never sees that reply anywhere (TestConsole in the admin app got
  // this same fix in a separate, authenticated poll; this is the public-widget
  // equivalent). Deterministically re-derives the sandbox chat key from
  // market+company server-side (never trusts a client-supplied conversation
  // id), so this endpoint can only ever return __sandbox__-prefixed rows —
  // no real customer conversation is reachable through it.
  app.get<{ Querystring: { market?: string; company?: string; sinceId?: string; sessionId?: string } }>(
    '/chatbot/agent-replies', async (req, reply) => {
      const market = (req.query.market || instanceMarket()).toUpperCase();
      if (market !== instanceMarket()) return reply.code(404).send({ ok: false, reason: 'wrong-market-for-this-instance' });
      const company = await normalizeCompanyDb(market, req.query.company);
      const { sandboxKey, normalizeSandboxSessionId } = await import('./pipeline/simulate.js');
      const key = sandboxKey(market, company, normalizeSandboxSessionId(req.query.sessionId));
      // An open tab still polling keeps the chat (another tab closed, TKT-0625).
      if (normalizeSandboxSessionId(req.query.sessionId)) cancelLeave(key);
      // A strictly-increasing id, not a re-parsed timestamp string: to_char()
      // truncates created_at (microsecond precision) down to whole seconds,
      // so a truncated "since" boundary sent back on the next poll was still
      // less than the row's real timestamp — the same message matched
      // `created_at > sinceIso` forever and got re-added to the chat on every
      // 6s poll. An id has no such precision to lose.
      const sinceId = Number(req.query.sinceId) || 0;
      const conn = await db();
      const conv = (await conn.query<{ id: number }>(
        "SELECT id FROM conversations WHERE livechat_chat_id = $1 AND state = 'open'",
        [key],
      )).rows[0];
      if (!conv) {
        // The chat was closed on the server (an agent closed it, idle timeout,
        // "Tidak, tutup chat"): tell the widget so it offers the rating and a
        // new session at once (UAT QA-CLI-036, 2026-12-02).
        const closed = (await conn.query<{ id: number }>(
          "SELECT id FROM conversations WHERE livechat_chat_id = $1 AND state <> 'open' AND closed_at > NOW() - interval '2 hours' ORDER BY id DESC LIMIT 1", [key])).rows[0];
        return { ok: true, messages: [], rate: null, ended: !!closed };
      }
      // Plus the bot's own async messages ('__async__:' event ids — e.g. the
      // Missing-WD receipt sent minutes after the member's last message,
      // pipeline/index.ts sweepMissingWd); a normal bot reply arrives with
      // the /chatbot/message response instead.
      const rows = (await conn.query<{ id: number; role: string; text: string; author_name: string | null; agent_avatar: string | null; created_at: Date; attachment_meta: WidgetAttachmentMeta }>(
        `SELECT id, role, text, ${AGENT_DISPLAY_NAME_SQL} AS author_name, ${AGENT_AVATAR_SQL} AS agent_avatar, created_at, attachment_meta FROM messages m
          WHERE conversation_id = $1 AND id > $2
            AND (role = 'agent' OR (role = 'bot' AND starts_with(livechat_event_id, '__async__:')))
          ORDER BY id ASC`,
        [conv.id, sinceId],
      )).rows;
      return { ok: true, rate: await widgetRateState(conn, conv.id), messages: rows.map((r) => ({ id: r.id, role: r.role, text: r.text, authorName: r.role === 'bot' ? null : r.author_name, agentAvatar: r.agent_avatar, createdAt: new Date(r.created_at).toISOString(), attachments: widgetAttachments(market, company, req.query.sessionId, r.id, r.attachment_meta) })) };
    });

  // Web widget session continuity. A browser REFRESH keeps the same
  // sessionStorage id (so the same open sandbox conversation) — the widget
  // just needs its messages back to redraw the chat instead of starting over.
  // A browser/tab CLOSE can't be told apart from a refresh in the page itself,
  // so the widget beacons /chatbot/leave on pagehide and the server ends the
  // chat after LEAVE_GRACE_MS unless the same session asks for its history
  // again first (which a refresh always does within seconds). A closed tab
  // never comes back, so its chat ends. The id is browser-wide (localStorage,
  // TKT-0625): a new tab continues the open chat, and any message or reply
  // poll from a tab still open cancels the pending end. Timers are in memory: a server restart inside the
  // grace window just leaves that chat open (same as before this existed).
  // 15 min, not 2: on a phone a customer constantly leaves the chat — above
  // all to open GCash/Maya and pay a deposit — and after 2 min they came back
  // to "Your previous chat has ended. Starting a new chat." (owner report
  // 2026-10-01, mobile). Opening the link again within the grace window
  // continues the chat; after it ends, the widget starts a new one.
  const LEAVE_GRACE_MS = env().WIDGET_LEAVE_GRACE_MS;
  const pendingLeave = new Map<string, NodeJS.Timeout>();
  const cancelLeave = (key: string): void => {
    const t = pendingLeave.get(key);
    if (t) { clearTimeout(t); pendingLeave.delete(key); }
  };

  // Bytes of one image/PDF in THIS visitor's own widget chat (agent → customer
  // images were stored but never shown: the widget only got "📎 Attachment
  // sent", or an empty bubble from the live poll — QA 2026-09-29, #26869).
  // Scoped like /chatbot/history: the conversation is resolved from
  // market + company + sessionId on the server, and the message must belong
  // to it, so a guessed message id from another chat returns 404.
  app.get<{ Querystring: { market?: string; company?: string; sessionId?: string; m?: string; i?: string } }>(
    '/chatbot/attachment', async (req, reply) => {
      const market = (req.query.market || instanceMarket()).toUpperCase();
      if (market !== instanceMarket()) return reply.code(404).send({ ok: false, reason: 'wrong-market-for-this-instance' });
      const { sandboxKey, normalizeSandboxSessionId } = await import('./pipeline/simulate.js');
      const sessionId = normalizeSandboxSessionId(req.query.sessionId);
      const messageId = Number(req.query.m);
      const index = Number(req.query.i ?? 0);
      if (!sessionId || !Number.isInteger(messageId) || !Number.isInteger(index) || index < 0) return reply.code(404).send({ ok: false });
      const company = await normalizeCompanyDb(market, req.query.company);
      const conn = await db();
      const conv = (await conn.query<{ id: number }>(
        'SELECT id FROM conversations WHERE livechat_chat_id = $1 ORDER BY id DESC LIMIT 1', [sandboxKey(market, company, sessionId)],
      )).rows[0];
      if (!conv) return reply.code(404).send({ ok: false });
      const { attachmentBytes, attachmentRendersInline } = await import('./admin/reports.js');
      const file = await attachmentBytes(conv.id, messageId, index);
      if (!file) return reply.code(404).send({ ok: false });
      reply.header('Cache-Control', 'private, max-age=86400');
      reply.header('X-Content-Type-Options', 'nosniff');
      if (!attachmentRendersInline(file.mime, file.bytes)) reply.header('Content-Disposition', 'attachment');
      return reply.type(file.mime).send(file.bytes);
    });

  app.get<{ Querystring: { market?: string; company?: string; sessionId?: string } }>(
    '/chatbot/history', async (req, reply) => {
      const market = (req.query.market || instanceMarket()).toUpperCase();
      if (market !== instanceMarket()) return reply.code(404).send({ ok: false, reason: 'wrong-market-for-this-instance' });
      const { sandboxKey, normalizeSandboxSessionId } = await import('./pipeline/simulate.js');
      const sessionId = normalizeSandboxSessionId(req.query.sessionId);
      // No session id → no history (the shared no-session sandbox key is the
      // internal test console's, never a visitor's).
      if (!sessionId) return { ok: true, messages: [], ended: false };
      const company = await normalizeCompanyDb(market, req.query.company);
      const key = sandboxKey(market, company, sessionId);
      cancelLeave(key);
      const conn = await db();
      const conv = (await conn.query<{ id: number }>(
        "SELECT id FROM conversations WHERE livechat_chat_id = $1 AND state = 'open'", [key],
      )).rows[0];
      if (!conv) {
        // Tell the widget when this session's chat was already ENDED (e.g. the
        // tab sat hidden past the grace window) so it starts a fresh session
        // instead of silently continuing on a new, memory-less conversation.
        const closed = (await conn.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM conversations WHERE livechat_chat_id = $1 AND state = 'closed'", [key],
        )).rows[0]?.n ?? 0;
        return { ok: true, messages: [], ended: closed > 0 };
      }
      const rows = (await conn.query<{ id: number; role: string; text: string; author_name: string | null; agent_avatar: string | null; created_at: Date; attachment_meta: WidgetAttachmentMeta }>(
        `SELECT id, role, text, ${AGENT_DISPLAY_NAME_SQL} AS author_name, ${AGENT_AVATAR_SQL} AS agent_avatar, created_at, attachment_meta
           FROM messages m
          WHERE conversation_id = $1 AND role IN ('customer', 'bot', 'agent')
            AND (COALESCE(text, '') <> '' OR attachment_meta IS NOT NULL)
          ORDER BY created_at ASC, id ASC
          LIMIT 200`,
        [conv.id],
      )).rows;
      // The "anything else? / live agent" card, when it is still the newest
      // thing in the chat (see migration 049) — redrawn with its buttons.
      const cardRow = (await conn.query<{ shortcut_card: string | null; shortcut_card_at: Date | null; reply_lang: string | null; newest: Date | null }>(
        `SELECT c.shortcut_card, c.shortcut_card_at, c.reply_lang,
                (SELECT max(created_at) FROM messages WHERE conversation_id = c.id) AS newest
           FROM conversations c WHERE c.id = $1`, [conv.id],
      )).rows[0];
      let card: { title: string; buttons: string[]; human: string | null } | null = null;
      if (cardRow?.shortcut_card && cardRow.shortcut_card_at && (!cardRow.newest || cardRow.shortcut_card_at >= cardRow.newest)) {
        const { HUMAN_SHORTCUT_CARD, FILE_RECEIVED_CARD, customerLiveSupportAvailable } = await import('./pipeline/index.js');
        const set = cardRow.shortcut_card === 'file' ? FILE_RECEIVED_CARD : HUMAN_SHORTCUT_CARD;
        const c = set[cardRow.reply_lang ?? 'en'] ?? set.en!;
        const showHuman = cardRow.shortcut_card !== 'close_only' && await customerLiveSupportAvailable(conv.id);
        const showClose = cardRow.shortcut_card !== 'human_only';
        const buttons = [...(showClose ? [c.close] : []), ...(showHuman ? [c.human] : [])];
        card = buttons.length ? { title: c.title, buttons, human: showHuman ? c.human : null } : null;
      }
      return {
        ok: true,
        ended: false,
        card,
        rate: await widgetRateState(conn, conv.id),
        messages: rows.map((r) => {
          const attachments = widgetAttachments(market, company, sessionId, r.id, r.attachment_meta);
          return {
            id: r.id,
            role: r.role,
            // The vision stage folds "[Image the customer sent: …]" into the
            // turn's text for the pipeline — the customer never typed that.
            text: (r.text || '').replace(/\s*\[Image the customer sent:[\s\S]*\]\s*$/, '').trim(),
            attachments,
            authorName: r.author_name,
            agentAvatar: r.agent_avatar,
            createdAt: new Date(r.created_at).toISOString(),
          };
        }).filter((m) => m.text || m.attachments.length),
      };
    });

  // Sneak Peek draft from the widget (see src/lib/sneak-peek.ts). The chat key
  // is re-derived server-side from market+company+session, like /chatbot/leave,
  // so a visitor can only ever set the draft of their own widget chat.
  app.post('/chatbot/typing', async (req, reply) => {
    let body: { market?: string; company?: string; sessionId?: string; text?: string } = {};
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : ((req.body as typeof body) ?? {});
    } catch { return reply.code(400).send({ ok: false, reason: 'bad body' }); }
    const market = (body.market || instanceMarket()).toUpperCase();
    if (market !== instanceMarket()) return reply.code(404).send({ ok: false, reason: 'wrong-market-for-this-instance' });
    const { sandboxKey, normalizeSandboxSessionId } = await import('./pipeline/simulate.js');
    const sessionId = normalizeSandboxSessionId(body.sessionId);
    if (!sessionId) return { ok: true };
    const company = await normalizeCompanyDb(market, body.company);
    const { setDraft } = await import('./lib/sneak-peek.js');
    setDraft(sandboxKey(market, company, sessionId), typeof body.text === 'string' ? body.text : '');
    return { ok: true };
  });

  // Beacon target (navigator.sendBeacon on pagehide). Sent as text/plain so a
  // cross-origin embed needs no CORS preflight — the body is parsed here.
  app.post('/chatbot/leave', async (req, reply) => {
    let body: { market?: string; company?: string; sessionId?: string } = {};
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : ((req.body as typeof body) ?? {});
    } catch { return reply.code(400).send({ ok: false, reason: 'bad body' }); }
    const market = (body.market || instanceMarket()).toUpperCase();
    if (market !== instanceMarket()) return reply.code(404).send({ ok: false, reason: 'wrong-market-for-this-instance' });
    const { sandboxKey, normalizeSandboxSessionId } = await import('./pipeline/simulate.js');
    const sessionId = normalizeSandboxSessionId(body.sessionId);
    if (!sessionId) return { ok: true, scheduled: false };
    const company = await normalizeCompanyDb(market, body.company);
    const key = sandboxKey(market, company, sessionId);
    cancelLeave(key);
    pendingLeave.set(key, setTimeout(() => {
      pendingLeave.delete(key);
      runChatClosed({ market, chatId: key, reason: 'customer_left' })
        .then(() => logger.info({ key }, 'widget chat auto-ended after browser close'))
        .catch((err) => logger.warn({ err: String(err), key }, 'widget auto-end failed'));
    }, LEAVE_GRACE_MS));
    return { ok: true, scheduled: true };
  });

  app.post('/chatbot/idle', async (req, reply) => {
    let body: { market?: string; company?: string; sessionId?: string; action?: string } = {};
    try { body = typeof req.body === 'string' ? JSON.parse(req.body) : ((req.body as typeof body) ?? {}); }
    catch { return reply.code(400).send({ ok: false, reason: 'bad body' }); }
    const market = (body.market || instanceMarket()).toUpperCase();
    if (market !== instanceMarket()) return reply.code(404).send({ ok: false });
    const { sandboxKey, normalizeSandboxSessionId } = await import('./pipeline/simulate.js');
    const sessionId = normalizeSandboxSessionId(body.sessionId);
    if (!sessionId || (body.action !== 'nudge' && body.action !== 'close')) return reply.code(400).send({ ok: false });
    const company = await normalizeCompanyDb(market, body.company);
    const key = sandboxKey(market, company, sessionId);
    const conn = await db();
    const conversation = (await conn.query<{ code: string }>(
      "SELECT m.code FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.livechat_chat_id = $1 AND c.state = 'open'", [key])).rows[0];
    if (!conversation) return { ok: true, recorded: false };
    cancelLeave(key);
    if (body.action === 'nudge') {
      const { companyMarket, surveyLangOf, IDLE_FOLLOWUP } = await import('./feedback/survey.js');
      const cm = await companyMarket(market, company).catch(() => null);
      const text = cm ? IDLE_FOLLOWUP[surveyLangOf(cm.lang)] : IDLE_FOLLOWUP_TEXT_EN;
      const result = await conn.query(
        `WITH candidate AS (
           SELECT c.id, m.id AS message_id FROM conversations c
           JOIN LATERAL (SELECT id, role, created_at FROM messages WHERE conversation_id = c.id AND role IN ('bot','customer','agent') ORDER BY id DESC LIMIT 1) m ON TRUE
           WHERE c.livechat_chat_id = $1 AND c.state = 'open' AND NOT c.ai_paused AND m.role = 'bot'
             AND m.created_at <= NOW() - make_interval(mins => $2)
         ), noted AS (
           INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent)
           SELECT id, 'widget-idle:' || id || ':' || message_id, 'system', $3, 'widget-idle', FALSE FROM candidate
           ON CONFLICT (livechat_event_id) DO NOTHING
         ) SELECT id FROM candidate`,
        [key, await getIdleFollowupMinutes(conversation.code), text]);
      return { ok: true, recorded: result.rows.length > 0 };
    }
    const result = await conn.query<{ id: number }>(
      `UPDATE conversations c SET state = 'closed', close_reason = 'idle_closed'
       WHERE c.livechat_chat_id = $1 AND c.state = 'open' AND NOT c.ai_paused AND c.assigned_agent_id IS NULL
         AND EXISTS (SELECT 1 FROM messages n WHERE n.conversation_id = c.id AND n.sent_via = 'widget-idle'
           AND n.created_at <= NOW() - make_interval(mins => $2)
           AND NOT EXISTS (SELECT 1 FROM messages newer WHERE newer.conversation_id = c.id AND newer.id > n.id AND newer.role IN ('customer','bot','agent')))
       RETURNING c.id`,
      [key, await getIdleCloseAfterMinutes(conversation.code)]);
    const closedId = result.rows[0]?.id;
    if (!closedId) return { ok: true, recorded: false };
    // The auto-close message (Settings → idle_close_message, owner 2026-12-14),
    // kept in the transcript so agents see what the customer was told.
    const { companyMarket, surveyLangOf } = await import('./feedback/survey.js');
    const { getIdleCloseMessage } = await import('./lib/chat-buttons.js');
    const cm = await companyMarket(market, company).catch(() => null);
    const closeText = await getIdleCloseMessage(conversation.code, cm ? surveyLangOf(cm.lang) : 'id');
    await conn.query(
      `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent)
       VALUES ($1, $2, 'bot', $3, 'widget-idle-close', TRUE) ON CONFLICT (livechat_event_id) DO NOTHING`,
      [closedId, `widget-idle-close:${closedId}`, closeText]).catch((err) => logger.warn({ err: String(err), closedId }, 'idle close message not stored'));
    return { ok: true, recorded: true, closeText };
  });

  // The mobile "×" on the per-company page: end the chat now (no grace window).
  // Same key derivation as /chatbot/leave — never trusts a client-sent chat id.
  app.post('/chatbot/end', async (req, reply) => {
    let body: { market?: string; company?: string; sessionId?: string } = {};
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : ((req.body as typeof body) ?? {});
    } catch { return reply.code(400).send({ ok: false, reason: 'bad body' }); }
    const market = (body.market || instanceMarket()).toUpperCase();
    if (market !== instanceMarket()) return reply.code(404).send({ ok: false, reason: 'wrong-market-for-this-instance' });
    const { sandboxKey, normalizeSandboxSessionId } = await import('./pipeline/simulate.js');
    const sessionId = normalizeSandboxSessionId(body.sessionId);
    if (!sessionId) return reply.code(400).send({ ok: false, reason: 'sessionId required' });
    const key = sandboxKey(market, await normalizeCompanyDb(market, body.company), sessionId);
    cancelLeave(key);
    await runChatClosed({ market, chatId: key, reason: 'customer_button' });
    logger.info({ key }, 'widget chat ended by the customer (× button)');
    return { ok: true };
  });

  // ── Plugin & API (owner 2026-11-23) ──────────────────────────────────────
  // The widget's per-company design (src/admin/widget-theme.ts) — public, no
  // member data. Read by chatbotPluginJs on every page load, so a design saved
  // on the Companies page reaches every website that embeds the plugin.
  app.get<{ Querystring: { company?: string } }>('/chatbot/theme', async (req) => {
    const market = instanceMarket();
    const company = await normalizeCompanyDb(market, req.query.company);
    const { getWidgetTheme } = await import('./admin/widget-theme.js');
    const theme = await getWidgetTheme(market, company ?? null);
    const av = company ? await getCompanyAvatar(market, company) : null;
    const avatarUrl = av ? `/chatbot/brand-avatar?company=${encodeURIComponent(company!)}&v=${createHash('md5').update(av).digest('hex').slice(0, 10)}` : null;
    // The bot name (Settings › Agent name, or the company's own) of the company's own market.
    let botName = '';
    if (company) {
      try {
        const own = (await (await db()).query<{ code: string }>(
          `SELECT m.code FROM companies c JOIN markets m ON m.id = c.market_id WHERE lower(c.name) = lower($1) ORDER BY (m.code = $2) DESC LIMIT 1`, [company, market])).rows[0]?.code ?? market;
        botName = await getAiName(own, company);
      } catch { /* header falls back to "<Company> Support" */ }
    }
    return { ok: true, company: company ?? null, theme: { ...theme, botName }, avatarUrl };
  });

  // Pre-chat form (UAT QA-CLI-028/036, 2026-12-02): name, email and the
  // optional account number, entered before each new widget chat when the
  // company turns it on (Plugin & API → Desain). Stored on the conversation
  // (visitor_info) and as a line in the transcript so agents see who it is.
  // GUARD: name 2–80 chars, a plausible email, account no. ≤ 30 of A-Z 0-9 -.
  app.post('/chatbot/visitor', async (req, reply) => {
    const b = (req.body ?? {}) as { company?: string; sessionId?: string; name?: unknown; email?: unknown; accountNo?: unknown };
    const company = await normalizeCompanyDb(instanceMarket(), b.company);
    if (!company) return reply.code(400).send({ ok: false, reason: 'unknown company' });
    const { normalizeSandboxSessionId, sandboxConversationId } = await import('./pipeline/simulate.js');
    const sid = normalizeSandboxSessionId(b.sessionId);
    if (!sid) return reply.code(400).send({ ok: false, reason: 'sessionId required' });
    const name = typeof b.name === 'string' ? b.name.replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim() : '';
    const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    const accountNo = typeof b.accountNo === 'string' ? b.accountNo.trim() : '';
    if (name.length < 2 || name.length > 80) return reply.code(400).send({ ok: false, reason: 'Nama wajib diisi.' });
    if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i.test(email)) return reply.code(400).send({ ok: false, reason: 'Format email tidak valid.' });
    if (accountNo && !/^[A-Za-z0-9-]{1,30}$/.test(accountNo)) return reply.code(400).send({ ok: false, reason: 'Nomor akun hanya boleh huruf/angka.' });
    const { companyRow } = await import('./commerce/store.js');
    const c = await companyRow(instanceMarket(), company);
    if (!c) return reply.code(400).send({ ok: false, reason: 'unknown company' });
    const convId = await sandboxConversationId(c.marketId, instanceMarket(), company, sid);
    const conn = await db();
    await conn.query('UPDATE conversations SET visitor_info = $2 WHERE id = $1', [convId, JSON.stringify({ name, email, accountNo: accountNo || null, at: new Date().toISOString() })]);
    await conn.query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via) VALUES ($1, $2, 'customer', $3, 'livechat') ON CONFLICT (livechat_event_id) DO NOTHING`,
      [convId, `visitor:${convId}:${Date.now()}`, `📝 Data nasabah\nNama: ${name}\nEmail: ${email}${accountNo ? `\nNo. akun: ${accountNo}` : ''}`]);
    return { ok: true };
  });

  // ── Catalog + order in the web widget (owner 2026-11-27) ────────────────
  // Public like the rest of /chatbot/* (CORS open, no member data). The chat
  // key is derived server-side from company + sessionId, so a visitor only
  // ever sees / pays for the orders of their own chat. src/commerce/store.ts.
  const commerceFor = async (companyRaw: unknown) => {
    const company = await normalizeCompanyDb(instanceMarket(), typeof companyRaw === 'string' ? companyRaw : undefined);
    if (!company) return null;
    const { companyRow, readSettings, shopActive } = await import('./commerce/store.js');
    const c = await companyRow(instanceMarket(), company);
    if (!c) return null;
    const settings = readSettings(c.commerce);
    return await shopActive(c) ? { c, settings } : null;
  };
  const productImageUrl = (p: { id: number; image: string | null; updatedAt: string }) =>
    !p.image ? null : p.image.startsWith('data:') ? `/chatbot/product-image/${p.id}?v=${createHash('md5').update(p.updatedAt).digest('hex').slice(0, 8)}` : p.image;

  app.get<{ Querystring: { company?: string } }>('/chatbot/catalog', async (req) => {
    const cm = await commerceFor(req.query.company);
    if (!cm) return { ok: true, enabled: false, products: [], categories: [] };
    const { listProducts, formatMoney } = await import('./commerce/store.js');
    const products = await listProducts(cm.c.id, { activeOnly: true });
    return {
      ok: true, enabled: true, currency: cm.settings.currency,
      categories: [...new Set(products.map((p) => p.category).filter(Boolean))],
      products: products.map((p) => ({ id: p.id, name: p.name, description: p.description, category: p.category, price: p.price, priceText: formatMoney(p.price, cm.settings.currency), image: productImageUrl(p), inStock: p.stock === null || p.stock > 0, stock: p.stock })),
      requireAddress: cm.settings.requireAddress,
      design: cm.settings.design,
    };
  });

  app.get<{ Params: { id: string } }>('/chatbot/product-image/:id', async (req, reply) => {
    const { productImage } = await import('./commerce/store.js');
    const img = await productImage(Number(req.params.id) || 0);
    if (!img) return reply.code(404).send({ ok: false });
    if ('url' in img) return reply.redirect(img.url);
    reply.header('Cache-Control', 'public, max-age=86400').header('X-Content-Type-Options', 'nosniff');
    return reply.type(img.mime).send(img.bytes);
  });

  app.get<{ Querystring: { company?: string } }>('/chatbot/qris', async (req, reply) => {
    const cm = await commerceFor(req.query.company);
    const m = cm?.settings.qrisImage ? /^data:(image\/[a-z]+);base64,(.+)$/s.exec(cm.settings.qrisImage) : null;
    if (!m) return reply.code(404).send({ ok: false });
    reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff');
    return reply.type(m[1]!).send(Buffer.from(m[2]!, 'base64'));
  });

  app.post('/chatbot/order', async (req, reply) => {
    const body = (req.body ?? {}) as { company?: string; sessionId?: string; items?: unknown; customer?: unknown };
    const cm = await commerceFor(body.company);
    if (!cm) return reply.code(404).send({ ok: false, reason: 'Toko belum aktif.' });
    const { sandboxKey, normalizeSandboxSessionId, sandboxConversationId } = await import('./pipeline/simulate.js');
    const sid = normalizeSandboxSessionId(body.sessionId);
    if (!sid) return reply.code(400).send({ ok: false, reason: 'sessionId required' });
    const key = sandboxKey(instanceMarket(), cm.c.name, sid);
    cancelLeave(key);
    const convId = await sandboxConversationId(cm.c.marketId, instanceMarket(), cm.c.name, sid);
    const { createOrder, paymentInstructions, formatMoney } = await import('./commerce/store.js');
    const r = await createOrder({ companyId: cm.c.id, chatKey: key, conversationId: convId, items: body.items, customer: body.customer, settings: cm.settings });
    if (!r.ok) return reply.code(400).send(r);
    const o = r.order;
    const conn = await db();
    // The checkout as the customer's own message, then the payment
    // instructions — both in the chat transcript agents see. Not '__async__'
    // ids: the widget draws these from this response, not from its poll.
    await conn.query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via) VALUES ($1, $2, 'customer', $3, 'livechat')`,
      [convId, `order:${o.code}:checkout`, `🛒 Checkout ${o.code}\n${o.items.map((i) => `${i.name} × ${i.qty}`).join('\n')}\nTotal ${formatMoney(o.total, o.currency)}\n${o.customerName} · ${o.phone}${o.address ? `\n${o.address}` : ''}${o.note ? `\nCatatan: ${o.note}` : ''}`]);
    const instructions = paymentInstructions(o, cm.settings);
    await conn.query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent) VALUES ($1, $2, 'bot', $3, 'livechat', TRUE)`,
      [convId, `order:${o.code}:instructions`, instructions]);
    logger.info({ company: cm.c.name, code: o.code, total: o.total }, 'chat order created');
    return { ok: true, order: { code: o.code, total: o.total, totalText: formatMoney(o.total, o.currency), status: o.status }, instructions, qrisUrl: cm.settings.qrisImage ? `/chatbot/qris?company=${encodeURIComponent(cm.c.name)}` : null };
  });

  app.post('/chatbot/order/proof', async (req, reply) => {
    if (!req.isMultipart()) return reply.code(400).send({ ok: false, reason: 'multipart required' });
    const fields: Record<string, string> = {}; let dataUri = '';
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        const buf = await part.toBuffer();
        if (buf.length > 5_000_000) return reply.code(400).send({ ok: false, reason: 'File bukti maksimal 5 MB.' });
        const mime = buf.subarray(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf' : (part.mimetype || 'image/jpeg');
        dataUri = `data:${mime};base64,${buf.toString('base64')}`;
      } else fields[part.fieldname] = String(part.value ?? '');
    }
    const cm = await commerceFor(fields.company);
    if (!cm) return reply.code(404).send({ ok: false, reason: 'Toko belum aktif.' });
    const { sandboxKey, normalizeSandboxSessionId } = await import('./pipeline/simulate.js');
    const sid = normalizeSandboxSessionId(fields.sessionId);
    if (!sid || !dataUri) return reply.code(400).send({ ok: false, reason: 'sessionId dan file wajib.' });
    const key = sandboxKey(instanceMarket(), cm.c.name, sid);
    const { attachProof, STATUS_MESSAGE } = await import('./commerce/store.js');
    const r = await attachProof(key, String(fields.code ?? ''), dataUri);
    if (!r.ok) return reply.code(400).send(r);
    const o = r.order;
    const conn = await db();
    if (o.conversationId != null) {
      await conn.query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via) VALUES ($1, $2, 'customer', $3, 'livechat')`,
        [o.conversationId, `order:${o.code}:proof:${Date.now()}`, `📎 Bukti transfer untuk ${o.code} (lihat di Katalog & Order)`]);
      await conn.query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent) VALUES ($1, $2, 'bot', $3, 'livechat', TRUE)`,
        [o.conversationId, `order:${o.code}:review:${Date.now()}`, STATUS_MESSAGE.payment_review(o)]);
    }
    logger.info({ company: cm.c.name, code: o.code }, 'payment proof uploaded');
    return { ok: true, status: o.status, message: STATUS_MESSAGE.payment_review(o) };
  });

  app.get<{ Querystring: { company?: string; sessionId?: string } }>('/chatbot/orders', async (req) => {
    const cm = await commerceFor(req.query.company);
    const { sandboxKey, normalizeSandboxSessionId } = await import('./pipeline/simulate.js');
    const sid = normalizeSandboxSessionId(req.query.sessionId);
    if (!cm || !sid) return { ok: true, orders: [] };
    const { ordersForChat, formatMoney } = await import('./commerce/store.js');
    const list = await ordersForChat(sandboxKey(instanceMarket(), cm.c.name, sid));
    return { ok: true, orders: list.map((o) => ({ code: o.code, status: o.status, totalText: formatMoney(o.total, o.currency), createdAt: o.createdAt, items: o.items.map((i) => ({ name: i.name, qty: i.qty })) })) };
  });

  // Public chat API v1 — server-to-server, one API key per company (created on
  // the Companies page). Every message runs the SAME pipeline as the web
  // widget (risk gate first, knowledge, handoff to a human agent); the chat
  // shows in the dashboard like any widget chat, and agent replies are read
  // back with GET /api/v1/chat/messages.
  // GUARD (rule 4c): key → company (the caller can never pick another
  // company); 60 requests / minute / key; sessionId limited to 48 safe chars.
  // False trigger: a busy integration over 60/min gets 429 with Retry-After —
  // spread the calls or ask for a higher limit.
  const apiHits = new Map<number, { at: number; n: number }>();
  const apiAuth = async (req: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply): Promise<{ keyId: number; company: string } | null> => {
    const h = String(req.headers.authorization ?? '');
    const key = /^Bearer\s+(\S+)$/i.exec(h)?.[1] ?? String(req.headers['x-api-key'] ?? '');
    const { resolveApiKey } = await import('./admin/api-keys.js');
    const who = key ? await resolveApiKey(key) : null;
    if (!who) { reply.code(401).send({ ok: false, error: 'invalid_api_key', message: 'Send a valid key as "Authorization: Bearer aics_live_…".' }); return null; }
    const now = Date.now();
    const w = apiHits.get(who.keyId);
    if (!w || now - w.at > 60_000) apiHits.set(who.keyId, { at: now, n: 1 });
    else if (++w.n > 60) { reply.code(429).header('Retry-After', String(Math.ceil((60_000 - (now - w.at)) / 1000))).send({ ok: false, error: 'rate_limited', message: 'Max 60 requests per minute per key.' }); return null; }
    const company = await normalizeCompanyDb(instanceMarket(), who.company);
    if (!company) { reply.code(403).send({ ok: false, error: 'company_not_served', message: 'This key’s company has no chatbot on this server (is its market AI turned on?).' }); return null; }
    return { keyId: who.keyId, company };
  };
  const apiSession = (raw: unknown): string | null => {
    const s = typeof raw === 'string' ? raw.trim() : '';
    return /^[A-Za-z0-9_-]{1,48}$/.test(s) ? `api_${s}` : null;
  };
  const SESSION_ERR = { ok: false, error: 'invalid_session_id', message: 'sessionId is required: your own id for the end-user, 1–48 chars of A-Z a-z 0-9 _ -.' };

  app.get('/api/v1/me', async (req, reply) => {
    const who = await apiAuth(req, reply); if (!who) return;
    return { ok: true, company: who.company, market: instanceMarket() };
  });

  app.post('/api/v1/chat/messages', async (req, reply) => {
    const who = await apiAuth(req, reply); if (!who) return;
    const body = (req.body ?? {}) as { sessionId?: unknown; text?: unknown };
    const sid = apiSession(body.sessionId);
    if (!sid) return reply.code(400).send(SESSION_ERR);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) return reply.code(400).send({ ok: false, error: 'text_required', message: 'text is required.' });
    if (text.length > 4000) return reply.code(400).send({ ok: false, error: 'text_too_long', message: 'text is limited to 4000 characters.' });
    const market = instanceMarket();
    try {
      const { simulateReply, sandboxKey } = await import('./pipeline/simulate.js');
      cancelLeave(sandboxKey(market, who.company, sid));
      const r = await simulateReply(market, text, 'auto', who.company, null, sid, true, null, false);
      const lastId = (await (await db()).query<{ id: number | null }>('SELECT max(id) id FROM messages WHERE conversation_id = $1', [r.conversationId])).rows[0]?.id ?? 0;
      return {
        ok: true,
        conversationId: r.conversationId,
        reply: r.paused ? null : r.reply || null,
        status: r.withHuman ? 'with_human_agent' : r.action === 'handoff' ? 'handed_off' : 'answered',
        language: r.lang,
        quickReplies: r.quickReplies ?? [],
        images: (r.screenshots ?? []).map((x) => ({ caption: x.caption, dataUri: x.dataUri })),
        lastMessageId: lastId,
      };
    } catch (err) {
      req.log.error({ err: String(err) }, 'api v1 message failed');
      return reply.code(500).send({ ok: false, error: 'internal_error', message: 'The message could not be processed.' });
    }
  });

  // Human-agent replies (and async bot messages) after `sinceId` — poll this
  // while status is handed_off / with_human_agent.
  app.get<{ Querystring: { sessionId?: string; sinceId?: string } }>('/api/v1/chat/messages', async (req, reply) => {
    const who = await apiAuth(req, reply); if (!who) return;
    const sid = apiSession(req.query.sessionId);
    if (!sid) return reply.code(400).send(SESSION_ERR);
    const { sandboxKey } = await import('./pipeline/simulate.js');
    const conn = await db();
    const conv = (await conn.query<{ id: number; state: string }>(
      'SELECT id, state FROM conversations WHERE livechat_chat_id = $1 ORDER BY id DESC LIMIT 1', [sandboxKey(instanceMarket(), who.company, sid)])).rows[0];
    if (!conv) return { ok: true, conversationId: null, open: false, messages: [] };
    const rows = (await conn.query<{ id: number; role: string; text: string | null; author_name: string | null; created_at: Date }>(
      `SELECT id, role, text, ${AGENT_DISPLAY_NAME_SQL} AS author_name, created_at FROM messages m
        WHERE conversation_id = $1 AND id > $2
          AND (role = 'agent' OR (role = 'bot' AND starts_with(livechat_event_id, '__async__:')))
        ORDER BY id ASC LIMIT 100`, [conv.id, Number(req.query.sinceId) || 0])).rows;
    return { ok: true, conversationId: conv.id, open: conv.state === 'open', messages: rows.map((m) => ({ id: m.id, from: m.role === 'agent' ? 'agent' : 'bot', agentName: m.role === 'agent' ? m.author_name : null, text: m.text ?? '', createdAt: new Date(m.created_at).toISOString() })) };
  });

  app.post('/api/v1/chat/end', async (req, reply) => {
    const who = await apiAuth(req, reply); if (!who) return;
    const sid = apiSession((req.body as { sessionId?: unknown } | undefined)?.sessionId);
    if (!sid) return reply.code(400).send(SESSION_ERR);
    const { sandboxKey } = await import('./pipeline/simulate.js');
    const key = sandboxKey(instanceMarket(), who.company, sid);
    cancelLeave(key);
    await runChatClosed({ market: instanceMarket(), chatId: key, reason: 'customer_button' });
    return { ok: true };
  });

  // Static survey copy for the client-only idle "End Chat" chip (see
  // IDLE_FOLLOWUP_CHIPS below) — that path has no pipeline round-trip to piggy
  // back a surveyCard onto (unlike the real /chatbot/simulate flow), so it
  // fetches the same card once up front, same pattern as /chatbot/idle-config.
  app.get<{ Querystring: { market?: string; company?: string } }>('/chatbot/survey-config', async (req, reply) => {
    const market = (req.query.market || instanceMarket()).toUpperCase();
    if (market !== instanceMarket()) return reply.code(404).send({ ok: false, reason: 'wrong-market-for-this-instance' });
    const enabled = await getFeedbackSurveyEnabled(market);
    const { resolveSurvey } = await import('./feedback/survey.js');
    return { ok: true, card: enabled ? await resolveSurvey(market, req.query.company?.slice(0, 80) || null) : null };
  });

  // Submission for the rich rating card (surveyCard). Never trusts a
  // client-supplied conversation id — re-derives the sandbox chat key from
  // market+company+sessionId server-side, same security pattern as
  // /chatbot/agent-replies above, so this can only ever touch that session's
  // own conversation row.
  app.post<{
    Body: {
      market?: string; company?: string; sessionId?: string;
      overallRating?: string; resolved?: boolean; featureEnjoyed?: string; positiveReason?: string;
    };
  }>('/chatbot/survey', async (req, reply) => {
    const market = (req.body?.market || instanceMarket()).toUpperCase();
    if (market !== instanceMarket()) return reply.code(404).send({ ok: false, reason: 'wrong-market-for-this-instance' });
    const overallRating = req.body?.overallRating;
    if (!['excellent', 'good', 'average'].includes(overallRating || '')) {
      return reply.code(400).send({ ok: false, reason: 'overallRating must be excellent, good, or average' });
    }
    const company = await normalizeCompanyDb(market, req.body?.company);
    if (req.body?.company && !company) return reply.code(400).send({ ok: false, reason: 'unknown company' });
    const { sandboxKey, normalizeSandboxSessionId } = await import('./pipeline/simulate.js');
    const key = sandboxKey(market, company, normalizeSandboxSessionId(req.body?.sessionId));
    const conn = await db();
    const marketId = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code = $1', [market])).rows[0]?.id;
    if (marketId == null) return reply.code(404).send({ ok: false, reason: 'unknown market' });
    const convId = await ratableConversation(key);
    if (convId == null) return reply.code(404).send({ ok: false, reason: 'no active conversation' });
    // The conversation's own market, not the widget's: a brand served under
    // this instance's market (JavaFX on PH) has its chats in its own market
    // (JAVA), and a rating stored under PH never showed in JAVA's Customer
    // Feedback (UAT QA-CLI-027 / QA-ADM-024, 2026-12-07).
    const own = (await conn.query<{ market_id: number; code: string }>('SELECT c.market_id, m.code FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.id = $1', [convId])).rows[0];
    const conv = { id: convId, marketId: own?.market_id ?? marketId, market: own?.code ?? market };
    // One rating per chat (UAT QA-CLI-027): a second submit keeps the first.
    if ((await conn.query('SELECT 1 FROM feedback_responses WHERE conversation_id = $1', [conv.id])).rowCount) return { ok: true, already: true };
    const scoreByRating: Record<string, number> = { excellent: 5, good: 4, average: 3 };
    // Only values on this market's card are kept (an unknown one → null, never
    // a 400: the customer already submitted), with the label they saw, so a
    // later edit of the form never changes what reports show.
    const { resolveSurvey, optionLabel } = await import('./feedback/survey.js');
    const card = await resolveSurvey(conv.market, company);
    const featureLabel = optionLabel(card.featureOptions, req.body?.featureEnjoyed);
    const positiveLabel = optionLabel(card.positiveOptions, req.body?.positiveReason);
    await conn.query(
      `INSERT INTO feedback_responses (market_id, conversation_id, company, overall_rating, resolved, feature_enjoyed, positive_reason, feature_label, positive_label)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (conversation_id) DO UPDATE SET
         company = EXCLUDED.company, overall_rating = EXCLUDED.overall_rating, resolved = EXCLUDED.resolved,
         feature_enjoyed = EXCLUDED.feature_enjoyed, positive_reason = EXCLUDED.positive_reason,
         feature_label = EXCLUDED.feature_label, positive_label = EXCLUDED.positive_label, submitted_at = NOW()`,
      [conv.marketId, conv.id, company ?? null, overallRating, req.body?.resolved ?? null,
        featureLabel ? req.body!.featureEnjoyed : null, positiveLabel ? req.body!.positiveReason : null, featureLabel, positiveLabel],
    );
    // Mirror into the existing CSAT columns so handleCsat's "already rated,
    // never ask again" gate closes, and the Reports "stars" aggregation
    // (src/admin/reports.ts) picks up widget ratings for free.
    await conn.query(
      'UPDATE conversations SET csat_score = $2, csat_rated_at = NOW() WHERE id = $1',
      [conv.id, scoreByRating[overallRating!]],
    );
    return { ok: true };
  });

  // Like / Dislike (owner request 2026-10-23, src/admin/chat-ratings.ts).
  // GET: may this visitor's chat be rated now (On chatbot / With human), and
  // their current rating. POST: save 👍/👎 (+ optional comment). Like every
  // widget route, the chat is re-derived from market+company+session — a
  // visitor can only ever rate their own chat.
  const widgetConv = async (marketRaw: string | undefined, companyRaw: string | undefined, sessionRaw: string | undefined): Promise<number | null> => {
    const market = (marketRaw || instanceMarket()).toUpperCase();
    if (market !== instanceMarket()) return null;
    const { sandboxKey, normalizeSandboxSessionId } = await import('./pipeline/simulate.js');
    const sessionId = normalizeSandboxSessionId(sessionRaw);
    if (!sessionId) return null;
    const key = sandboxKey(market, await normalizeCompanyDb(market, companyRaw), sessionId);
    return ratableConversation(key);
  };
  app.get<{ Querystring: { market?: string; company?: string; sessionId?: string } }>('/chatbot/rate', async (req) => {
    const id = await widgetConv(req.query.market, req.query.company, req.query.sessionId);
    return { ok: true, rate: id == null ? null : await widgetRateState(await db(), id) };
  });
  app.post('/chatbot/rate', async (req, reply) => {
    let body: { market?: string; company?: string; sessionId?: string; rating?: string; comment?: string } = {};
    try {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : ((req.body as typeof body) ?? {});
    } catch { return reply.code(400).send({ ok: false, reason: 'bad body' }); }
    if (body.rating !== 'like' && body.rating !== 'dislike') return reply.code(400).send({ ok: false, reason: 'rating must be like or dislike' });
    if (body.comment != null && typeof body.comment !== 'string') return reply.code(400).send({ ok: false, reason: 'bad comment' });
    const id = await widgetConv(body.market, body.company, body.sessionId);
    if (id == null) return reply.code(404).send({ ok: false, reason: 'no active conversation' });
    const { saveChatRating } = await import('./admin/chat-ratings.js');
    const r = await saveChatRating(id, body.rating, body.comment ?? undefined);
    if (!r.ok) return reply.code(409).send(r);
    return { ok: true, rate: await widgetRateState(await db(), id) };
  });

  app.get('/healthz', async () => {
    const conn = await db();
    await conn.query('SELECT 1');
    return { ok: true };
  });

  app.get('/readyz', async () => {
    const conn = await db();
    const r = await conn.query<{ c: number }>("SELECT count(*)::int AS c FROM markets");
    return { ok: true, market: myMarket, markets: r.rows[0]?.c ?? 0, queueDepth: queueDepth() };
  });

  // Debug-only: report the pipeline outcome for a chat. Used by the golden-set
  // eval so it can read outcomes from the SAME process that wrote them (pglite
  // is single-process). Disabled in production.
  if (env().NODE_ENV !== 'production') {
    app.get<{ Params: { chatId: string } }>('/__outcome/:chatId', async (req) => {
      const conn = await db();
      const conv = (
        await conn.query<{ id: number }>('SELECT id FROM conversations WHERE livechat_chat_id=$1 ORDER BY id DESC LIMIT 1', [req.params.chatId])
      ).rows[0];
      if (!conv) return { action: 'none' };
      const risk = (
        await conn.query<{ c: number }>(
          'SELECT count(*)::int AS c FROM handoff_audit WHERE conversation_id=$1 AND risk_category IS NOT NULL',
          [conv.id],
        )
      ).rows[0]?.c ?? 0;
      if (risk > 0) return { action: 'risk' };
      const auto = (
        await conn.query<{ c: number }>(
          "SELECT count(*)::int AS c FROM messages WHERE conversation_id=$1 AND role='bot' AND auto_sent=true",
          [conv.id],
        )
      ).rows[0]?.c ?? 0;
      return { action: auto > 0 ? 'auto_send' : 'handoff' };
    });
  }

  const myMarket = instanceMarket();
  app.post<{ Params: { market: string }; Body: AnyWebhook }>(
    '/livechat/webhook/:market',
    async (req, reply) => {
      const market = req.params.market.toUpperCase();
      // ADR-0004: each instance owns exactly one market. Reject any
      // webhook addressed to a different market — prevents silent
      // cross-market processing if DNS gets misconfigured.
      if (market !== myMarket) {
        req.log.warn({ asked: market, instance: myMarket }, 'webhook for wrong market');
        return reply.code(404).send({ ok: false, reason: 'wrong-market-for-this-instance' });
      }
      const verify = verifyWebhookBody(market, req.body);
      if (!verify.ok) {
        req.log.warn({ market, reason: verify.reason }, 'webhook rejected');
        return reply.code(401).send({ ok: false, reason: verify.reason });
      }
      const body = req.body;
      if (body.action === 'incoming_event') {
        const norm = normalizeIncomingEvent(body as IncomingEventWebhook);
        if (norm) {
          // Key by chat id so same-conversation messages process in order.
          enqueue(PIPELINE_JOB, { market, inbound: norm }, norm.livechat_chat_id, { urgent: isUrgentHumanAsk(norm.text) });
        }
      } else if (body.action === 'incoming_chat') {
        const chat = (body as IncomingChatWebhook).payload?.chat;
        if (chat?.id) {
          enqueue(CHAT_OPENED_JOB, { market, chatId: chat.id, threadId: chat.thread?.id }, chat.id);
        }
      } else if (body.action === 'chat_deactivated') {
        const { chat_id: chatId, user_id: userId } = (body as ChatDeactivatedWebhook).payload ?? {};
        if (chatId) {
          req.log.info({ market, chatId, userId: userId ?? null }, 'chat_deactivated');
          enqueue(CHAT_CLOSED_JOB, { market, chatId, userId }, chatId);
        }
      } else if (body.action === 'incoming_rich_message_postback') {
        const payload = (body as IncomingRichMessagePostbackWebhook).payload;
        if (payload?.chat_id && payload.postback?.id) {
          enqueue(QUEUE_POSTBACK_JOB, { market, chatId: payload.chat_id, postbackId: payload.postback.id }, payload.chat_id, { urgent: true });
        }
      } else {
        req.log.info({ market, action: body.action }, 'webhook received; no handler');
      }
      return reply.code(200).send({ ok: true });
    },
  );

  // Telegram bot connector — a single global bot (no :market segment; one
  // instance owns one market via instanceMarket(), same as the idle sweep
  // below). company is hardcoded to 'Winmaya' for this bot per product
  // decision — see src/pipeline/simulate.ts for the sandbox's own company
  // plumbing, which this deliberately does NOT reuse (real traffic, not a test).
  app.post<{ Params: { brandId?: string } }>('/telegram/webhook/:brandId?', async (req, reply) => {
    const brandId = req.params.brandId ? Number(req.params.brandId) : undefined;
    if (req.params.brandId && (!Number.isInteger(brandId) || brandId! <= 0)) return reply.code(404).send({ ok: false });
    const botCfg = brandId
      ? await (await import('./admin/brands.js')).getBrandTelegramConfig(brandId)
      : null;
    const token = botCfg?.token ?? (!brandId ? env().TELEGRAM_BOT_TOKEN : undefined);
    // Brand rows synced from Codary are upper-case ("BAYPH") while content,
    // screenshots and links are tagged with the company name ("BayPH"), so map
    // through the companies registry first (BayPH Telegram bot, 2026-10-01).
    const company = botCfg ? ((await normalizeCompanyDb(instanceMarket(), botCfg.name)) ?? botCfg.name) : 'Winmaya';
    if (!token) return reply.code(404).send({ ok: false });
    const client = botCfg
      ? (await import('./connectors/telegram/client.js')).telegramClientForToken(token)
      : telegramClient();
    const secretHeader = req.headers['x-telegram-bot-api-secret-token'];
    if (!verifyTelegramSecret(secretHeader, botCfg?.secret)) {
      req.log.warn('telegram webhook rejected: bad/missing secret token');
      return reply.code(401).send({ ok: false });
    }
    // Telegram switched off for this company (Team > Chatbots): acknowledge,
    // never answer — normally its webhook is removed, this covers the gap.
    if (botCfg && !botCfg.enabled) return { ok: true, ignored: 'telegram off' };
    const update = req.body as TelegramUpdate;

    // Shortcut-menu button tap (src/connectors/telegram/menu.ts) — a
    // callback_query, not a message. Every tap must be answered or the
    // customer's Telegram client shows a loading spinner until it times out.
    const cq = update?.callback_query;
    if (cq) {
      const chatId = cq.message?.chat?.id;
      // Topic-menu buttons belong to the AI (owner 2026-10-20): while a human
      // handles this chat, a tap on a leftover menu button does nothing but
      // say so, and that message's buttons are removed. Queue cards
      // (Continue with AI / Talk to a human) are postbacks and still work.
      if (chatId != null && cq.data && parseMenuCallback(cq.data)) {
        const humanChat = (await (await db()).query<{ id: number }>(
          "SELECT id FROM conversations WHERE livechat_chat_id = $1 AND state = 'open' AND ai_paused ORDER BY id DESC LIMIT 1",
          [telegramChatKey(chatId, brandId)],
        )).rows[0];
        if (humanChat) {
          await client.answerCallbackQuery(cq.id, "You're chatting with a teammate — please type your message here. 🙏");
          if (cq.message?.message_id != null) await (client as { clearMenu?: (c: string, m: number) => Promise<void> }).clearMenu?.(telegramChatKey(chatId, brandId), cq.message.message_id);
          return reply.code(200).send({ ok: true });
        }
      }
      await client.answerCallbackQuery(cq.id); // internally best-effort; never throws
      // A card button (End chat / Continue to human / Continue with AI):
      // same postback job as LiveChat, run through this bot's client. The
      // handlers re-check the conversation id against this chat key.
      const { isTelegramPostbackId } = await import('./connectors/telegram/client.js');
      if (chatId != null && cq.data && isTelegramPostbackId(cq.data)) {
        const chatKey = telegramChatKey(chatId, brandId);
        enqueue(QUEUE_POSTBACK_JOB, { market: instanceMarket(), chatId: chatKey, postbackId: cq.data, channel: 'telegram', telegramToken: token }, chatKey, { urgent: true });
        return reply.code(200).send({ ok: true });
      }
      const parsed = cq.data ? parseMenuCallback(cq.data) : null;
      if (chatId != null && parsed) {
        const chatKey = telegramChatKey(chatId, brandId);
        // This brand's own menu (Team > Suggested Services). A button from an
        // older menu that no longer exists → the top menu again, never a
        // different question than the one the member tapped.
        const { menuForTelegramChat } = await import('./lib/quick-menu-store.js');
        const tree = await menuForTelegramChat(chatKey, instanceMarket());
        const stale = !menuPathValid(parsed.path, parsed.action, tree);
        if (parsed.action === 'menu' || stale) {
          const path = stale ? [] : parsed.path;
          const label = menuNodeLabel(path, tree);
          const text = label ? `📋 ${label} — please choose:` : '📋 Please choose a topic:';
          try {
            if (tree.length) await client.sendMenuMessage(chatKey, text, menuKeyboard(path, tree));
          } catch (err) {
            req.log.warn({ err: String(err) }, 'telegram: failed to send submenu');
          }
        } else {
          const leafText = menuLeafText(parsed.path, tree);
          if (leafText) {
            // Same as the web widget tapping a leaf chip: feed the question
            // through the REAL pipeline exactly as if the customer typed it.
            const norm: NormalizedInbound = {
              livechat_chat_id: chatKey,
              livechat_thread_id: chatKey,
              livechat_event_id: brandId == null ? `telegram:${chatId}:cb:${cq.id}` : `telegram:${brandId}:${chatId}:cb:${cq.id}`,
              author_id: String(cq.from?.id ?? chatId),
              text: leafText,
              created_at: new Date().toISOString(),
              visibility: 'all',
              channel: 'telegram',
            };
            enqueue(PIPELINE_JOB, { market: instanceMarket(), inbound: norm, company, channel: 'telegram', telegramToken: token, fromMenu: true }, chatKey);
          }
        }
      }
      return reply.code(200).send({ ok: true });
    }

    // "/start" is Telegram's standard entry point — the equivalent of a
    // customer opening the LiveChat widget (runChatOpened below sends the
    // same proactive greeting, gated by the same proactive_greeting_enabled/
    // ramp settings). Handled here rather than falling through to the normal
    // pipeline, which would otherwise try to answer the bare command as if
    // it were a real customer question.
    if (update?.message?.text?.trim() === '/start') {
      const chatKey = telegramChatKey(update.message.chat.id, brandId);
      enqueue(CHAT_OPENED_JOB, { market: instanceMarket(), chatId: chatKey, company, channel: 'telegram', telegramToken: token }, chatKey);
      return reply.code(200).send({ ok: true });
    }

    if (!update?.message) return reply.code(200).send({ ok: true }); // ack, ignore non-message updates

    let norm = normalizeTelegramUpdate(update, brandId);
    if (norm?.attachments?.length) {
      const att = norm.attachments[0]!;
      const fileId = att.url.startsWith('telegram-file:') ? att.url.slice('telegram-file:'.length) : null;
      if (fileId) {
        try {
          const url = await client.downloadFileAsDataUri(fileId);
          norm = { ...norm, attachments: [{ ...att, url }] };
        } catch (err) {
          req.log.warn({ err: String(err) }, 'telegram: photo file_id resolution failed; sending text-only');
          norm = { ...norm, attachments: [] };
        }
      }
    }
    if (norm?.files?.length && norm.files[0]!.type !== VIDEO_TOO_LARGE_TYPE) {
      const f = norm.files[0]!;
      const isVideo = f.type.startsWith('video/');
      const fileId = f.url.startsWith('telegram-file:') ? f.url.slice('telegram-file:'.length) : null;
      try {
        if (!fileId) throw new Error('no file_id');
        const url = await client.downloadFileAsDataUri(fileId, isVideo ? MAX_VIDEO_BYTES : 10 * 1024 * 1024, isVideo ? 'video' : 'pdf');
        norm = { ...norm, files: [{ ...f, type: isVideo ? url.slice(5, url.indexOf(';')) : f.type, url }] };
      } catch (err) {
        // A video over 10 MB (Telegram didn't say its size) → the too-large marker, so the member is told.
        if (isVideo && /too large/i.test(String(err))) {
          norm = { ...norm, files: [{ type: VIDEO_TOO_LARGE_TYPE, url: '', filename: f.filename }] };
        } else {
        req.log.warn({ err: String(err) }, 'telegram: file download failed or too large; dropping the file');
        const { files: _dropped, ...rest } = norm;
        norm = rest.text?.trim() || rest.attachments?.length ? rest : null;
        }
      }
    }
    if (norm) {
      enqueue(PIPELINE_JOB, { market: instanceMarket(), inbound: norm, company, channel: 'telegram', telegramToken: token }, norm.livechat_chat_id, { urgent: isUrgentHumanAsk(norm.text) });
    }
    return reply.code(200).send({ ok: true });
  });

  // LINE Official Accounts (Thailand, owner 2026-11-11) — ONE OA PER COMPANY,
  // webhook /line/webhook/c/<company id> (the first, market-level OA keeps
  // /line/webhook/<MARKET> for chats already keyed by market). The market must
  // be this instance's or borrow its AI (markets.ai_market). The body is
  // verified against the RAW bytes (X-Line-Signature, src/connectors/line/
  // verify.ts), hence the route-scoped buffer parser; every other route keeps
  // Fastify's JSON parser.
  type LineHookCfg = { marketId: number; marketCode: string; secret: string | null; token: string | null; enabled: boolean; company: string | null; companyId: number | null; forwardUrl?: string | null };
  await app.register(async (scope) => {
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 1024 * 1024 }, (_req, body, done) => done(null, body));
    scope.post<{ Params: { companyId: string } }>('/line/webhook/c/:companyId', async (req, reply) => {
      const id = Number(req.params.companyId);
      if (!Number.isInteger(id) || id <= 0) return reply.code(404).send({ ok: false });
      const { lineConfigByCompanyId } = await import('./connectors/line/config.js');
      const c = await lineConfigByCompanyId(id);
      if (!c) return reply.code(404).send({ ok: false });
      return handleLineWebhook(req, reply, { ...c, companyId: c.companyId, forwardUrl: c.forwardUrl });
    });
    scope.post<{ Params: { market: string } }>('/line/webhook/:market', async (req, reply) => {
      const { lineConfigByCode } = await import('./connectors/line/config.js');
      const c = await lineConfigByCode(req.params.market);
      if (!c) return reply.code(404).send({ ok: false });
      return handleLineWebhook(req, reply, { ...c, companyId: null });
    });
    async function handleLineWebhook(req: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply, cfg: LineHookCfg) {
      const { verifyLineSignature } = await import('./connectors/line/verify.js');
      if (!cfg.secret || !cfg.token) return reply.code(404).send({ ok: false });
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body ?? ''));
      if (!verifyLineSignature(raw, req.headers['x-line-signature'], cfg.secret)) {
        req.log.warn({ market: cfg.marketCode, companyId: cfg.companyId }, 'line webhook rejected: bad/missing signature');
        void (await db()).query("INSERT INTO metrics_events (kind, market_id, value) VALUES ('line.signature_rejected', $1, '{}'::jsonb)", [cfg.marketId]).catch(() => {});
        return reply.code(401).send({ ok: false });
      }
      // A copy for the owner's own system (JAI88's data-sync worker): the exact
      // bytes and LINE's signature, so it verifies them as if LINE called it.
      // Only verified requests, on or off, never awaited (LINE wants a fast 200).
      if (cfg.forwardUrl) void forwardLineEvent(cfg.forwardUrl, raw, String(req.headers['x-line-signature'] ?? ''), cfg.marketId, cfg.companyId);
      let body: import('./connectors/line/types.js').LineWebhookBody;
      try { body = JSON.parse(raw.toString('utf8')); } catch { return reply.code(400).send({ ok: false }); }
      const events = body.events ?? [];
      // LINE's "Verify" button sends no events — just acknowledge.
      if (!events.length || !cfg.enabled) return reply.code(200).send({ ok: true, ...(cfg.enabled ? {} : { ignored: 'line off' }) });
      const pipelineMarket = instanceMarket();
      const served = (await (await db()).query<{ ok: boolean }>(
        'SELECT (upper(code) = upper($2) OR upper(COALESCE(ai_market, \'\')) = upper($2)) ok FROM markets WHERE id = $1', [cfg.marketId, pipelineMarket],
      )).rows[0]?.ok;
      if (!served) {
        req.log.warn({ market: cfg.marketCode, instance: pipelineMarket }, 'line webhook for a market this instance does not serve');
        return reply.code(404).send({ ok: false, reason: 'market-not-served-here' });
      }
      const company = cfg.company ? ((await normalizeCompanyDb(pipelineMarket, cfg.company)) ?? cfg.company) : undefined;
      const { normalizeLineEvent, lineChatKey, LINE_CONTENT_PREFIX } = await import('./connectors/line/normalize.js');
      const { LineBotClient, noteLineReplyToken, isLinePostbackId } = await import('./connectors/line/client.js');
      const client = new LineBotClient(cfg.marketId, cfg.token);
      const { noteLineContact } = await import('./admin/line-chats.js');
      for (const ev of events) {
        const userId = ev.source?.type === 'user' ? ev.source.userId : undefined;
        if (!userId) continue; // group / room chats are not served
        const chatKey = lineChatKey(cfg.marketId, userId, cfg.companyId);
        // LINE Chat menu: every LINE user is recorded (not awaited).
        void noteLineContact({ chatKey, marketId: cfg.marketId, companyId: cfg.companyId, userId, event: ev.type, client });
        if (ev.type === 'follow') {
          noteLineReplyToken(chatKey, ev.replyToken);
          enqueue(CHAT_OPENED_JOB, { market: pipelineMarket, chatId: chatKey, company, channel: 'line' }, chatKey);
          continue;
        }
        if (ev.type === 'postback') {
          const data = ev.postback?.data ?? '';
          if (isLinePostbackId(data)) {
            noteLineReplyToken(chatKey, ev.replyToken);
            enqueue(QUEUE_POSTBACK_JOB, { market: pipelineMarket, chatId: chatKey, postbackId: data, channel: 'line' }, chatKey, { urgent: true });
          }
          continue;
        }
        let norm = normalizeLineEvent(ev, cfg.marketId, cfg.companyId);
        if (!norm) continue;
        noteLineReplyToken(chatKey, ev.replyToken);
        const att = norm.attachments?.[0];
        if (att?.url.startsWith(LINE_CONTENT_PREFIX)) {
          try {
            norm = { ...norm, attachments: [{ ...att, url: await client.downloadContentAsDataUri(att.url.slice(LINE_CONTENT_PREFIX.length)) }] };
          } catch (err) {
            req.log.warn({ err: String(err) }, 'line: image download failed; sending text-only');
            norm = { ...norm, attachments: [] };
          }
        }
        const f = norm.files?.[0];
        if (f && f.type !== VIDEO_TOO_LARGE_TYPE && f.url.startsWith(LINE_CONTENT_PREFIX)) {
          const isVideo = f.type.startsWith('video/');
          try {
            const url = await client.downloadContentAsDataUri(f.url.slice(LINE_CONTENT_PREFIX.length), isVideo ? MAX_VIDEO_BYTES : 10 * 1024 * 1024, isVideo ? 'video' : 'pdf');
            norm = { ...norm, files: [{ ...f, type: isVideo ? url.slice(5, url.indexOf(';')) : f.type, url }] };
          } catch (err) {
            if (isVideo && /too large/i.test(String(err))) norm = { ...norm, files: [{ type: VIDEO_TOO_LARGE_TYPE, url: '', filename: f.filename }] };
            else {
              req.log.warn({ err: String(err) }, 'line: file download failed; dropping the file');
              const { files: _dropped, ...rest } = norm;
              norm = rest;
            }
          }
        }
        if (!norm.text.trim() && !norm.attachments?.length && !norm.files?.length) continue;
        enqueue(PIPELINE_JOB, { market: pipelineMarket, inbound: norm, company, channel: 'line' }, chatKey, { urgent: isUrgentHumanAsk(norm.text) });
      }
      return reply.code(200).send({ ok: true });
    }
  });

  // WhatsApp via WAHA (owner 2026-12-02) — a company links one or more
  // WhatsApp numbers (table whatsapp_numbers), webhook
  // /whatsapp/webhook/n/<number id>; numbers linked before multi-number keep
  // /whatsapp/webhook/c/<company id>. WAHA runs on this host and signs every
  // call (X-Webhook-Hmac, HMAC-SHA512 of the RAW body —
  // src/connectors/whatsapp/verify.ts), hence the route-scoped buffer parser.
  await app.register(async (scope) => {
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 2 * 1024 * 1024 }, (_req, body, done) => done(null, body));
    type WaCfg = import('./connectors/whatsapp/config.js').WaNumberConfig;
    const handleWa = async (cfg: WaCfg | null, req: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) => {
      if (!cfg?.secret || !cfg.url) return reply.code(404).send({ ok: false });
      const { _clearWaConfigCache } = await import('./connectors/whatsapp/config.js');
      const id = cfg.companyId;
      const { verifyWahaHmac } = await import('./connectors/whatsapp/verify.js');
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body ?? ''));
      if (!verifyWahaHmac(raw, req.headers['x-webhook-hmac'], cfg.secret)) {
        req.log.warn({ companyId: id, numberId: cfg.id }, 'whatsapp webhook rejected: bad/missing hmac');
        void (await db()).query("INSERT INTO metrics_events (kind, market_id, value) VALUES ('wa.signature_rejected', $1, '{}'::jsonb)", [cfg.marketId]).catch(() => {});
        return reply.code(401).send({ ok: false });
      }
      let body: import('./connectors/whatsapp/types.js').WahaWebhookBody;
      try { body = JSON.parse(raw.toString('utf8')); } catch { return reply.code(400).send({ ok: false }); }
      if (body.session !== cfg.session) return reply.code(200).send({ ok: true, ignored: 'other session' });
      if (body.event === 'session.status') {
        const st = String((body.payload as { status?: string }).status ?? '');
        const me = body.me?.id ? `${body.me.id.split('@')[0]}${body.me.pushName ? ` (${body.me.pushName})` : ''}` : null;
        await (await db()).query('UPDATE whatsapp_numbers SET status = $2, me = COALESCE($3, me) WHERE id = $1', [cfg.id, st, me]).catch(() => {});
        _clearWaConfigCache();
        if (st === 'FAILED' || (st === 'STOPPED' && cfg.status === 'WORKING')) {
          const { sendAlert } = await import('./lib/alerts.js');
          void sendAlert(cfg.marketCode, `⚠️ [${cfg.marketCode}] WhatsApp ${cfg.company} (${cfg.label ?? cfg.me ?? `#${cfg.id}`}) is ${st} — reconnect in Team › WhatsApp.`, `wa-status:n${cfg.id}`).catch(() => {});
        }
        return reply.code(200).send({ ok: true });
      }
      if (body.event === 'message.any') {
        // Also repeats every customer message ('message' handles those): only a reply typed on the phone counts.
        if (cfg.enabled && /^JAVA(?:FX)?$/.test(cfg.marketCode)) {
          const { recordPhoneReply } = await import('./connectors/whatsapp/phone-reply.js');
          if (await recordPhoneReply(body.payload as import('./connectors/whatsapp/types.js').WahaMessagePayload, cfg.marketId, id, cfg.legacy ? null : cfg.id)) req.log.info({ numberId: cfg.id }, 'whatsapp: CS replied from the phone; AI paused');
        }
        return reply.code(200).send({ ok: true });
      }
      if (body.event !== 'message') return reply.code(200).send({ ok: true });
      if (!cfg.enabled) return reply.code(200).send({ ok: true, ignored: 'whatsapp off' });
      const pipelineMarket = instanceMarket();
      const served = (await (await db()).query<{ ok: boolean }>(
        'SELECT (upper(code) = upper($2) OR upper(COALESCE(ai_market, \'\')) = upper($2)) ok FROM markets WHERE id = $1', [cfg.marketId, pipelineMarket],
      )).rows[0]?.ok;
      if (!served) return reply.code(404).send({ ok: false, reason: 'market-not-served-here' });
      const company = (await normalizeCompanyDb(pipelineMarket, cfg.company)) ?? cfg.company;
      const { normalizeWahaMessage, WA_MEDIA_PREFIX, MEDIA_UNAVAILABLE_TYPE, pickNumbered, digitOptions } = await import('./connectors/whatsapp/normalize.js');
      const { takeWaCardChoice } = await import('./connectors/whatsapp/client.js');
      const { waClientFor } = await import('./connectors/whatsapp/config.js');
      let norm = normalizeWahaMessage(body.payload as import('./connectors/whatsapp/types.js').WahaMessagePayload, cfg.marketId, id, cfg.legacy ? null : cfg.id);
      if (!norm) {
        // Why a WhatsApp message got no answer (no text logged — only its shape).
        const pl = body.payload as import('./connectors/whatsapp/types.js').WahaMessagePayload;
        req.log.info({ companyId: id, numberId: cfg.id, from: String(pl?.from ?? '').replace(/^(\d{4})\d+/, '$1…'), fromMe: !!pl?.fromMe, hasMedia: !!pl?.hasMedia, mime: pl?.media?.mimetype ?? null, bodyLen: (pl?.body ?? '').length }, 'whatsapp: message not answered (filtered)');
        return reply.code(200).send({ ok: true, ignored: 'filtered' });
      }
      const chatKey = norm.livechat_chat_id;
      // ADMWA-015: an answer to the post-chat feedback question (src/connectors/whatsapp/wa-survey.ts).
      if (norm.text.trim()) {
        const { takeWaSurveyReply } = await import('./connectors/whatsapp/wa-survey.js');
        if (await takeWaSurveyReply(chatKey, norm.text, norm.livechat_event_id).catch((err) => { req.log.warn({ err: String(err) }, 'whatsapp survey reply failed'); return false; })) return reply.code(200).send({ ok: true });
      }
      // A digit reply to a button card ("1. Tidak, tutup chat / 2. Live agent") → its postback.
      const postback = norm.text ? takeWaCardChoice(chatKey, norm.text) : null;
      if (postback) {
        enqueue(QUEUE_POSTBACK_JOB, { market: pipelineMarket, chatId: chatKey, postbackId: postback, channel: 'whatsapp' }, chatKey, { urgent: true });
        return reply.code(200).send({ ok: true });
      }
      // A digit reply to the bot's last numbered list (e.g. password choices) → that option's text.
      if (norm.text && /^\s*\d{1,2}\s*[.)]?\s*$/.test(norm.text)) {
        const last = (await (await db()).query<{ text: string }>(
          `SELECT m.text FROM messages m JOIN conversations c ON c.id = m.conversation_id
            WHERE c.livechat_chat_id = $1 AND c.state = 'open' AND m.role IN ('bot','agent') AND m.created_at > NOW() - interval '30 minutes'
            ORDER BY m.id DESC LIMIT 1`, [chatKey])).rows[0];
        const menu = /^JAVA(?:FX)?$/.test(cfg.marketCode) ? (await (await db()).query<{ text: string }>(
          `SELECT m.text FROM messages m JOIN conversations c ON c.id = m.conversation_id
            WHERE c.livechat_chat_id = $1 AND c.state = 'open' AND NOT c.ai_paused AND m.sent_via = 'whatsapp-menu' ORDER BY m.id DESC LIMIT 1`, [chatKey])).rows[0] : undefined;
        const pick = pickNumbered(norm.text, digitOptions(last?.text ?? null, menu?.text ?? null));
        if (pick) norm = { ...norm, text: pick };
      }
      const client = waClientFor(cfg);
      const att = norm.attachments?.[0];
      if (att?.url.startsWith(WA_MEDIA_PREFIX)) {
        try { norm = { ...norm, attachments: [{ ...att, url: await client.downloadMediaAsDataUri(att.url.slice(WA_MEDIA_PREFIX.length)) }] }; }
        catch (err) {
          // ADMWA-014: the image used to vanish (no text → nothing stored); the agent now sees a marker.
          req.log.warn({ err: String(err) }, 'whatsapp: image download failed; kept as a not-received marker');
          norm = { ...norm, attachments: [], files: [...(norm.files ?? []), { type: MEDIA_UNAVAILABLE_TYPE, url: '', filename: 'image' }] };
        }
      }
      const f = norm.files?.[0];
      if (f && f.url.startsWith(WA_MEDIA_PREFIX)) {
        const isVideo = f.type.startsWith('video/');
        try {
          const url = await client.downloadMediaAsDataUri(f.url.slice(WA_MEDIA_PREFIX.length), isVideo ? MAX_VIDEO_BYTES : 10 * 1024 * 1024);
          norm = { ...norm, files: [{ ...f, url }] };
        } catch (err) {
          if (isVideo && /too large/i.test(String(err))) norm = { ...norm, files: [{ type: VIDEO_TOO_LARGE_TYPE, url: '', filename: f.filename }] };
          else { req.log.warn({ err: String(err), mime: f.type }, 'whatsapp: file download failed; kept as a not-received marker'); norm = { ...norm, files: [{ type: MEDIA_UNAVAILABLE_TYPE, url: '', filename: f.filename }] }; }
        }
      }
      if (!norm.text.trim() && !norm.attachments?.length && !norm.files?.length) return reply.code(200).send({ ok: true });
      const { waAltPhone } = await import('./connectors/whatsapp/normalize.js');
      const altPhone = waAltPhone(body.payload as import('./connectors/whatsapp/types.js').WahaMessagePayload);
      // Whether WhatsApp sent the real number with a hidden-id sender (ADMWA-016) — no number logged.
      if (/@lid$/.test(chatKey)) req.log.info({ numberId: cfg.id, altPhone: !!altPhone }, 'whatsapp: lid sender');
      enqueue(PIPELINE_JOB, { market: pipelineMarket, inbound: norm, company, channel: 'whatsapp', ...(altPhone ? { waPhone: altPhone } : {}) }, chatKey, { urgent: isUrgentHumanAsk(norm.text) });
      return reply.code(200).send({ ok: true });
    };
    scope.post<{ Params: { numberId: string } }>('/whatsapp/webhook/n/:numberId', async (req, reply) => {
      const id = Number(req.params.numberId);
      if (!Number.isInteger(id) || id <= 0) return reply.code(404).send({ ok: false });
      const { waNumberById } = await import('./connectors/whatsapp/config.js');
      return handleWa(await waNumberById(id), req, reply);
    });
    // Numbers linked before multi-number (container aics-waha-c<company>).
    scope.post<{ Params: { companyId: string } }>('/whatsapp/webhook/c/:companyId', async (req, reply) => {
      const id = Number(req.params.companyId);
      if (!Number.isInteger(id) || id <= 0) return reply.code(404).send({ ok: false });
      const { waLegacyNumberOf } = await import('./connectors/whatsapp/config.js');
      return handleWa(await waLegacyNumberOf(id), req, reply);
    });
  });

  // Images / PDFs the bot or an agent sent on LINE (LINE fetches them by URL).
  // Unguessable 64-hex token, 7-day expiry; nothing else is served here.
  app.get<{ Params: { token: string } }>('/line/media/:token', async (req, reply) => {
    if (!/^[0-9a-f]{64}$/.test(req.params.token)) return reply.code(404).send();
    const r = (await (await db()).query<{ mime: string; bytes: Buffer }>(
      'SELECT mime, bytes FROM line_media WHERE token = $1 AND expires_at > NOW()', [req.params.token],
    )).rows[0];
    if (!r) return reply.code(404).send();
    return reply.header('Content-Type', r.mime).header('Cache-Control', 'public, max-age=86400').send(r.bytes);
  });

  return app;
}

export async function startServer(): Promise<FastifyInstance> {
  logger.info({ env: env().NODE_ENV }, 'booting ai-cs-platform');
  await runMigrations();
  await reconcileMarketsToDb();
  const { seedOwnerIfEmpty } = await import('./admin/users.js');
  await seedOwnerIfEmpty();
  const { seedDefaultCompaniesIfEmpty } = await import('./admin/companies.js');
  await seedDefaultCompaniesIfEmpty(instanceMarket());
  const app = await buildServer();
  await app.listen({ port: env().PORT, host: '0.0.0.0' });
  // Campaign WhatsApp broadcasts (throttled; src/campaigns/broadcast.ts).
  { const { startBroadcastRunner } = await import('./campaigns/broadcast.js'); startBroadcastRunner(); }

  // Refresh the live queue-concurrency override from config every 10s.
  const { setLiveConcurrency } = await import('./queue/index.js');
  const { getQueueConcurrencyOverride } = await import('./config/store.js');
  const refreshConcurrency = async (): Promise<void> => {
    try {
      setLiveConcurrency(await getQueueConcurrencyOverride(instanceMarket()));
    } catch {
      /* ignore */
    }
  };
  await refreshConcurrency();
  setInterval(() => void refreshConcurrency(), 10_000).unref();

  const runIdleFollowups = async (): Promise<void> => {
    try {
      const { marketsWithChats } = await import('./admin/traffic.js');
      const { runWaIdle } = await import('./connectors/whatsapp/wa-idle.js');
      for (const mk of (await marketsWithChats()).filter((code) => /^JAVA(?:FX)?$/.test(code))) {
        const r = await runWaIdle(mk);
        if (r.nudged || r.closed) logger.info({ market: mk, ...r }, 'whatsapp idle nudge / close');
      }
    } catch (err) {
      logger.warn({ err: String(err) }, 'whatsapp idle sweep failed');
    }
    try {
      const conn = await db();
      const market = instanceMarket();
      const followupMinutes = await getIdleFollowupMinutes(market);
      const closeAfterMinutes = await getIdleCloseAfterMinutes(market);

      // AI-only chats whose last AI reply went unanswered move to Archive.
      // Runs BEFORE the follow-up below: the follow-up keeps the chat archived
      // (archived_at bumped with it) instead of bringing it back out.
      try {
        // Every market with chats (companies file chats under their own market, e.g. JAVAFX → JAVA).
        const { runAiIdleArchive, marketsWithChats } = await import('./admin/traffic.js');
        for (const mk of await marketsWithChats()) {
          const n = await runAiIdleArchive(mk, await getAiIdleArchiveMinutes(mk));
          if (n) logger.info({ market: mk, archived: n }, 'auto-archived idle AI chats');
        }
      } catch (err) {
        logger.warn({ err: String(err) }, 'AI idle archive sweep failed');
      }

      const { rows } = await conn.query<{
        id: number;
        livechat_chat_id: string;
        reply_lang: string | null;
      }>(
        `WITH last_turn AS (
           SELECT DISTINCT ON (conversation_id)
                  conversation_id, role, created_at
             FROM messages
            ORDER BY conversation_id, created_at DESC, id DESC
         )
         SELECT c.id, c.livechat_chat_id, c.reply_lang
           FROM conversations c
           JOIN markets m ON m.id = c.market_id
           JOIN last_turn lt ON lt.conversation_id = c.id
          WHERE m.code = $1
            AND c.state = 'open'
            AND c.idle_followup_sent_at IS NULL
            AND lt.role = 'bot'
            AND lt.created_at <= NOW() - ($2::int * INTERVAL '1 minute')
            AND c.livechat_chat_id !~ '^__sandbox__:'
            -- AI-handled chats only: a chat a human is on (or queued for) runs
            -- on the human timer below, never the AI's 30-min nudge/close.
            AND NOT EXISTS (SELECT 1 FROM messages hm WHERE hm.conversation_id = c.id AND hm.role = 'agent')
            AND NOT EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id = c.id)
            AND c.assigned_agent_id IS NULL AND c.taken_over_by IS NULL AND NOT c.ai_paused
            AND c.channel = 'livechat'
          ORDER BY lt.created_at ASC
          LIMIT 20`,
        [market, followupMinutes],
      );
      for (const row of rows) {
        try {
          const text = await renderInLang(row.id, IDLE_FOLLOWUP_TEXT_EN, row.reply_lang ?? 'en');
          const { event_id } = await liveChatClient().sendEvent({
            chat_id: row.livechat_chat_id,
            event: { type: 'message', text, visibility: 'all' },
          });
          await conn.query(
            `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent)
             VALUES ($1, $2, 'bot', $3, 'livechat', TRUE)
             ON CONFLICT (livechat_event_id) DO NOTHING`,
            [row.id, event_id, text],
          );
          await conn.query(
            `UPDATE conversations SET idle_followup_sent_at = NOW(),
                    archived_at = CASE WHEN archived_by = 'ai-idle' AND archived_at IS NOT NULL THEN NOW() ELSE archived_at END
              WHERE id = $1`,
            [row.id],
          );
        } catch (err) {
          // One bad conversation (e.g. a stale/invalid chat_id) must never
          // abort the sweep for every other conversation, or skip the
          // auto-close pass below for real customers.
          logger.warn({ err: String(err), conversationId: row.id }, 'idle follow-up failed for one conversation');
          // Mark it anyway: a dead chat_id (a long-gone LiveChat chat) used to
          // fail here every minute forever and never reach auto-close — 80
          // such conversations from May–Aug were still open on 2026-09-26.
          await conn.query('UPDATE conversations SET idle_followup_sent_at = NOW() WHERE id = $1', [row.id]).catch(() => {});
        }
      }

      // Second stage: the follow-up itself went unanswered — auto-close, and
      // tell the customer (idle_close_message, owner 2026-12-14).
      const { rows: idleClosed } = await conn.query<{ id: number; livechat_chat_id: string; reply_lang: string | null; channel: string }>(
        `WITH last_turn AS (
           SELECT DISTINCT ON (conversation_id)
                  conversation_id, role, created_at
             FROM messages
            ORDER BY conversation_id, created_at DESC, id DESC
         )
         UPDATE conversations c
            SET state = 'closed', close_reason = 'idle_closed'
           FROM markets m, last_turn lt
          WHERE m.id = c.market_id
            AND lt.conversation_id = c.id
            AND m.code = $1
            AND c.state = 'open'
            AND c.idle_followup_sent_at IS NOT NULL
            AND lt.role = 'bot'
            AND c.idle_followup_sent_at <= NOW() - ($2::int * INTERVAL '1 minute')
            AND NOT EXISTS (SELECT 1 FROM messages hm WHERE hm.conversation_id = c.id AND hm.role = 'agent')
            AND NOT EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id = c.id)
            AND c.assigned_agent_id IS NULL AND c.taken_over_by IS NULL AND NOT c.ai_paused
         RETURNING c.id, c.livechat_chat_id, c.reply_lang, c.channel`,
        [market, closeAfterMinutes],
      );
      for (const row of idleClosed) {
        if (row.channel !== 'livechat' || /^(?:__sandbox__|telegram|line|wa):/.test(row.livechat_chat_id)) continue;
        try {
          const { idleCloseMessageOverride, IDLE_CLOSE_MESSAGE } = await import('./lib/chat-buttons.js');
          // A message typed in Settings is sent as written; the default follows the chat's language.
          const text = (await idleCloseMessageOverride(market)) ?? await renderInLang(row.id, IDLE_CLOSE_MESSAGE.en, row.reply_lang ?? 'en');
          const { event_id } = await liveChatClient().sendEvent({ chat_id: row.livechat_chat_id, event: { type: 'message', text, visibility: 'all' } });
          await conn.query(
            `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent)
             VALUES ($1, $2, 'bot', $3, 'livechat', TRUE) ON CONFLICT (livechat_event_id) DO NOTHING`,
            [row.id, event_id, text]);
        } catch (err) {
          logger.warn({ err: String(err), conversationId: row.id }, 'idle close message failed for one conversation');
        }
      }

      // Human-handled chats (owner 2026-10-14): the agent's last message went
      // unanswered for human_idle_close_minutes (default 5) — end the chat
      // here and on LiveChat, and free the agent for the next waiting chat.
      // GUARD: only when the LAST message is the agent's, so a customer still
      // waiting on the agent (their message last) or queued for one (no agent
      // message yet) is never closed. False trigger: a customer who is just
      // slow to reply — writing again opens a fresh chat. Bypass: raise
      // human_idle_close_minutes (Settings, max 1440).
      try {
        const humanCloseMinutes = await getHumanIdleCloseMinutes(market);
        const { rows: closed } = await conn.query<{ id: number; livechat_chat_id: string; assigned_agent_id: number | null }>(
          `WITH last_turn AS (
             SELECT DISTINCT ON (conversation_id)
                    conversation_id, role, created_at
               FROM messages
              ORDER BY conversation_id, created_at DESC, id DESC
           )
           UPDATE conversations c
              SET state = 'closed', close_reason = 'human_idle_closed'
             FROM markets m, last_turn lt
            WHERE m.id = c.market_id
              AND lt.conversation_id = c.id
              AND m.code = $1
              AND c.state = 'open'
              AND lt.role = 'agent'
              AND lt.created_at <= NOW() - ($2::int * INTERVAL '1 minute')
              -- Web-chat members are __sandbox__ chats too (a random session
              -- id); only scripted/console tests (no UUID session) are skipped.
              -- Was: every __sandbox__ chat skipped, so a human-handled web chat
              -- never closed (owner 2026-10-22, #55284 still open after 28 min).
              AND (c.livechat_chat_id NOT LIKE '__sandbox__:%'
                   OR c.livechat_chat_id ~* '^__sandbox__:[A-Z]+:[^:]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
            RETURNING c.id, c.livechat_chat_id, c.assigned_agent_id`,
          [market, humanCloseMinutes],
        );
        for (const row of closed) {
          if (row.livechat_chat_id.startsWith('telegram:') || row.livechat_chat_id.startsWith('line:') || row.livechat_chat_id.startsWith('__sandbox__:')) continue; // no LiveChat chat
          await liveChatClient().deactivateChat(row.livechat_chat_id)
            .catch((err) => logger.warn({ err: String(err), conversationId: row.id }, 'deactivate_chat on human idle close failed'));
        }
        const { runQueueDrainForAgent } = await import('./pipeline/index.js');
        for (const agentId of new Set(closed.map((r) => r.assigned_agent_id).filter((a): a is number => a != null))) {
          await runQueueDrainForAgent(agentId).catch((err) => logger.warn({ err: String(err) }, 'queue drain after human idle close failed'));
        }
        if (closed.length) logger.info({ closed: closed.length, minutes: humanCloseMinutes }, 'auto-closed idle human chats');
      } catch (err) {
        logger.warn({ err: String(err) }, 'human idle close sweep failed');
      }

      // Auto "Resume bot" (owner 2026-10-16): open human chats with no agent
      // message for human_idle_resume_minutes, or answered by an agent and
      // then silent on both sides for human_chat_idle_resume_minutes (risk
      // chats never — see runHumanIdleResume), then every closed chat.
      // Queue-overdue handback (owner 2026-12-12): still waiting for the first
      // agent reply after queue_wait_resume_minutes → back to the AI (guards
      // in runQueueWaitResume).
      try {
        const { runQueueWaitResume } = await import('./pipeline/index.js');
        await runQueueWaitResume(market, await getQueueWaitResumeMinutes(market));
      } catch (err) {
        logger.warn({ err: String(err) }, 'queue-overdue handback sweep failed');
      }
      try {
        const { runHumanIdleResume } = await import('./pipeline/index.js');
        await runHumanIdleResume(market, await getHumanIdleResumeMinutes(market), await getHumanChatIdleResumeMinutes(market));
      } catch (err) {
        logger.warn({ err: String(err) }, 'human idle resume sweep failed');
      }
      try {
        const { runClosedResume, marketsWithChats } = await import('./admin/traffic.js');
        for (const mk of await marketsWithChats()) {
          const n = await runClosedResume(mk);
          if (n) logger.info({ market: mk, resumed: n }, 'resumed the bot on closed chats');
        }
      } catch (err) {
        logger.warn({ err: String(err) }, 'closed-chat resume sweep failed');
      }

      // Every closed chat moves to Archive (owner 2026-10-16) — runs last so
      // the chats the idle sweeps above just closed are filed in this pass.
      try {
        const { runClosedArchive, marketsWithChats } = await import('./admin/traffic.js');
        for (const mk of await marketsWithChats()) {
          const n = await runClosedArchive(mk);
          if (n) logger.info({ market: mk, archived: n }, 'auto-archived closed chats');
        }
      } catch (err) {
        logger.warn({ err: String(err) }, 'closed-chat archive sweep failed');
      }
    } catch (err) {
      logger.warn({ err: String(err) }, 'idle follow-up sweep failed');
    }
  };

  // Sandbox test conversations (admin "Test the AI" + the public widget) now
  // mint a fresh conversation row PER TEST SESSION rather than sharing one row
  // per market+company, so they need their own cleanup or `conversations` grows
  // without bound. They're excluded from the real-customer idle-followup sweep
  // above (a "please respond" nudge makes no sense for a dry run), so just
  // close them outright once idle a while — the next message from that same
  // session's key naturally opens a brand-new row (migration 024's model:
  // closed is history, not a slot to recycle).
  const SANDBOX_IDLE_CLOSE_MS = 2 * 60 * 60 * 1000; // 2h
  const runSandboxIdleClose = async (): Promise<void> => {
    try {
      const conn = await db();
      await conn.query(
        `WITH last_turn AS (
           SELECT DISTINCT ON (conversation_id)
                  conversation_id, created_at
             FROM messages
            ORDER BY conversation_id, created_at DESC, id DESC
         )
         UPDATE conversations c
            SET state = 'closed', close_reason = 'auto_closed'
           FROM last_turn lt
          WHERE lt.conversation_id = c.id
            AND c.state = 'open'
            AND c.livechat_chat_id ~ '^__sandbox__:'
            AND lt.created_at <= NOW() - ($1::int * INTERVAL '1 millisecond')`,
        [SANDBOX_IDLE_CLOSE_MS],
      );
    } catch (err) {
      logger.warn({ err: String(err) }, 'sandbox idle-close sweep failed');
    }
  };
  if (env().NODE_ENV !== 'test') {
    setInterval(() => void runIdleFollowups(), 60_000).unref();
    // Live console push: DB NOTIFY → every open dashboard refetches at once.
    void import('./admin/traffic-notify.js').then((m) => m.startTrafficNotify())
      .catch((err) => logger.warn({ err: String(err) }, 'traffic notify failed to start'));
    // Agent Log: online/offline transitions + idle detection (agent-activity.ts).
    setInterval(() => {
      void import('./admin/agent-activity.js').then((m) => m.sweepAgentActivity(instanceMarket()))
        .catch((err) => logger.warn({ err: String(err) }, 'agent activity sweep failed'));
    }, 30_000).unref();
    setInterval(() => void runSandboxIdleClose(), 60_000).unref();
    // Marketplace product sync (src/commerce/marketplace/sync.ts): each connected shop every 6 h, checked every 30 min.
    setInterval(() => void import('./commerce/marketplace/sync.js').then((m) => m.syncDueConnections())
      .catch((err) => logger.warn({ err: String(err) }, 'marketplace sync sweep failed')), 30 * 60_000).unref();
    // Knowledge from websites (src/ingest/web-crawl.ts): a crawl cut by a
    // restart is marked failed; weekly auto-refresh checked hourly.
    void import('./ingest/web-crawl.js').then(async (w) => {
      await w.resetStaleCrawls().catch((err) => logger.warn({ err: String(err) }, 'web crawl reset failed'));
      setInterval(() => void w.runWeeklyCrawls().catch((err) => logger.warn({ err: String(err) }, 'weekly web crawl failed')), 60 * 60_000).unref();
    });
    // Traffic archive: chats that ended before today (Manila) move to Archive.
    const autoArchive = () => void import('./admin/traffic.js')
      .then(async ({ runAutoArchive, marketsWithChats }) => { let n = 0; for (const mk of await marketsWithChats()) n += await runAutoArchive(mk); return n; })
      .then((n) => { if (n) logger.info({ archived: n }, 'auto-archived ended chats'); })
      .catch((err) => logger.warn({ err: String(err) }, 'auto-archive sweep failed'));
    autoArchive();
    setInterval(autoArchive, 10 * 60_000).unref();
    // Missed-chat auto switch-off: checked every 5 s against MISSED_CHAT_MS (25 s).
    setInterval(() => {
      void import('./pipeline/index.js')
        .then(({ runMissedAssignmentSweep }) => runMissedAssignmentSweep())
        .catch((err) => logger.warn({ err: String(err) }, 'missed-chat sweep failed'));
    }, 5_000).unref();
    // Missing WD hold (withdrawal-flow.md §5.7): watch MISSING WD tickets for
    // Payment's receipt; send it, or hand off when the 5-minute hold ends.
    let mwdRunning = false;
    setInterval(() => {
      if (mwdRunning) return;
      mwdRunning = true;
      void import('./pipeline/index.js')
        .then(({ sweepMissingWd }) => sweepMissingWd())
        .then((r) => { if (r.sent || r.handedOff) logger.info(r, 'missing-wd sweep'); })
        .catch((err) => logger.warn({ err: String(err) }, 'missing-wd sweep failed'))
        .finally(() => { mwdRunning = false; });
    }, 30_000).unref();
    // Ticket closed → tell the member (ticketing-integration.md §6c): polls AI
    // tickets' status and sends "resolved and closed" now or on their return.
    let tcRunning = false;
    setInterval(() => {
      if (tcRunning) return;
      tcRunning = true;
      void import('./pipeline/index.js')
        .then(({ sweepTicketClosures }) => sweepTicketClosures(instanceMarket()))
        .then((r) => { if (r.sent || r.pending || r.alerted) logger.info(r, 'ticket-close sweep'); })
        .catch((err) => logger.warn({ err: String(err) }, 'ticket-close sweep failed'))
        .finally(() => { tcRunning = false; });
    }, 60_000).unref();
    // ReqAI auto-fix: Open tickets → reqai_tickets queue (docs/reqai-auto-fix.md).
    // A no-op while ReqAI's ticket list endpoint isn't configured.
    if (env().REQAI_SECRET) {
      const reqAiSync = () => void import('./admin/reqai-sync.js').then((m) => m.runReqAiSync())
        .catch((err) => logger.warn({ err: String(err) }, 'ReqAI sync failed to run'));
      setInterval(reqAiSync, 5 * 60_000).unref();
    }
    // Console-queue → LiveChat fallback (no-op unless console_agent_routing is on).
    setInterval(() => {
      void import('./pipeline/index.js')
        .then(({ runConsoleQueueFallback }) => runConsoleQueueFallback(instanceMarket()))
        .catch((err) => logger.warn({ err: String(err) }, 'console queue fallback sweep failed'));
    }, 60_000).unref();
    const boEnv = env();
    if (!boEnv.BO_MOCK && boEnv.BO_PH_USERNAME) {
      const { startBoTokenRefreshLoop } = await import('./adapters/bo/token-pool.js');
      startBoTokenRefreshLoop();
    } else {
      logger.info('BO token pool: skipped (BO_MOCK or no BO_PH credentials configured)');
    }
  }

  // When a real LiveChat PAT is configured, open the RTM receive channel
  // (the app/webhook path is gated on trial accounts). Dynamic import so the
  // ws dependency isn't pulled in test/mock runs.
  const pat = env().LIVECHAT_PAT;
  if (pat && pat !== 'phase1-stub-pat' && env().NODE_ENV !== 'test') {
    const { startRtm } = await import('./connectors/livechat/rtm.js');
    startRtm();
    logger.info('LiveChat RTM receive channel starting');
  }
  return app;
}
