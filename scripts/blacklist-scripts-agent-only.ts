// Codary's "BLACKLIST - UNABLE ACCESS ACCOUNT & NO INFO YET FROM PYM" scripts
// ("your account has been permanently suspended…", "no appeal", "balances
// forfeited", "proof") are for an agent to send AFTER the Payment team
// confirms the blacklist. Twelve were filed as templates the AI could answer
// from, so "I cannot open my account" got "permanently suspended" with no
// verification at all (owner 2026-10-24, #61476; also #60156). They become
// agent-only (category human_only, out of AI retrieval). A suspension reaches
// the member only through the verified login step (username → BO status).
//   tsx scripts/blacklist-scripts-agent-only.ts [--restore]
import { db } from '../src/db/pool.js';

const MAIN = '%— BLACKLIST - UNABLE ACCESS ACCOUNT & NO INFO YET FROM PYM — %'; // already human_only before

async function main(): Promise<void> {
  const conn = await db();
  const restore = process.argv.includes('--restore');
  const r = await conn.query(
    `UPDATE sop_chunks SET category = $1
      WHERE heading ILIKE 'BLACKLIST - UNABLE ACCESS ACCOUNT%' AND heading NOT ILIKE $3 AND category = $2
      RETURNING id, heading`,
    restore ? ['template', 'human_only', MAIN] : ['human_only', 'template', MAIN]);
  for (const x of r.rows as Array<{ id: number; heading: string }>) console.log(`${restore ? 'restored' : 'agent-only'} #${x.id} ${x.heading}`);
  console.log(`${r.rowCount} chunk(s)`);
}
main().then(() => process.exit(0)).catch((err) => { console.error(String(err)); process.exit(1); });
