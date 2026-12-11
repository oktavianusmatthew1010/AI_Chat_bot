import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = ''; // pglite in-memory for test. MUST be '' not `delete` —
// dotenv/config (imported inside config/env.ts) re-populates a DELETED key from .env
// the moment anything first imports env.ts, silently undoing the isolation and
// hitting production. An empty string survives: dotenv only fills in ABSENT keys.

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { upsertChunks } = await import('../../src/retrieval/pgvector.js');
const { resolveTemplateDelivery, isNearDuplicate } = await import('../../src/pipeline/stages/gate.js');

let marketId: number;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
});
afterAll(async () => {
  await (await db()).close();
});

// Regression for the 2026-08-25 incident: several brands sharing the EXACT
// SAME Codary heading text for their own per-brand variant of a page (e.g.
// every brand's own "how to register" flow) used to collapse into a single
// scenario object inside loadPage(), silently overwritten by whichever brand
// had the highest chunk id — a ProPH customer was shown RollPH's registration
// steps. resolveTemplateDelivery must key scenarios by (heading, company),
// never heading alone.
test('a heading shared by several brands never leaks a sibling brand\'s content', async () => {
  const HEADING_EN = 'HOW TO REGISTER — HOW TO REGISTER — ENG';
  const HEADING_TL = 'HOW TO REGISTER — HOW TO REGISTER — TAG';
  const SOURCE = 'codary:test-how-to-register';
  const brands = ['AlphaPH', 'BetaPH', 'GammaPH', 'DeltaPH', 'EpsilonPH'];

  // Insert in an order where the LAST-inserted brand (EpsilonPH) has the
  // highest chunk id — this is exactly the shape that triggered the bug.
  for (const brand of brands) {
    await upsertChunks(marketId, [
      { intent: null, lang: 'en', company: brand, heading: HEADING_EN, text: `Steps to register on ${brand}.`, sourceFile: SOURCE, category: 'template' },
      { intent: null, lang: 'tl', company: brand, heading: HEADING_TL, text: `Mga hakbang para mag-rehistro sa ${brand}.`, sourceFile: SOURCE, category: 'template' },
    ]);
  }

  for (const brand of brands) {
    const top = { source_file: SOURCE, heading: HEADING_EN, chunk_text: `Steps to register on ${brand}.`, company: brand };
    const delivery = await resolveTemplateDelivery(marketId, top, 'how do I register?', 'en');
    expect(delivery.text).toContain(brand);
    for (const other of brands) {
      if (other !== brand) expect(delivery.text).not.toContain(other);
    }
  }
});

// A page where every scenario is company=NULL (the overwhelming majority of
// content — ordinary shared promo/deposit pages) must be completely
// unaffected by the company-scoping filter.
test('a shared (company=NULL) multi-section page still advances sections normally', async () => {
  const SOURCE = 'codary:test-promo-page';
  await upsertChunks(marketId, [
    { intent: null, lang: 'en', company: null, heading: 'TEST PROMO — MEANING — ENG', text: 'This promo gives you free credit.', sourceFile: SOURCE, category: 'template' },
    { intent: null, lang: 'en', company: null, heading: 'TEST PROMO — HOW TO JOIN — ENG', text: 'To join, tap Claim on the promo page.', sourceFile: SOURCE, category: 'template' },
  ]);
  const top = { source_file: SOURCE, heading: 'TEST PROMO — MEANING — ENG', chunk_text: 'This promo gives you free credit.', company: null };
  // Simulate "yes"/"tell me more" after the teaser was already sent — should
  // advance to the next section rather than repeat it.
  const delivery = await resolveTemplateDelivery(marketId, top, 'yes', 'en', 'This promo gives you free credit.');
  expect(delivery.text).toContain('Claim');
});

