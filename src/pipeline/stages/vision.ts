import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';
import { logger } from '../../lib/logger.js';

// Read a customer-sent image (deposit slip, GCash receipt, error screen) and
// return a plain-text description + extracted details, so the rest of the
// pipeline (intent / risk / RAG) can run on it. Best-effort: returns '' if the
// active provider has no vision model or the call fails.
const PROMPT =
  'A customer of an online casino sent this image to support. Describe what it shows ' +
  '(e.g. a deposit/withdrawal receipt, payment app screenshot, game error, ID document) ' +
  'and extract any useful details: amounts, currency, reference/transaction numbers, ' +
  'dates, error messages, account/username. Reply in 1-3 short sentences. ' +
  // A deposit check needs to tell GCash's transaction-history "Transaction
  // Details" view from the full Inbox receipt (owner 2026-10-13); without the
  // title both read as "a transaction receipt".
  'For a payment-app screen, quote its screen title/header and its main status or confirmation line EXACTLY ' +
  '(e.g. Screen title: "Transaction Details"; Status: "Successful Payment via QR"), and say if no recipient name is shown. ' +
  // Which wallet it is picks the one "how to get receipt" guide the member
  // gets (QA 2026-10-14: a GCash screen also got the PayMaya guide).
  'Name the payment app or bank if the screen identifies it (e.g. "App: GCash", "App: Maya"). ' +
  // A phone's pull-down notification shade / banner is not the in-app receipt
  // (ReqAI TKT-0851 / #130376: read as "payment notification/receipt").
  'If the image is the phone\'s notification shade or a notification banner/pop-up (status bar, quick-settings toggles, lock screen) rather than a screen inside the payment app, say exactly "Phone notification banner". ' +
  // Which casino site the screen belongs to (ReqAI TKT-0512 re-test #93242: a
  // YESPH history in a WINMAYA chat was described as "the casino app itself",
  // so the platform question never fired).
  'For a casino site or app screen, name the site/brand shown in its logo, header or URL (e.g. "Site: YESPH", "Site: WINMAYA"); write "Site: unknown" if no name is visible. ' +
  // The customer sends their OWN phone/username/email as a screenshot when
  // support asks for them (e.g. a Forgot Password screen with the number typed
  // in). The old "don't repeat sensitive numbers" line made the model write
  // "a phone number is shown" with no digits, so KYC never got the number
  // (owner report 2026-09-29). Transcribe those in full; keep masking only
  // government ID and card numbers.
  'If a phone/mobile number, username, or email is visible, TRANSCRIBE it EXACTLY, digit for digit, ' +
  'as "Phone number shown: <digits>" (the customer is sending their own details so support can verify them). ' +
  'If it contains government ID or bank/card numbers, note that without repeating the full number. ' +
  // The username typed on the site's LOGIN screen (owner 2026-10-29, #82358
  // ROLLPH: "a phone number field with 09…" — it was the username field, and
  // the bot asked for the username again). The person-icon field is the username.
  'On a casino LOGIN screen, write the value in the username/account field (person icon) as "Username field: <value>", ' +
  'even when it is all digits and even when the page also offers a "Login with Phone Number" link — write exactly "Username field:", never "Username/phone number field:"; ' +
  'use "Phone number field: <digits>" only for a field with a phone icon or +63 prefix. ' +
  // A login screen shows the typed password when the eye icon is on (owner
  // screenshot 2026-10-21, #51040: the password was copied into the stored
  // description, which agents read). Never transcribe it.
  'NEVER transcribe a password, PIN or OTP field — write "a password is shown" instead.';

