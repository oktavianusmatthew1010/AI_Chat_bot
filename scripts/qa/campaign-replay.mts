// QA replay for the Campaign feature (owner 2026-12-03): creates temporary
// OptiShop campaigns, plays one sandbox chat through them, prints replies +
// DB rows, then removes everything it created.
import { simulateReply, clearSandbox } from '../../src/pipeline/simulate.js';
import { db } from '../../src/db/pool.js';
import { saveCampaign, addVouchers, listClaims, reviewClaim } from '../../src/campaigns/store.js';
import { previewBroadcast, startBroadcast } from '../../src/campaigns/broadcast.js';
import { _clearCampaignCache } from '../../src/campaigns/engine.js';

const conn = await db();
const by = 'qa-script';
const ids: number[] = [];
const mk = async (x: any) => { const r = await saveCampaign('DEMO', null, { companyId: 19, status: 'active', ...x }, by); if (!r.ok) throw new Error(r.reason); ids.push(r.campaign.id); return r.campaign; };
try {
  const welcome = await mk({ name: 'QA Welcome Voucher', type: 'claim', keyword: 'QAHOKI', rewardMode: 'voucher', rewardLabel: 'Diskon 10%', points: 20, limitPeriod: 'once', description: 'Diskon 10% untuk member baru' });
  await addVouchers('DEMO', welcome.id, 'QAV-0001\nQAV-0002', null);
  await mk({ name: 'QA Cashback Manual', type: 'claim', keyword: 'QACASH', rewardMode: 'manual', rewardLabel: 'Cashback 5%', points: 5 });
  await mk({ name: 'QA Daily Spin', type: 'spin', limitPeriod: 'day', config: { prizes: [{ key: 'v', label: 'Voucher 20rb', weight: 1, stock: 1, reward: 'manual', points: 10 }, { key: 'z', label: 'Coba lagi', weight: 1, points: 0, reward: 'none' }] } });
  await mk({ name: 'QA Check-in 7 Hari', type: 'checkin', points: 5, config: { streakDays: 7, days: [{ day: 7, label: 'Voucher 50rb', points: 50, reward: 'manual' }] } });
  await mk({ name: 'QA Kuis Jumat', type: 'quiz', rewardMode: 'none', points: 15, config: { questions: [{ q: 'Ibukota Indonesia?', options: ['Bandung', 'Jakarta'], answer: 1 }, { q: '2+2?', options: ['3', '4', '5'], answer: 1 }], passScore: 2, pointsPerCorrect: 5 } });
  _clearCampaignCache();
  const sid = 'qa-camp-' + Math.random().toString(36).slice(2, 8);
  const turns = process.argv.slice(2).length ? process.argv.slice(2) : ['EVENT', 'SPIN', 'SPIN', 'CHECKIN', 'CHECKIN', 'KUIS', '2', '2', 'QAHOKI', 'QAHOKI', 'qacash', 'POIN', 'ada promo apa?', 'cara bayar gimana?'];
  for (const q of turns) {
    const r: any = await simulateReply('PH', q, 'auto', 'OptiShop', undefined, sid, true);
    const rl = (await conn.query("SELECT reply_lang FROM conversations WHERE livechat_chat_id LIKE '%' || $1", [sid])).rows[0]?.reply_lang;
    if (process.env.QA_LANG) console.log('   reply_lang=', rl);
    console.log(`>>> ${q} → [${r.action}${r.reason ? ':' + r.reason : ''}] ${String(r.reply).replace(/\n/g, '⏎').slice(0, 400)}`);
    if (r.game) console.log('    GAME', JSON.stringify(r.game));
  }
  console.log('LAST MSGS', JSON.stringify((await conn.query("SELECT m.role, left(m.text, 160) t FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.livechat_chat_id LIKE '%' || $1 ORDER BY m.id DESC LIMIT 4", [sid])).rows.reverse()));
  const claims = await listClaims('DEMO', {});
  console.log('CLAIMS', JSON.stringify(claims.filter((c) => ids.includes(c.campaignId)).map((c) => [c.campaign, c.status, c.prizeLabel, c.voucherCode, c.points])));
  console.log('PLAYER', JSON.stringify((await conn.query("SELECT customer_key, points, streak, last_checkin_date::text FROM campaign_players WHERE customer_key LIKE '%' || $1 || '%'", [sid])).rows));
  console.log('VOUCHERS', JSON.stringify((await conn.query('SELECT code, claim_id IS NOT NULL used FROM campaign_vouchers WHERE campaign_id = $1 ORDER BY id', [welcome.id])).rows));
  if (process.env.QA_REVIEW) {
    const pend = (await listClaims('DEMO', { status: 'pending' })).filter((c) => ids.includes(c.campaignId));
    for (const c of pend) console.log('REVIEW', c.campaign, JSON.stringify(await reviewClaim('DEMO', c.id, c.campaign.includes('Cash'), c.campaign.includes('Cash') ? 'Cashback sudah masuk ke akun Anda.' : 'Tidak memenuhi syarat.', 'qa-script')));
    console.log('AFTER REVIEW MSGS', JSON.stringify((await conn.query("SELECT m.role, left(m.text, 200) t FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.livechat_chat_id LIKE '%' || $1 ORDER BY m.id DESC LIMIT 2", [sid])).rows.reverse()));
    console.log('PLAYER AFTER', JSON.stringify((await conn.query("SELECT points FROM campaign_players WHERE customer_key LIKE '%' || $1 || '%'", [sid])).rows));
    console.log('BC PREVIEW n1', JSON.stringify(await previewBroadcast('DEMO', 1, 30)));
    console.log('BC START (number not connected)', JSON.stringify(await startBroadcast('DEMO', { numberId: 1, days: 30, message: 'Halo ada event baru!', confirmCount: 1 }, 'qa')));
    console.log('BC WRONG MARKET', JSON.stringify(await previewBroadcast('JAVA', 1, 30)));
  }
  if (process.env.QA_PLAY) {
    // The mini-game link (text channels) against the LIVE server on :3000.
    const { createPlayToken } = await import('../../src/campaigns/play.js');
    const { liveCampaigns } = await import('../../src/campaigns/engine.js');
    const conv = (await conn.query("SELECT id, livechat_chat_id FROM conversations WHERE livechat_chat_id LIKE '%' || $1", [sid])).rows[0];
    const spinC = (await liveCampaigns({ marketId: 29, companyId: 19 })).find((c) => c.type === 'spin' && ids.includes(c.id))!;
    const tok = await createPlayToken(spinC, { scope: { marketId: 29, companyId: 19 }, convId: conv.id, chatKey: conv.livechat_chat_id, lang: 'id', username: null, name: null, now: new Date() });
    const base = 'http://127.0.0.1:3000/play/' + tok;
    await new Promise((res) => setTimeout(res, 16_000)); // the server's 15 s campaign cache
    const page = await fetch(base); console.log('PLAY PAGE', page.status, (await page.text()).includes('PUTAR'));
    console.log('PLAY INFO', JSON.stringify(await (await fetch(base + '/info')).json()));
    const [a, b] = await Promise.all([fetch(base + '/spin', { method: 'POST' }), fetch(base + '/spin', { method: 'POST' })]);
    console.log('PLAY SPIN x2 (parallel)', JSON.stringify(await a.json()), JSON.stringify(await b.json()));
    console.log('PLAY INFO AFTER', JSON.stringify(await (await fetch(base + '/info')).json()));
    const tok2 = await createPlayToken(spinC, { scope: { marketId: 29, companyId: 19 }, convId: conv.id, chatKey: conv.livechat_chat_id, lang: 'id', username: null, name: null, now: new Date() });
    console.log('PLAY 2nd TOKEN SAME DAY', JSON.stringify(await (await fetch('http://127.0.0.1:3000/play/' + tok2 + '/spin', { method: 'POST' })).json()));
    await conn.query("UPDATE campaign_play_tokens SET expires_at = NOW() - interval '1 minute' WHERE token = $1", [tok2]);
    const tok3 = await createPlayToken(spinC, { scope: { marketId: 29, companyId: 19 }, convId: conv.id, chatKey: conv.livechat_chat_id, lang: 'id', username: null, name: null, now: new Date() });
    await conn.query("UPDATE campaign_play_tokens SET expires_at = NOW() - interval '1 minute' WHERE token = $1", [tok3]);
    console.log('PLAY EXPIRED', JSON.stringify(await (await fetch('http://127.0.0.1:3000/play/' + tok3 + '/spin', { method: 'POST' })).json()));
    console.log('PLAY CLAIMS', JSON.stringify((await conn.query('SELECT status, prize_label FROM campaign_claims WHERE campaign_id = $1', [spinC.id])).rows));
    console.log('CHAT AFTER PLAY', JSON.stringify((await conn.query('SELECT role, left(text, 160) t FROM messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT 1', [conv.id])).rows));
  }
  await clearSandbox('PH', 'OptiShop', sid);
} finally {
  if (ids.length) await conn.query('DELETE FROM campaign_play_tokens WHERE campaign_id = ANY($1::int[])', [ids]);
  if (ids.length) await conn.query('DELETE FROM campaigns WHERE id = ANY($1::int[])', [ids]);
  await conn.query("DELETE FROM campaign_players WHERE customer_key LIKE '__sandbox__:PH:OptiShop:qa-camp-%'");
  await conn.query("DELETE FROM conversations WHERE livechat_chat_id LIKE '__sandbox__:PH:OptiShop:qa-camp-%'");
}
process.exit(0);
