// Regression suite for the AI CS bot.
//
//   npm run regress            # run every case
//   npm run regress -- deposit # only cases whose id starts with "deposit"
//
// Each case is a real customer message plus assertions about the reply. It runs
// through simulateReply — the SAME pipeline a live customer hits — against the
// per-market __sandbox__ conversation, so NOTHING is ever sent to a customer.
//
// Exit code is 0 only when every case passes AND at least MIN_CASES ran: a suite
// that checks nothing must fail loudly rather than look green.
import { readFileSync } from 'node:fs';
import { simulateReply, clearSandbox } from '../src/pipeline/simulate.js';

interface Case {
  id: string;
  message: string;
  expectAction: 'auto_send' | 'handoff';
  mustInclude?: string[];
  mustNotInclude?: string[];
  expectLang?: 'en' | 'tl' | null;
  note?: string;
  /** Messages sent BEFORE this one, to set up a multi-turn context. */
  context?: string[];
}

const MARKET = process.env.REGRESS_MARKET ?? 'PH';
const MIN_CASES = Number(process.env.REGRESS_MIN ?? 20);
const CASES_FILE = new URL('./regression-cases.json', import.meta.url);

const norm = (s: string): string => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();

interface Failure { id: string; message: string; reasons: string[]; got: string; note?: string }

async function main(): Promise<void> {
  const all = JSON.parse(readFileSync(CASES_FILE, 'utf8')) as Case[];
  const filter = process.argv[2];
  const cases = filter ? all.filter((c) => c.id.startsWith(filter)) : all;

  if (cases.length === 0) {
    console.error(`\n✖ FAIL: 0 cases selected${filter ? ` for filter "${filter}"` : ''}. A suite that checks nothing is a failure, not a pass.`);
    process.exit(2);
  }
  if (!filter && cases.length < MIN_CASES) {
    console.error(`\n✖ FAIL: only ${cases.length} cases in the corpus, expected at least ${MIN_CASES}. Did the corpus file get truncated?`);
    process.exit(2);
  }

  console.log(`\nRegression suite — market ${MARKET}, ${cases.length} case(s)${filter ? ` (filter "${filter}")` : ''}`);
  console.log('Nothing is sent to any customer: every case runs on the dry-run path.\n');

  const failures: Failure[] = [];
  let pass = 0;

  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]!;
    await clearSandbox(MARKET);
    // Replay any set-up turns first so follow-up cases have real context.
    for (const prior of c.context ?? []) await simulateReply(MARKET, prior);

    let reply = '';
    let action = '';
    let lang = '';
    const reasons: string[] = [];
    try {
      const r = await simulateReply(MARKET, c.message);
      reply = r.reply || '';
      action = r.action;
      lang = r.lang;
    } catch (err) {
      reasons.push(`threw: ${String(err).slice(0, 120)}`);
    }

    const body = norm(reply);
    if (!reasons.length) {
      if (action !== c.expectAction) reasons.push(`action was "${action}", expected "${c.expectAction}"`);
      for (const need of c.mustInclude ?? []) {
        if (!body.includes(norm(need))) reasons.push(`missing "${need}"`);
      }
      for (const banned of c.mustNotInclude ?? []) {
        if (body.includes(norm(banned))) reasons.push(`must NOT contain "${banned}"`);
      }
      if (c.expectLang && lang !== c.expectLang) reasons.push(`language was "${lang}", expected "${c.expectLang}"`);
    }

    if (reasons.length) {
      failures.push({ id: c.id, message: c.message, reasons, got: reply.replace(/\s+/g, ' ').slice(0, 160), note: c.note });
      process.stdout.write('✖');
    } else {
      pass += 1;
      process.stdout.write('·');
    }
    if ((i + 1) % 50 === 0) process.stdout.write(`  ${i + 1}\n`);
  }

  console.log(`\n\n${'─'.repeat(72)}`);
  if (failures.length) {
    console.log(`FAILURES (${failures.length}):\n`);
    for (const f of failures) {
      console.log(`  ✖ ${f.id}`);
      console.log(`     customer: ${f.message}`);
      for (const r of f.reasons) console.log(`     → ${r}`);
      console.log(`     got     : ${f.got}`);
      if (f.note) console.log(`     protects: ${f.note}`);
      console.log('');
    }
  }
  console.log(`RESULT: ${pass}/${cases.length} passed, ${failures.length} failed  (${cases.length} cases actually checked)`);
  console.log(`${'─'.repeat(72)}\n`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((err) => { console.error('regression runner crashed:', err); process.exit(2); });
