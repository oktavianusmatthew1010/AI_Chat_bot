// Read-only metric aggregates for the dashboard, from existing tables.
import { db } from '../db/pool.js';

export interface MarketMetrics {
  market: string;
  totalInbound: number;
  autoSent: number;
  deflectionRate: number; // autoSent / totalInbound
  escalations: number; // risk handoffs
  handoffReasons: Array<{ reason: string; count: number }>;
}

export async function marketMetrics(market: string): Promise<MarketMetrics> {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (mid == null) {
    return { market: market.toUpperCase(), totalInbound: 0, autoSent: 0, deflectionRate: 0, escalations: 0, handoffReasons: [] };
  }
  const totalInbound = (await conn.query<{ c: number }>(
    `SELECT count(*)::int c FROM messages m
       JOIN conversations c ON c.id=m.conversation_id
      WHERE m.role='customer' AND c.market_id=$1`, [mid],
  )).rows[0]?.c ?? 0;
  const autoSent = (await conn.query<{ c: number }>(
    `SELECT count(*)::int c FROM messages m
       JOIN conversations c ON c.id=m.conversation_id
      WHERE m.role='bot' AND m.auto_sent=true AND c.market_id=$1`, [mid],
  )).rows[0]?.c ?? 0;
  const escalations = (await conn.query<{ c: number }>(
    `SELECT count(*)::int c FROM handoff_audit h
       JOIN conversations c ON c.id=h.conversation_id
      WHERE h.risk_category IS NOT NULL AND c.market_id=$1`, [mid],
  )).rows[0]?.c ?? 0;
  const reasons = (await conn.query<{ reason: string; count: number }>(
    `SELECT h.reason, count(*)::int count FROM handoff_audit h
       JOIN conversations c ON c.id=h.conversation_id
      WHERE c.market_id=$1 GROUP BY h.reason ORDER BY count DESC`, [mid],
  )).rows;
  return {
    market: market.toUpperCase(),
    totalInbound,
    autoSent,
    deflectionRate: totalInbound > 0 ? autoSent / totalInbound : 0,
    escalations,
    handoffReasons: reasons,
  };
}
