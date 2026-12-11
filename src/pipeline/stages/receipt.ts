import { llm } from '../../llm/index.js';
import { gcashHistoryLayout } from './wallet.js';
import { recordLlmCall } from '../../llm/budget.js';

// Extraction ONLY — the pipeline decides what to do with these fields, and
// the customer confirms them before anything downstream trusts them. Runs on
// the vision stage's free-text description (describeImage), not on the raw
// image, so no provider/schema changes were needed there.
export interface ReceiptDetails {
  isReceipt: boolean;
  transactionRef?: string;
  amount?: string;
  currency?: string;
  method?: string; // e.g. "GCash", "Maya", "Bank Transfer"
  // Which way the money moved on the screen shown, and who the other party
  // was. Not a validity judgment — a "sent" screenshot can be perfectly good
  // deposit proof (e.g. a PH agent-deposit flow: player sends to the
  // operator's collection number). This is surfaced to the human agent so
  // THEY can cross-check the counterparty against the BO before crediting,
  // the same way every other receipt field here is AI-read/human-verified.
  direction?: 'sent' | 'received';
  counterparty?: string; // name, phone, or account shown as the other party
  // When the payment was made, read in code from the screen text (ISO, Manila
  // time) — matches the receipt to the BO deposit requested near it (TKT-0643).
  paidAt?: string;
  // The e-wallet app's transaction-HISTORY detail view (GCash "Transaction
  // Details": "Payment to X" + amount + date + ref only), as opposed to the
  // full receipt (GCash Inbox "Successful Payment via QR" / "Express Send
  // Notification", the Maya receipt). Not deposit proof for PH CS — the
  // member is sent the how-to-get-receipt guides (owner 2026-10-13).
  historyScreen?: boolean;
  // The status the CASINO SITE's own Transaction History shows for a deposit
  // ("Timeout", "Pending", "Success", "Failed"…), as written; undefined for a
  // payment-app screen. A "Timeout" means the deposit request — and the QR
  // code generated for it — expired (owner 2026-10-15, see siteDepositTimedOut).
  siteDepositStatus?: string;
}

const SCHEMA = {
  type: 'object',
  properties: {
    isReceipt: { type: 'boolean' },
    transactionRef: { type: ['string', 'null'] },
    amount: { type: ['string', 'null'] },
    currency: { type: ['string', 'null'] },
    method: { type: ['string', 'null'] },
    direction: { type: ['string', 'null'], enum: ['sent', 'received', null] },
    counterparty: { type: ['string', 'null'] },
    historyScreen: { type: 'boolean' },
    siteDepositStatus: { type: ['string', 'null'] },
  },
  required: ['isReceipt', 'transactionRef', 'amount', 'currency', 'method', 'direction', 'counterparty', 'historyScreen', 'siteDepositStatus'],
};

const SYSTEM =
  'You are given a short description of an image a customer sent to an online casino\'s ' +
  'support chat. Decide whether it shows a PAYMENT/TRANSACTION receipt or confirmation ' +
  'screen (e.g. a GCash/Maya/bank transfer receipt, a deposit or withdrawal confirmation) ' +
  'as opposed to something else (a game error, an ID document, a promo banner, an app screen). ' +
  'Set isReceipt accordingly. If it IS a receipt, extract: the transaction/reference number ' +
  '(transactionRef), the amount shown (amount, as written, e.g. "1,500.00"), the currency if ' +
  'shown (currency, e.g. "PHP"), the payment method/app (method, e.g. "GCash", "Maya", ' +
  '"Bank Transfer"), the direction of the money movement as shown on screen (direction: ' +
  '"sent" if the screen shows money LEAVING the screenshot owner\'s account, e.g. "Sent money ' +
  'to", "You sent", a leading "-"; "received" if money is ARRIVING, e.g. "Received money ' +
  'from", "You received", a leading "+"), and the other party named on screen (counterparty: ' +
  'the name, phone number, or account the money was sent to or received from). Return null for ' +
  'any field not clearly present. Never invent a value that is not in the description. ' +
  'Set historyScreen=true also for an inbox / notifications LIST that shows several transactions (not one opened receipt). ' +
  'Set historyScreen=true ONLY when the description shows the payment app\'s transaction-HISTORY ' +
  'detail view rather than the full receipt: e.g. a screen titled "Transaction Details" that just ' +
  'lists "Payment to <X>" / "Send to <X>", Amount, Date & Time and Reference Number, with no ' +
  'confirmation message. A full receipt has a confirmation line such as "Successful Payment via QR", ' +
  '"Express Send Notification", "You have paid/sent PHP X via GCash to <name>", "Sent via GCash", ' +
  'or the Maya/bank success receipt — those are historyScreen=false. Maya\'s "Purchased from" screen ' +
  '(amount, merchant, Reference ID / Payment ID) is ALWAYS its full receipt: historyScreen=false; its transactionRef is ' +
  'the "Reference ID" (never the "Payment ID"). If unsure, false. ' +
  'Set siteDepositStatus ONLY when the image is the CASINO WEBSITE\'s own transaction/deposit ' +
  'history (not a GCash/Maya/bank app) and it shows a DEPOSIT with a status label: return that ' +
  'label as written (e.g. "Timeout", "Pending", "Success", "Failed"). Otherwise null.';

