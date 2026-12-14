import { db } from '../../db/pool.js';

const RECIPE_ASK = /^(?:(?:tolong|minta|mohon)\s+)?(?:(?:bagaimana|gimana)\s+(?:cara\s+)?|(?:apa|bagi(?:kan)?)\s+)?(?:resep\b.{2,100}|(?:cara\s+)?memasak\s+.{2,100}|(?:cara\s+)?membuat\s+(?:nasi goreng|masakan|kue|sambal)\b.{0,80})[?.!]*$/i;
const OTHER_BROKER_DEPOSIT = /^(?:(?:bagaimana|gimana)\s+)?(?:cara\s+)?(?:deposit|setor dana)\s+(?:di|ke)\s+(?:situs\s+|platform\s+|aplikasi\s+)?broker\s+lain(?:\s+(?:yang\s+)?bukan\s+RRFX)?[?.!]*$/i;
const PROMO_CODE_ASK = /\b(?:kode\s+promo(?:si)?|promo(?:si)?\s+kode)\s+(?:RRFX\s+)?([a-z][a-z0-9]{1,23}-\d{1,10})\b/i;

type ScopeMatch =
  | { route: 'unrelated_topic' }
  | { route: 'other_broker_deposit' }
  | { route: 'unknown_promo_code'; code: string };

export function matchRrfxSupportScope(market: string, company: string | null | undefined, text: string): ScopeMatch | null {
  if (market !== 'PH' || !company || !/^rrfx1?$/i.test(company)) return null;
  const question = text.trim().replace(/\s+/g, ' ');
  if (!question || question.length > 180) return null;
  if (RECIPE_ASK.test(question)) return { route: 'unrelated_topic' };
  if (OTHER_BROKER_DEPOSIT.test(question)) return { route: 'other_broker_deposit' };
  const code = question.match(PROMO_CODE_ASK)?.[1];
  return code ? { route: 'unknown_promo_code', code: code.toUpperCase() } : null;
}

export async function rrfxSupportScopeReply(marketId: number, company: string, match: ScopeMatch): Promise<string | null> {
  if (match.route === 'unrelated_topic') {
    return 'Maaf, saya tidak dapat membantu dengan resep masakan. Saya bisa membantu menjawab pertanyaan tentang layanan RRFX, seperti akun demo atau penggunaan aplikasi. Ada yang ingin Anda tanyakan tentang RRFX?';
  }
  if (match.route === 'other_broker_deposit') {
    return 'Saya tidak dapat memberikan panduan deposit untuk broker lain. Silakan hubungi layanan pelanggan broker tersebut. Jika yang Anda maksud adalah deposit di RRFX, saya bisa membantu menjelaskan caranya.';
  }

  // Keep codes found in active knowledge on the normal grounding path.
  const { rows } = await (await db()).query(
    `SELECT 1 FROM sop_chunks
      WHERE market_id = $1 AND (company IS NULL OR upper(company) = upper($2) OR upper(company) = 'RRFX')
        AND (category IS NULL OR category NOT IN ('transcript', 'human_only', 'needs_review'))
        AND (position($3 in upper(chunk_text)) > 0 OR position($3 in upper(heading)) > 0)
     UNION ALL
     SELECT 1 FROM faq_entries
      WHERE market_id = $1 AND (position($3 in upper(answer)) > 0 OR position($3 in upper(question)) > 0)
     LIMIT 1`,
    [marketId, company, match.code],
  );
  if (rows.length) return null;
  return `Saya belum memiliki informasi terverifikasi tentang kode promo ${match.code}, jadi saya tidak dapat memastikan apakah kode tersebut berlaku atau berapa bonusnya. Silakan cek informasi promo resmi di aplikasi RRFX.`;
}
