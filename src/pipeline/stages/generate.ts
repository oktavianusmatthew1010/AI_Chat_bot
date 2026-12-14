import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';
import { PH_VOICE_PACK } from '../../../config/voice-packs/ph-taglish-v1.js';
import type { SopHit } from '../../retrieval/pgvector.js';
import { empathyFirstInstruction } from './empathy.js';
import { REPLY_STYLE, withHouseRules } from './market-lang.js';
import { dateContext } from '../../lib/date-context.js';

// A market borrowing this AI (BDT / PK / Mexico) replies in its own language —
// never Taglish. null for 'en' / 'tl' (the PH lines below, unchanged).
function marketLangLine(lang: string | undefined, memory?: string): string | null {
  const base = lang && lang in REPLY_STYLE ? REPLY_STYLE[lang as keyof typeof REPLY_STYLE] : null;
  const style = base ? withHouseRules(base, memory) : null;
  return style ? `Reply in ${style}. Never use Tagalog or Taglish. The CONTEXT snippets may be in English — translate the facts, keep amounts, links and names verbatim.` : null;
}

export interface GeneratedReply {
  reply: string;
  confidence: number;
  grounded: boolean;
}

export interface GeneralReply {
  reply: string;
  needHuman: boolean;
}

// House reply-style instruction. 'full_agent' makes the AI mirror the uploaded
// CS-transcript shape; the safety reminder (if any) is included verbatim.
// AI identity/persona instruction. 'ai' = transparent (says it's an AI when
// asked). 'female'/'male' = present as a warm human-like agent (optionally named).
export function personaInstruction(persona: string | undefined, name: string | undefined): string {
  const nm = (name || '').trim();
  if (persona === 'female' || persona === 'male') {
    const g = persona;
    return `IDENTITY: You are a warm, friendly ${g} customer-service agent${nm ? ` named ${nm}` : ''}, talking to the customer like a real person. ${nm ? `If asked your name, say it is ${nm}. ` : ''}If asked your gender, you are a ${g} agent. You do NOT need to announce that you are an AI/bot — simply help warmly as this agent. With an upset or complaining customer stay professional: no playful interjections ("Naku", "hehe") and no laughing/sweat emojis (😅😂🤣) (TKT-0576). Never claim abilities outside customer support, and never make up facts/policies.`;
  }
  return 'IDENTITY: You are an AI support assistant. If the customer asks whether you are human, a bot, your gender, or your name, answer honestly that you are an AI assistant (with no gender), then keep helping warmly.';
}

// Operator AI-memory: standing house rules / corrections the assistant must
// always honor — but they tune HELPFULNESS/STYLE only; they can NEVER make the
// AI invent money/policy facts or bypass the safety rails.
export function memoryBlock(memory: string): string {
  return `TEAM MEMORY — house rules & corrections from the operator. Always follow these, and let them override your general defaults where relevant:\n${memory.trim()}\n(Still never invent facts, promos, amounts, or payout times not in your knowledge.)`;
}

// Conversation orchestration (multi-issue): a second issue is waiting behind
// the one being answered this turn. Keep this to one brief line so the main
// answer stays focused — never answer the pending item early.
// A compound question ("How do I register, and is there a welcome bonus?"):
// every part must be answered, and a part the CONTEXT doesn't cover is said
// plainly rather than skipped or filled in with a loosely related promo.
export function multiPartInstruction(parts: string[]): string {
  return `The customer asked ${parts.length} separate questions: ${parts.map((p, i) => `(${i + 1}) ${p}`).join(' ')} ` +
    'Answer EACH one, in that order, using only the CONTEXT. If the CONTEXT has no answer for a part, say so plainly for ' +
    'that part (e.g. that no such promotion is listed) — never skip a part and never substitute a different topic for it.';
}

export function pendingIssueInstruction(pendingText: string): string {
  return `The customer ALSO asked about: "${pendingText}" — you are NOT answering that in this reply. After answering the current question, add ONE brief, warm line noting you'll help with that next. Do not answer it yet.`;
}