/** A GCash / wallet INBOX or NOTIFICATIONS LIST with several transactions — not
 *  one receipt (ReqAI TKT-0561 / TKT-0562: accepted with only an amount). */
export function isNotificationsList(description: string | null | undefined): boolean {
  const d = description ?? '';
  return /\b(?:inbox|notifications?)\s*(?:\/\s*notifications?)?\s+(?:screen|list|page|tab)\b/i.test(d)
    && /\b(?:transaction\s+(?:messages|alerts|notifications|entries|list)|multiple|several|list\s+of|alerts,?\s+including|messages?\s+(?:list|including))\b/i.test(d)
    && !/\bsuccessful\s+payment\s+via\s+qr\b[^.]{0,40}\bref(?:erence)?\.?\s*(?:no|number)/i.test(d);
}
/** GCash's "Payment to Bancnet P2M Send" view — the Transaction Details
 *  (history) screen the owner rejects as a deposit receipt (2026-10-13). Read in
 *  code: the model called it a receipt in ReqAI TKT-0871 / #109785 and
 *  TKT-0878 / #122655, and the read-back + teammate handoff followed. */
export function isBancnetP2mView(description: string | null | undefined): boolean {
  return /\bbancnet\s*p2m\b/i.test(description ?? '');
}
/** The phone's notification shade / banner, not the in-app receipt (TKT-0851). */
export function isPhoneNotificationBanner(description: string | null | undefined): boolean {
  return /\bphone\s+notification\s+banner\b|\bnotification\s+(?:shade|panel|drawer)\b|\bpull-?down\s+notification|\block\s*screen\s+notification/i.test(description ?? '');
}
/** Maya's "Purchased from" receipt screen, from the image description. */
export function isMayaPurchasedFrom(description: string | null | undefined): boolean {
  const d = description ?? '';
  return /purchased\s+from/i.test(d) && /\b(pay)?maya\b/i.test(d);
}

export { gcashHistoryLayout, screenWallet } from './wallet.js';

const MON: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/** The payment time on a GCash / Maya receipt description → ISO (Asia/Manila,
 *  UTC+8): "11-01-26 06:11:55 PM" (GCash, month-day-year) or "Oct 29, 2026,
 *  6:04 AM". Null when absent, unparsable, older than 7 days or in the future
 *  (a misread date must never block a match). */
export function receiptPaidAt(desc: string | null | undefined, now = Date.now()): string | null {
  const t = receiptTimeMs(desc);
  if (t == null || t > now + 3_600_000 || now - t > 7 * 86_400_000) return null;
  return new Date(t).toISOString();
}
/** The receipt's payment date when it is older than `days` (the BO deposit
 *  match only looks that far back) → "Oct 19, 2026"; else null. A receipt
 *  dated weeks ago can't be verified here (ReqAI TKT-0984 / #142346: an
 *  October 19 receipt was read back and checked against this week's BO
 *  deposits) → a teammate investigates. Future / over a year old → null. */
