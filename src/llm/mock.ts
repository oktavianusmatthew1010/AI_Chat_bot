// Deterministic mock provider. Keyword → canned structured response.
// Used in tests and dev without API keys. Never hits the network.
import type { ClassifyResult, GenerateResult, LlmProvider, LlmUsage } from './types.js';

const ZERO_USAGE: LlmUsage = { inputTokens: 10, outputTokens: 5, costUsd: 0 };

export class MockProvider implements LlmProvider {
  async classify<T>(opts: { user: string; schemaName: string }): Promise<ClassifyResult<T>> {
    const text = opts.user.toLowerCase();
    let data: unknown;

    if (opts.schemaName === 'lang_detect') {
      const tl = /\b(salamat|kailangan|bakit|hindi|paano|magkano|ako|po|deposito|kuha)\b/.test(text);
      data = { lang: tl ? 'tl' : 'en', confidence: 0.95 };
    } else if (opts.schemaName === 'intent') {
      data = mockIntent(text);
    } else if (opts.schemaName === 'risk_judge') {
      // The deterministic regex layer is authoritative; the mock judge concurs (no extra flag).
      // Except the prod verdicts the ReqAI fixes filter (reproduced so e2e fails on old code):
      // #148864 "Wala ka talagng kwentang laruan big ph" → self_harm P0 (TKT-1043);
      // #149419 "How to block my account?" → responsible_gambling (TKT-1046);
      // #152329 "Palage nlang talo … sakong bigas at wla" → self_harm 0.62 (TKT-1063);
      // #154775 "Sge na po wla naman ako magagawa, … salamat" → self_harm P0 (TKT-1079).
      data = /kwentang\s+laruan/i.test(text) ? { category: 'self_harm', confidence: 0.85 }
        : /sakong\s+bigas/i.test(text) ? { category: 'self_harm', confidence: 0.62 }
        : /wla\s+naman\s+ako\s+magagawa/i.test(text) ? { category: 'self_harm', confidence: 0.9 }
        : /\bblock\s+(?:my|may)\s+account\b/i.test(text) ? { category: 'responsible_gambling', confidence: 0.8 }
        : { category: null, confidence: 0.0 };
    } else if (opts.schemaName === 'pii_redact') {
      // Mock: redact a couple of obvious name cues; deterministic layer handles the rest.
      const redacted = opts.user.replace(/\b(?:my name is|ako si|si)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?/g, 'my name is <NAME>');
      data = { redacted };
    } else if (opts.schemaName === 'identity_extract') {
      data = mockIdentity(opts.user);
    } else if (opts.schemaName === 'emotion') {
      const t = opts.user.toLowerCase();
      const abusive = /(stupid|idiot|useless|tanga|bobo|gago|wtf|fuck)/.test(t);
      const critical = /(lawyer|sue (you|me)|report(ing)? (this|you)|regulator|close my account|never (using|use) (this|you) again|worst (service|experience) ever|unacceptable|scam)/.test(t);
      const hostile = abusive || critical || /(angry|furious|galit)\b/.test(t);
      const emotional =
        hostile ||
        /(frustrat|upset|inis|nakakainis|terrible|worst|ridiculous)/.test(t) ||
        /!!!/.test(t);
      const positive = !emotional && /(salamat|thank|thanks|great|good|nice|helpful|gumana|works|solved|ok lang|maraming)/.test(t);
      const negativeish = emotional || /(not work|hindi gumana|di gumana|wala|problem|issue|complain|reklamo|bad|disappointed)/.test(t);
      const sentiment = positive ? 'positive' : critical ? 'critical' : hostile ? 'angry' : negativeish ? 'frustrated' : 'neutral';
      const sentiment_score = positive ? 0.8 : sentiment === 'critical' ? -1.0 : sentiment === 'angry' ? -0.85 : sentiment === 'frustrated' ? -0.5 : 0.0;
      const severity = critical ? 0.95 : abusive ? 0.9 : hostile ? 0.8 : emotional ? 0.6 : 0.1;
      data = { emotional, abusive, severity, sentiment, sentiment_score };
    } else if (opts.schemaName === 'cxscore') {
      // Mock CX judge: a grounded, on-topic reply scores high.
      const t = opts.user.toLowerCase();
      const score = /handoff|connect you|teammate|not certain|cannot/.test(t) ? 3 : 5;
      data = { score, reason: 'mock cx score' };
    } else if (opts.schemaName === 'contextualize') {
      // Deterministic mock: resolve a numbered reference against the history's
      // list ("...4) Share & Earn..." + "what is 4" → "Share & Earn"); else echo.
      const msgMatch = opts.user.match(/CUSTOMER'S LATEST MESSAGE:\n([\s\S]*)$/);
      const latest = (msgMatch?.[1] || opts.user).trim();
      const nMatch = latest.match(/\b([1-9][0-9]?)\b/);
      let standaloneQuery = latest;
      if (nMatch?.[1]) {
        const item = opts.user.match(new RegExp(`(?:^|\\n)\\s*${nMatch[1]}[).．、]\\s*([^\\n]+)`));
        if (item?.[1]) standaloneQuery = item[1].replace(/[–—-].*$/, '').trim();
      }
      data = { standaloneQuery, needsClarification: false, clarifyingQuestion: '' };
    } else if (opts.schemaName === 'issue_split') {
      // Deterministic mock: split on "also"/"and also" connectors (mirrors the
      // real model's job of separating distinct sub-questions), tag each
      // fragment accountSpecific using the same cues mockIntent uses.
      const msgMatch = opts.user.match(/MESSAGE TO SPLIT:\n([\s\S]*)$/);
      const msg = (msgMatch?.[1] ?? opts.user).trim();
      const parts = msg
        .split(/,?\s*(?:and\s+)?also,?\s*/i)
        .map((p) => p.trim())
        .filter((p) => p.length > 3);
      const ACCOUNT_RE = /\bmy (balance|deposit|withdrawal|account|transaction)\b|last transaction|isn'?t (showing|credited)\b|didn'?t (get|receive)[^.?!]*(otp|code)\b/i;
      data = { issues: parts.map((text) => ({ text, accountSpecific: ACCOUNT_RE.test(text) })) };
    } else if (opts.schemaName === 'receipt_extract') {
      // Deterministic mock: lightweight regex extraction over the (also
      // mocked, see describeImage below) vision description text, so the
      // receipt-confirmation gate is exercisable in tests without a real
      // vision/extraction model.
      const t = opts.user;
      const refMatch = t.match(/\b(?:reference(?:\s*number)?|ref(?:erence)?\.?|transaction(?:\s*(?:no\.?|number|id))?)\s*[:#]?\s*([A-Za-z0-9-]{4,})/i);
      const amtMatch = t.match(/(?:transfer of|amount(?:\s+of)?)\s*([0-9][0-9,]*(?:\.[0-9]{2})?)\s*(?:php|₱)?/i)
        || t.match(/(?:php|₱)\s*([0-9][0-9,]*(?:\.[0-9]{2})?)/i);
      const methodMatch = t.match(/\b(gcash|maya|paymaya|bank transfer|bpi|bdo|unionbank)\b/i);
      const isReceiptLike = /\b(receipt|deposit|withdrawal|transfer|payment)\b/i.test(t) && !!(refMatch || amtMatch)
        && !/\bnot\s+a\s+(?:payment\s+)?receipt\b/i.test(t); // "…, not a payment receipt. It shows “You won ₱7”" (#87848) — as the live extractor reads it
      const sentTo = t.match(/\bsent(?:\s+money)?\s+to\s+([+0-9][\d\s-]{6,}|[A-Za-z][A-Za-z\s]{2,30})/i);
      const receivedFrom = t.match(/\breceived(?:\s+money)?\s+from\s+([+0-9][\d\s-]{6,}|[A-Za-z][A-Za-z\s]{2,30})/i);
      data = {
        isReceipt: isReceiptLike,
        transactionRef: refMatch ? refMatch[1] : null,
        amount: amtMatch ? amtMatch[1] : null,
        currency: /\bphp\b|₱/i.test(t) ? 'PHP' : null,
        method: methodMatch ? methodMatch[1] : null,
        direction: sentTo ? 'sent' : receivedFrom ? 'received' : null,
        counterparty: (sentTo?.[1] ?? receivedFrom?.[1])?.trim() ?? null,
        historyScreen: /transaction details/i.test(t),
        siteDepositStatus: /casino|website|site['’]?s/i.test(t) && /\bdeposit\b/i.test(t)
          ? (t.match(/\b(?:marked|status)\s*[“"]?(Timeout|Pending|Processing|Success(?:ful)?|Failed)\b/i)?.[1] ?? null) : null,
      };
    } else if (opts.schemaName === 'context_switch') {
      // Deterministic mock: the latest message "switches" when it names a
      // topic word absent from the recent conversation and isn't a short
      // continuation-shaped reply; otherwise it "continues".
      const latestMatch = opts.user.match(/LATEST MESSAGE:\s*\n([\s\S]*)$/i);
      const historyMatch = opts.user.match(/RECENT CONVERSATION:\s*\n([\s\S]*?)\n\nLATEST MESSAGE:/i);
      const latest = (latestMatch?.[1] ?? opts.user).trim().toLowerCase();
      const history = (historyMatch?.[1] ?? '').toLowerCase();
      const TOPIC_WORDS = ['rtp', 'game', 'withdraw', 'deposit', 'bonus', 'promo', 'password', 'otp', 'account'];
      const latestTopics = TOPIC_WORDS.filter((w) => latest.includes(w));
      const historyTopics = TOPIC_WORDS.filter((w) => history.includes(w));
      const sharesTopic = latestTopics.some((w) => historyTopics.includes(w));
      const isShortContinuation = latest.length <= 15 || /^(yes|yeah|ok|okay|sure|how much|how long|what else|and you)\b/.test(latest);
      const switched = latestTopics.length > 0 && !sharesTopic && !isShortContinuation;
      data = { action: switched ? 'switch' : 'continue', confidence: switched ? 0.85 : 0.8 };
    } else if (opts.schemaName === 'ticket_outcome') {
      // Mock: the latest comment that reads as an outcome (not an ack / "disregard"
      // / test chatter), restated to the member; none → null (generic notice).
      const lines = opts.user.split('\n').filter((l) => /^\[/.test(l)).map((l) => l.replace(/^\[[^\]]*\]\s*[^:]*:\s*/, ''));
      const hit = lines.reverse().find((l) => /\b(cancel+e?d?|rejected|approved|credited|released|processed)\b/i.test(l) && !/\b(received|disregard|testing|noted)\b/i.test(l));
      const why = hit?.match(/due to (.+?)\.?$/i)?.[1];
      data = { outcome: hit ? (why ? `your withdrawal was cancelled because of an issue with your account details (${why}).` : 'our payment team has completed the review of your request.') : null };
    } else if (opts.schemaName === 'evidence_check') {
      // Deterministic mock: ungrounded when the draft states a number the
      // context never mentions.
      const ctxMatch = opts.user.match(/CONTEXT:\s*\n([\s\S]*?)\n\nDRAFT REPLY:/i);
      const draftMatch = opts.user.match(/DRAFT REPLY:\s*\n([\s\S]*)$/i);
      const context = (ctxMatch?.[1] ?? '').toLowerCase();
      const draft = (draftMatch?.[1] ?? '').toLowerCase();
      const draftNumbers = draft.match(/\b\d{2,}\b/g) ?? [];
      const unsupported = draftNumbers.some((n) => !context.includes(n));
      data = { grounded: !unsupported, why: unsupported ? 'number not in context' : 'ok' };
    } else if (opts.schemaName === 'console_reply_translate') {
      // Agent reply → Tagalog: Tagalog-looking → null, else "[TL] …";
      // → English: English-looking → null, else "[EN] …".
      const { text, target } = JSON.parse(opts.user) as { text: string; target?: string };
      const tl = /\b(po|ang|ng|ko|mo|naman|lang|kayo|ninyo|salamat)\b/i.test(text);
      data = target === 'en'
        ? { source: tl ? 'tl' : 'en', translation: tl ? `[EN] ${text}` : null }
        : { source: tl ? 'tl' : 'en', translation: tl ? null : `[TL] ${text}` };
    } else if (opts.schemaName === 'console_translate') {
      // Console translator (src/admin/translate.ts): Tagalog-looking → "[EN] …"
      // (null in 'tl' mode); English → "[TL] …" (null in 'en' mode).
      const { mode, items } = JSON.parse(opts.user) as { mode: string; items: Array<{ id: number; text: string }> };
      data = { results: items.map((it) => {
        const tl = /\b(po|ang|ng|ko|mo|naman|lang|kayo|ninyo|salamat)\b/i.test(it.text);
        const translation = tl ? (mode === 'tl' ? null : `[EN] ${it.text}`) : (mode === 'en' ? null : `[TL] ${it.text}`);
        return { id: it.id, source: tl ? 'tl' : 'en', translation };
      }) };
    } else if (opts.schemaName === 'ask_details') {
      // Rung 2 (askForDetails). A message that names its subject ("bonus
      // named NODEPOSIT30" in tests) has nothing missing; otherwise ask.
      const missing = !/\bNODEPOSIT30\b/.test(opts.user);
      data = { detailMissing: missing, question: missing ? 'Which promotion or game are you asking about?' : '' };
    } else if (opts.schemaName === 'handoff_summary') {
      data = {
        summary: 'Customer needs help; AI could not fully resolve and escalated.',
        suggestedNextStep: 'Review the conversation and assist the customer.',
        priority: /vip/.test(opts.user.toLowerCase()) ? 'high' : 'medium',
      };
    } else {
      data = {};
    }
    return { data: data as T, usage: ZERO_USAGE, model: 'mock-fast' };
  }

  async generate(opts: { system: string; user: string }): Promise<GenerateResult> {
    // Translate (renderInLang) / clarifying-question (askForDetails) paths →
    // deliberately wrap the prose in a single-key JSON object, mirroring a
    // real, confirmed live leak: the model can spontaneously wrap plain-text
    // output in JSON even though nothing asked for that shape (these two
    // callers never force response_format:json_object — see
    // src/llm/openai.ts's comment — and never JSON.parse their own result).
    // Exercises index.ts's unwrapAccidentalJson defense against exactly this.
    if (/Translate the assistant message into/i.test(opts.system)) {
      return { text: JSON.stringify({ translation: opts.user }), usage: ZERO_USAGE, model: 'mock-reply' };
    }
    // Agent "✨ Saran AI" draft (src/admin/suggest-reply.ts) → echo the first
    // knowledge excerpt's first line so tests can see the draft is grounded.
    if (/You draft a reply for a HUMAN customer-service agent/i.test(opts.system)) {
      const first = /KNOWLEDGE:\n\[1\] ([^\n]+)/.exec(opts.user)?.[1] ?? '';
      return { text: JSON.stringify({ reply: first ? `Saran: ${first}` : '', covered: !!first }), usage: ZERO_USAGE, model: 'mock-reply' };
    }
    if (/does not yet have enough information to answer/i.test(opts.system)) {
      return { text: JSON.stringify({ question: 'Which promotion or game are you asking about?' }), usage: ZERO_USAGE, model: 'mock-reply' };
    }
    // Knowledge refine path → echo the (light-cleaned) text as the markdown so
    // tests can verify chunking proceeds; facts pass through unchanged.
    if (/clean and reformat raw customer-support documentation/i.test(opts.system)) {
      return { text: JSON.stringify({ markdown: opts.user }), usage: ZERO_USAGE, model: 'mock-reply' };
    }
    // Self-learning draft path → return a JSON knowledge draft with a placeholder.
    if (/DRAFT customer-support knowledge entry/i.test(opts.system)) {
      return { text: JSON.stringify({ heading: 'How to do this', answer: 'Here are the steps: [STEPS]. For amounts or links, see [LINK].' }), usage: ZERO_USAGE, model: 'mock-reply' };
    }
    // Reply-template adaptation path → echo the template body (facts preserved),
    // lightly prefixed so the "language adapted" effect is observable.
    if (/APPROVED reference \(TEMPLATE\)|APPROVED customer-service reply template/i.test(opts.system)) {
      const tpl = opts.user.match(/TEMPLATE[^\n]*:\n([\s\S]*?)\n\nCUSTOMER_(QUESTION|MESSAGE):/)?.[1]?.trim() ?? '';
      return { text: JSON.stringify({ reply: tpl }), usage: ZERO_USAGE, model: 'mock-reply' };
    }
    // Empathy opener (stages/empathy.ts) → one valid acknowledgement sentence.
    if (/empathetic opening sentence/i.test(opts.system)) {
      const tl = /Taglish/.test(opts.system);
      const opener = tl ? 'Naiintindihan ko po ang inyong pagkadismaya, at pasensya na po.' : "I'm sorry you're going through this — I understand how frustrating it is.";
      return { text: JSON.stringify({ opener }), usage: ZERO_USAGE, model: 'mock-reply' };
    }
    // General-reply path (no SOP) → return {reply, needHuman}.
    if (/needHuman/.test(opts.system)) {
      // "NOKB" in a test message = a question general knowledge can't answer
      // honestly (tests/e2e/ask-details-specific.test.ts).
      if (/\bNOKB\b/.test(opts.user)) return { text: JSON.stringify({ reply: '', needHuman: true }), usage: ZERO_USAGE, model: 'mock-reply' };
      return { text: JSON.stringify({ reply: 'Sige po! Maitutulong ko po kayo dyan. 🙂', needHuman: false }), usage: ZERO_USAGE, model: 'mock-reply' };
    }
    // If a de-escalation tone overlay is present, prepend an empathy phrase so
    // the effect is observable. The tier label is NEVER included (it isn't in
    // the user-visible reply — only the internal system instruction).
    const empathic = /TONE \(internal/i.test(opts.system);
    const prefix = empathic ? 'I understand your frustration, and I want to help. ' : '';

    const ctx = opts.user.match(/CONTEXT:\s*\n\[1\]\s*([^\n]+)/i)?.[1]?.trim();
    if (ctx) {
      const reply = `${prefix}Based on our records: ${ctx}`.replace(/"/g, "'");
      return { text: JSON.stringify({ reply, confidence: 0.9, grounded: true }), usage: ZERO_USAGE, model: 'mock-reply' };
    }
    if (/CONTEXT:/i.test(opts.user)) {
      return { text: JSON.stringify({ reply: `${prefix}Based on our guide, please share more details.`, confidence: 0.85, grounded: true }), usage: ZERO_USAGE, model: 'mock-reply' };
    }
    return { text: JSON.stringify({ reply: `${prefix}I am not certain about that.`, confidence: 0.2, grounded: false }), usage: ZERO_USAGE, model: 'mock-reply' };
  }

  async embed(texts: string[]): Promise<{ vectors: number[][]; usage: LlmUsage }> {
    // Deterministic pseudo-embedding: hashed bag-of-chars → 1536 dims.
    const vectors = texts.map((t) => hashVector(t, 1536));
    return { vectors, usage: ZERO_USAGE };
  }

  async describeImage(opts: { url: string; prompt: string }): Promise<GenerateResult> {
    // Missing-WD receipt read (readReceiptAmount): test images are plain bytes
    // "MOCKRECEIPT:<amount>"; anything else reads as not a receipt.
    // Site Transaction History rows (readSiteHistory): read from this image's
    // mock description — each Deposit / Withdraw mention up to the next is a
    // row with its own status and amount, as the live reader returns them.
    if (opts.prompt.includes('"isSiteHistory"')) {
      const d = (await this.describeImage({ url: opts.url, prompt: '' })).text ?? '';
      if (!/transaction\s+history/i.test(d)) return { text: '{"isSiteHistory": false, "rows": []}', usage: ZERO_USAGE, model: 'mock-vision' };
      const parts = d.split(/(?=\*{0,2}\b(?:Deposit|Withdraw|Promotion)\b)/i).filter((x) => /^\*{0,2}(deposit|withdraw)\b/i.test(x));
      const rows = parts.map((x) => ({
        type: /^\*{0,2}deposit/i.test(x) ? 'deposit' : 'withdraw',
        status: x.match(/\b(Processing|Pending|Completed|Timeout|Failed|Cancelled)\b/i)?.[1] ?? '',
        amount: Number((x.match(/P\s*\*{0,2}\s*[+-]?\s*([\d,]+(?:\.\d+)?)/)?.[1] ?? 'NaN').replace(/,/g, '')) || null,
        datetime: x.match(/\d{2}-\d{2}-\d{4}\s+\d{2}:\d{2}/)?.[0] ?? null,
      }));
      return { text: JSON.stringify({ isSiteHistory: true, rows }), usage: ZERO_USAGE, model: 'mock-vision' };
    }
    if (opts.prompt.includes('"isReceipt"')) {
      const b64 = opts.url.split(',')[1] ?? '';
      const m = Buffer.from(b64, 'base64').toString('latin1').match(/MOCKRECEIPT:([\d.]+)/);
      return { text: m ? `{"isReceipt": true, "amount": ${m[1]}, "status": "Successful", "reference": "MOCKREF"}` : '{"isReceipt": false, "amount": null}', usage: ZERO_USAGE, model: 'mock-vision' };
    }
    // Deterministic mock: pretend it's a deposit screenshot so the pipeline can
    // exercise the image→text path without a real vision model. The URL is a
    // test-only hook to also exercise the "sent"/"received" direction branch
    // (see tests/e2e/receipt-confirm.test.ts) without a real vision call.
    // Test-only hook (see tests/e2e/receipt-confirm.test.ts) for a vision call
    // that genuinely fails to read the image — a blank result, same as a real
    // provider error/no-vision-model would produce via describeImage's own
    // try/catch.
    if (/unreadable/i.test(opts.url)) return { text: '', usage: ZERO_USAGE, model: 'mock-vision' };
    const text = /sent-receipt/i.test(opts.url)
      ? 'The image is a Maya transfer receipt showing sent money to +639322582641, amount 300.00 PHP, reference number XYZ999.'
      : /lobby/i.test(opts.url)
      ? 'The image shows the casino homepage/lobby with game tiles (Super Ace, Fortune Gems), a login button, and a promo banner. No error, receipt, or specific request is visible.'
      : /txn-history/i.test(opts.url)
      // Third-person wording a real vision model uses for the member's OWN
      // transaction history (owner QA 2026-10-12, #36262) — it must never read
      // as a question about someone else's account.
      ? 'Screenshot of the transaction history for account juan_23 showing two deposits of 50.00 PHP with status Processing, plus Promotion entries.'
      : /txn-details/i.test(opts.url)
      // GCash "Transaction Details" history view — not the full receipt (owner 2026-10-13).
      ? 'Payment-app transaction screen. Screen title: "Transaction Details"; Status: "Payment to Bancnet P2M Send". Amount: -2,000.00; reference number 098030505; no recipient name is shown.'
      : /ewallet-linked/i.test(opts.url)
      // The site's Add E-Wallet screen, number on another account (owner 2026-10-15) — real gpt vision wording.
      ? 'This is a BayPH “Add E-Wallet” screen with GCash selected; it is not a payment receipt. Phone number shown: 09128226019; error: “Already linked to another account. Contact CS”.'
      : /profile-phone/i.test(opts.url)
      // A Profile screenshot whose username is a phone number (owner 2026-10-16).
      // Short words only: mockIdentity's bare-handle fallback grabs any 5+ letter word.
      ? 'Pic of the Info tab: 09171230206'
      : /wd-history/i.test(opts.url)
      // The site's Transaction History, a withdrawal still Processing (owner 2026-10-19, prod #46689 wording).
      ? 'This is a casino app **Transaction History** screen (LuckPH/LUCKPH.NET), not a payment-app receipt. It shows a **Withdraw** transaction marked **Processing** for **P -100.00** on **19-10-2026 12:53**, plus two **Promotion** credits marked **Completed**.'
      : /history-dep-processing/i.test(opts.url)
      // prod #88323 wording (owner 2026-10-30): the DEPOSIT is Processing, the withdrawal Completed.
      ? 'This is a casino **Transaction History** screen (LuckOn / Luckon.net), showing deposits, withdrawals, and promotions. Visible entries include a **Deposit** for **P +100.00** marked **Processing** at **29-10-2026 21:35**, a **Withdraw** for **P -600.00** marked **Completed** at **29-10-2026 20:01**, and a **Promotion** credit.'
      : /red-envelope/i.test(opts.url)
      // Another site's promo graphic (ReqAI TKT-0441 re-test #90984 wording, owner 2026-10-30).
      ? 'This is a casino promotion/announcement screen, not a payment receipt or ID document. It advertises “[EVENT] RED ENVELOPE RAIN - TOTAL PRIZE 5 MILLION,” with “12 DROPS DAILY,” and promo time slots shown as “00:00-01:00” and “02:00-03:00”; no recipient name or user details are visible.'
      : /spam-ad/i.test(opts.url)
      // A screenshot of a spam advert (ReqAI TKT-0436 re-test #91010 wording).
      ? 'This is a chat/message screenshot showing a spammy promotional post, not a payment receipt or casino/game screen. It mentions “Wise Care 365 v8.0,” “Over 200 Million Downloads Worldwide,” and various software/IPTV offers.'
      : /home-screen/i.test(opts.url)
      // The brand's home page, nothing loaded (ReqAI TKT-1037 / #148641 wording).
      ? 'Casino site screen: YESPH (https://www.yesphv1.com). It shows the home page with game category tabs and bottom navigation; no amounts, transaction numbers, or personal account details are visible.'
      : /code-too-many/i.test(opts.url)
      // The Redeem Free Code page with a blocked claim (ReqAI TKT-1015 / #147361 wording, code removed).
      ? 'Casino site screen: YESPH “Redeem Free Code” page. It shows a code and an error message **“too many secret code claim attempts”**; no recipient name, amount, currency, or transaction number is shown.'
      : /wd-below-min-b/i.test(opts.url)
      // Same form, the re-test wording (ReqAI TKT-1008 re-test #148668, number removed).
      ? 'Site: WINMAYA (winmayam8.com). This is a withdrawal screen showing payout account GCash, and an amount of P85 entered; minimum withdrawal is P100.'
      : /wd-below-min/i.test(opts.url)
      // The site's withdrawal form, amount below the ₱100 minimum (ReqAI TKT-1008 / #145962 wording, number removed).
      ? 'Casino site withdrawal screen. Site: WINMAYA / winmayam8.com; payout account shows GCash. Amount entered is P85, and it shows “Minimum P 100,” so the withdrawal is below the minimum.'
      : /too-long-screen/i.test(opts.url)
      // The register screen's length error (ReqAI TKT-1069 / #153557 wording, name / number replaced).
      ? 'Casino site login/register screen. Site: LUCKON / luckonv2.net; Username field: Juan delacruz; Phone number shown: 09170000000. It also shows “Too long, reduce to 13 characters or less,” “OTP Code sent.” and a password is shown.'
      : /login-error/i.test(opts.url)
      // A login page with an error (ReqAI TKT-0469).
      ? 'This is a casino website login page showing the error “Incorrect password, please try again.” No receipt, amount or reference number is visible.'
      : /promo-screen/i.test(opts.url)
      // A PH Mini Games reward screen sent on its own (prod #87848 wording, owner 2026-10-29).
      ? 'This is a game/reward screen from PH Mini Games, not a payment receipt. It shows “HAPPY HALLOWEEN!”, “You won ₱7”, and “Your pumpkin had 4 treats,” with the prize credited on Oct 29, 12 PM–1 PM (GMT+8); no account/username, reference number, or recipient name is shown.'
      : /login-otp-screen/i.test(opts.url)
      // The login screen with the phone typed in and an empty "Enter Code" field (ReqAI TKT-1006 / #145306 wording, number replaced).
      ? 'Site: WINMAYA (winmayam2.com / WINMAYA.NET). This is a casino login screen showing the username field filled with 09171234567, plus an “Enter Code” field and “Login with Google”; no recipient name or payment details are shown.'
      : /login-screen/i.test(opts.url)
      // The site's login screen with the username typed in (prod #82358 wording, owner 2026-10-29).
      ? 'This is a casino website login screen for ROLLPH (rollph5.com / ROLLPH.NET), not a payment receipt or transaction screen. It shows a phone number field with **09753719586** and a password field with “[hidden]”; no amount, reference number, date, or recipient name appears.'
      : /profile-email/i.test(opts.url)
      // A Google / email sign-up's My profile screen (prod #82344 wording, owner 2026-10-29).
      ? 'This is a casino account/profile screen from BIGPH (bigphm1.com), not a payment receipt or ID document. It shows the account email renecabuenas3@gmail.com, Level 14 with progress P 133,198/150,000, and a balance of 0.92; no recipient name, transaction number, or amount sent.'
      : /profile-username/i.test(opts.url)
      // A Profile page showing the member's username (prod #46689, username swapped for a mock-BO one).
      ? 'Profile page screenshot showing the username wdpending01 and balance P 161.50/300.00. No receipt or error.'
      : /free-code-receiver/i.test(opts.url)
      // The "Redeem Free Code" page (prod #85086 wording, owner 2026-10-28; the
      // "no transaction number, amount…" clause left out — the mock receipt
      // extraction above would read "number" as a reference).
      ? 'This is a casino/promo app screen, not a payment receipt or ID: BIGPH / bigphm1.com on a “Redeem Free Code” page. It just has an “Enter Free Code” field and a “Redeem” button.'
      : /free-code-share/i.test(opts.url)
      // The sharer's "Share Free Code" page (prod #71616 wording).
      ? 'This is a casino/promo app screen, not a payment receipt: “Share Free Code” with a prize and a countdown timer 12:57:16. It shows the code 4M93I964, “Redeemed 0/5,” and “Each friend gets a share!”.'
      : /signup-registered/i.test(opts.url)
      ? 'This is a BayPH sign-up screen. Mobile number field shows 09128226019 with the error “This mobile number is already registered.”'
      : /site-timeout/i.test(opts.url)
      // The casino site's own Transaction History, deposit "Timeout" (owner 2026-10-15) — real gpt vision wording.
      ? 'This is the PROPH casino website’s “Transaction History” showing a deposit of P +50.00 marked “Timeout” on 13-10-2026 at 05:02. No transaction/reference number or account name is shown.'
      : /game-error/i.test(opts.url)
      ? "The image shows a slot game loading screen stuck at 45% with a red error banner reading 'Connection Timeout'. No receipt, transaction, or payment details are visible."
      : 'The image is a GCash deposit receipt showing a transfer of 500 PHP, reference number ABC123, status successful.';
    return { text, usage: ZERO_USAGE, model: 'mock-vision' };
  }
}

function mockIntent(raw: string): { intent: string; confidence: number; accountSpecific: boolean } {
  // When the pipeline supplies context, classify ONLY the current message
  // (mirrors the real model reading the message in context but keying on it).
  const cm = raw.match(/current message to classify:\s*([\s\S]*)$/i);
  const text = (cm?.[1] ?? raw).trim();
  // Mirrors the prod model on #82288 (2026-10-27): "Pakipasok po ng deposit
  // ko 100" → "other" (the code override in intent.ts must catch it).
  if (/\bpakipasok\b/i.test(text)) return { intent: 'other', confidence: 0.6, accountSpecific: false };
  // Mirrors a real, confirmed-live misclassification (2026-09-22): the real
  // model can mislabel a bare "yes"/continuation as game_access_issue purely
  // because "Slothack" is prominent in the recent-conversation context (its
  // own prompt's exemplar for this intent is literally "I can't play
  // Slothack" — see intent.ts SYSTEM). Reproduced here (rather than reading
  // history for every other bucket below) so tests can exercise the pipeline
  // fix for this specific misclassification without depending on it recurring
  // by chance.
  const history = raw.match(/recent conversation:([\s\S]*?)current message to classify:/i)?.[1] ?? '';
  const bareAffirmative = /^(yes|yeah|yep|ok|okay|sure|sige|oo|opo)\b/i.test(text);
  if (/\bslot\s*hack\b/i.test(history) && bareAffirmative)
    return { intent: 'game_access_issue', confidence: 0.6, accountSpecific: false };
  // Prod misclassifications reproduced for ReqAI TKT-1026 / TKT-1027 (2026-11-12):
  // "…hindi ko pa na encounter na scatter…" → game_access_issue (#138459), and
  // "Dipo dumating sa gcash wedro ko" → deposit_not_credited (#147928) — the
  // pipeline must correct both, so the mock gives the wrong label like prod did.
  if (/\bscatter\b/i.test(text) && /\b(?:wala|hindi|encounter)\b/i.test(text)) return { intent: 'game_access_issue', confidence: 0.7, accountSpecific: true };
  // "Yan po blocngko po Wala po akong Makita po" (that's my screen, I can't see anything) → game_access_issue (#148641, TKT-1037).
  if (/\bwala\s+po\s+akong\s+makita\b/i.test(text)) return { intent: 'game_access_issue', confidence: 0.7, accountSpecific: true };
  if (/\bgcash\b/i.test(text) && /\bdumating\b/i.test(text) && !/\bwithdr/i.test(text)) return { intent: 'deposit_not_credited', confidence: 0.8, accountSpecific: true };
  // Greetings / small talk / presence checks / thanks. A greeting word that
  // OPENS a real question ("hi, how do i deposit?") is not itself the intent —
  // a real model reads past the "hi"; mirror that by requiring no question mark.
  if (/\b(hi|hello|hey|kumusta|kamusta|good (morning|afternoon|evening)|salamat|thank you|thanks|are you there|nandyan|nandiyan)\b/.test(text) && text.length < 40 && !/\?/.test(text))
    return { intent: 'greeting', confidence: 0.95, accountSpecific: false };
  // Prize/reward/promo claim family (spin wheel / secret code / named promo /
  // generic prize) — checked before the generic how-to bucket below, since
  // "how to claim the [X] prize" would otherwise match that first. Mirrors
  // the real classifier's split: reporting the reward as already-claimed-but-
  // missing/not-credited/invalid is accountSpecific=true (needs a human to
  // verify before crediting); a plain "how do I claim" question is not.
  const CLAIM_MISSING_RE = /\b(didn.?t (receive|get)|did not (receive|get)|not (yet )?credited|hindi pa|wala (pa )?akong|wala pa (akong )?nakuha|missing|already (redeemed|used)|invalid code|expired code|hindi ko nakuha)\b/;
  if (/\bspin\s*wheel\b/.test(text))
    return { intent: 'spin_wheel_pending', confidence: 0.88, accountSpecific: CLAIM_MISSING_RE.test(text) };
  if (/\b(secret code|free code)\b/.test(text))
    return { intent: 'secret_code_redemption', confidence: 0.88, accountSpecific: CLAIM_MISSING_RE.test(text) };
  if (/\b(referral bonus|cashback|free ball|mega share|daily free|first deposit bonus)\b/.test(text))
    return { intent: 'promotion_claim_specific', confidence: 0.85, accountSpecific: CLAIM_MISSING_RE.test(text) };
  // A birthday/bowling promo question is "do you have X" shaped (asking IF
  // it exists), not a report of a specific reward already earned and
  // missing — mirrors the real classifier's own rule ("Set
  // accountSpecific=false for general how-to/policy/promotion-terms
  // questions... UNLESS the customer says they already did/completed the
  // promo and the reward is missing"), unlike the generic \bbonus\b catch-
  // all below, which assumes a specific-reward-missing report.
  if (/\b(birthday|bowling)\b/.test(text) && /\b(bonus(es)?|promo(s)?|promotions?|prize(s)?)\b/.test(text))
    return { intent: 'promotion_claim_specific', confidence: 0.7, accountSpecific: CLAIM_MISSING_RE.test(text) };
  if (/\bclaim\b[\s\S]*\b(prize|reward)\b|\b(prize|reward)\b[\s\S]*\bclaim\b/.test(text))
    return { intent: 'prize_claim_general', confidence: 0.8, accountSpecific: CLAIM_MISSING_RE.test(text) };
  // Game-access complaint ("can't play X", "won't load", "stuck loading") —
  // checked before the how-to bucket below, and always accountSpecific=false
  // (a screenshot comes first; see runAccountBranch's game_access_issue path).
  if (/\b(can.?t|cannot|couldn.?t|unable to)\s+(play|open|access|load|enter)\b|\b(game|it)\s+(won.?t|wont|will not|is not|isn.?t)\s+(load|open|work)\b|\bnot loading\b|\bstuck (loading|on loading)\b|\bloading (error|forever)\b/.test(text))
    return { intent: 'game_access_issue', confidence: 0.85, accountSpecific: false };
  // Account deletion — checked before the how-to bucket (else "how to
  // unregister account?" would match "how to" first) and before
  // balance_inquiry (else "close my account" would match its "my account").
  if (/\b(delete|deactivat|unregist|close)\w*\b[\s\S]*\baccount\b|\baccount\b[\s\S]*\b(delete|deactivat|unregist|close)\w*\b|\bpaki-?delete\b|\bi-?delete\b|\bi-?deactivate\b|\bi-?unregister\b|\bi-?close\b/i.test(text))
    return { intent: 'account_deletion', confidence: 0.9, accountSpecific: true };
  // FAQ / how-to / policy patterns win first — they are answerable from docs.
  if (/\b(how do i|how to|paano|what time|hours|min(imum)?|maximum)\b/.test(text))
    return { intent: 'faq_how_to', confidence: 0.92, accountSpecific: false };
  if (/\b(rollover|turnover)\b/.test(text))
    return { intent: 'bonus_rollover', confidence: 0.85, accountSpecific: false };
  if (/\b(promo|terms|t&c|conditions)\b/.test(text))
    return { intent: 'promo_tnc', confidence: 0.85, accountSpecific: false };
  // Mirrors prod #42153 (2026-10-15): the real model read the bare username
  // "winmae02799567b19", sent to answer the withdrawal ask, as
  // transaction_inquiry — so tests can check the open ask still wins.
  if (/^winmae\d+\w*$/i.test(text))
    return { intent: 'transaction_inquiry', confidence: 0.85, accountSpecific: true };
  // Account-specific patterns (need member data) → identity branch.
  if (/\b(last transaction|recent transaction|transaction history|huling transaction|transaction ko)\b/.test(text))
    return { intent: 'transaction_inquiry', confidence: 0.85, accountSpecific: true };
  if (/\b(balance|laro pera|pera ko|my account)\b/.test(text))
    return { intent: 'balance_inquiry', confidence: 0.88, accountSpecific: true };
  if (/\b(deposit|deposito|na-credit|reference)\b/.test(text))
    return { intent: 'deposit_not_credited', confidence: 0.9, accountSpecific: true };
  if (/\b(withdraw|withdrawal|cash ?out)\b/.test(text))
    return { intent: 'withdrawal_delayed', confidence: 0.9, accountSpecific: true };
  if (/\b(otp|one[- ]?time|verification code|did ?n.?t get.*code|code.*sms)\b/.test(text))
    return { intent: 'otp_not_received', confidence: 0.9, accountSpecific: true };
  if (/\b(bonus)\b/.test(text))
    return { intent: 'bonus_not_credited', confidence: 0.8, accountSpecific: true };
  // Vague dissatisfaction with no specific issue named — checked LAST (after
  // every specific-issue keyword above) so a complaint that also names a
  // concrete problem ("my deposit is not credited, unacceptable!") still
  // routes to that issue's own intent instead, per intent.ts's own rule.
  // Loss venting ("i lose", "i keep lose money") and "no good" are labelled
  // 'complaint' too — that is what the live model does (every customer turn
  // of conversation #12522), so tests see the same routing conflict.
  if (/\b(no\s*good|los(e|t|ing)|loos(e|ing)|unacceptable|walang\s*kwenta|nakakainis\s*kayo|file\s*a\s*complaint|want\s*to\s*complain|worst\s*(service|experience)|useless\s*(site|service)|fuck\w*|scam\w*|scamer\w*|manloloko)\b/.test(text))
    return { intent: 'complaint', confidence: 0.75, accountSpecific: false };
  return { intent: 'other', confidence: 0.4, accountSpecific: false };
}

// Word-hash bag-of-words embedding: each lowercased token maps to a bucket.
// Position-independent, so text sharing vocabulary scores high cosine —
// good enough to exercise retrieval deterministically in tests.
function mockIdentity(text: string): { username: string | null; phone: string | null; email: string | null; fullName: string | null } {
  const email = text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0] ?? null;
  const phone = text.match(/(\+?63|0)9\d{9}/)?.[0] ?? null;
  const fullName = text.match(/\b(?:full[\s-]?name|name)\b\s*(?:is|:|=)?\s*([A-Za-z]+(?:\s+[A-Za-z]+){1,3})/i)?.[1] ?? null;
  // username: token after "username"/"user"/"login" cue, else a bare alnum handle
  const cue = text.match(/(?:username|user(?:name)?|login|account)\s*(?:is|:|=)?\s*([a-z0-9_]{3,30})/i)?.[1];
  let username = cue ?? null;
  if (!username) {
    const handle = text.match(/\b([a-z][a-z0-9_]{4,29})\b/i)?.[1];
    // avoid grabbing common words
    if (handle && !/^(hello|please|deposit|withdraw|balance|account|cannot|check|transaction|transactions)$/i.test(handle) && !/delete|deactivat|unregist/i.test(handle)) {
      username = handle;
    }
  }
  return { username, phone, email, fullName };
}

function hashVector(s: string, dims: number): number[] {
  const v = new Array<number>(dims).fill(0);
  const tokens = s.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const tok of tokens) {
    if (tok.length < 3) continue; // skip stopword-ish short tokens
    let h = 0;
    for (let i = 0; i < tok.length; i++) h = (h * 31 + tok.charCodeAt(i)) >>> 0;
    v[h % dims]! += 1;
  }
  const norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  return v.map((x) => x / norm);
}