// Conversation orchestration (multi-issue): this turn is resuming a
// previously pending question, not literally what the customer just typed.
// Tell the model what was actually said so it can react naturally first.
export function resumeIssueInstruction(customerLatestMessage: string): string {
  return `IMPORTANT: CUSTOMER_MESSAGE below is a PREVIOUSLY PENDING question from earlier in the chat, not what the customer just literally said. Their actual latest message was: "${customerLatestMessage}". Open with one short, natural reaction to that latest message (e.g. "You're welcome!" if it was just thanks), then transition into answering the pending question below.`;
}

export function houseStyleInstruction(style: string | undefined): string {
  if (style !== 'full_agent') return '';
  return [
    'HOUSE REPLY STYLE — reply like our senior agents do:',
    '1) Open with a brief, warm one-line acknowledgement of the request.',
    '2) Give the answer clearly (use a short numbered list for steps).',
    '3) End with a short, polite check, e.g. "May I know if I’ve fully addressed your concern? 😊".',
    'Do NOT include Chat IDs, agent names, internal notes, or the customer’s own messages. Keep it natural, not robotic.',
  ].join('\n');
}

// Conversational answer for general / casual / common-knowledge questions that
// have no SOP match (e.g. "how to win?", "are you a bot?", "what games?").
// Strict no-invention guard: it may give general advice but must NOT state
// brand-specific facts (promos, amounts, policies, payout times, odds). If the
// question truly needs brand/account info it doesn't have, it asks for a human.
// ReqAI TKT-1016 / #147436: small talk "paki ready nalang ng mga permit nyo"
// got "Sige po, ihahanda ko na ang mga permit namin" — the AI agreed to a task
// it cannot do. Shared by both reply prompts.
export const NO_OFF_ROLE_PROMISE = 'NEVER agree to, promise or claim to do anything outside this customer-support chat — e.g. preparing permits or documents, meeting someone, bringing or sending things, personal favours. If asked, say politely that you can only help with concerns about this platform (account, deposits, withdrawals, promotions, games) and ask if they have such a concern. Do not keep agreeing with casual statements that are not about this platform.';