// Regression for the 2026-08-28 incident: DOWNLOAD APP mixes untagged
// (company=NULL) ANDROID/IOS specifics with a Winmaya-tagged RE-CONFIRM
// DEVICE gate and DESKTOP/PC specific. A customer who already named their
// device in the question ("How can I download the Android app?") was still
// asked "which device?" because the company-scoping filter, when the top hit
// landed on the Winmaya-tagged gate, dropped the untagged ANDROID/IOS rows
// entirely — they no longer counted as valid specifics to match against.
test('naming the device up front answers directly even when the page mixes tagged and untagged rows', async () => {
  const SOURCE = 'codary:test-download-app';
  await upsertChunks(marketId, [
    { intent: null, lang: 'en', company: null, heading: 'DOWNLOAD APP — DOWNLOAD APP — ENG', text: 'Which device are you using?', sourceFile: SOURCE, category: 'template' },
    { intent: null, lang: 'en', company: null, heading: 'DOWNLOAD APP — ANDROID — ENG', text: 'Download the Android APK from our website.', sourceFile: SOURCE, category: 'template' },
    { intent: null, lang: 'en', company: null, heading: 'DOWNLOAD APP — IOS — ENG', text: 'Download the app from the App Store.', sourceFile: SOURCE, category: 'template' },
    { intent: null, lang: 'en', company: 'Winmaya', heading: 'DOWNLOAD APP — DOWNLOAD APP ON DESKTOP/PC — ENG', text: 'On desktop, visit our website directly.', sourceFile: SOURCE, category: 'template' },
    { intent: null, lang: 'en', company: 'Winmaya', heading: 'DOWNLOAD APP — HOW TO DOWNLOAD? (RE-CONFIRM DEVICE FIRST) — ENG', text: 'To better assist you, may we know what device you use — Android or iOS?', sourceFile: SOURCE, category: 'template' },
  ]);
  // Top hit lands on the Winmaya-tagged gate, as it does live when retrieval
  // scores the RE-CONFIRM template highest for a generic "how to download" query.
  const top = {
    source_file: SOURCE,
    heading: 'DOWNLOAD APP — HOW TO DOWNLOAD? (RE-CONFIRM DEVICE FIRST) — ENG',
    chunk_text: 'To better assist you, may we know what device you use — Android or iOS?',
    company: 'Winmaya',
  };
  const delivery = await resolveTemplateDelivery(marketId, top, 'How can I download the Android app?', 'en');
  expect(delivery.text).toContain('Android APK');
  expect(delivery.isGate).toBe(false);
});

// Same incident, follow-up turn: the customer replies to the gate question
// with just "android" (no other wording). Before the fix, resolveTemplateDelivery
// fell through to `chosen = gate` again — i.e. it handed back the EXACT gate
// text it had just sent, which then collided with the pipeline's own
// isNearDuplicate(templated, lastBot) check and got replaced by the generic
// "I've shared the details above..." filler instead of ever reaching the
// customer with an actual answer.
test('a bare one-word device reply after the gate resolves to the answer, not the same gate text again', async () => {
  const SOURCE = 'codary:test-download-app-followup';
  const GATE_TEXT = 'To better assist you, may we know what device you use — Android or iOS?';
  await upsertChunks(marketId, [
    { intent: null, lang: 'en', company: null, heading: 'DOWNLOAD APP — ANDROID — ENG', text: 'Download the Android APK from our website.', sourceFile: SOURCE, category: 'template' },
    { intent: null, lang: 'en', company: null, heading: 'DOWNLOAD APP — IOS — ENG', text: 'Download the app from the App Store.', sourceFile: SOURCE, category: 'template' },
    { intent: null, lang: 'en', company: 'Winmaya', heading: 'DOWNLOAD APP — DOWNLOAD APP ON DESKTOP/PC — ENG', text: 'On desktop, visit our website directly.', sourceFile: SOURCE, category: 'template' },
    { intent: null, lang: 'en', company: 'Winmaya', heading: 'DOWNLOAD APP — HOW TO DOWNLOAD? (RE-CONFIRM DEVICE FIRST) — ENG', text: GATE_TEXT, sourceFile: SOURCE, category: 'template' },
  ]);
  const top = {
    source_file: SOURCE,
    heading: 'DOWNLOAD APP — HOW TO DOWNLOAD? (RE-CONFIRM DEVICE FIRST) — ENG',
    chunk_text: GATE_TEXT,
    company: 'Winmaya',
  };
  const delivery = await resolveTemplateDelivery(marketId, top, 'android', 'en', GATE_TEXT);
  expect(delivery.text).toContain('Android APK');
  expect(delivery.isGate).toBe(false);
  expect(isNearDuplicate(delivery.text, GATE_TEXT)).toBe(false);
});
