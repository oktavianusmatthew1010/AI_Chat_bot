// Read-only client for Codary's own backend (a Supabase project: PostgREST +
// GoTrue auth) — lets the admin dashboard browse Codary's content directly
// so the owner doesn't have to open Codary's site. This is deliberately NOT
// wired into the reply pipeline; it only serves the dashboard's Codary tab.
//
// Schema (page_categories -> pages -> sections -> subtabs -> variants) and
// auth flow were captured/verified against the real API on 2026-08-22 — see
// docs/codary-api.postman_collection.json for the same requests, runnable by
// hand. Row Level Security means an anonymous request always returns []
// (not an error) — a real login is required for any of this to return data.
import { env } from '../../config/env.js';

interface CodaryToken { token: string; expiresAtMs: number }
let cached: CodaryToken | null = null;

async function login(): Promise<string> {
  if (cached && cached.expiresAtMs > Date.now() + 30_000) return cached.token;
  const e = env();
  if (!e.CODARY_EMAIL || !e.CODARY_PASSWORD) {
    throw new Error('Codary is not configured — set CODARY_EMAIL and CODARY_PASSWORD in .env');
  }
  const res = await fetch(`${e.CODARY_SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: e.CODARY_SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: e.CODARY_EMAIL, password: e.CODARY_PASSWORD }),
  });
  const body = (await res.json()) as { access_token?: string; expires_in?: number; error_code?: string; msg?: string };
  if (!body.access_token) throw new Error(`Codary login failed: ${body.error_code ?? body.msg ?? res.status}`);
  cached = { token: body.access_token, expiresAtMs: Date.now() + (body.expires_in ?? 3600) * 1000 };
  return cached.token;
}

async function query<T>(table: string, params: string): Promise<T[]> {
  const e = env();
  const token = await login();
  const res = await fetch(`${e.CODARY_SUPABASE_URL}/rest/v1/${table}?${params}`, {
    headers: { apikey: e.CODARY_SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Codary query ${table} failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json() as Promise<T[]>;
}

export interface CodaryCategory { id: number; name: string; team_id?: number }
// A Codary team is one market's content (PHP, BDT, PKR, MXN).
export interface CodaryTeam { id: number; name: string }
export interface CodaryPage { id: number; name: string; category_id?: number }
export interface CodarySection { id: number; page_id: number; name: string }
export interface CodarySubtab { id: number; section_id: number; name: string }
export interface CodaryVariant { section_id: number; subtab_id: number | null; brand_id: number | null; language: string; body: string; image_path: string | null; id?: number; content_updated_at?: string | null; hidden?: boolean | null }
// A "company" in our own terms is a Codary "brand" — brand_id NULL on a
// variant means it applies to every brand, same convention as our own
// knowledge_media/sop_chunks company scoping.
export interface CodaryBrand { id: number; team_id: number; name: string }

// Codary page categories whose content must never reach an AI answer. 141 =
// "INACTIVE PROMOTION" (Prize Ball, Lucky Drop, Golden Egg, 50% Bonus (NAR)…):
// promotions that are no longer running, so quoting them would promise a
// customer a bonus they can't get (owner, 2026-09-29). 168 = the MXN team's
// own INACTIVE PROMOTION (staging multi-market, 2026-11-03).
export const INACTIVE_CODARY_CATEGORY_IDS: readonly number[] = [141, 168];

export function isCodaryConfigured(): boolean {
  const e = env();
  return !!(e.CODARY_EMAIL && e.CODARY_PASSWORD);
}

export function resolveCodaryImageUrl(imagePath: string | null | undefined): string | null {
  if (!imagePath) return null;
  const e = env();
  return `${e.CODARY_IMAGE_BASE_URL}/${imagePath}`;
}

// teamId → only that market's categories (the console's selected market).
export async function listCategories(teamId?: number | null): Promise<CodaryCategory[]> {
  return query<CodaryCategory>('page_categories', `select=id,name,team_id${teamId != null ? `&team_id=eq.${teamId}` : ''}&order=name.asc`);
}

export async function listTeams(): Promise<CodaryTeam[]> {
  return query<CodaryTeam>('teams', 'select=id,name&order=id.asc');
}

export async function listPages(categoryId: number): Promise<CodaryPage[]> {
  return query<CodaryPage>('pages', `select=id,name&category_id=eq.${categoryId}&order=name.asc`);
}

export async function listSections(pageIds: number[]): Promise<CodarySection[]> {
  if (!pageIds.length) return [];
  return query<CodarySection>('sections', `select=id,page_id,name&page_id=in.(${pageIds.join(',')})&order=name.asc`);
}

export async function listSubtabs(sectionIds: number[]): Promise<CodarySubtab[]> {
  if (!sectionIds.length) return [];
  return query<CodarySubtab>('subtabs', `select=id,section_id,name&section_id=in.(${sectionIds.join(',')})`);
}

// For the Codary sync: also the variant id, its last content edit and the hidden flag.
export async function listVariantsDetailed(sectionIds: number[]): Promise<CodaryVariant[]> {
  if (!sectionIds.length) return [];
  return query<CodaryVariant>('variants', `select=id,section_id,subtab_id,brand_id,language,body,image_path,content_updated_at,hidden&section_id=in.(${sectionIds.join(',')})`);
}
export async function listVariants(sectionIds: number[]): Promise<CodaryVariant[]> {
  if (!sectionIds.length) return [];
  return query<CodaryVariant>('variants', `select=id,section_id,subtab_id,brand_id,language,body,image_path,hidden&section_id=in.(${sectionIds.join(',')})`);
}
// The agent's starred responses (Codary side panel, ReqAI TKT-0490), read live.
export async function getVariantsByIds(ids: number[]): Promise<CodaryVariant[]> {
  if (!ids.length) return [];
  return query<CodaryVariant>('variants', `select=id,section_id,subtab_id,brand_id,language,body,image_path,hidden&id=in.(${ids.join(',')})`);
}

export async function listBrands(teamId?: number | null): Promise<CodaryBrand[]> {
  return query<CodaryBrand>('brands', `select=id,team_id,name${teamId != null ? `&team_id=eq.${teamId}` : ''}&order=position.asc,name.asc`);
}

// Search across the tree so the dashboard tab can jump straight to a hit
// instead of drilling Categories -> Page -> Section by hand. `*` is
// PostgREST's URL-safe stand-in for `%` in like/ilike filters.
export async function searchPages(term: string): Promise<Array<CodaryPage & { category_id: number }>> {
  return query<CodaryPage & { category_id: number }>('pages', `select=id,name,category_id&name=ilike.*${encodeURIComponent(term)}*&order=name.asc&limit=25`);
}

// limit: wider when the caller keeps one market's hits only (4 teams share the tree).
export async function searchVariants(term: string, limit = 50): Promise<CodaryVariant[]> {
  return query<CodaryVariant>('variants', `select=id,section_id,subtab_id,brand_id,language,body,image_path,hidden&body=ilike.*${encodeURIComponent(term)}*&limit=${limit}`);
}

export async function getSectionsByIds(ids: number[]): Promise<CodarySection[]> {
  if (!ids.length) return [];
  return query<CodarySection>('sections', `select=id,page_id,name&id=in.(${ids.join(',')})`);
}

export async function getPagesByIds(ids: number[]): Promise<Array<CodaryPage & { category_id: number }>> {
  if (!ids.length) return [];
  return query<CodaryPage & { category_id: number }>('pages', `select=id,name,category_id&id=in.(${ids.join(',')})`);
}
