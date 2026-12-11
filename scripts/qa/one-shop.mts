import { simulateReply, clearSandbox } from '../../src/pipeline/simulate.js';
import { db } from '../../src/db/pool.js';
for (const q of process.argv.slice(2)) {
  const sid = 'qa-one-' + Math.random().toString(36).slice(2, 8);
  const r: any = await simulateReply('PH', q, 'auto', 'OptiShop', undefined, sid, true);
  console.log(`>>> ${q} → [${r.action}${r.reason ? ':' + r.reason : ''}] ${String(r.reply).replace(/\n/g, '⏎').slice(0, 300)}`);
  await clearSandbox('PH', 'OptiShop', sid);
}
await (await db()).query("DELETE FROM conversations WHERE livechat_chat_id LIKE '__sandbox__:PH:OptiShop:qa-one-%'");
process.exit(0);
