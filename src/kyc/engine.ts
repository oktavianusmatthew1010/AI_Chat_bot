// Deterministic identity / KYC engine. The LLM extracts what the customer
// CLAIMS; this engine decides verified/not in CODE against BO data. (spec)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { env } from '../config/env.js';
import { boAdapter } from '../adapters/bo/index.js';
import { normalizePhone } from '../adapters/bo/mock.js';
import type { Member } from '../adapters/bo/types.js';
import { marketConfigPath } from '../config/market-file.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const ItemSchema = z.object({ id: z.string(), required: z.boolean(), desc: z.string() });
const FileSchema = z.object({ items: z.array(ItemSchema) });
type ChecklistItem = z.infer<typeof ItemSchema>;

const cache = new Map<string, ChecklistItem[]>();
function checklist(market: string): ChecklistItem[] {
  const key = market.toLowerCase();
  const hit = cache.get(key);
  if (hit) return hit;
  const path = marketConfigPath('kyc', key);
  const parsed = FileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  cache.set(key, parsed.items);
  return parsed.items;
}

export interface ClaimedIdentity {
  username?: string;
  phone?: string;
  email?: string;
  fullName?: string;
}

export interface IdentityResult {
  verified: boolean;
  items: Array<{ id: string; pass: boolean; required: boolean; reason: string }>;
  memberId?: string;
  member?: Member;
  needMoreInfo: boolean; // true when we can't even attempt (no username/identifier)
  phoneMatched: boolean; // the claimed PHONE matched the member record (gates OTP read)
}

function activeStatuses(): Set<string> {
  return new Set(env().BO_PH_ACTIVE_STATUSES.split(',').map((s) => s.trim().toLowerCase()));
}

export async function runIdentityCheck(market: string, claimed: ClaimedIdentity): Promise<IdentityResult> {
  const items = checklist(market);
  const results: IdentityResult['items'] = [];

  // Need a username to look the member up, plus at least one verifying identifier.
  const hasUsername = !!claimed.username;
  const hasIdentifier = !!claimed.phone || !!claimed.email;
  if (!hasUsername || !hasIdentifier) {
    return { verified: false, items: [], needMoreInfo: true, phoneMatched: false };
  }

  const bo = boAdapter(market);
  const memberRes = await bo.getMember({ username: claimed.username });
  const member = memberRes.supported ? memberRes.data : undefined;
  const phoneMatched =
    !!claimed.phone && !!member?.phone && normalizePhone(member.phone) === normalizePhone(claimed.phone);

  const evalItem = (id: string): { pass: boolean; reason: string } => {
    switch (id) {
      case 'member_exists':
        return { pass: !!member, reason: member ? 'found' : 'no member for username' };
      case 'status_active':
        return member && activeStatuses().has(member.status.toLowerCase())
          ? { pass: true, reason: member.status }
          : { pass: false, reason: member ? `status=${member.status}` : 'no member' };
      case 'identifier_match': {
        if (!member) return { pass: false, reason: 'no member' };
        const phoneMatch =
          !!claimed.phone && !!member.phone && normalizePhone(member.phone) === normalizePhone(claimed.phone);
        const emailMatch =
          !!claimed.email && !!member.email && member.email.toLowerCase() === claimed.email.toLowerCase();
        return phoneMatch || emailMatch
          ? { pass: true, reason: phoneMatch ? 'phone match' : 'email match' }
          : { pass: false, reason: 'claimed identifier does not match record' };
      }
      case 'not_fraud_flagged':
        // Stubbed until risk-watchlist is captured; treat as pass (non-required).
        return { pass: true, reason: 'watchlist check stubbed' };
      default:
        return { pass: false, reason: 'unknown item' };
    }
  };

  let verified = true;
  for (const item of items) {
    const { pass, reason } = evalItem(item.id);
    results.push({ id: item.id, pass, required: item.required, reason });
    if (item.required && !pass) verified = false;
  }

  return {
    verified,
    items: results,
    memberId: verified && member ? member.id : undefined,
    member: verified ? member : undefined,
    needMoreInfo: false,
    phoneMatched: verified && phoneMatched,
  };
}