export function receiptDateTooOld(desc: string | null | undefined, days: number, now = Date.now()): string | null {
  const t = receiptTimeMs(desc);
  if (t == null || t > now + 3_600_000 || now - t <= days * 86_400_000 || now - t > 400 * 86_400_000) return null;
  return new Date(t + 8 * 3_600_000).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
}
function receiptTimeMs(desc: string | null | undefined): number | null {
  const d = (desc || '').replace(/\*\*/g, '');
  let y: number, mo: number, da: number, h: number, mi: number, ap: string;
  let m = d.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{2}|\d{4})[ ,]+(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)\b/i);
  if (m) { mo = +m[1]!; da = +m[2]!; y = m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!; h = +m[4]!; mi = +m[5]!; ap = m[6]!; }
  else {
    m = d.match(/\b([A-Z][a-z]{2})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4}),?\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)\b/i);
    if (!m || !MON[m[1]!.toLowerCase()]) return null;
    mo = MON[m[1]!.toLowerCase()]!; da = +m[2]!; y = +m[3]!; h = +m[4]!; mi = +m[5]!; ap = m[6]!;
  }
  if (mo < 1 || mo > 12 || da < 1 || da > 31 || h < 1 || h > 12 || mi > 59) return null;
  const h24 = (h % 12) + (/pm/i.test(ap) ? 12 : 0);
  const t = Date.UTC(y, mo - 1, da, h24 - 8, mi);
  return Number.isNaN(t) ? null : t;
}

/** The QR / invoice page shown BEFORE paying ("Use your Bank or e-Wallet's App
 *  to scan QR code", "Please pay this invoice only once") is not a receipt
 *  (ReqAI TKT-0637 / #85238: read back as one, YES → "deposit processing").
 *  Decided in code, over the model's isReceipt. A paid screen (successful /
 *  you have paid / sent via) is never matched. */
export function isUnpaidQrInvoice(desc: string | null | undefined): boolean {
  const d = desc || '';
  return /pay\s+this\s+invoice|use\s+your\s+bank\s+or\s+e-?\s?wallet.{0,4}s?\s+app\s+to\s+scan|scan\s+(?:the\s+|this\s+)?qr\s+code\s+to\s+pay|payment\s+qr\b|qr\s*\/\s*invoice|qr\s*ph\s+payment\b|securely\s+complete\s+the\s+payment|open\s+in\s+g\s?cash|amount\s+due\b|use\s+this\s+qr\s+code\s+only\s+once/i.test(d)
    && !/\b(successful(?:ly)?|you\s+have\s+paid|payment\s+successful|sent\s+via|paid\s+to)\b/i.test(d);
}
export async function extractReceiptDetails(
  conversationId: number,
  imageDescription: string,
): Promise<ReceiptDetails> {
  const r = await llm().classify<{
    isReceipt: boolean;
    transactionRef: string | null;
    amount: string | null;
    currency: string | null;
    method: string | null;
    direction: 'sent' | 'received' | null;
    counterparty: string | null;
    historyScreen?: boolean;
    siteDepositStatus?: string | null;
  }>({
    system: SYSTEM,
    user: imageDescription,
    schemaName: 'receipt_extract',
    schema: SCHEMA,
  });
  await recordLlmCall({ conversationId, stage: 'receipt_extract', model: r.model, usage: r.usage });
  return {
    isReceipt: r.data.isReceipt && !isUnpaidQrInvoice(imageDescription),
    paidAt: receiptPaidAt(imageDescription) ?? undefined,
    transactionRef: r.data.transactionRef ?? undefined,
    // "- ₱200.00" on Maya/GCash = money sent; the amount itself has no sign.
    amount: r.data.amount ? r.data.amount.replace(/^\s*[-−–]\s*/, '') : undefined,
    currency: r.data.currency ?? undefined,
    // GCash's history layout, read in code, wins over the model's guess (#87666).
    method: gcashHistoryLayout(imageDescription) ? 'GCash' : r.data.method ?? undefined,
    direction: r.data.direction ?? undefined,
    counterparty: r.data.counterparty ?? undefined,
    // Maya's "Purchased from" screen (amount, merchant, Reference ID, Payment
    // ID) IS its receipt — owner decision 2026-10-21; the model called it a
    // history screen 4 times out of 4 on staging and accepted it on prod.
    historyScreen: (r.data.historyScreen === true || isNotificationsList(imageDescription) || isBancnetP2mView(imageDescription) || isPhoneNotificationBanner(imageDescription)) && !isMayaPurchasedFrom(imageDescription),
    siteDepositStatus: r.data.siteDepositStatus ?? undefined,
  };
}