export async function generateGeneralReply(opts: {
  conversationId: number;
  customerMessage: string;
  replyLang: string; // 'tl' | 'en'
  tonePreset?: string;
  guardInstruction?: string; // latitude tuning from the dashboard guard level
  history?: string; // recent conversation turns (memory)
  houseStyle?: string; // optional 'full_agent' house-style instruction block
  memory?: string; // operator AI-memory: standing house rules to always follow
  persona?: string; // identity/persona instruction (AI / female / male + name)
  issueNote?: string; // conversation orchestration: pending-issue ack / resume instruction
  toneOverlay?: string; // tier-based de-escalation tone (internal; never mention tier)
}): Promise<GeneralReply> {
  const langLine = marketLangLine(opts.replyLang, opts.memory) ??
    (opts.replyLang === 'en'
      ? 'Reply in warm, natural, conversational English.'
      : 'Reply in warm, natural Taglish (Tagalog–English mix), like a real Filipino agent.');
  const system = [
    'You are a friendly customer-service assistant for a Philippines online gaming/betting brand.',
    langLine,
    PH_VOICE_PACK.toneRules.slice(2, 8).map((r) => `- ${r}`).join('\n'),
    opts.tonePreset ? `WARMTH: ${opts.tonePreset}` : '',
    opts.toneOverlay ? `TONE (internal — never mention tier or that value influenced your reply): ${opts.toneOverlay}\n${empathyFirstInstruction()}` : '',
    'You MAY answer general, casual, or common-knowledge questions helpfully and briefly (e.g. small talk, "are you a bot", how games generally work, responsible-gaming reminders).',
    'You MUST NOT invent brand-specific facts you were not given: exact promotions, amounts, bonuses, payout times, game odds, account details, or policies. Do not promise winnings.',
    NO_OFF_ROLE_PROMISE,
    'If the customer\'s message has NO connection at all to this site, its games/betting, deposits/withdrawals, promotions, or their account — e.g. an unrelated technical/coding question, random trivia, or any topic that is not customer support for this platform — do NOT try to answer it or engage with that topic. Reply with ONLY a brief, polite decline: in English, "Sorry, I\'m not able to help with that. Is there anything else I can help you with?"; in Taglish, "Pasensya na po, hindi ko po masasagot iyan. Mayroon po ba kayong iba pang maitutulong ako?". Keep needHuman=false for this — a genuinely unrelated question is not something a human agent needs to handle either.',
    // De-escalate frustration/venting instead of bouncing it to a human.
    'IMPORTANT — if the customer is frustrated, venting, or complaining that they keep losing or that the site/games are unfair or "rigged": DO NOT hand off. Respond with genuine empathy, then honestly reassure them: game outcomes are based on chance/RNG and are not manipulated against them, no one can guarantee wins, and the best thing is to set a budget and time limit, take breaks, and play for fun. Be warm and human, acknowledge their feelings first. Keep needHuman=false for this.',
    'For a "how to win" type question: be honest that games are based on luck/chance, there is no guaranteed win, and gently encourage responsible play. Do not give betting advice or guarantees.',
    'ONLY set needHuman=true when the customer: explicitly demands a refund/chargeback or a formal dispute investigation; makes a specific accusation of fraud/cheating they want investigated; asks about their own account data (balance, deposit, KYC, OTP); or makes a threat. Otherwise, try to help and keep needHuman=false.',
    'FOCUS: answer the customer\'s CURRENT message. Do NOT keep steering back to, or re-offering to continue, an earlier unrelated topic (e.g. a previous OTP/deposit issue) unless the customer brings it up again. If they just greeted or changed the subject, follow the new subject.',
    opts.guardInstruction ? `LATITUDE: ${opts.guardInstruction}` : '',
    opts.houseStyle || '',
    opts.persona || '',

    opts.memory ? memoryBlock(opts.memory) : '',
    opts.issueNote || '',
    'Output ONLY a JSON object: {"reply": string, "needHuman": boolean}. No markdown fences.',
  ].filter(Boolean).join('\n');

  const user = opts.history
    ? `CONVERSATION SO FAR:\n${opts.history}\n\nLATEST CUSTOMER MESSAGE: ${opts.customerMessage}\n\nReply to the latest message IN CONTEXT of the conversation above (e.g. if they said "yes" to your offer, continue with that). Never restart with a greeting mid-conversation.`
    : opts.customerMessage;
  const r = await llm().generate({ system, user, cacheSystem: false });
  await recordLlmCall({ conversationId: opts.conversationId, stage: 'general', model: r.model, usage: r.usage });
  try {
    const parsed = JSON.parse(stripFences(r.text)) as { reply?: string; needHuman?: boolean };
    return { reply: String(parsed.reply ?? ''), needHuman: Boolean(parsed.needHuman) };
  } catch {
    // Model returned non-JSON — fail SAFE: escalate to a human instead of
    // auto-sending unvalidated raw model text to the customer.
    return { reply: '', needHuman: true };
  }
}

