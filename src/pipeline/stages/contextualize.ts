import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';

// Resolves a follow-up message against the recent chat so retrieval searches for
// what the customer ACTUALLY means — not the literal words. "what is 6" after the
// assistant listed promos becomes "what is the Secret Code promotion"; "that one",
// "the cheaper bonus", "how about it" get resolved to the concrete topic. When the
// reference is genuinely ambiguous, it asks ONE short question instead of handing
// the chat to a human.
export interface ContextualizeResult {
  standaloneQuery: string; // the latest message rewritten to stand on its own (English)
  needsClarification: boolean; // true ONLY when the reference can't be resolved from history
  clarifyingQuestion: string; // ONE natural question naming the likely options inline (English) — see asOneQuestion
  // When the latest message asks two or more DIFFERENT things ("how do I
  // register, and is there a welcome bonus?"), each one rewritten as its own
  // standalone question; empty for a single question. Lets the pipeline
  // retrieve for every part instead of answering only one half.
  subQuestions: string[];
}

const SCHEMA = {
  type: 'object',
  properties: {
    standaloneQuery: { type: 'string' },
    needsClarification: { type: 'boolean' },
    clarifyingQuestion: { type: 'string' },
    subQuestions: { type: 'array', items: { type: 'string' } },
  },
  required: ['standaloneQuery', 'needsClarification', 'clarifyingQuestion', 'subQuestions'],
};

const SYSTEM =
  'You resolve follow-up references in a customer-support chat for an iGaming brand. ' +
  "Given the chat history and the customer's latest message, rewrite the latest message into a " +
  'STANDALONE search query that captures what the customer is actually asking about. ' +
  "Resolve references — 'it', 'that one', 'the first one', 'the cheaper one', 'number 6', '6', " +
  "'what is 4', 'how about that' — to the concrete thing from the history (for example an item the " +
  'assistant just listed). Use the assistant\'s previous list/message to map numbers and ordinals to ' +
  'the named item. ' +
  'Rules: ' +
  '1) If the latest message already stands on its own (names its own topic), return it unchanged. ' +
  '2) Set needsClarification=true ONLY when you genuinely cannot tell what the customer refers to from ' +
  'the history; then write clarifyingQuestion as ONE short, warm, natural question (a single sentence) ' +
  'that names at most two or three likely options inline, e.g. "Just to check, do you mean the Ferrari ' +
  'slot game or a Ferrari promo? 😊". NEVER a numbered or bulleted list, never an "other (please describe)" ' +
  'option. If the unclear message is a single word right after the assistant asked for or could use a ' +
  'username, ask whether it is their username. ' +
  '3) When you CAN resolve it, set needsClarification=false and clarifyingQuestion="". ' +
  '4) Keep standaloneQuery concise and in English. Do NOT answer the question — only rewrite it. ' +
  '4b) If the assistant\'s previous message was about ONE specific promotion, product or topic (e.g. Free Ball, ' +
  'the minimum deposit), a short follow-up refers to THAT one ("so no turnover? i win and can wd?" after Free Ball = ' +
  'Free Ball turnover and withdrawal; "what about the maximum?" after the minimum deposit = the maximum deposit). ' +
  'Resolve it and set needsClarification=false — never ask "which one?" when only one was being discussed. ' +
  '5) A short follow-up keeps the SUBJECT of the conversation: after talking about the minimum deposit, ' +
  "'what about the maximum?' means the maximum DEPOSIT; after the referral bonus, 'does my friend need to deposit " +
  "first?' is about the REFERRAL bonus; after withdrawals, 'how long does it take?' means how long a WITHDRAWAL " +
  'takes to process. Mentioning a word like "deposit" does not by itself change the subject. Never switch the ' +
  'subject to a different promotion or product that the customer did not name. A complaint or comparison ' +
  "made while discussing a subject (\"why other website are good then you\", \"other sites are better\" right after " +
  'asking how to deposit faster) is still about THAT subject — rewrite it as a question about it ("Why are ' +
  'deposits slower here than on other sites, and how can I deposit faster?"). ' +
  '7) "the first one" / "the second one" / "the other one" after the CUSTOMER listed several problems themselves ' +
  '("my deposit didn\'t go through and I can\'t log in") refers to THEIR problems in the order they listed them ' +
  '(second one = the login problem) — unless the assistant\'s last message was itself a numbered list of options. ' +
  'Never map it onto parts of the assistant\'s request (e.g. "username" vs "screenshot"). ' +
  '8) A short or casual question about the business itself is EXPANDED into the full question a customer of this ' +
  'business means, naming the company from the history when there is one: after "what is RRFX?", "sudah ada ijin" / ' +
  '"licensed?" = "Is RRFX licensed and regulated?"; for a trading / brokerage business "hari ini libur gak" / ' +
  '"market today?" = "Is the market open today, or is today a market holiday? What are the trading hours?". ' +
  'standaloneQuery is ALWAYS the customer\'s own question — never a question back to the customer such as ' +
  '"What permission are you referring to?" (owner 2026-12-13, RRFX chat 4244). ' +
  '6) subQuestions: if the latest message asks two or more DIFFERENT things, list each one as its own standalone ' +
  'English question (resolved against the history the same way). For a single question return [].';