// Caption a KNOWLEDGE screenshot (template guide) at ingest time, from raw
// bytes. Captures on-screen text/steps/buttons/status messages so the AI knows
// what the picture shows — enabling it to explain its own screenshots and to
// retrieve the right scenario. Best-effort: '' if no vision model / on failure.
const CAPTION_PROMPT =
  'This is a customer-service GUIDE screenshot from an online gaming brand (e.g. a how-to ' +
  'with arrows/steps, a promo banner, or a Telegram/app screen). Describe what it shows for ' +
  'a support agent: the steps/buttons shown, and TRANSCRIBE any visible on-screen text, labels, ' +
  'and status messages (e.g. "Not following", "Get Code", "Register", error text). 2-5 sentences. ' +
  'Do not invent anything not visible.';

export async function describeImageData(mime: string, bytes: Buffer): Promise<string> {
  const provider = llm();
  if (typeof provider.describeImage !== 'function') return '';
  try {
    const dataUrl = `data:${mime};base64,${bytes.toString('base64')}`;
    const r = await provider.describeImage({ url: dataUrl, prompt: CAPTION_PROMPT });
    return (r.text ?? '').trim().slice(0, 1200);
  } catch (err) {
    logger.warn({ err: String(err) }, 'vision: describeImageData (caption) failed');
    return '';
  }
}

// The prompt says never to transcribe a password, but the model still did now
// and then (2026-10-21, a login screenshot: 'a password filled with "…"'). The
// description is stored and shown to agents, so hide it in code as well: a
// quoted value, a "Password: …" value, or a bare value with a digit, right
// after password / passcode / PIN. "password shown: X" and "password field
// showing “X”" too (2026-10-29: two stored descriptions kept the password).
const SECRET_KW = String.raw`\b(pass\s*word|passcode|pin)\b`;
export function scrubSecrets(desc: string): string {
  return desc
    // Wrapped: "…", “…”, '…', `…`, (…), **…**, (**…**) — only right after the
    // field ("password: …", "password field filled with …", "password as …"),
    // never a button label or message further on; "… and “B”" too (the
    // password is the second value of "username/password fields filled with “A” and “B”").
    .replace(new RegExp(SECRET_KW + String.raw`((?:\s*(?:fields?|box|input))?(?:\s*(?::|=|is|are|as|shows?|showing|displayed|shown(?:\s+as)?|reads|contains?|filled(?:\s+in)?\s+with|entered(?:\s+as)?|typed(?:\s+as)?|visible|\(eye\s+on\)))*\s*)(\(\*\*|\*\*|\(|["“”'‘’\x60])([^"“”'‘’\x60()*\n]{1,64})(\*\*\)|\*\*|\)|["“”'‘’\x60])((?:\s*(?:and|,|\/)\s*(?:\(\*\*|\*\*|\(|["“”'‘’\x60])[^"“”'‘’\x60()*\n]{1,64}(?:\*\*\)|\*\*|\)|["“”'‘’\x60]))*)`, 'gi'), (_m, kw, mid, q1, _v, q2, more: string) => `${kw}${mid}${q1}[hidden]${q2}${more.replace(/(["“”'‘’\x60(*]+)[^"“”'‘’\x60()*\n]{1,64}(["“”'‘’\x60)*]+)/g, '$1[hidden]$2')}`)
    .replace(new RegExp(SECRET_KW + String.raw`(\s*(?:field)?\s*(?:(?:is\s+)?(?:shown|showing|displayed|visible|typed|entered)\s*)?(?::|=|with|filled\s+with|containing|contains|reading|reads)\s*)(?!\[hidden\])([^\s,;"“”']{3,64})`, 'gi'), (_m, kw, sep) => `${kw}${sep}[hidden]`)
    .replace(new RegExp(SECRET_KW + String.raw`(\s+)(?=[^\s,;.]*\d)(?!\[hidden\])([^\s,;"“”']{4,64})`, 'gi'), (_m, kw, sp) => `${kw}${sp}[hidden]`);
}

const MT_DEMO_LOGIN_PROMPT = ' If the screenshot visibly shows a MetaTrader login dialog with the Server field set to MetaQuotes-Demo and a clearly readable numeric Login field, start with two plain text lines: "MetaTrader Login ID: <visible digits>" and "MetaTrader Server: MetaQuotes-Demo". Add "MetaTrader Login Status: Invalid account" on a third line only if the journal visibly reports Invalid account for that same login. Do not guess missing values. Then describe the rest of the screenshot.';

