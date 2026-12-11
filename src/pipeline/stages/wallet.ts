// Which e-wallet app a screenshot is from — pure helpers, no imports, so the
// deposit check and the receipt extractor can share them without a cycle.

/** The e-wallet app a screenshot is from, read from the image description in
 *  code (owner 2026-10-29, #87666 BAYPH: a GCash Transaction History screen —
 *  "As of Oct 29, 2026", "Pay via Scanned QR", "Cashin from PayMongo" — was
 *  called "PayMaya/PayMongo", so the member got the PayMaya receipt guide).
 *  The image reader names this layout GCash or Maya at random on prod (13 vs
 *  10 of 59); it is GCash's history (bottom bar Home / Inbox / QR /
 *  Transactions / Profile). A name inside "Cashin from <X>" is where the
 *  money came from (Maya Bank, PayMongo), never the app. Returns null when
 *  the description doesn't settle it.
 *  False trigger: a Maya screen described with these exact GCash phrases —
 *  none seen on prod; the member naming their wallet still wins (receiptWallet). */
export function gcashHistoryLayout(description: string | null | undefined): boolean {
  return /\bas of [A-Z][a-z]{2,8}\.? \d{1,2}, \d{4}\b|\bpay via scanned qr\b/i.test(description || '');
}
export function screenWallet(description: string | null | undefined): 'GCash' | 'Maya' | null {
  const d = (description || '')
    .replace(/cash-?\s?in\s+from\s+[^,.;:”"\n)]+/gi, ' ')
    .replace(/\bpay\s?mongo\b/gi, ' ');
  if (gcashHistoryLayout(description)) return 'GCash';
  const g = /\bg-?\s?cash\b/i.test(d), m = /\b(pay\s?)?maya\b(?!\s+bank)/i.test(d);
  return g !== m ? (g ? 'GCash' : 'Maya') : null;
}
