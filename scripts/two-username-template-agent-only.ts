// Codary's "VERIFICATION — If member provide 2 or more Username on the same
// time" script ("…is your registered Username ‘[XXXX]’ or ‘[XXXX]’?") has blanks
// only an agent can fill, and the AI picked it for messages with no username
// at all (owner 2026-10-24: #44259, #45289). The AI has its own two-username
// step (usernameConflictQuestion), so the script becomes agent-only
// (category human_only, out of AI retrieval).
//   tsx scripts/two-username-template-agent-only.ts [--restore]
import { db } from '../src/db/pool.js';

async function main(): Promise<void> {
  const conn = await db();
  const restore = process.argv.includes('--restore');
  const r = await conn.query(
    `UPDATE sop_chunks SET category = $1 WHERE heading ILIKE 'VERIFICATION — If member provide 2 or more Username%' AND category = $2 RETURNING id, heading`,
    restore ? ['template', 'human_only'] : ['human_only', 'template']);
  for (const x of r.rows as Array<{ id: number; heading: string }>) console.log(`${restore ? 'restored' : 'agent-only'} #${x.id} ${x.heading}`);
  console.log(`${r.rowCount} chunk(s)`);
}
main().then(() => process.exit(0)).catch((err) => { console.error(String(err)); process.exit(1); });