export async function describeImage(conversationId: number, url: string, readMtLogin = false): Promise<string> {
  const provider = llm();
  if (typeof provider.describeImage !== 'function') {
    logger.info('vision: active LLM provider has no image support; skipping');
    return '';
  }
  try {
    const r = await provider.describeImage({ url, prompt: readMtLogin ? PROMPT + MT_DEMO_LOGIN_PROMPT : PROMPT });
    await recordLlmCall({ conversationId, stage: 'vision', model: r.model, usage: r.usage });
    return scrubSecrets((r.text ?? '').trim()).slice(0, 2000);
  } catch (err) {
    logger.warn({ err: String(err) }, 'vision: describeImage failed');
    return '';
  }
}

// Missing WD (owner flow 2026-10-07): read the AMOUNT off the transfer receipt
// Payment attached to the ticket, so code — not the model — decides whether it
// matches the member's withdrawal before the AI sends it. Null amount = could
// not read it (no vision model, blank, not a receipt) → a teammate checks.
const RECEIPT_PROMPT =
  'This image should be a payout / e-wallet transfer receipt (GCash, Maya, bank) for a withdrawal. ' +
  'Reply with ONLY a JSON object: {"isReceipt": true|false, "amount": <the transferred amount as a number, no currency, or null>, ' +
  '"status": "<status text shown, e.g. Successful>", "reference": "<reference number or null>"}. ' +
  'Use the main sent/transferred amount, not a fee or balance. Do not guess: null if not clearly visible.';

export function parseReceiptReading(text: string): { isReceipt: boolean; amount: number | null; status: string | null; reference: string | null } {
  const empty = { isReceipt: false, amount: null, status: null, reference: null };
  const m = (text ?? '').match(/\{[\s\S]*\}/);
  if (!m) return empty;
  try {
    const j = JSON.parse(m[0]);
    const raw = typeof j.amount === 'string' ? Number(j.amount.replace(/[^\d.]/g, '')) : Number(j.amount);
    return {
      isReceipt: j.isReceipt === true,
      amount: j.amount != null && Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) / 100 : null,
      status: j.status ? String(j.status).slice(0, 60) : null,
      reference: j.reference ? String(j.reference).slice(0, 60) : null,
    };
  } catch { return empty; }
}

export async function readReceiptAmount(conversationId: number, mime: string, bytes: Buffer): Promise<ReturnType<typeof parseReceiptReading>> {
  const provider = llm();
  if (typeof provider.describeImage !== 'function') return parseReceiptReading('');
  try {
    const r = await provider.describeImage({ url: `data:${mime};base64,${bytes.toString('base64')}`, prompt: RECEIPT_PROMPT });
    await recordLlmCall({ conversationId, stage: 'vision', model: r.model, usage: r.usage });
    return parseReceiptReading(r.text ?? '');
  } catch (err) {
    logger.warn({ err: String(err) }, 'vision: readReceiptAmount failed');
    return parseReceiptReading('');
  }
}

// A payment-app screen that reads "failed" (ReqAI TKT-0588): the general
// description sometimes keeps only the status and drops the line that says
// nothing was taken ("No amount was deducted from your GCash wallet"). This
// copies the screen's status and message text verbatim; code decides
// (receiptShowsFailedNoDeduction), never the model. Empty on any failure.
const PAYMENT_MESSAGE_PROMPT =
  'This is a screenshot from a payment app (GCash, Maya, a bank). Copy, word for word, the status and every message / notice text ' +
  'shown on the screen (titles, pop-ups, error or info lines). Do not summarize, explain or guess; leave out amounts, names and numbers. ' +
  'Reply with ONLY JSON: {"status": "<status text as shown or null>", "messages": ["<text as shown>", ...]}';