export async function contextualizeQuery(
  conversationId: number,
  history: string,
  message: string,
  opts?: { splitCompound?: boolean },
): Promise<ContextualizeResult> {
  const passthrough: ContextualizeResult = {
    standaloneQuery: message,
    needsClarification: false,
    clarifyingQuestion: '',
    subQuestions: [],
  };
  // No history → nothing to resolve against, UNLESS the caller asked for a
  // compound-question split (splitCompound), which needs no history at all.
  if (!history.trim() && !opts?.splitCompound) return passthrough;
  try {
    const r = await llm().classify<ContextualizeResult>({
      system: SYSTEM,
      user: `CHAT HISTORY:\n${history.trim() || '(none — this is the first message)'}\n\nCUSTOMER'S LATEST MESSAGE:\n${message}`,
      schemaName: 'contextualize',
      schema: SCHEMA,
      cacheSystem: true,
    });
    // Telemetry must never break query understanding.
    try {
      await recordLlmCall({ conversationId, stage: 'contextualize', model: r.model, usage: r.usage });
    } catch { /* ignore telemetry failure */ }
    const d = r.data || passthrough;
    return {
      standaloneQuery: (d.standaloneQuery || message).trim() || message,
      needsClarification: !!d.needsClarification,
      clarifyingQuestion: (d.clarifyingQuestion || '').trim(),
      subQuestions: Array.isArray(d.subQuestions)
        ? d.subQuestions.map((q) => String(q || '').trim()).filter(Boolean).slice(0, 3)
        : [],
    };
  } catch {
    // Never let query-understanding break the pipeline — fall back to raw message.
    return passthrough;
  }
}

// A clarifying question must read as one natural question, never a bare list
// of options (QA 2026-09-29: "What do you mean by Ferrari? 1. A slot 2. A
// promo 3. Something else (please describe)"). The prompt asks for that; this
// flattens a list the model returns anyway into "…: A, B or C?" and drops the
// catch-all "something else" option. Text with fewer than two list lines is
// returned unchanged.
export function asOneQuestion(q: string): string {
  const lines = (q || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const itemRe = /^(?:[1-9][).．、:]|[-•*])\s+(.+)$/;
  const items = lines.map((l) => l.match(itemRe)?.[1]?.trim()).filter((x): x is string => !!x);
  // Inline "1. A 2. B 3. C" on one line.
  if (items.length < 2) {
    const inline = [...(q || '').matchAll(/(?:^|\s)[1-9][).]\s+(.+?)(?=\s+[1-9][).]\s|$)/g)].map((m) => m[1]!.trim());
    if (inline.length < 2) return q;
    const intro = (q || '').slice(0, (q || '').search(/(?:^|\s)1[).]\s/)).trim();
    return joinOptions(intro, inline);
  }
  const intro = lines.filter((l) => !itemRe.test(l)).join(' ');
  return joinOptions(intro, items);
}
function joinOptions(intro: string, raw: string[]): string {
  const opts = raw
    .map((o) => o.replace(/[?.!,;:]+$/, '').replace(/\s*\((?:please\s+)?(?:describe|specify)[^)]*\)/i, '').trim())
    .filter((o) => o && !/^(something|anything)\s+else\b|^other\b|^iba\s+pa\b/i.test(o));
  if (opts.length === 0) return intro;
  // Only a leading article is lowercased — option text is often a name ("Daily Free").
  const first = opts.map((o) => o.replace(/^(A|An|The)\b/, (w) => w.toLowerCase()));
  const list = first.length === 1 ? first[0]! : `${first.slice(0, -1).join(', ')} or ${first[first.length - 1]}`;
  const lead = intro.replace(/[?:.\s]+$/, '');
  const emoji = /(\p{Extended_Pictographic})\s*$/u.exec(lead)?.[1];
  const leadNoEmoji = emoji ? lead.slice(0, lead.length - emoji.length).trim().replace(/[?:.\s]+$/, '') : lead;
  return `${leadNoEmoji ? `${leadNoEmoji} — ` : 'Do you mean '}${list}?${emoji ? ` ${emoji}` : ''}`;
}