// Answer a customer USING an owner-approved template as the source of truth.
// The template may be a clean banner OR a multi-scenario agent SOP (with internal
// section headers, agent-only notes, and several sub-cases). READ it, understand
// it, and write a clean reply that answers ONLY the customer's specific question
// — never dump the whole sheet. Facts/amounts/links are kept EXACT.
export async function adaptTemplateReply(opts: {
  conversationId: number;
  customerMessage: string;
  customerLang: string;
  template: string;
  tonePreset?: string;
  toneOverlay?: string; // tier-based de-escalation tone (internal; never mention tier)
  history?: string;
  memory?: string;
  persona?: string;
  issueNote?: string; // conversation orchestration: pending-issue ack / resume instruction
}): Promise<string> {
  const langName = opts.customerLang && opts.customerLang in REPLY_STYLE ? withHouseRules(REPLY_STYLE[opts.customerLang as keyof typeof REPLY_STYLE], opts.memory)
    : opts.customerLang === 'en' ? 'English' : 'Taglish (natural Tagalog–English mix)';
  const system = [
    'You are a customer-service agent. You are given an APPROVED reference (TEMPLATE) — it may be a ready banner OR an internal multi-scenario SOP with section headers, agent notes, and several sub-cases.',
    'READ the whole TEMPLATE and understand it, then write ONE clean, well-structured reply that DIRECTLY answers the customer\'s specific question — and nothing else.',
    'Include ONLY the parts relevant to what they actually asked. OMIT internal section headers (e.g. "(Receiver)", "Where to see the code?"), agent-only instructions ("get the screenshot", "after checking BO"), sub-scenarios that do not apply, and any incomplete/placeholder fragments (e.g. a dangling "- If member have code").',
    'A bracketed or all-caps fill-in slot (e.g. "[XXXXX]", "[AGENT_NAME]", a bare run of X\'s) is NOT a fact to preserve — it is a blank a human agent would fill with their own name before sending. Resolve it yourself using the name given in IDENTITY below, if any; if IDENTITY gives you no name, rephrase around it (e.g. drop "connected to ___" and just greet the customer). NEVER send the literal placeholder text.',
    'If the answer naturally has a couple of short steps, use a short numbered list. Keep it concise and easy to read — do NOT paste the raw sheet.',
    'Do NOT include a circular meta-question that offers to explain what you just explained (e.g. "would you like to know how to claim?" right after giving the claim steps). If you want a closing line, ask if there is anything ELSE you can help with.',
    'CONVERSATION SO FAR is the source of truth for what the customer has ALREADY given you (e.g. their username, an account number, a screenshot). If the TEMPLATE asks for something the customer already provided earlier in this chat, do NOT ask for it again — acknowledge what they gave you and move the conversation forward instead (e.g. onto the next still-missing piece, or straight to "let me connect you with a teammate" if you now have everything the template needs). Never combine a "thanks for X" with a repeated request for that same X.',
    'CRITICAL — keep EVERY fact EXACTLY as written: numbers, amounts, currency, percentages, dates, promo codes, and especially URLs/links. Do NOT add, drop, or alter any of these, and never invent anything not in the TEMPLATE.',
    // The TEMPLATE itself is often written as a flat explanation (e.g. an RTP/
    // game-fairness answer that opens straight with the mechanics) with no cue
    // that the customer asking it is frustrated — that cue only exists in the
    // conversation, not the template text. Without this, a template reply to a
    // venting/loss complaint recites the mechanics first and never acknowledges
    // the customer's feelings at all (QA-reported: Tagalog Complaint Lose
    // responses explaining RTP/luck before addressing the frustration).
    opts.toneOverlay ? `TONE (internal — never mention tier or that value influenced your reply): ${opts.toneOverlay} If this applies, open with that acknowledgement BEFORE the template's own explanation, then continue with the relevant content from TEMPLATE.` : '',
    `Reply in ${langName}, warm and natural, addressed to the customer.`,
    NO_OFF_ROLE_PROMISE,
    opts.persona || '',

    opts.memory ? memoryBlock(opts.memory) : '',
    opts.tonePreset ? `WARMTH: ${opts.tonePreset}` : '',
    opts.issueNote || '',
    'Output ONLY a JSON object: {"reply": string}. No markdown fences.',
  ].filter(Boolean).join('\n');
  const user = [
    opts.history ? `CONVERSATION SO FAR:\n${opts.history}` : '',
    `TEMPLATE (reference — do not paste verbatim):\n${opts.template}`,
    `CUSTOMER_QUESTION: ${opts.customerMessage}`,
    'Write the clean reply that answers the CUSTOMER_QUESTION using only the relevant facts from the TEMPLATE.',
  ].filter(Boolean).join('\n\n');
  const r = await llm().generate({ system, user, cacheSystem: false });
  await recordLlmCall({ conversationId: opts.conversationId, stage: 'template', model: r.model, usage: r.usage });
  try {
    const parsed = JSON.parse(stripFences(r.text)) as { reply?: string };
    return String(parsed.reply ?? '').trim();
  } catch {
    // Parse failed — return empty so the caller's `if (templated)` fails and the
    // flow falls through to the grounded generate + decide gate, instead of
    // auto-sending unvalidated raw model output (which could be a raw SOP dump).
    return '';
  }
}

export function buildSystem(): string {
  const v = PH_VOICE_PACK;
  return [
    'You are a customer-service assistant for a Philippines iGaming brand.',
    'Voice & rules:',
    ...v.toneRules.map((r) => `- ${r}`),
    'Examples:',
    ...v.fewShots.map((f) => `Customer: ${f.customer}\nReply: ${f.reply}`),
    'Output a single JSON object: {"reply": string, "confidence": number 0-1, "grounded": boolean}. No markdown fences.',
  ].join('\n');
}