export function parsePaymentMessage(text: string): string {
  const m = (text ?? '').match(/\{[\s\S]*\}/);
  if (!m) return '';
  try {
    const j = JSON.parse(m[0]);
    const parts = [j.status, ...(Array.isArray(j.messages) ? j.messages : [])].filter((x) => typeof x === 'string' && x.trim());
    return parts.map((x: string) => x.trim().slice(0, 300)).join(' | ').slice(0, 1200);
  } catch { return ''; }
}
export async function readPaymentScreenMessage(conversationId: number, url: string): Promise<string> {
  const provider = llm();
  if (typeof provider.describeImage !== 'function') return '';
  try {
    const r = await provider.describeImage({ url, prompt: PAYMENT_MESSAGE_PROMPT });
    await recordLlmCall({ conversationId, stage: 'vision', model: r.model, usage: r.usage });
    return parsePaymentMessage(r.text ?? '');
  } catch (err) {
    logger.warn({ err: String(err) }, 'vision: readPaymentScreenMessage failed');
    return '';
  }
}

// The casino SITE's own Transaction History screenshot (owner 2026-10-20): its
// Deposit / Withdraw rows top-to-bottom (newest first on the site), each with
// status, amount and date/time, so code can answer "already completed" from
// what the member shows. Promotions/bonus rows are left out. Empty on any
// failure → the normal flows handle the image.
const SITE_HISTORY_PROMPT =
  'Is this the Transaction History page of an online casino WEBSITE/app (rows like "Deposit", "Withdraw", "Promotion" with a status ' +
  'badge such as Completed / Processing / Pending / Timeout / Failed, an amount and a date)? ' +
  'Reply with ONLY JSON: {"isSiteHistory": true|false, "rows": [{"type": "deposit"|"withdraw", "status": "<badge text>", "amount": <number or null>, "datetime": "<as shown or null>"}]} — ' +
  'rows in the order shown TOP to BOTTOM, ONLY Deposit and Withdraw rows (skip Promotion/Bonus/Rebate rows). Amount without sign or currency. Do not guess.';

export interface SiteHistoryRow { type: 'deposit' | 'withdraw'; status: string; amount: number | null; datetime: string | null }
export function parseSiteHistory(text: string): { isSiteHistory: boolean; rows: SiteHistoryRow[] } {
  const m = (text ?? '').match(/\{[\s\S]*\}/);
  if (!m) return { isSiteHistory: false, rows: [] };
  try {
    const j = JSON.parse(m[0]);
    const rows: SiteHistoryRow[] = (Array.isArray(j.rows) ? j.rows : [])
      .filter((r: any) => r && (r.type === 'deposit' || r.type === 'withdraw') && typeof r.status === 'string')
      .map((r: any) => {
        const n = typeof r.amount === 'string' ? Number(r.amount.replace(/[^\d.]/g, '')) : Number(r.amount);
        return { type: r.type, status: String(r.status).slice(0, 30), amount: Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null, datetime: r.datetime ? String(r.datetime).slice(0, 30) : null };
      });
    return { isSiteHistory: j.isSiteHistory === true, rows };
  } catch { return { isSiteHistory: false, rows: [] }; }
}
export async function readSiteHistory(conversationId: number, url: string): Promise<{ isSiteHistory: boolean; rows: SiteHistoryRow[] }> {
  const provider = llm();
  if (typeof provider.describeImage !== 'function') return { isSiteHistory: false, rows: [] };
  try {
    const r = await provider.describeImage({ url, prompt: SITE_HISTORY_PROMPT });
    await recordLlmCall({ conversationId, stage: 'vision', model: r.model, usage: r.usage });
    return parseSiteHistory(r.text ?? '');
  } catch (err) {
    logger.warn({ err: String(err) }, 'vision: readSiteHistory failed');
    return { isSiteHistory: false, rows: [] };
  }
}