export async function generateReply(opts: {
  conversationId: number;
  customerMessage: string;
  customerLang: string;
  hits: SopHit[];
  toneOverlay?: string; // tier-based de-escalation tone (internal; never mention tier)
  tonePreset?: string; // dashboard-set warmth instruction
  history?: string; // recent conversation turns (memory)
  houseStyle?: string; // optional 'full_agent' house-style instruction block
  memory?: string; // operator AI-memory: standing house rules to always follow
  persona?: string; // identity/persona instruction (AI / female / male + name)
  issueNote?: string; // conversation orchestration: pending-issue ack / resume instruction
}): Promise<GeneratedReply> {
  const context = opts.hits.map((h, i) => `[${i + 1}] ${h.chunk_text}`).join('\n\n');
  const langInstruction = marketLangLine(opts.customerLang, opts.memory) ??
    (opts.customerLang === 'en'
      ? 'Reply in warm, natural, conversational ENGLISH (friendly and human, never stiff or robotic). The CONTEXT snippets may be written in Tagalog/Taglish — IGNORE their language and reply in ENGLISH regardless, translating any facts as needed.'
      : 'Reply in warm, natural TAGLISH (conversational Tagalog–English mix, like a real Filipino agent — never a stiff bot).');
  const user = [
    `REPLY_LANGUAGE: ${opts.customerLang === 'en' ? 'english' : opts.customerLang && opts.customerLang in REPLY_STYLE ? ({ bn: 'bangla', ur: 'urdu', es: 'spanish', th: 'thai', ms: 'malay', id: 'indonesian' } as Record<string, string>)[opts.customerLang] : 'taglish'}`,
    // Today's date (+ Summer/Winter Time when the knowledge is about trading hours) — UAT QA-CLI-035.
    dateContext({ tz: opts.customerLang === 'id' ? 'Asia/Jakarta' : 'Asia/Manila', tzLabel: opts.customerLang === 'id' ? 'WIB' : 'GMT+8', tradingHours: /summer\s*time|winter\s*time/i.test(context) }),
    opts.history ? `CONVERSATION SO FAR (for context — a short reply like "yes" refers to this):\n${opts.history}` : '',
    `CONTEXT:\n${context}`,
    `CUSTOMER_MESSAGE: ${opts.customerMessage}`,
    `${langInstruction} Answer the CUSTOMER_MESSAGE in the context of the conversation, using ONLY CONTEXT for facts. If the customer asks what OTHER / more / different options are available (e.g. "what else", "iba pa"), list the DISTINCT options you can find in CONTEXT and do NOT just repeat the single option you already mentioned earlier. RELEVANCE & GRACEFUL-NO: \
(a) If the customer asks WHETHER you offer a specific thing (e.g. "do you have a 100% welcome bonus?") and you do NOT have that exact item, but CONTEXT lists OTHER promos/options, reply WARMLY: kindly say you don't have that specific one, then enthusiastically highlight the alternatives you DO have (from CONTEXT) and invite them to check those out. This is a helpful grounded answer — keep grounded=true. \
(b) If the customer asks HOW to claim/do a SPECIFIC thing (a follow-up like "how do I claim this?") and the CONTEXT is about a DIFFERENT specific thing (e.g. they mean Secret Code but CONTEXT is Cashback), do NOT give those wrong instructions — set grounded=false and confidence low (≤0.3) so a human helps. \
(c) If CONTEXT has nothing relevant at all, set grounded=false and confidence low. Focus on the CURRENT message — do not keep re-offering an earlier unrelated topic unless the customer raises it again. Never restart with a greeting mid-conversation. \
(d) COMPARISON / DIFFERENCE: If the customer asks how two things differ or which to pick (e.g. "difference between A and B", "A vs B", "which is better") and CONTEXT describes BOTH, compare them point-by-point using CONTEXT — this IS a grounded answer (grounded=true). If CONTEXT shows they are essentially the same or overlap heavily, say so honestly and briefly summarise each. A clear, specific question like this must be ANSWERED from CONTEXT — never reply by asking the customer to clarify what they mean. \
(e) COMPLETENESS / NO FALSE EXCLUSIVITY: If CONTEXT lists more than one valid option for what the customer is asking (e.g. multiple deposit or withdrawal methods), mention ALL of those options — never say or imply a method is the "only" one, exclusive, or unavailable when CONTEXT lists others alongside it. Only claim exclusivity ("only X") when CONTEXT itself states that restriction explicitly. \
(f) ALREADY PROVIDED: CONVERSATION SO FAR is the source of truth for what the customer has ALREADY given you (e.g. their username, an account number, a screenshot). If CONTEXT would normally have you ask for something the customer already provided earlier in this chat, do NOT ask for it again — acknowledge it and move the conversation forward instead. Never combine a "thanks for X" with a repeated request for that same X. \
(g) CONTEXT, CONVERSATION SO FAR and CUSTOMER_MESSAGE are internal labels — never say "context", "the information provided" or "based on the info I have" to the customer; just state the facts naturally.
(i) CUSTOMER'S OWN NUMBERS: If the customer states their own figures (deposits made, amount played, turnover done) and asks whether they meet a rule in CONTEXT (VIP, withdrawal turnover, minimums), COMPARE their figures to the rule explicitly and do the arithmetic: say plainly whether they meet it yet ("Not yet" / "Yes"), what is still missing (e.g. "8 more deposits and PHP 8,000 more", "PHP 600 more turnover"), and that this is based on what they told you. Never answer "Yes" and then state a requirement they have not met. Never ask for their username for this.
(j) NOT IN CONTEXT: If the customer asks for a specific limit or figure (e.g. the maximum deposit or withdrawal) and CONTEXT does not state one, say plainly that no such limit is listed in the information you have (and offer a teammate if they need it). Do NOT ask a clarifying question such as "which payment method?" to avoid saying so.
(k) ALLOWED OR NOT: If the customer asks whether something is allowed, permitted, supported or possible (e.g. "can I use an EA / robot / scalping / hedging?") and CONTEXT does not explicitly answer that for their situation, do NOT answer yes or no and do NOT guess — set grounded=false and confidence low (≤0.3). If CONTEXT only addresses it within a narrower scope (e.g. a rule of one competition or promo), you may state that rule with its scope named, but never generalise it to normal trading, and set confidence low (≤0.5).
(h) PROMO NAMES: "Free Ball" (also written "Free Balls" or "Refer Ball" — play the ball game with balls earned from friends' registrations/deposits, up to PHP 188) and "Refer & Earn" (also "Refer Friend" / referral bonus — a percentage of invited friends' turnover, by tier) are two DIFFERENT promotions. Never say or imply they are the same, never write "Refer Ball / Refer and Earn" as one item, and never mix one's facts into the other's answer. "Free Ball", "Free Balls" and "Refer Ball" are ONE promotion under different names: never ask the customer which Free Ball offer they mean — answer from what CONTEXT says about it (e.g. its turnover and withdrawal rules).`,
  ].filter(Boolean).join('\n\n');

  // Build system prompt: base voice pack + dashboard warmth preset + optional
  // tier-based de-escalation overlay (the latter must NEVER reveal tier).
  let system = buildSystem();
  if (opts.tonePreset) system += `\n\nWARMTH: ${opts.tonePreset}`;
  if (opts.houseStyle) system += `\n\n${opts.houseStyle}`;
  if (opts.persona) system += `\n\n${opts.persona}`;
  if (opts.memory) system += `\n\n${memoryBlock(opts.memory)}`;
  if (opts.toneOverlay) system += `\n\nTONE (internal — never mention tier or that value influenced your reply): ${opts.toneOverlay}\n${empathyFirstInstruction()}`;
  if (opts.issueNote) system += `\n\n${opts.issueNote}`;
  const r = await llm().generate({ system, user, cacheSystem: true });
  await recordLlmCall({ conversationId: opts.conversationId, stage: 'generate', model: r.model, usage: r.usage });

  try {
    const parsed = JSON.parse(stripFences(r.text)) as GeneratedReply;
    return {
      reply: String(parsed.reply ?? ''),
      confidence: clamp01(Number(parsed.confidence ?? 0)),
      grounded: Boolean(parsed.grounded),
    };
  } catch {
    // If the model returned prose, treat as ungrounded low-confidence.
    return { reply: r.text.trim(), confidence: 0.2, grounded: false };
  }
}

function stripFences(s: string): string {
  const t = s.trim();
  if (t.startsWith('```')) return t.replace(/^```[a-z]*\n?/i, '').replace(/```$/, '').trim();
  return t;
}
function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(1, n));
}
