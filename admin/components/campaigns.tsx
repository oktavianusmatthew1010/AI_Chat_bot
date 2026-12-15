'use client';
// Campaign (owner 2026-12-03): create campaigns that customers join IN CHAT
// (widget / WhatsApp / Telegram / LINE) — keyword claims, Spin, Check-in
// streak, Quiz, points & levels — plus ready-made ideas, claim review,
// leaderboard and a throttled WhatsApp broadcast. Backend: src/campaigns/*,
// src/admin/campaigns-api.ts.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, MARKET, type Campaign, type BroadcastSenderPick, type CampaignBroadcast, type CampaignClaim, type CampaignCustomer, type CampaignPlayer, type CampaignType, type CircuitDifficulty, type CompanyWhatsApp, type GameStyle, type PointRedemption, type PointReward, type VoucherInfo } from '../lib/api';
import { Card } from './charts';
import { businessLabel, businessTypeOf } from './markets';
import { ConversationModal } from './views';
import { confirmDialog } from '../lib/dialog';
import { showToast } from '../lib/toast';
import { GamificationTab } from './gamification';

const inp = 'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900';
const btn = 'px-3 py-1.5 rounded-md text-xs font-medium disabled:opacity-50';
const btnPrimary = `${btn} bg-brand-600 text-white hover:bg-brand-700`;
const btnGhost = `${btn} border border-slate-300 text-slate-700 hover:bg-slate-50`;
// ── language (owner 2026-12-05) ─────────────────────────────────────────────
// The page follows the ACTIVE market's language (Markets › default language):
// English iff defaultLang === 'en', otherwise Indonesian. CampaignsPage sets EN
// synchronously at the top of its render; children render after the parent and
// the page wrapper is keyed by language, so every L(...) call sees the right
// value. Only DISPLAY text goes through L — data values sent to / compared with
// the server (status codes, voucher states, difficulty, trigger words) do not.
let EN = false;
const L = (id: string, en: string): string => (EN ? en : id);
const TYPE_LABEL = (): Record<CampaignType, string> => ({ claim: L('Klaim (keyword)', 'Claim (keyword)'), spin: L('Mini game berhadiah', 'Prize mini game'), checkin: L('Check-in harian', 'Daily check-in'), quiz: L('Kuis', 'Quiz') });
const CHAT_ORIGIN = (process.env.NEXT_PUBLIC_CHAT_ORIGIN || 'https://cs-chat.optimark.ai').replace(/\/+$/, '');

// ── mini games (owner 2026-12-03) ────────────────────────────────────────────
// Every instant-win game is a `spin` campaign with config.game = its style:
// the server draws from the prize table, the style only changes the animation
// (src/campaigns/widget-games.client.js) and the word the customer types.
type GameKey = GameStyle | 'checkin' | 'quiz' | 'claim';
const SAMPLE_PRIZES = () => [
  { key: 'p1', label: L('Voucher 10rb', '10k voucher'), weight: 5, stock: 50, points: 10, reward: 'voucher' as const },
  { key: 'p2', label: L('+20 poin', '+20 points'), weight: 30, stock: null, points: 20, reward: 'none' as const },
  { key: 'p3', label: L('+5 poin', '+5 points'), weight: 40, stock: null, points: 5, reward: 'none' as const },
  { key: 'p4', label: L('Coba lagi besok', 'Try again tomorrow'), weight: 25, stock: null, points: 0, reward: 'none' as const },
];
// A function (not a constant) so names / tags / drafts follow the current language.
export const GAMES = (): Array<{ key: GameKey; name: string; trigger: string; tag: string; preview?: GameStyle; draft: Partial<Draft> }> => [
  { key: 'wheel', name: 'Spin Wheel', trigger: 'SPIN', tag: L('Roda hadiah berputar & berhenti di hadiahnya', 'A prize wheel spins and stops on the prize'), preview: 'wheel',
    draft: { name: 'Daily Spin', type: 'spin', limitPeriod: 'day', description: L('Putar roda hadiah 1x setiap hari', 'Spin the prize wheel once a day'), config: { game: 'wheel', prizes: SAMPLE_PRIZES() } } },
  { key: 'slot', name: 'Jackpot Slot', trigger: 'JACKPOT', tag: L('3 gulungan — tiga simbol sama = hadiah', '3 reels — three matching symbols = prize'), preview: 'slot',
    draft: { name: L('Jackpot Harian', 'Daily Jackpot'), type: 'spin', limitPeriod: 'day', description: L('Tarik jackpot 1x sehari, 3 simbol sama = hadiah!', 'Pull the jackpot once a day, 3 matching symbols = prize!'), config: { game: 'slot', prizes: SAMPLE_PRIZES() } } },
  { key: 'box', name: L('Kotak Misteri', 'Mystery Box'), trigger: 'KOTAK', tag: L('Pilih 1 dari 3 kotak, kotaknya terbuka', 'Pick 1 of 3 boxes and it opens'), preview: 'box',
    draft: { name: L('Kotak Misteri', 'Mystery Box'), type: 'spin', limitPeriod: 'day', description: L('Pilih satu kotak misteri, isinya hadiah kejutan', 'Pick a mystery box with a surprise prize inside'), config: { game: 'box', prizes: SAMPLE_PRIZES() } } },
  { key: 'scratch', name: L('Gosok Berhadiah', 'Scratch Card'), trigger: 'GOSOK', tag: L('Gosok lapisan perak untuk melihat hadiah', 'Scratch the silver layer to reveal the prize'), preview: 'scratch',
    draft: { name: L('Gosok Berhadiah', 'Scratch & Win'), type: 'spin', limitPeriod: 'day', description: L('Gosok kartunya, lihat hadiahmu', 'Scratch the card and see your prize'), config: { game: 'scratch', prizes: SAMPLE_PRIZES() } } },
  { key: 'angpao', name: L('Angpao', 'Red Envelope'), trigger: 'ANGPAO', tag: L('Buka amplop merah berisi hadiah', 'Open a red envelope with a prize inside'), preview: 'angpao',
    draft: { name: L('Angpao Hoki', 'Lucky Red Envelope'), type: 'spin', limitPeriod: 'day', description: L('Buka angpao hoki setiap hari', 'Open a lucky red envelope every day'), config: { game: 'angpao', prizes: SAMPLE_PRIZES() } } },
  { key: 'circuit', name: L('Puzzle Sirkuit', 'Circuit Puzzle'), trigger: 'PUZZLE', tag: L('Putar ubin sampai semua lampu menyala, lalu hadiah terbuka', 'Rotate the tiles until every light is on, then the prize opens'), preview: 'circuit',
    draft: { name: L('Puzzle Lampu', 'Light Puzzle'), type: 'spin', limitPeriod: 'day', description: L('Nyalakan semua lampunya untuk membuka hadiah', 'Turn on all the lights to unlock your prize'), config: { game: 'circuit', difficulty: 'mudah', prizes: SAMPLE_PRIZES() } } },
  { key: 'fishing', name: L('Mancing Hadiah', 'Lucky Fishing'), trigger: 'MANCING', tag: L('Lempar kail, tunggu umpan dimakan, tarik hadiahnya', 'Cast the line, wait for a bite, reel in the prize'), preview: 'fishing',
    draft: { name: L('Mancing Hadiah', 'Lucky Fishing'), type: 'spin', limitPeriod: 'day', description: L('Lempar kail 1x sehari, tangkap ikan emas berhadiah!', 'Cast once a day and catch the golden prize fish!'), config: { game: 'fishing', prizes: SAMPLE_PRIZES() } } },
  { key: 'checkin', name: 'Check-in Streak', trigger: 'CHECKIN', tag: L('Kalender 7 hari, hadiah besar di hari ke-7', '7-day calendar, big prize on day 7'),
    draft: { name: L('Check-in 7 Hari', '7-Day Check-in'), type: 'checkin', points: 5, description: L('Check-in tiap hari, hadiah besar di hari ke-7', 'Check in every day, big prize on day 7'), config: { streakDays: 7, days: [{ day: 3, label: L('+20 poin bonus', '+20 bonus points'), points: 20, reward: 'none' }, { day: 7, label: L('Voucher 50rb', '50k voucher'), points: 50, reward: 'manual' }] } } },
  { key: 'quiz', name: L('Kuis', 'Quiz'), trigger: 'KUIS', tag: L('Pertanyaan dengan tombol jawaban', 'Questions with answer buttons'),
    draft: { name: L('Kuis Jumat', 'Friday Quiz'), type: 'quiz', limitPeriod: 'week', rewardMode: 'none', points: 20, description: L('3 pertanyaan, menangkan poin', '3 questions, win points'), config: { passScore: 2, pointsPerCorrect: 10, questions: [{ q: L('Ketik apa untuk cek poin?', 'What do you type to check your points?'), options: EN ? ['BALANCE', 'POINTS', 'BONUS'] : ['SALDO', 'POIN', 'BONUS'], answer: 1 }] } } },
  { key: 'claim', name: L('Klaim Keyword', 'Keyword Claim'), trigger: 'KEYWORD', tag: L('Kartu gosok berisi kode voucher', 'Scratch card with a voucher code'),
    draft: { name: 'Welcome Voucher', type: 'claim', keyword: 'WELCOME', rewardMode: 'voucher', rewardLabel: L('Diskon 10%', '10% off'), limitPeriod: 'once', points: 10 } },
];
const GAME_PATHS: Record<GameKey, React.ReactNode> = {
  wheel: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="2" /><path d="M12 3v7M12 14v7M3 12h7M14 12h7M5.6 5.6l5 5M13.4 13.4l5 5M18.4 5.6l-5 5M10.6 13.4l-5 5" /></>,
  slot: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M9 5v14M15 5v14M5.5 12h1M11.5 12h1M17.5 12h1" /></>,
  box: <><rect x="3" y="8" width="18" height="4" rx="1" /><path d="M5 12v9h14v-9M12 8v13" /><path d="M12 8H8.5a2.5 2.5 0 1 1 0-5C11 3 12 8 12 8ZM12 8h3.5a2.5 2.5 0 1 0 0-5C13 3 12 8 12 8Z" /></>,
  scratch: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m8 15 4-4M11 16l6-6M7 11l3-3" /></>,
  angpao: <><rect x="5" y="3" width="14" height="18" rx="2" /><path d="m5 7 7 5 7-5" /><circle cx="12" cy="12" r="2" /></>,
  circuit: <><path d="M9 18h6" /><path d="M10 21h4" /><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3Z" /></>,
  fishing: <><circle cx="15" cy="4" r="2" /><path d="M15 6v9a5 5 0 0 1-10 0v-3l3 3" /></>,
  checkin: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /><path d="m9 15 2 2 4-4" /></>,
  quiz: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5V14M12 17h.01" /></>,
  claim: <><path d="M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4Z" /><path d="M13 6v2M13 11v2M13 16v2" /></>,
};
function GameIcon({ k, size = 18 }: { k: GameKey; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden>{GAME_PATHS[k]}</svg>;
}
const ideaKey = (d: Partial<Draft>): GameKey => (d.type === 'spin' ? (d.config?.game ?? 'wheel') : (d.type ?? 'claim')) as GameKey;
const STYLE_TRIGGER: Record<GameStyle, string> = { wheel: 'SPIN', slot: 'JACKPOT', box: 'KOTAK', scratch: 'GOSOK', angpao: 'ANGPAO', circuit: 'PUZZLE', fishing: 'MANCING' };
const gameOf = (c: Pick<Campaign, 'type'> & { config?: Campaign['config'] }) => GAMES().find((g) => g.key === (c.type === 'spin' ? (c.config?.game ?? 'wheel') : c.type))!;
const previewUrl = (g: GameStyle) => `${CHAT_ORIGIN}/play/demo?g=${g}`;
const TRIGGER = (c: Pick<Campaign, 'type' | 'keyword'> & { config?: Campaign['config'] }) => c.keyword || (c.type === 'spin' ? STYLE_TRIGGER[c.config?.game ?? 'wheel'] : c.type === 'checkin' ? 'CHECKIN' : c.type === 'quiz' ? 'KUIS' : '—');
// Keys are server status codes (data); only the labels are translated.
const STATUS = (): Record<string, { label: string; cls: string }> => ({
  draft: { label: 'Draft', cls: 'bg-slate-100 text-slate-600' },
  active: { label: L('Aktif', 'Active'), cls: 'bg-emerald-50 text-emerald-700' },
  paused: { label: L('Dijeda', 'Paused'), cls: 'bg-amber-50 text-amber-700' },
  ended: { label: L('Selesai', 'Ended'), cls: 'bg-slate-200 text-slate-500' },
});
const CLAIM_STATUS = (): Record<string, { label: string; cls: string }> => ({
  pending: { label: L('Menunggu', 'Pending'), cls: 'bg-amber-50 text-amber-700' },
  issued: { label: L('Kode dikirim', 'Code sent'), cls: 'bg-sky-50 text-sky-700' },
  approved: { label: L('Disetujui', 'Approved'), cls: 'bg-emerald-50 text-emerald-700' },
  rejected: { label: L('Ditolak', 'Rejected'), cls: 'bg-red-50 text-red-700' },
  done: { label: L('Poin saja', 'Points only'), cls: 'bg-slate-100 text-slate-600' },
  lost: { label: L('Zonk', 'No prize'), cls: 'bg-slate-100 text-slate-500' },
});
const REWARD_KEYS = ['voucher', 'manual', 'none'] as const;
const REWARD_LABEL = (): Record<(typeof REWARD_KEYS)[number], string> => ({ voucher: L('Kode voucher otomatis', 'Automatic voucher code'), manual: L('Manual (agen proses)', 'Manual (agent processes)'), none: L('Poin saja', 'Points only') });
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString(EN ? 'en-GB' : 'id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const toLocalInput = (iso: string | null) => { if (!iso) return ''; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const inDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString();

type Draft = Omit<Campaign, 'id'> & { id?: number };
const EMPTY: Draft = {
  companyId: null, name: '', type: 'claim', keyword: '', description: '', terms: '', startsAt: null, endsAt: null, status: 'draft', rewardMode: 'manual',
  rewardLabel: '', perCustomerLimit: 1, limitPeriod: 'once', totalQuota: null, requireUsername: false, points: 10, config: {}, offerInChat: true, timezone: 'Asia/Jakarta',
  voucherAuto: true, voucherPrefix: '', voucherValidDays: 30,
};

// ── campaign ideas (one click → the form, pre-filled) ────────────────────────
// Ideas follow the ACTIVE market's business type (Markets › business type),
// owner 2026-12-04: "kata2 content mengikuti market yang dipilih, misalnya
// online shop maka idenya tentang online shop". Casino-only ideas (jackpot,
// cashback on losses) only show for casino markets.
export type Biz = 'casino' | 'shop' | 'fnb' | 'finance' | 'topup' | 'general';
export function bizOf(desc: string): Biz {
  const t = businessTypeOf(desc ?? '');
  if (t === 'casino') return 'casino';
  if (t === 'ecommerce' || t === 'retail') return 'shop';
  if (t === 'fnb') return 'fnb';
  if (t === 'broker' || t === 'securities' || t === 'bank' || t === 'lending' || t === 'insurance') return 'finance';
  if (t === 'games') return 'topup';
  return 'general';
}
type Vocab = { who: string; Who: string; act: string; first: string; small: string; mid: string; big: string; account: boolean; quiz: Array<{ q: string; options: string[]; answer: number }> };
const VOCAB: Record<Biz, Vocab> = {
  casino: { who: 'member', Who: 'Member', act: 'bermain', first: 'deposit pertama', small: 'Voucher 10rb', mid: 'Bonus 25rb', big: 'Bonus 50rb', account: true, quiz: [
    { q: 'Berapa minimal deposit di situs kami?', options: ['10rb', '25rb', '50rb'], answer: 0 },
    { q: 'Jam operasional CS kami?', options: ['08–17', '24 jam', '09–21'], answer: 1 },
    { q: 'Ketik apa untuk cek poin?', options: ['SALDO', 'POIN', 'BONUS'], answer: 1 }] },
  shop: { who: 'pelanggan', Who: 'Pelanggan', act: 'belanja', first: 'belanja pertama', small: 'Voucher belanja 10rb', mid: 'Voucher belanja 25rb', big: 'Voucher belanja 50rb', account: false, quiz: [
    { q: 'Minimal belanja untuk gratis ongkir?', options: ['50rb', '100rb', '150rb'], answer: 1 },
    { q: 'Berapa lama batas pengembalian barang?', options: ['3 hari', '7 hari', '30 hari'], answer: 1 },
    { q: 'Ketik apa untuk cek poin?', options: ['SALDO', 'POIN', 'BONUS'], answer: 1 }] },
  fnb: { who: 'pelanggan', Who: 'Pelanggan', act: 'pesan', first: 'pesanan pertama', small: 'Gratis minuman', mid: 'Voucher makan 25rb', big: 'Voucher makan 50rb', account: false, quiz: [
    { q: 'Menu andalan kami adalah…', options: ['Nasi goreng', 'Ayam bakar', 'Mie ayam'], answer: 1 },
    { q: 'Jam buka kami?', options: ['08–17', '10–22', '24 jam'], answer: 1 },
    { q: 'Ketik apa untuk cek poin?', options: ['SALDO', 'POIN', 'BONUS'], answer: 1 }] },
  finance: { who: 'nasabah', Who: 'Nasabah', act: 'bertransaksi', first: 'transaksi pertama', small: 'Voucher 10rb', mid: 'Cashback biaya admin 25rb', big: 'Voucher 50rb', account: true, quiz: [
    { q: 'Cara paling aman menjaga akun Anda?', options: ['Bagikan OTP ke CS', 'Jangan pernah bagikan OTP', 'Simpan PIN di chat'], answer: 1 },
    { q: 'Jam operasional CS kami?', options: ['08–17', '24 jam', '09–21'], answer: 1 },
    { q: 'Ketik apa untuk cek poin?', options: ['SALDO', 'POIN', 'BONUS'], answer: 1 }] },
  topup: { who: 'pelanggan', Who: 'Pelanggan', act: 'top-up', first: 'top-up pertama', small: 'Bonus diamond 10rb', mid: 'Diskon top-up 25rb', big: 'Voucher top-up 50rb', account: true, quiz: [
    { q: 'Berapa lama top-up masuk ke akun game?', options: ['Instan', '1 hari', '3 hari'], answer: 0 },
    { q: 'Yang dibutuhkan untuk top-up?', options: ['Password akun', 'ID pemain', 'Kode OTP'], answer: 1 },
    { q: 'Ketik apa untuk cek poin?', options: ['SALDO', 'POIN', 'BONUS'], answer: 1 }] },
  general: { who: 'pelanggan', Who: 'Pelanggan', act: 'bertransaksi', first: 'transaksi pertama', small: 'Voucher 10rb', mid: 'Voucher 25rb', big: 'Voucher 50rb', account: false, quiz: [
    { q: 'Jam operasional CS kami?', options: ['08–17', '24 jam', '09–21'], answer: 1 },
    { q: 'Di mana info promo terbaru kami?', options: ['Chat CS ini', 'Tidak ada', 'Hanya di toko'], answer: 0 },
    { q: 'Ketik apa untuk cek poin?', options: ['SALDO', 'POIN', 'BONUS'], answer: 1 }] },
};
// English counterpart of VOCAB (same Biz keys) — used when the market's language is English.
const VOCAB_EN: Record<Biz, Vocab> = {
  casino: { who: 'member', Who: 'Member', act: 'play', first: 'first deposit', small: '10k voucher', mid: '25k bonus', big: '50k bonus', account: true, quiz: [
    { q: 'What is the minimum deposit on our site?', options: ['10k', '25k', '50k'], answer: 0 },
    { q: 'What are our CS operating hours?', options: ['08–17', '24 hours', '09–21'], answer: 1 },
    { q: 'What do you type to check your points?', options: ['BALANCE', 'POINTS', 'BONUS'], answer: 1 }] },
  shop: { who: 'customer', Who: 'Customer', act: 'shop', first: 'first purchase', small: '10k shopping voucher', mid: '25k shopping voucher', big: '50k shopping voucher', account: false, quiz: [
    { q: 'Minimum spend for free shipping?', options: ['50k', '100k', '150k'], answer: 1 },
    { q: 'How long is the return window?', options: ['3 days', '7 days', '30 days'], answer: 1 },
    { q: 'What do you type to check your points?', options: ['BALANCE', 'POINTS', 'BONUS'], answer: 1 }] },
  fnb: { who: 'customer', Who: 'Customer', act: 'order', first: 'first order', small: 'Free drink', mid: '25k meal voucher', big: '50k meal voucher', account: false, quiz: [
    { q: 'Our signature dish is…', options: ['Fried rice', 'Grilled chicken', 'Chicken noodles'], answer: 1 },
    { q: 'What are our opening hours?', options: ['08–17', '10–22', '24 hours'], answer: 1 },
    { q: 'What do you type to check your points?', options: ['BALANCE', 'POINTS', 'BONUS'], answer: 1 }] },
  finance: { who: 'client', Who: 'Client', act: 'transact', first: 'first transaction', small: '10k voucher', mid: '25k admin fee cashback', big: '50k voucher', account: true, quiz: [
    { q: 'What is the safest way to protect your account?', options: ['Share your OTP with CS', 'Never share your OTP', 'Keep your PIN in chat'], answer: 1 },
    { q: 'What are our CS operating hours?', options: ['08–17', '24 hours', '09–21'], answer: 1 },
    { q: 'What do you type to check your points?', options: ['BALANCE', 'POINTS', 'BONUS'], answer: 1 }] },
  topup: { who: 'customer', Who: 'Customer', act: 'top up', first: 'first top-up', small: '10k diamond bonus', mid: '25k top-up discount', big: '50k top-up voucher', account: true, quiz: [
    { q: 'How long does a top-up take to reach your game account?', options: ['Instant', '1 day', '3 days'], answer: 0 },
    { q: 'What do you need for a top-up?', options: ['Account password', 'Player ID', 'OTP code'], answer: 1 },
    { q: 'What do you type to check your points?', options: ['BALANCE', 'POINTS', 'BONUS'], answer: 1 }] },
  general: { who: 'customer', Who: 'Customer', act: 'transact', first: 'first transaction', small: '10k voucher', mid: '25k voucher', big: '50k voucher', account: false, quiz: [
    { q: 'What are our CS operating hours?', options: ['08–17', '24 hours', '09–21'], answer: 1 },
    { q: 'Where can you find our latest promos?', options: ['This CS chat', 'Nowhere', 'Only in store'], answer: 0 },
    { q: 'What do you type to check your points?', options: ['BALANCE', 'POINTS', 'BONUS'], answer: 1 }] },
};
export type Idea = { title: string; why: string; draft: Partial<Draft> };
export function ideasFor(biz: Biz, en: boolean = EN): Idea[] {
  const v = (en ? VOCAB_EN : VOCAB)[biz];
  const t = (id: string, e: string): string => (en ? e : id);
  const out: Array<Idea & { only?: Biz[] }> = [
    { title: t(`Sambutan ${v.who} baru`, `New ${v.who} welcome`), why: t(`Mengubah pengunjung jadi ${v.who}: klaim sekali dengan keyword dari iklan atau banner.`, `Turns visitors into ${v.who}s: a one-time claim with a keyword from an ad or banner.`),
      draft: { name: t(`Welcome ${v.Who} Baru`, `New ${v.Who} Welcome`), type: 'claim', keyword: 'WELCOME', rewardMode: biz === 'casino' ? 'manual' : 'voucher', rewardLabel: t(`Hadiah ${v.who} baru`, `New ${v.who} gift`), limitPeriod: 'once', requireUsername: v.account, points: 20, description: t(`Hadiah khusus ${v.who} baru`, `A special gift for new ${v.who}s`), terms: t(`1x per ${v.who}.${v.account ? ' Wajib username terdaftar.' : ''}`, `Once per ${v.who}.${v.account ? ' A registered username is required.' : ''}`) } },
    { title: 'Daily Spin', why: t('Alasan untuk chat setiap hari. Hadiah kecil dan "coba lagi" menjaga biaya tetap rendah.', 'A reason to chat every day. Small prizes and "try again" keep costs low.'),
      draft: { name: 'Daily Spin', type: 'spin', limitPeriod: 'day', perCustomerLimit: 1, points: 0, description: t('Putar roda hadiah 1x setiap hari', 'Spin the prize wheel once a day'), config: { prizes: [
        { key: 'p1', label: v.small, weight: 5, stock: 50, points: 10, reward: 'voucher' },
        { key: 'p2', label: t('+20 poin', '+20 points'), weight: 30, stock: null, points: 20, reward: 'none' },
        { key: 'p3', label: t('+5 poin', '+5 points'), weight: 40, stock: null, points: 5, reward: 'none' },
        { key: 'p4', label: t('Coba lagi besok', 'Try again tomorrow'), weight: 25, stock: null, points: 0, reward: 'none' },
      ] } } },
    { title: t('Jackpot Jumat', 'Friday Jackpot'), only: ['casino'], why: t('Slot 3 gulungan khusus hari Jumat: tiga simbol sama = hadiah. Seru untuk member yang suka slot, tanpa uang keluar.', 'A 3-reel slot just for Fridays: three matching symbols = prize. Fun for members who like slots, with no cash payout.'),
      draft: { name: t('Jackpot Jumat', 'Friday Jackpot'), type: 'spin', limitPeriod: 'week', description: t('Tarik jackpot setiap Jumat!', 'Pull the jackpot every Friday!'), config: { game: 'slot', prizes: [
        { key: 'p1', label: v.big, weight: 2, stock: 20, points: 50, reward: 'manual' },
        { key: 'p2', label: t('+30 poin', '+30 points'), weight: 30, stock: null, points: 30, reward: 'none' },
        { key: 'p3', label: t('Coba lagi', 'Try again'), weight: 68, stock: null, points: 0, reward: 'none' },
      ] } } },
    { title: t('Angpao Imlek / Lebaran', 'Holiday red envelope'), why: t(`Momen hari raya: angpao digital tiap hari selama 7 hari, cocok untuk broadcast musiman ke ${v.who}.`, `Holiday moment: a digital red envelope every day for 7 days, ideal for a seasonal broadcast to ${v.who}s.`),
      draft: { name: t('Angpao Hari Raya', 'Holiday Red Envelope'), type: 'spin', limitPeriod: 'day', startsAt: new Date().toISOString(), endsAt: inDays(7), description: t('Buka angpao hoki setiap hari selama 7 hari', 'Open a lucky red envelope every day for 7 days'), config: { game: 'angpao', prizes: [
        { key: 'p1', label: v.big, weight: 2, stock: 30, points: 88, reward: 'voucher' },
        { key: 'p2', label: v.small, weight: 18, stock: 100, points: 18, reward: 'voucher' },
        { key: 'p3', label: t('+8 poin', '+8 points'), weight: 80, stock: null, points: 8, reward: 'none' },
      ] } } },
    { title: t('Kotak Misteri gajian', 'Payday Mystery Box'), only: ['shop', 'fnb', 'topup', 'general'], why: t(`Tanggal gajian = orang ${v.act}. Kotak misteri dengan diskon besar mendorong ${biz === 'fnb' ? 'pesanan' : 'checkout'}.`, `Payday = people ${v.act}. A mystery box with big discounts drives ${biz === 'fnb' ? 'orders' : 'checkouts'}.`),
      draft: { name: t('Kotak Misteri Gajian', 'Payday Mystery Box'), type: 'spin', limitPeriod: 'once', startsAt: new Date().toISOString(), endsAt: inDays(3), description: t('Pilih kotakmu, diskon sampai 50%!', 'Pick your box, up to 50% off!'), config: { game: 'box', prizes: [
        { key: 'p1', label: t('Diskon 50%', '50% off'), weight: 3, stock: 10, points: 0, reward: 'voucher' },
        { key: 'p2', label: t('Diskon 20%', '20% off'), weight: 27, stock: null, points: 0, reward: 'voucher' },
        { key: 'p3', label: biz === 'shop' ? t('Gratis ongkir', 'Free shipping') : biz === 'fnb' ? t('Gratis antar', 'Free delivery') : t('Diskon 10%', '10% off'), weight: 70, stock: null, points: 0, reward: 'voucher' },
      ] } } },
    { title: t(`Gosok berhadiah ${v.who} baru`, `New ${v.who} scratch card`), why: t(`Sambutan ${v.who} baru yang lebih seru dari kode biasa: kartu gosok sekali.`, `A more exciting new-${v.who} welcome than a plain code: a one-time scratch card.`),
      draft: { name: t(`Gosok ${v.Who} Baru`, `New ${v.Who} Scratch Card`), type: 'spin', limitPeriod: 'once', description: t(`Gosok kartu sambutan untuk ${v.who} baru`, `Scratch the welcome card for new ${v.who}s`), config: { game: 'scratch', prizes: [
        { key: 'p1', label: v.mid, weight: 20, stock: null, points: 20, reward: 'voucher' },
        { key: 'p2', label: t('+50 poin', '+50 points'), weight: 80, stock: null, points: 50, reward: 'none' },
      ] } } },
    { title: t('Puzzle lampu mingguan', 'Weekly light puzzle'), why: t(`${v.Who} bermain sebentar sebelum hadiah terbuka, jadi lebih berkesan daripada sekadar klik.`, `${v.Who}s play briefly before the prize opens, which is more memorable than a single click.`),
      draft: { name: t('Puzzle Lampu Mingguan', 'Weekly Light Puzzle'), type: 'spin', limitPeriod: 'week', description: t('Nyalakan semua lampu dan buka hadiah mingguanmu!', 'Turn on all the lights and unlock your weekly prize!'), config: { game: 'circuit', difficulty: 'sedang', prizes: [
        { key: 'p1', label: v.big, weight: 10, stock: 20, points: 30, reward: 'voucher' },
        { key: 'p2', label: t('+30 poin', '+30 points'), weight: 50, stock: null, points: 30, reward: 'none' },
        { key: 'p3', label: t('Coba lagi minggu depan', 'Try again next week'), weight: 40, stock: null, points: 5, reward: 'none' },
      ] } } },
    { title: t('Check-in 7 hari', '7-day check-in'), why: t(`Streak membangun kebiasaan; hadiah besar di hari ke-7 membuat ${v.who} kembali.`, `Streaks build a habit; a big prize on day 7 keeps ${v.who}s coming back.`),
      draft: { name: t('Check-in 7 Hari', '7-Day Check-in'), type: 'checkin', points: 5, description: t('Check-in tiap hari, hadiah besar di hari ke-7', 'Check in every day, big prize on day 7'), config: { streakDays: 7, days: [
        { day: 3, label: t('+20 poin bonus', '+20 bonus points'), points: 20, reward: 'none' }, { day: 7, label: v.big, points: 50, reward: 'voucher' },
      ] } } },
    { title: t('Kuis Jumat', 'Friday Quiz'), why: t(`Edukasi ${biz === 'fnb' ? 'menu' : biz === 'finance' ? 'keamanan akun' : 'produk dan layanan'} sambil seru-seruan; jawaban benar = poin.`, `Teach ${biz === 'fnb' ? 'the menu' : biz === 'finance' ? 'account security' : 'products and services'} while having fun; correct answers = points.`),
      draft: { name: t('Kuis Jumat', 'Friday Quiz'), type: 'quiz', limitPeriod: 'week', rewardMode: 'none', points: 20, description: t('3 pertanyaan, menangkan poin', '3 questions, win points'), config: { passScore: 2, pointsPerCorrect: 10, questions: v.quiz } } },
    { title: t('Cashback akhir pekan', 'Weekend cashback'), only: ['casino'], why: t('Member mengajukan cashback lewat chat; agen cek di BO lalu setujui.', 'Members request cashback in chat; an agent checks the BO and approves.'),
      draft: { name: 'Cashback Weekend', type: 'claim', keyword: 'CASHBACK', rewardMode: 'manual', rewardLabel: t('Cashback 5%', '5% cashback'), limitPeriod: 'week', requireUsername: true, points: 10, terms: t('Berlaku Sabtu–Minggu, dihitung dari kekalahan bersih.', 'Valid Saturday–Sunday, calculated on net losses.') } },
    { title: t('Hadiah ulang tahun', 'Birthday gift'), why: t(`Personal dan disukai ${v.who}; agen memverifikasi tanggal lahir sebelum menyetujui.`, `Personal and loved by ${v.who}s; an agent verifies the date of birth before approving.`),
      draft: { name: t('Hadiah Ulang Tahun', 'Birthday Gift'), type: 'claim', keyword: en ? 'BIRTHDAY' : 'ULTAH', rewardMode: 'manual', rewardLabel: t('Hadiah ulang tahun', 'Birthday gift'), limitPeriod: 'once', requireUsername: v.account, points: 30, terms: t('Diklaim maksimal 7 hari setelah ulang tahun.', 'Claim within 7 days after your birthday.') } },
    { title: t('Ajak teman (referral)', 'Refer a friend'), why: t(`${v.Who} mengirim nama atau kontak temannya; agen cek ${v.first} teman lalu memberi hadiah.`, `${v.Who}s send a friend's name or contact; an agent checks the friend's ${v.first} and then gives the reward.`),
      draft: { name: t('Ajak Teman', 'Refer a Friend'), type: 'claim', keyword: en ? 'REFERRAL' : 'AJAKTEMAN', rewardMode: 'manual', rewardLabel: t('Hadiah referral', 'Referral reward'), limitPeriod: 'week', perCustomerLimit: 5, requireUsername: v.account, points: 25, terms: t(`Teman wajib melakukan ${v.first}.`, `Your friend must make a ${v.first}.`) } },
    { title: biz === 'fnb' ? t('Flash voucher makan', 'Flash meal voucher') : 'Flash voucher', only: ['shop', 'fnb', 'topup', 'general'], why: t('Kuota terbatas 24 jam menciptakan urgensi; kode langsung dikirim bot.', 'A limited 24-hour quota creates urgency; the bot sends the code instantly.'),
      draft: { name: 'Flash Voucher', type: 'claim', keyword: 'FLASH50', rewardMode: 'voucher', rewardLabel: biz === 'fnb' ? t('Diskon makan 50rb', '50k off your meal') : t('Diskon 50rb', '50k off'), limitPeriod: 'once', totalQuota: 50, points: 10, startsAt: new Date().toISOString(), endsAt: inDays(1), description: t('Hanya 50 voucher, 24 jam!', 'Only 50 vouchers, 24 hours!'), voucherAuto: true } },
    { title: t('Gratis ongkir', 'Free shipping'), only: ['shop'], why: t('Penghambat checkout terbesar di toko online adalah ongkir.', 'Shipping cost is the biggest checkout blocker in online stores.'),
      draft: { name: t('Gratis Ongkir', 'Free Shipping'), type: 'claim', keyword: en ? 'SHIPPING' : 'ONGKIR', rewardMode: 'voucher', rewardLabel: t('Gratis ongkir s/d 20rb', 'Free shipping up to 20k'), limitPeriod: 'week', points: 5, description: t('Voucher gratis ongkir mingguan', 'Weekly free shipping voucher'), voucherAuto: true } },
    { title: t('Gratis antar', 'Free delivery'), only: ['fnb'], why: t('Ongkos antar sering membuat pelanggan batal pesan; voucher mingguan mendorong pesanan ulang.', 'Delivery fees often make customers cancel; a weekly voucher drives repeat orders.'),
      draft: { name: t('Gratis Antar', 'Free Delivery'), type: 'claim', keyword: en ? 'DELIVERY' : 'ANTAR', rewardMode: 'voucher', rewardLabel: t('Gratis antar s/d 15rb', 'Free delivery up to 15k'), limitPeriod: 'week', points: 5, description: t('Voucher gratis antar mingguan', 'Weekly free delivery voucher'), voucherAuto: true } },
    { title: t('Comeback "Kangen kamu"', 'Comeback "We miss you"'), why: t(`Broadcast ke kontak lama dengan kode khusus untuk mengaktifkan kembali ${v.who} pasif.`, `Broadcast to past contacts with a special code to win back inactive ${v.who}s.`),
      draft: { name: t('Kangen Kamu', 'We Miss You'), type: 'claim', keyword: en ? 'MISSYOU' : 'KANGEN', rewardMode: biz === 'casino' ? 'manual' : 'voucher', rewardLabel: t('Hadiah comeback', 'Comeback gift'), limitPeriod: 'once', requireUsername: v.account, points: 15, description: t(`Khusus ${v.who} yang lama tidak ${v.act}`, `For ${v.who}s who haven't ${({ 'top up': 'topped up', shop: 'shopped', play: 'played', order: 'ordered' } as Record<string, string>)[v.act] ?? 'transacted'} in a while`) } },
    { title: t('Hadiah loyalitas (level)', 'Loyalty reward (level)'), why: t(`Poin dari semua campaign menaikkan level Bronze → Silver → Gold → Platinum; ${v.who} level tinggi bisa klaim hadiah.`, `Points from every campaign raise the level Bronze → Silver → Gold → Platinum; high-level ${v.who}s can claim a reward.`),
      draft: { name: t('Hadiah Level Gold', 'Gold Level Reward'), type: 'claim', keyword: 'GOLDGIFT', rewardMode: 'manual', rewardLabel: t(`Hadiah ${v.who} Gold`, `Gold ${v.who} reward`), limitPeriod: 'once', points: 0, terms: t('Khusus level Gold ke atas (cek POIN). Agen verifikasi level sebelum menyetujui.', 'Gold level and above only (type POINTS to check). An agent verifies the level before approving.') } },
  ];
  return out.filter((i) => !i.only || i.only.includes(biz)).map(({ only: _o, ...i }) => i);
}

// ── form ─────────────────────────────────────────────────────────────────────
function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label className="block text-xs font-medium text-slate-600 space-y-1"><span>{label}</span>{children}{hint && <span className="block font-normal text-[11px] text-slate-400">{hint}</span>}</label>;
}

const usesVoucher = (d: Draft): boolean =>
  ((d.type === 'claim' || d.type === 'quiz') && d.rewardMode === 'voucher')
  || (d.type === 'spin' && (d.config.prizes ?? []).some((p) => p.reward === 'voucher'))
  || (d.type === 'checkin' && (d.config.days ?? []).some((x) => x.reward === 'voucher'));
function CampaignForm({ initial, companies, onClose, onSaved }: { initial: Draft; companies: CompanyWhatsApp[]; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const cfg = d.config ?? {};
  const setCfg = (c: Draft['config']) => setD((x) => ({ ...x, config: c }));
  const save = async () => {
    setBusy(true);
    const r = await api.saveCampaign(d.id ?? null, d).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string }));
    setBusy(false);
    if (r.ok) { showToast(L(`Campaign "${d.name}" disimpan.`, `Campaign "${d.name}" saved.`)); onSaved(); } else showToast(r.reason ?? L('Gagal menyimpan.', 'Failed to save.'), 'error');
  };
  const prizes = cfg.prizes ?? [];
  const days = cfg.days ?? [];
  const qs = cfg.questions ?? [];
  const totalW = prizes.reduce((s, p) => s + (Number(p.weight) || 0), 0);
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 grid place-items-center p-4" onClick={onClose}>
      <div className="w-full max-w-3xl max-h-[92vh] overflow-y-auto rounded-xl bg-white p-5 shadow-xl space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between"><h3 className="text-base font-semibold">{d.id ? 'Edit campaign' : L('Campaign baru', 'New campaign')}</h3><button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700">✕</button></div>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label={L('Nama campaign', 'Campaign name')}><input className={inp} value={d.name} onChange={(e) => set('name', e.target.value)} maxLength={80} /></Field>
          <Field label={L('Jenis', 'Type')}><select className={inp} value={d.type} onChange={(e) => set('type', e.target.value as CampaignType)}>{(Object.entries(TYPE_LABEL()) as Array<[CampaignType, string]>).map(([t, l]) => <option key={t} value={t}>{l}</option>)}</select></Field>
          <Field label={L('Perusahaan', 'Company')}><select className={inp} value={d.companyId ?? ''} onChange={(e) => set('companyId', e.target.value ? Number(e.target.value) : null)}>
            <option value="">{L('Semua perusahaan di market ini', 'All companies in this market')}</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Keyword" hint={d.type === 'claim' ? L('Wajib. Pelanggan mengetik ini di chat (mis. HOKI12).', 'Required. Customers type this in chat (e.g. HOKI12).') : L(`Opsional — tanpa keyword pelanggan cukup mengetik ${TRIGGER({ type: d.type, keyword: null, config: d.config })}.`, `Optional — without a keyword customers just type ${TRIGGER({ type: d.type, keyword: null, config: d.config })}.`)}>
            <input className={inp} value={d.keyword ?? ''} onChange={(e) => set('keyword', e.target.value.toUpperCase().replace(/\s+/g, ''))} maxLength={24} placeholder="HOKI12" /></Field>
          <Field label={L('Deskripsi singkat (dilihat pelanggan)', 'Short description (seen by customers)')}><input className={inp} value={d.description} onChange={(e) => set('description', e.target.value)} maxLength={400} /></Field>
          <Field label={L('Syarat & ketentuan', 'Terms & conditions')}><input className={inp} value={d.terms} onChange={(e) => set('terms', e.target.value)} maxLength={800} /></Field>
          <Field label={L('Mulai', 'Starts')}><input type="datetime-local" className={inp} value={toLocalInput(d.startsAt)} onChange={(e) => set('startsAt', e.target.value ? new Date(e.target.value).toISOString() : null)} /></Field>
          <Field label={L('Selesai', 'Ends')}><input type="datetime-local" className={inp} value={toLocalInput(d.endsAt)} onChange={(e) => set('endsAt', e.target.value ? new Date(e.target.value).toISOString() : null)} /></Field>
          {d.type !== 'checkin' && <Field label={L('Batas per pelanggan', 'Limit per customer')}><div className="flex gap-2">
            <input type="number" min={1} className={`${inp} w-20`} value={d.perCustomerLimit} onChange={(e) => set('perCustomerLimit', Math.max(1, Number(e.target.value) || 1))} />
            <select className={inp} value={d.limitPeriod} onChange={(e) => set('limitPeriod', e.target.value as Draft['limitPeriod'])}><option value="once">{L('x selama campaign', 'x during the campaign')}</option><option value="day">{L('x per hari', 'x per day')}</option><option value="week">{L('x per minggu', 'x per week')}</option></select></div></Field>}
          <Field label={L('Kuota total (kosong = tanpa batas)', 'Total quota (empty = unlimited)')}><input type="number" min={1} className={inp} value={d.totalQuota ?? ''} onChange={(e) => set('totalQuota', e.target.value ? Number(e.target.value) : null)} /></Field>
          {(d.type === 'claim' || d.type === 'quiz') && <>
            <Field label={L('Cara hadiah diberikan', 'How the reward is given')}><select className={inp} value={d.rewardMode} onChange={(e) => set('rewardMode', e.target.value as Draft['rewardMode'])}>
              {REWARD_KEYS.map((k) => <option key={k} value={k}>{REWARD_LABEL()[k]}</option>)}</select></Field>
            <Field label={L('Nama hadiah', 'Reward name')}><input className={inp} value={d.rewardLabel} onChange={(e) => set('rewardLabel', e.target.value)} maxLength={120} placeholder={L('Diskon 10% / Bonus 20rb', '10% off / 20k bonus')} /></Field>
          </>}
          <Field label={d.type === 'quiz' ? L('Poin bonus jika lolos', 'Bonus points on pass') : d.type === 'checkin' ? L('Poin per check-in (default)', 'Points per check-in (default)') : L('Poin', 'Points')}><input type="number" min={0} className={inp} value={d.points} onChange={(e) => set('points', Math.max(0, Number(e.target.value) || 0))} /></Field>
          <Field label="Status"><select className={inp} value={d.status} onChange={(e) => set('status', e.target.value as Draft['status'])}>{Object.entries(STATUS()).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></Field>
        </div>
        {usesVoucher(d) && (
          <div className="rounded-lg border border-line bg-slate-50 p-3 space-y-2">
            <div className="text-sm font-semibold text-slate-800">{L('Kode voucher', 'Voucher codes')}</div>
            <div className="flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2"><input type="radio" checked={d.voucherAuto !== false} onChange={() => set('voucherAuto', true)} /> {L('Buat otomatis', 'Generate automatically')}</label>
              <label className="flex items-center gap-2"><input type="radio" checked={d.voucherAuto === false} onChange={() => set('voucherAuto', false)} /> {L('Hanya dari kode yang di-upload', 'Uploaded codes only')}</label>
            </div>
            {d.voucherAuto !== false && (
              <div className="grid sm:grid-cols-3 gap-3 text-sm">
                <Field label={L('Awalan kode', 'Code prefix')} hint={`${L('Contoh kode', 'Example code')}: ${(d.voucherPrefix || (d.keyword || d.name || 'VC')).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'VC'}-7K2QX9`}>
                  <input className={`${inp} uppercase`} maxLength={6} value={d.voucherPrefix ?? ''} onChange={(e) => set('voucherPrefix', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} placeholder={L('otomatis dari keyword', 'auto from keyword')} /></Field>
                <Field label={L('Berlaku (hari)', 'Valid for (days)')}><input type="number" min={1} max={3650} className={inp} value={d.voucherValidDays ?? 30} onChange={(e) => set('voucherValidDays', Math.max(1, Number(e.target.value) || 30))} /></Field>
              </div>
            )}
            <div className="text-xs text-slate-500">{d.voucherAuto !== false
              ? L('Kode yang di-upload (menu Voucher di kartu campaign) dipakai lebih dulu; kalau habis atau tidak ada, sistem membuat kode unik baru. Cek dan tandai kode yang dipakai di tab Voucher.', 'Uploaded codes (Voucher menu on the campaign card) are used first; when they run out or none exist, the system generates a new unique code. Check and mark used codes in the Voucher tab.')
              : L('Kalau kode yang di-upload habis, klaim menunggu review di tab Klaim.', 'When the uploaded codes run out, claims wait for review in the Claims tab.')}</div>
          </div>
        )}
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={d.requireUsername} onChange={(e) => set('requireUsername', e.target.checked)} /> {L('Wajib username akun member', 'Require member account username')}</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={d.offerInChat} onChange={(e) => set('offerInChat', e.target.checked)} /> {L('Bot boleh menawarkan campaign ini di chat', 'Bot may offer this campaign in chat')}</label>
        </div>

        {d.type === 'spin' && (
          <div className="space-y-2">
            <div className="text-sm font-semibold text-slate-800">{L('Jenis game', 'Game type')}</div>
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
              {GAMES().filter((g) => g.preview).map((g) => {
                const on = (cfg.game ?? 'wheel') === g.key;
                return (
                  <button key={g.key} type="button" onClick={() => setCfg({ ...cfg, game: g.key as GameStyle })}
                    className={`rounded-lg border px-3 py-2.5 text-left transition ${on ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600' : 'border-line bg-white hover:border-slate-300'}`}>
                    <span className={on ? 'text-brand-700' : 'text-slate-500'}><GameIcon k={g.key} /></span>
                    <div className={`mt-1.5 text-xs font-semibold ${on ? 'text-brand-700' : 'text-slate-800'}`}>{g.name}</div>
                    <div className="font-mono text-[10px] text-slate-400">{g.trigger}</div>
                  </button>
                );
              })}
            </div>
            {cfg.game === 'circuit' && (
              <Field label={L('Tingkat kesulitan', 'Difficulty')} hint={L('Puzzle hanya syarat membuka hadiah; peluang menang tetap diatur oleh bobot hadiah di bawah.', 'The puzzle only gates the prize; win chances are still set by the prize weights below.')}>
                <select className={`${inp} w-64`} value={cfg.difficulty ?? 'mudah'} onChange={(e) => setCfg({ ...cfg, difficulty: e.target.value as CircuitDifficulty })}>
                  <option value="mudah">{L('Mudah: papan 4×4, sekitar 20 detik', 'Easy: 4×4 board, about 20 seconds')}</option>
                  <option value="sedang">{L('Sedang: papan 5×5, sekitar 45 detik', 'Medium: 5×5 board, about 45 seconds')}</option>
                  <option value="sulit">{L('Sulit: papan 6×6, 1–2 menit', 'Hard: 6×6 board, 1–2 minutes')}</option>
                </select>
              </Field>
            )}
            <a className="inline-block text-xs text-brand-600 hover:underline" href={previewUrl(cfg.game ?? 'wheel') + (cfg.game === 'circuit' ? `&d=${cfg.difficulty ?? 'mudah'}` : '')} target="_blank" rel="noreferrer">{L('Lihat preview game ini', 'Preview this game')} ↗</a>
          </div>
        )}
        {d.type === 'spin' && (
          <div className="space-y-2">
            <div className="text-sm font-semibold">{L('Hadiah', 'Prizes')} <span className="font-normal text-xs text-slate-500">— {L(`peluang = bobot / total bobot (${totalW}). Stok kosong = tak terbatas. Hadiah "poin saja" dengan 0 poin = zonk.`, `chance = weight / total weight (${totalW}). Empty stock = unlimited. A "points only" prize with 0 points = no prize.`)}</span></div>
            {prizes.map((p, i) => (
              <div key={i} className="grid grid-cols-12 gap-2 items-center">
                <input className={`${inp} col-span-4`} placeholder={L('Label hadiah', 'Prize label')} value={p.label} onChange={(e) => setCfg({ ...cfg, prizes: prizes.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)) })} />
                <input type="number" className={`${inp} col-span-1`} title={L('Bobot', 'Weight')} value={p.weight} onChange={(e) => setCfg({ ...cfg, prizes: prizes.map((x, k) => (k === i ? { ...x, weight: Number(e.target.value) || 0 } : x)) })} />
                <span className="col-span-1 text-[11px] text-slate-500">{totalW ? `${Math.round(((Number(p.weight) || 0) / totalW) * 100)}%` : '—'}</span>
                <input type="number" className={`${inp} col-span-2`} placeholder={L('Stok', 'Stock')} value={p.stock ?? ''} onChange={(e) => setCfg({ ...cfg, prizes: prizes.map((x, k) => (k === i ? { ...x, stock: e.target.value === '' ? null : Number(e.target.value) } : x)) })} />
                <input type="number" className={`${inp} col-span-1`} title={L('Poin', 'Points')} value={p.points} onChange={(e) => setCfg({ ...cfg, prizes: prizes.map((x, k) => (k === i ? { ...x, points: Number(e.target.value) || 0 } : x)) })} />
                <select className={`${inp} col-span-2`} value={p.reward} onChange={(e) => setCfg({ ...cfg, prizes: prizes.map((x, k) => (k === i ? { ...x, reward: e.target.value as typeof p.reward } : x)) })}>
                  {REWARD_KEYS.map((k) => <option key={k} value={k}>{REWARD_LABEL()[k]}</option>)}</select>
                <button type="button" className="col-span-1 text-slate-400 hover:text-red-600" onClick={() => setCfg({ ...cfg, prizes: prizes.filter((_, k) => k !== i) })}>✕</button>
              </div>
            ))}
            <button type="button" className={btnGhost} onClick={() => setCfg({ ...cfg, prizes: [...prizes, { key: `p${Date.now() % 100000}`, label: '', weight: 10, stock: null, points: 0, reward: 'none' }] })}>+ {L('Hadiah', 'Prize')}</button>
            <div className="text-[11px] text-slate-500">{L(`Kolom: label · bobot · peluang · stok · poin · cara hadiah. Kode voucher per hadiah di-upload dengan kode hadiah (mis. ${prizes[0]?.key ?? 'p1'}).`, `Columns: label · weight · chance · stock · points · reward type. Per-prize voucher codes are uploaded with the prize key (e.g. ${prizes[0]?.key ?? 'p1'}).`)}</div>
          </div>
        )}
        {d.type === 'checkin' && (
          <div className="space-y-2">
            <Field label={L('Panjang siklus streak (hari)', 'Streak cycle length (days)')}><input type="number" min={2} max={30} className={`${inp} w-24`} value={cfg.streakDays ?? 7} onChange={(e) => setCfg({ ...cfg, streakDays: Number(e.target.value) || 7 })} /></Field>
            <div className="text-sm font-semibold">{L('Hadiah hari tertentu', 'Rewards on specific days')} <span className="font-normal text-xs text-slate-500">— {L('hari lain dapat poin default. Bolos sehari = streak mulai dari 1.', 'other days earn the default points. Missing a day = streak restarts at 1.')}</span></div>
            {days.map((x, i) => (
              <div key={i} className="grid grid-cols-12 gap-2 items-center">
                <span className="col-span-1 text-xs text-slate-500">{L('Hari', 'Day')}</span>
                <input type="number" min={1} className={`${inp} col-span-2`} value={x.day} onChange={(e) => setCfg({ ...cfg, days: days.map((y, k) => (k === i ? { ...y, day: Number(e.target.value) || 1 } : y)) })} />
                <input className={`${inp} col-span-4`} placeholder={L('Label hadiah', 'Reward label')} value={x.label} onChange={(e) => setCfg({ ...cfg, days: days.map((y, k) => (k === i ? { ...y, label: e.target.value } : y)) })} />
                <input type="number" className={`${inp} col-span-2`} title={L('Poin', 'Points')} value={x.points} onChange={(e) => setCfg({ ...cfg, days: days.map((y, k) => (k === i ? { ...y, points: Number(e.target.value) || 0 } : y)) })} />
                <select className={`${inp} col-span-2`} value={x.reward} onChange={(e) => setCfg({ ...cfg, days: days.map((y, k) => (k === i ? { ...y, reward: e.target.value as typeof x.reward } : y)) })}>
                  {REWARD_KEYS.map((k) => <option key={k} value={k}>{REWARD_LABEL()[k]}</option>)}</select>
                <button type="button" className="col-span-1 text-slate-400 hover:text-red-600" onClick={() => setCfg({ ...cfg, days: days.filter((_, k) => k !== i) })}>✕</button>
              </div>
            ))}
            <button type="button" className={btnGhost} onClick={() => setCfg({ ...cfg, days: [...days, { day: cfg.streakDays ?? 7, label: '', points: 20, reward: 'none' }] })}>+ {L('Hadiah hari', 'Day reward')}</button>
          </div>
        )}
        {d.type === 'quiz' && (
          <div className="space-y-3">
            <div className="flex gap-3">
              <Field label={L('Lolos jika benar minimal', 'Pass with at least (correct)')}><input type="number" min={1} className={`${inp} w-24`} value={cfg.passScore ?? qs.length} onChange={(e) => setCfg({ ...cfg, passScore: Number(e.target.value) || 1 })} /></Field>
              <Field label={L('Poin per jawaban benar', 'Points per correct answer')}><input type="number" min={0} className={`${inp} w-24`} value={cfg.pointsPerCorrect ?? 10} onChange={(e) => setCfg({ ...cfg, pointsPerCorrect: Number(e.target.value) || 0 })} /></Field>
            </div>
            {qs.map((q, i) => (
              <div key={i} className="rounded-lg border border-line p-3 space-y-2">
                <div className="flex gap-2"><input className={inp} placeholder={`${L('Pertanyaan', 'Question')} ${i + 1}`} value={q.q} onChange={(e) => setCfg({ ...cfg, questions: qs.map((x, k) => (k === i ? { ...x, q: e.target.value } : x)) })} />
                  <button type="button" className="text-slate-400 hover:text-red-600" onClick={() => setCfg({ ...cfg, questions: qs.filter((_, k) => k !== i) })}>✕</button></div>
                {q.options.map((o, j) => (
                  <div key={j} className="flex items-center gap-2">
                    <input type="radio" name={`ans-${i}`} checked={q.answer === j} onChange={() => setCfg({ ...cfg, questions: qs.map((x, k) => (k === i ? { ...x, answer: j } : x)) })} title={L('Jawaban benar', 'Correct answer')} />
                    <input className={inp} placeholder={`${L('Pilihan', 'Option')} ${j + 1}`} value={o} onChange={(e) => setCfg({ ...cfg, questions: qs.map((x, k) => (k === i ? { ...x, options: x.options.map((y, m) => (m === j ? e.target.value : y)) } : x)) })} />
                  </div>
                ))}
                {q.options.length < 6 && <button type="button" className="text-xs text-brand-600" onClick={() => setCfg({ ...cfg, questions: qs.map((x, k) => (k === i ? { ...x, options: [...x.options, ''] } : x)) })}>+ {L('pilihan', 'option')}</button>}
              </div>
            ))}
            <button type="button" className={btnGhost} onClick={() => setCfg({ ...cfg, questions: [...qs, { q: '', options: ['', ''], answer: 0 }] })}>+ {L('Pertanyaan', 'Question')}</button>
            <div className="text-[11px] text-slate-500">{L('Tandai jawaban benar dengan tombol bulat. Pelanggan menjawab dengan angka (1, 2, 3…).', 'Mark the correct answer with the round button. Customers answer with a number (1, 2, 3…).')}</div>
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2 border-t border-line">
          <button type="button" className={btnGhost} onClick={onClose}>{L('Batal', 'Cancel')}</button>
          <button type="button" className={btnPrimary} disabled={busy || !d.name.trim()} onClick={save}>{busy ? L('Menyimpan…', 'Saving…') : L('Simpan', 'Save')}</button>
        </div>
      </div>
    </div>
  );
}

// ── Campaign tab ─────────────────────────────────────────────────────────────
function ShareBox({ c, onClose }: { c: Campaign; onClose: () => void }) {
  const [s, setS] = useState<{ trigger: string; whatsapp: Array<{ label: string; url: string }>; text: string } | null>(null);
  useEffect(() => { api.campaignShare(c.id).then((r) => setS(r.share ?? null)).catch(() => {}); }, [c.id]);
  const copy = (t: string) => { void navigator.clipboard?.writeText(t); showToast(L('Disalin.', 'Copied.')); };
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 grid place-items-center p-4" onClick={onClose}>
      <div className="w-full max-w-xl rounded-xl bg-white p-5 shadow-xl space-y-3 text-sm" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between"><h3 className="font-semibold">{L('Bagikan', 'Share')} "{c.name}"</h3><button type="button" onClick={onClose} className="text-slate-400">✕</button></div>
        {!s ? <div className="text-slate-500">Loading…</div> : <>
          <div>{L('Pelanggan cukup mengetik', 'Customers just type')} <b className="font-mono">{s.trigger}</b> {L('di chat mana pun (widget, WhatsApp, Telegram, LINE).', 'in any chat (widget, WhatsApp, Telegram, LINE).')}</div>
          {s.whatsapp.length ? s.whatsapp.map((w) => (
            <div key={w.url} className="flex items-center gap-2"><span className="text-xs text-slate-500 w-48 truncate" title={w.label}>{w.label}</span>
              <input readOnly className={`${inp} font-mono text-xs`} value={w.url} /><button type="button" className={btnGhost} onClick={() => copy(w.url)}>{L('Salin', 'Copy')}</button></div>
          )) : <div className="text-xs text-slate-500">{L('Belum ada nomor WhatsApp terhubung untuk link wa.me (Team › WhatsApp).', 'No WhatsApp number connected yet for wa.me links (Team › WhatsApp).')}</div>}
          <div className="space-y-1"><div className="text-xs font-medium text-slate-600">{L('Teks siap posting (sosmed / grup / banner):', 'Ready-to-post text (social / groups / banner):')}</div>
            <textarea readOnly className={`${inp} h-28 text-xs`} value={s.text} /><button type="button" className={btnGhost} onClick={() => copy(s.text)}>{L('Salin teks', 'Copy text')}</button></div>
        </>}
      </div>
    </div>
  );
}

function VoucherUpload({ c, onClose, onDone }: { c: Campaign; onClose: () => void; onDone: () => void }) {
  const [codes, setCodes] = useState('');
  const [prize, setPrize] = useState('');
  const [busy, setBusy] = useState(false);
  const onFile = async (f: File | undefined) => { if (f) setCodes((await f.text()).slice(0, 2_000_000)); };
  const submit = async () => {
    setBusy(true);
    const r = await api.addCampaignVouchers(c.id, codes, prize || null).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string; added?: number; duplicates?: number }));
    setBusy(false);
    if (r.ok) { showToast(L(`${r.added} kode ditambahkan${r.duplicates ? `, ${r.duplicates} duplikat dilewati` : ''}.`, `${r.added} codes added${r.duplicates ? `, ${r.duplicates} duplicates skipped` : ''}.`)); onDone(); } else showToast(r.reason ?? L('Gagal.', 'Failed.'), 'error');
  };
  const prizes = (c.config.prizes ?? []).filter((p) => p.reward === 'voucher');
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 grid place-items-center p-4" onClick={onClose}>
      <div className="w-full max-w-lg rounded-xl bg-white p-5 shadow-xl space-y-3 text-sm" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-semibold">{L('Upload kode voucher', 'Upload voucher codes')} — {c.name}</h3>
        <p className="text-xs text-slate-500">{L('Satu kode per baris (atau CSV, kolom pertama). Bot memberikan 1 kode unik per klaim. Jika kode habis, klaim otomatis masuk ke Klaim (manual) dan tim mendapat alert.', 'One code per line (or CSV, first column). The bot gives 1 unique code per claim. If codes run out, claims automatically go to Claims (manual) and the team gets an alert.')}</p>
        {c.type === 'spin' && <Field label={L('Untuk hadiah', 'For prize')}><select className={inp} value={prize} onChange={(e) => setPrize(e.target.value)}>
          <option value="">{L('Semua hadiah voucher', 'All voucher prizes')}</option>{prizes.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select></Field>}
        <textarea className={`${inp} h-40 font-mono text-xs`} value={codes} onChange={(e) => setCodes(e.target.value)} placeholder={'DISKON-A1B2\nDISKON-C3D4'} />
        <input type="file" accept=".csv,.txt" onChange={(e) => void onFile(e.target.files?.[0])} className="text-xs" />
        <div className="flex justify-end gap-2"><button type="button" className={btnGhost} onClick={onClose}>{L('Batal', 'Cancel')}</button><button type="button" className={btnPrimary} disabled={busy || !codes.trim()} onClick={submit}>Upload</button></div>
      </div>
    </div>
  );
}

function CampaignList({ list, canEdit, onEdit, onReload, onCustomers }: { list: Campaign[]; canEdit: boolean; onEdit: (c: Draft) => void; onReload: () => void; onCustomers: (c: Campaign) => void }) {
  const [share, setShare] = useState<Campaign | null>(null);
  const [upload, setUpload] = useState<Campaign | null>(null);
  const setStatus = async (c: Campaign, status: string) => {
    const r = await api.setCampaignStatus(c.id, status).catch(() => ({ ok: false }));
    if (r.ok) { showToast(`${c.name}: ${STATUS()[status]?.label}.`); onReload(); } else showToast(L('Gagal.', 'Failed.'), 'error');
  };
  const del = async (c: Campaign) => {
    if (!(await confirmDialog({ title: L(`Hapus "${c.name}"?`, `Delete "${c.name}"?`), message: L('Campaign yang sudah punya klaim tidak dihapus, tapi diakhiri (riwayat klaim tetap ada).', 'Campaigns that already have claims are not deleted but ended (claim history is kept).'), okLabel: L('Hapus', 'Delete'), tone: 'danger' }))) return;
    const r: { ok: boolean; ended?: boolean } = await api.deleteCampaign(c.id).catch(() => ({ ok: false }));
    if (r.ok) { showToast(r.ended ? L('Campaign diakhiri (sudah ada klaim).', 'Campaign ended (it already has claims).') : L('Campaign dihapus.', 'Campaign deleted.')); onReload(); }
  };
  if (!list.length) return (
    <div className="rounded-xl border border-line bg-white px-6 py-12 text-center shadow-card">
      <div className="mx-auto grid h-10 w-10 place-items-center rounded-lg bg-slate-100 text-slate-500"><GameIcon k="box" /></div>
      <div className="mt-3 text-sm font-semibold text-slate-900">{L('Belum ada campaign di market ini', 'No campaigns in this market yet')}</div>
      <div className="mt-1 text-sm text-slate-500">{L('Mulai dari template game di atas, atau lihat tab Ide Campaign.', 'Start from a game template above, or see the Campaign ideas tab.')}</div>
    </div>
  );
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {list.map((c) => {
        const statuses = STATUS();
        const st = statuses[c.status] ?? statuses.draft!;
        const g = gameOf(c);
        const quotaPct = c.totalQuota ? Math.min(100, Math.round(((c.claims ?? 0) / c.totalQuota) * 100)) : null;
        const hasVoucher = (c.vouchersTotal ?? 0) > 0 || c.rewardMode === 'voucher' || (c.config.prizes ?? []).some((p) => p.reward === 'voucher');
        const stats = [
          { k: L('Klaim', 'Claims'), v: `${c.claims ?? 0}${c.totalQuota ? ` / ${c.totalQuota}` : ''}`, warn: false },
          { k: L('Pemain', 'Players'), v: String(c.players ?? 0), warn: false },
          { k: L('Perlu review', 'Needs review'), v: String(c.pending ?? 0), warn: (c.pending ?? 0) > 0 },
          { k: L('Sisa voucher', 'Vouchers left'), v: hasVoucher ? String(c.vouchersFree ?? 0) : '—', warn: hasVoucher && (c.vouchersFree ?? 0) < 5 },
        ];
        return (
          <div key={c.id} className="flex flex-col rounded-xl border border-line bg-white shadow-card">
            <div className="flex items-start gap-3 p-4">
              <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-600"><GameIcon k={g.key} /></div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <div className="truncate text-sm font-semibold text-slate-900">{c.name}</div>
                  <span className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium ${st.cls}`}>{st.label}</span>
                </div>
                <div className="mt-0.5 text-xs text-slate-500">{g.name} · {c.company ?? L('Semua perusahaan', 'All companies')}</div>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span>{L('Kata pemicu', 'Trigger word')}</span>
                  <button type="button" title={L('Salin', 'Copy')} onClick={() => { void navigator.clipboard?.writeText(TRIGGER(c)); showToast(L('Disalin.', 'Copied.')); }}
                    className="rounded border border-line bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700 hover:bg-slate-100">{TRIGGER(c)}</button>
                  {g.preview && <a href={previewUrl(g.preview)} target="_blank" rel="noreferrer" className="text-brand-600 hover:underline">Preview ↗</a>}
                </div>
                {c.description && <div className="mt-2 text-sm text-slate-600">{c.description}</div>}
              </div>
            </div>
            <dl className="grid grid-cols-4 divide-x divide-line border-y border-line">
              {stats.map((x) => (
                <div key={x.k} className="px-3 py-2">
                  <dt className="text-[11px] text-slate-500">{x.k}</dt>
                  <dd className={`text-sm font-semibold tabular-nums ${x.warn ? 'text-amber-700' : 'text-slate-900'}`}>{x.v}</dd>
                </div>
              ))}
            </dl>
            {quotaPct != null && <div className="h-1 bg-slate-100"><div className="h-full bg-brand-600" style={{ width: `${quotaPct}%` }} /></div>}
            <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-xs">
              <span className="text-slate-500">{fmt(c.startsAt)} – {fmt(c.endsAt)}</span>
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                <button type="button" className={btnGhost} onClick={() => onCustomers(c)}>{L('Peserta', 'Participants')}</button>
                {canEdit && <>
                  {c.status !== 'active' && c.status !== 'ended' && <button type="button" className={btnPrimary} onClick={() => void setStatus(c, 'active')}>{L('Aktifkan', 'Activate')}</button>}
                  {c.status === 'active' && <button type="button" className={btnGhost} onClick={() => void setStatus(c, 'paused')}>{L('Jeda', 'Pause')}</button>}
                  <button type="button" className={btnGhost} onClick={() => onEdit({ ...c })}>Edit</button>
                  <button type="button" className={btnGhost} onClick={() => setShare(c)}>{L('Bagikan', 'Share')}</button>
                  <button type="button" className={btnGhost} onClick={() => setUpload(c)}>Voucher</button>
                  <button type="button" className={btnGhost} onClick={() => onEdit({ ...c, id: undefined, name: `${c.name} (${L('salinan', 'copy')})`, keyword: c.keyword ? `${c.keyword}2`.slice(0, 24) : null, status: 'draft' })}>{L('Duplikat', 'Duplicate')}</button>
                  <button type="button" className={`${btn} text-red-600 hover:bg-red-50`} onClick={() => void del(c)}>{L('Hapus', 'Delete')}</button>
                </>}
              </div>
            </div>
          </div>
        );
      })}
      {share && <ShareBox c={share} onClose={() => setShare(null)} />}
      {upload && <VoucherUpload c={upload} onClose={() => setUpload(null)} onDone={() => { setUpload(null); onReload(); }} />}
    </div>
  );
}

// ── Klaim tab ────────────────────────────────────────────────────────────────
function Claims({ campaigns, canReview, canEdit }: { campaigns: Campaign[]; canReview: boolean; canEdit: boolean }) {
  const [f, setF] = useState<{ campaignId?: number; status: string; q: string }>({ status: 'pending', q: '' });
  const [rows, setRows] = useState<CampaignClaim[] | null>(null);
  const [openConv, setOpenConv] = useState<number | null>(null);
  const load = useCallback(() => { api.campaignClaims(f).then((r) => setRows(r.claims ?? [])).catch(() => setRows([])); }, [f]);
  useEffect(() => { load(); }, [load]);
  const review = async (c: CampaignClaim, approve: boolean) => {
    const note = window.prompt(approve ? L('Catatan untuk pelanggan (opsional), mis. "Bonus sudah masuk ke akun Anda":', 'Note for the customer (optional), e.g. "The bonus has been added to your account":') : L('Alasan penolakan (dikirim ke pelanggan):', 'Rejection reason (sent to the customer):'), '');
    if (note === null) return;
    const r = await api.reviewCampaignClaim(c.id, approve, note).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string; notified?: boolean }));
    if (r.ok) { showToast(L(`Klaim #${c.id} ${approve ? 'disetujui' : 'ditolak'}${r.notified ? ' — pelanggan sudah dikabari.' : ' (pelanggan belum bisa dikabari otomatis).'}`, `Claim #${c.id} ${approve ? 'approved' : 'rejected'}${r.notified ? ' — the customer has been notified.' : ' (the customer could not be notified automatically).'}`)); load(); } else showToast(r.reason ?? L('Gagal.', 'Failed.'), 'error');
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 items-end text-sm">
        <select className={`${inp} w-56`} value={f.campaignId ?? ''} onChange={(e) => setF({ ...f, campaignId: e.target.value ? Number(e.target.value) : undefined })}>
          <option value="">{L('Semua campaign', 'All campaigns')}</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select className={`${inp} w-44`} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
          <option value="">{L('Semua status', 'All statuses')}</option>{Object.entries(CLAIM_STATUS()).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
        <input className={`${inp} w-56`} placeholder={L('Cari pelanggan / username / kode', 'Search customer / username / code')} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        {canEdit && <a className={btnGhost} href={api.campaignClaimsCsvUrl({ campaignId: f.campaignId, status: f.status })}>Export CSV</a>}
      </div>
      <div className="text-xs text-slate-500">{EN ? <><b>Pending</b> claims: process the reward in the BO / store first, then click <b>Approve</b> — the customer is notified automatically in their chat.</> : <>Klaim <b>Menunggu</b>: proses hadiahnya di BO / toko dulu, lalu klik <b>Setujui</b> — pelanggan otomatis dikabari di chat-nya.</>}</div>
      {!rows ? <div className="text-sm text-slate-500">Loading…</div> : !rows.length ? <div className="text-sm text-slate-500">{L('Tidak ada klaim.', 'No claims.')}</div> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-white">
          <table className="w-full text-sm"><thead className="bg-slate-50 text-xs text-slate-500"><tr>
            <th className="p-2 text-left">#</th><th className="p-2 text-left">{L('Waktu', 'Time')}</th><th className="p-2 text-left">Campaign</th><th className="p-2 text-left">{L('Pelanggan', 'Customer')}</th><th className="p-2 text-left">Username</th>
            <th className="p-2 text-left">{L('Hadiah', 'Reward')}</th><th className="p-2 text-left">Status</th><th className="p-2" /></tr></thead>
            <tbody>{rows.map((c) => {
              const st = CLAIM_STATUS()[c.status] ?? { label: c.status, cls: 'bg-slate-100' };
              return (
                <tr key={c.id} className="border-t border-line align-top">
                  <td className="p-2 text-slate-400">{c.id}</td><td className="p-2 whitespace-nowrap text-xs">{fmt(c.createdAt)}</td><td className="p-2">{c.campaign}</td>
                  <td className="p-2 text-xs"><span className="font-mono">{c.customerKey.replace(/^wa:/, '+').replace(/@.*$/, '').slice(0, 28)}</span> <span className="text-slate-400">{c.channel}</span></td>
                  <td className="p-2">{c.username ?? '—'}</td>
                  <td className="p-2">{c.prizeLabel ?? '—'}{c.voucherCode && <div className="font-mono text-xs text-sky-700">{c.voucherCode}</div>}{c.points ? <div className="text-xs text-slate-400">+{c.points} {L('poin', 'points')}</div> : null}</td>
                  <td className="p-2"><span className={`rounded px-2 py-0.5 text-xs font-semibold ${st.cls}`}>{st.label}</span>{c.reviewedBy && <div className="text-[11px] text-slate-400">{c.reviewedBy}{c.reviewNote ? `: ${c.reviewNote}` : ''}</div>}</td>
                  <td className="p-2 whitespace-nowrap space-x-1">
                    {c.conversationId && <button type="button" className={btnGhost} onClick={() => setOpenConv(c.conversationId)}>Chat</button>}
                    {canReview && c.status === 'pending' && <>
                      <button type="button" className={`${btn} bg-emerald-600 text-white`} onClick={() => void review(c, true)}>{L('Setujui', 'Approve')}</button>
                      <button type="button" className={`${btn} text-red-600 hover:bg-red-50`} onClick={() => void review(c, false)}>{L('Tolak', 'Reject')}</button></>}
                  </td>
                </tr>
              );
            })}</tbody></table>
        </div>
      )}
      {openConv != null && <ConversationModal id={openConv} canEdit={canReview} onClose={() => setOpenConv(null)} />}
    </div>
  );
}

// ── Pemain tab ───────────────────────────────────────────────────────────────
function Players({ canEdit }: { canEdit: boolean }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<CampaignPlayer[] | null>(null);
  const load = useCallback(() => { api.campaignPlayers(q).then((r) => setRows(r.players ?? [])).catch(() => setRows([])); }, [q]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);
  const flag = async (p: CampaignPlayer, f: { rgOverride?: boolean; optOut?: boolean }) => {
    if (f.rgOverride && !(await confirmDialog({ title: L('Izinkan campaign untuk pelanggan ini?', 'Allow campaigns for this customer?'), message: L('Pelanggan ini diblokir dari campaign karena ada eskalasi risiko (mis. permintaan blokir akun, keluhan, self-harm) dalam 30 hari terakhir. Izinkan hanya jika itu salah tandai.', 'This customer is blocked from campaigns because of a risk escalation (e.g. account block request, complaint, self-harm) in the last 30 days. Allow only if it was flagged by mistake.'), okLabel: L('Izinkan', 'Allow'), tone: 'danger' }))) return;
    const r = await api.setCampaignPlayer(p.customerKey, f).catch(() => ({ ok: false }));
    if (r.ok) load(); else showToast(L('Gagal.', 'Failed.'), 'error');
  };
  const medal = (i: number) => <span className={`inline-grid h-6 w-6 place-items-center rounded-md text-xs font-semibold tabular-nums ${i < 3 ? 'bg-brand-50 text-brand-700' : 'text-slate-500'}`}>{i + 1}</span>;
  return (
    <div className="space-y-3">
      <div className="text-xs text-slate-500 max-w-3xl">{EN ? <>Points collected from all campaigns. Levels: Bronze 0 · Silver 100 · Gold 300 · Platinum 1000 points. Customers see their points & rank by typing <b>POINTS</b>.</> : <>Poin terkumpul dari semua campaign. Level: Bronze 0 · Silver 100 · Gold 300 · Platinum 1000 poin. Pelanggan melihat poin & peringkatnya dengan mengetik <b>POIN</b>.</>}</div>
      <input className={`${inp} w-72`} placeholder={L('Cari pelanggan', 'Search customer')} value={q} onChange={(e) => setQ(e.target.value)} />
      {!rows ? <div className="text-sm text-slate-500">Loading…</div> : !rows.length ? <div className="text-sm text-slate-500">{L('Belum ada pemain.', 'No players yet.')}</div> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-white">
          <table className="w-full text-sm"><thead className="bg-slate-50 text-xs text-slate-500"><tr>
            <th className="p-2 text-left">Rank</th><th className="p-2 text-left">{L('Pelanggan', 'Customer')}</th><th className="p-2 text-right">{L('Poin', 'Points')}</th><th className="p-2 text-left">Level</th>
            <th className="p-2 text-left">Streak</th><th className="p-2 text-right">{L('Klaim', 'Claims')}</th><th className="p-2 text-left">Broadcast</th>{canEdit && <th className="p-2 text-left">Override RG</th>}</tr></thead>
            <tbody>{rows.map((p, i) => (
              <tr key={p.customerKey} className="border-t border-line">
                <td className="p-2">{q ? '' : medal(i)}</td>
                <td className="p-2 text-xs"><div className="font-mono">{p.customerKey.replace(/^wa:/, '+').replace(/@.*$/, '').slice(0, 32)}</div>{p.displayName && <div className="text-slate-400">{p.displayName}</div>}</td>
                <td className="p-2 text-right font-semibold">{p.points}</td><td className="p-2">{p.level}</td>
                <td className="p-2 text-xs">{p.streak ? L(`${p.streak} hari (terbaik ${p.bestStreak})`, `${p.streak} days (best ${p.bestStreak})`) : '—'}</td><td className="p-2 text-right">{p.claims}</td>
                <td className="p-2 text-xs">{p.optOut ? <span className="text-slate-500">STOP</span> : L('Ya', 'Yes')}</td>
                {canEdit && <td className="p-2"><input type="checkbox" checked={p.rgOverride} onChange={(e) => void flag(p, { rgOverride: e.target.checked })} title={L('Izinkan campaign walau ada eskalasi risiko', 'Allow campaigns despite a risk escalation')} /></td>}
              </tr>
            ))}</tbody></table>
        </div>
      )}
    </div>
  );
}

// ── Customers tab ────────────────────────────────────────────────────────────
// One row per customer who played / claimed in this market's campaigns. With a
// campaign picked, the counts are for that campaign only (its participants).
const CHANNEL_LABEL: Record<string, string> = { whatsapp: 'WhatsApp', telegram: 'Telegram', line: 'LINE', widget: 'Web chat', livechat: 'LiveChat' }; // product names, same in both languages
function Customers({ campaigns, canEdit, canReview, initialCampaign }: { campaigns: Campaign[]; canEdit: boolean; canReview: boolean; initialCampaign?: number }) {
  const [f, setF] = useState<{ campaignId?: number; channel: string; q: string; result: string; sort: string }>({ campaignId: initialCampaign, channel: '', q: '', result: '', sort: 'recent' });
  useEffect(() => { setF((x) => ({ ...x, campaignId: initialCampaign })); }, [initialCampaign]);
  const [rows, setRows] = useState<CampaignCustomer[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [history, setHistory] = useState<CampaignClaim[] | null>(null);
  const [openConv, setOpenConv] = useState<number | null>(null);
  const load = useCallback(() => { setRows(null); api.campaignCustomers(f).then((r) => setRows(r.customers ?? [])).catch(() => setRows([])); }, [f]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);
  const toggle = (c: CampaignCustomer) => {
    if (open === c.customerKey) { setOpen(null); return; }
    setOpen(c.customerKey); setHistory(null);
    api.campaignClaims({ campaignId: f.campaignId, status: '', q: c.customerKey }).then((r) => setHistory((r.claims ?? []).filter((x) => x.customerKey === c.customerKey))).catch(() => setHistory([]));
  };
  const merge = async (c: CampaignCustomer) => {
    const to = window.prompt(L(`Gabungkan poin & riwayat ${c.contact} ke akun lain.\nPastikan identitasnya sudah dicek.\n\nIsi nomor WhatsApp (+62…) atau "username abc":`, `Merge points & history of ${c.contact} into another account.\nMake sure the identity has been checked.\n\nEnter a WhatsApp number (+62…) or "username abc":`), '');
    if (!to) return;
    const r = await api.mergeCustomer(c.customerKey, to).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string; moved?: number; total?: number }));
    if (r.ok) { showToast(L(`Digabung: ${r.moved ?? 0} poin dipindah, total ${r.total ?? 0}.`, `Merged: ${r.moved ?? 0} points moved, total ${r.total ?? 0}.`)); load(); } else showToast(r.reason ?? L('Gagal.', 'Failed.'), 'error');
  };
  const totals = useMemo(() => (rows ?? []).reduce((t, r) => ({ n: t.n + 1, wins: t.wins + (r.wins ? 1 : 0), pending: t.pending + r.pending }), { n: 0, wins: 0, pending: 0 }), [rows]);
  const camp = campaigns.find((c) => c.id === f.campaignId);
  const th = 'px-3 py-2 text-left font-medium';
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2 text-sm">
        <select className={`${inp} w-56`} value={f.campaignId ?? ''} onChange={(e) => setF({ ...f, campaignId: e.target.value ? Number(e.target.value) : undefined })}>
          <option value="">{L('Semua campaign', 'All campaigns')}</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select className={`${inp} w-36`} value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>
          <option value="">{L('Semua channel', 'All channels')}</option>{Object.entries(CHANNEL_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select className={`${inp} w-44`} value={f.result} onChange={(e) => setF({ ...f, result: e.target.value })}>
          <option value="">{L('Semua hasil', 'All results')}</option><option value="won">{L('Pernah menang', 'Has won')}</option><option value="pending">{L('Ada klaim menunggu', 'Has pending claims')}</option><option value="none">{L('Belum pernah menang', 'Never won')}</option></select>
        <select className={`${inp} w-40`} value={f.sort} onChange={(e) => setF({ ...f, sort: e.target.value })}>
          <option value="recent">{L('Aktivitas terbaru', 'Most recent activity')}</option><option value="plays">{L('Paling sering main', 'Most plays')}</option><option value="wins">{L('Paling banyak menang', 'Most wins')}</option><option value="points">{L('Poin tertinggi', 'Highest points')}</option></select>
        <input className={`${inp} w-56`} placeholder={L('Cari nomor / nama / username', 'Search number / name / username')} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        {canEdit && <a className={`${btnGhost} ml-auto`} href={api.campaignCustomersCsvUrl(f)}>Export CSV</a>}
      </div>
      {rows && <div className="text-xs text-slate-500">
        {camp ? <>{L('Peserta', 'Participants of')} <b className="text-slate-700">{camp.name}</b>: </> : null}
        <b className="text-slate-700 tabular-nums">{totals.n}</b> {L('pelanggan', 'customers')} · <b className="text-slate-700 tabular-nums">{totals.wins}</b> {L('pernah menang', 'have won')} · <b className="text-slate-700 tabular-nums">{totals.pending}</b> {L('klaim menunggu review', 'claims awaiting review')}
        {rows.length >= 1000 && L(' · menampilkan 1.000 teratas, persempit filter atau export CSV', ' · showing the top 1,000, narrow the filters or export CSV')}
      </div>}
      {!rows ? <div className="text-sm text-slate-500">Loading…</div> : !rows.length ? (
        <div className="rounded-xl border border-dashed border-line bg-white px-6 py-10 text-center text-sm text-slate-500">{camp ? L('Belum ada pelanggan yang ikut campaign ini.', 'No customers have joined this campaign yet.') : L('Belum ada pelanggan yang ikut campaign di market ini.', 'No customers have joined a campaign in this market yet.')}</div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line bg-white shadow-card">
          <table className="w-full text-sm"><thead className="border-b border-line bg-slate-50 text-xs text-slate-500"><tr>
            <th className={th}>{L('Pelanggan', 'Customer')}</th><th className={th}>Channel</th><th className={th}>{L('Campaign diikuti', 'Campaigns joined')}</th>
            <th className={`${th} text-right`}>{L('Main', 'Plays')}</th><th className={`${th} text-right`}>{L('Menang', 'Wins')}</th><th className={`${th} text-right`}>{L('Menunggu', 'Pending')}</th>
            <th className={th}>{L('Hadiah terakhir', 'Last prize')}</th><th className={`${th} text-right`}>{L('Poin', 'Points')}</th><th className={th}>{L('Terakhir aktif', 'Last active')}</th><th className="px-3 py-2" /></tr></thead>
            <tbody>{rows.map((c) => (
              <React.Fragment key={c.customerKey}>
                <tr className={`border-t border-line align-top hover:bg-slate-50 ${open === c.customerKey ? 'bg-slate-50' : ''}`}>
                  <td className="px-3 py-2">
                    <button type="button" className="text-left" onClick={() => toggle(c)}>
                      <div className="font-medium text-slate-800">{c.displayName || c.username || c.contact}</div>
                      <div className="font-mono text-xs text-slate-500">{c.contact}{c.username && c.displayName ? ` · ${c.username}` : ''}</div>
                    </button>
                    {!!c.links?.length && <div className="mt-0.5 text-[11px] text-slate-500">{L('Poin tersimpan juga dari', 'Points also saved from')}: {c.links.map((l) => `${l.contact} (${l.method === 'whatsapp' ? 'via WA' : l.method === 'username' ? 'via username' : L('oleh agent', 'by agent')})`).join(', ')}</div>}
                    {c.optOut && <div className="mt-0.5 text-[11px] text-slate-400">{L('Berhenti broadcast (STOP)', 'Opted out of broadcasts (STOP)')}</div>}
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-600">{c.channels.map((x) => CHANNEL_LABEL[x] ?? x).join(', ') || '—'}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">{c.campaigns.slice(0, 3).join(', ')}{c.campaigns.length > 3 ? ` +${c.campaigns.length - 3}` : ''}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.plays}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.wins}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.pending ? <span className="font-medium text-amber-700">{c.pending}</span> : <span className="text-slate-400">0</span>}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">{c.prizes[0] ?? <span className="text-slate-400">—</span>}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.points}<div className="text-[11px] text-slate-400">{c.level}</div></td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-600">{fmt(c.lastAt)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    <button type="button" className={btnGhost} onClick={() => toggle(c)}>{open === c.customerKey ? L('Tutup', 'Close') : L('Riwayat', 'History')}</button>
                    {c.conversationId && <button type="button" className={`${btnGhost} ml-1`} onClick={() => setOpenConv(c.conversationId)}>Chat</button>}
                    {canEdit && <button type="button" className={`${btnGhost} ml-1`} onClick={() => void merge(c)}>{L('Gabungkan', 'Merge')}</button>}
                  </td>
                </tr>
                {open === c.customerKey && (
                  <tr className="bg-slate-50"><td colSpan={10} className="px-3 pb-3">
                    <div className="rounded-lg border border-line bg-white">
                      <div className="border-b border-line px-3 py-2 text-xs text-slate-500">{L('Riwayat', 'History')} {camp ? L(`di ${camp.name}`, `in ${camp.name}`) : L('semua campaign', 'all campaigns')} · {L('pertama ikut', 'first joined')} {fmt(c.firstAt)}</div>
                      {!history ? <div className="px-3 py-2 text-xs text-slate-500">Loading…</div> : !history.length ? <div className="px-3 py-2 text-xs text-slate-500">{L('Tidak ada riwayat.', 'No history.')}</div> : (
                        <table className="w-full text-xs"><tbody>{history.map((h) => {
                          const st = CLAIM_STATUS()[h.status] ?? { label: h.status, cls: 'bg-slate-100' };
                          return (
                            <tr key={h.id} className="border-t border-line first:border-t-0">
                              <td className="whitespace-nowrap px-3 py-1.5 text-slate-500">{fmt(h.createdAt)}</td>
                              <td className="px-3 py-1.5">{h.campaign}</td>
                              <td className="px-3 py-1.5">{h.prizeLabel ?? '—'}{h.voucherCode && <span className="ml-2 font-mono text-brand-700">{h.voucherCode}</span>}</td>
                              <td className="px-3 py-1.5"><span className={`rounded px-2 py-0.5 font-medium ${st.cls}`}>{st.label}</span></td>
                              <td className="px-3 py-1.5 text-slate-400">{h.reviewedBy ? `${h.reviewedBy}${h.reviewNote ? `: ${h.reviewNote}` : ''}` : ''}</td>
                            </tr>
                          );
                        })}</tbody></table>
                      )}
                    </div>
                  </td></tr>
                )}
              </React.Fragment>
            ))}</tbody></table>
        </div>
      )}
      {openConv != null && <ConversationModal id={openConv} canEdit={canReview} onClose={() => setOpenConv(null)} />}
    </div>
  );
}

// ── Voucher tab ──────────────────────────────────────────────────────────────
// Check a code a customer shows, and mark it used (one time only).
// Keys are the voucher states the SERVER returns (data, keep as is); VSTATE_LABEL is display only.
const VSTATE: Record<string, string> = { aktif: 'bg-emerald-50 text-emerald-700', dipakai: 'bg-slate-100 text-slate-600', kedaluwarsa: 'bg-amber-50 text-amber-700', 'belum dibagikan': 'bg-slate-100 text-slate-500' };
const VSTATE_LABEL = (state: string): string => ({ aktif: L('Aktif', 'Active'), dipakai: L('Sudah dipakai', 'Used'), kedaluwarsa: L('Kedaluwarsa', 'Expired'), 'belum dibagikan': L('Belum dibagikan', 'Not issued yet') } as Record<string, string>)[state] ?? state;
function Vouchers({ campaigns, canEdit }: { campaigns: Campaign[]; canEdit: boolean }) {
  const [code, setCode] = useState('');
  const [found, setFound] = useState<VoucherInfo[] | null>(null);
  const [f, setF] = useState<{ campaignId?: number; state: string; q: string }>({ state: '', q: '' });
  const [rows, setRows] = useState<VoucherInfo[] | null>(null);
  const load = useCallback(() => { api.vouchers(f).then((r) => setRows(r.vouchers ?? [])).catch(() => setRows([])); }, [f]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);
  const check = async () => { if (!code.trim()) return; const r = await api.voucherLookup(code.trim()).catch(() => ({ ok: false, vouchers: [] as VoucherInfo[] })); setFound(r.vouchers ?? []); };
  const use = async (v: VoucherInfo) => {
    const expired = v.state === 'kedaluwarsa';
    const note = window.prompt(expired ? L(`Kode ${v.code} sudah kedaluwarsa. Tetap pakai? Tulis alasannya:`, `Code ${v.code} has expired. Use it anyway? Enter the reason:`) : L(`Tandai ${v.code} sudah dipakai. Catatan (opsional), mis. no. order / transaksi:`, `Mark ${v.code} as used. Note (optional), e.g. order / transaction no.:`), '');
    if (note === null) return;
    const r = await api.redeemVoucher(v.code, note, expired).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string }));
    if (r.ok) { showToast(L(`${v.code} ditandai sudah dipakai.`, `${v.code} marked as used.`)); void check(); load(); } else showToast(r.reason ?? L('Gagal.', 'Failed.'), 'error');
  };
  const card = (v: VoucherInfo) => (
    <div key={v.id} className="rounded-xl border border-line bg-white p-4 shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-mono text-lg font-semibold tracking-wide text-slate-900">{v.code}</div>
        <span className={`rounded px-2 py-0.5 text-xs font-medium ${VSTATE[v.state] ?? ''}`}>{VSTATE_LABEL(v.state === 'aktif' || v.state === 'dipakai' || v.state === 'kedaluwarsa' ? v.state : 'belum dibagikan')}</span>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-4">
        <div><dt className="text-xs text-slate-500">{L('Dari', 'Source')}</dt><dd className="text-slate-800">{v.source}</dd></div>
        <div><dt className="text-xs text-slate-500">{L('Hadiah', 'Prize')}</dt><dd className="text-slate-800">{v.prize ?? '—'}</dd></div>
        <div><dt className="text-xs text-slate-500">{L('Pelanggan', 'Customer')}</dt><dd className="font-mono text-xs text-slate-800">{v.customerKey ? v.customerKey.replace(/^wa:/, '+').replace(/@.*$/, '').replace(/^member:/, 'username ') : '—'}</dd></div>
        <div><dt className="text-xs text-slate-500">{L('Berlaku s/d', 'Valid until')}</dt><dd className="text-slate-800">{v.expiresAt ? fmt(v.expiresAt) : L('tanpa batas', 'no expiry')}</dd></div>
      </dl>
      {v.usedAt && <div className="mt-2 text-xs text-slate-500">{L('Dipakai', 'Used')} {fmt(v.usedAt)} {L('oleh', 'by')} {v.usedBy ?? '—'}{v.usedNote ? ` · ${v.usedNote}` : ''}</div>}
      {(v.state === 'aktif' || (v.state === 'kedaluwarsa' && canEdit)) && (
        <div className="mt-3"><button type="button" className={v.state === 'aktif' ? btnPrimary : btnGhost} onClick={() => void use(v)}>{v.state === 'aktif' ? L('Tandai dipakai', 'Mark as used') : L('Tetap pakai (kedaluwarsa)', 'Use anyway (expired)')}</button></div>
      )}
    </div>
  );
  return (
    <div className="space-y-4">
      <Card title={L('Cek kode voucher', 'Check voucher code')}>
        <div className="flex flex-wrap gap-2">
          <input className={`${inp} w-72 font-mono uppercase`} placeholder={L('Masukkan kode, mis. JKP-7K2QX9', 'Enter a code, e.g. JKP-7K2QX9')} value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void check(); }} />
          <button type="button" className={btnPrimary} onClick={() => void check()}>{L('Cek', 'Check')}</button>
        </div>
        <div className="mt-1 text-xs text-slate-500">{L('Setiap kode hanya bisa ditandai dipakai satu kali.', 'Each code can only be marked as used once.')}</div>
        {found && <div className="mt-3 space-y-2">{found.length ? found.map(card) : <div className="text-sm text-slate-500">{L('Kode tidak ditemukan di market ini.', 'Code not found in this market.')}</div>}</div>}
      </Card>
      <div className="flex flex-wrap items-end gap-2 text-sm">
        <select className={`${inp} w-56`} value={f.campaignId ?? ''} onChange={(e) => setF({ ...f, campaignId: e.target.value ? Number(e.target.value) : undefined })}>
          <option value="">{L('Semua sumber', 'All sources')}</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select className={`${inp} w-40`} value={f.state} onChange={(e) => setF({ ...f, state: e.target.value })}>
          <option value="">{L('Semua status', 'All statuses')}</option><option value="aktif">{VSTATE_LABEL('aktif')}</option><option value="dipakai">{VSTATE_LABEL('dipakai')}</option><option value="kedaluwarsa">{VSTATE_LABEL('kedaluwarsa')}</option></select>
        <input className={`${inp} w-56`} placeholder={L('Cari kode / pelanggan', 'Search code / customer')} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        {canEdit && <a className={`${btnGhost} ml-auto`} href={api.vouchersCsvUrl({ campaignId: f.campaignId, state: f.state })}>Export CSV</a>}
      </div>
      {!rows ? <div className="text-sm text-slate-500">Loading…</div> : !rows.length ? <div className="rounded-xl border border-dashed border-line bg-white px-6 py-10 text-center text-sm text-slate-500">{L('Belum ada kode yang dibagikan.', 'No codes issued yet.')}</div> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-white shadow-card">
          <table className="w-full text-sm"><thead className="border-b border-line bg-slate-50 text-xs text-slate-500"><tr>
            <th className="px-3 py-2 text-left font-medium">{L('Kode', 'Code')}</th><th className="px-3 py-2 text-left font-medium">{L('Dari', 'Source')}</th><th className="px-3 py-2 text-left font-medium">{L('Hadiah', 'Prize')}</th>
            <th className="px-3 py-2 text-left font-medium">{L('Pelanggan', 'Customer')}</th><th className="px-3 py-2 text-left font-medium">{L('Dibagikan', 'Issued')}</th><th className="px-3 py-2 text-left font-medium">{L('Berlaku s/d', 'Valid until')}</th><th className="px-3 py-2 text-left font-medium">Status</th><th className="px-3 py-2" /></tr></thead>
            <tbody>{rows.map((v) => (
              <tr key={v.id} className="border-t border-line align-top">
                <td className="px-3 py-2 font-mono text-xs">{v.code}{v.auto ? '' : <span className="ml-1 text-slate-400">(upload)</span>}</td>
                <td className="px-3 py-2 text-xs">{v.source}</td><td className="px-3 py-2 text-xs">{v.prize ?? '—'}</td>
                <td className="px-3 py-2 font-mono text-xs">{v.customerKey ? v.customerKey.replace(/^wa:/, '+').replace(/@.*$/, '').replace(/^member:/, 'username ').slice(0, 28) : '—'}</td>
                <td className="whitespace-nowrap px-3 py-2 text-xs">{fmt(v.issuedAt)}</td><td className="whitespace-nowrap px-3 py-2 text-xs">{v.expiresAt ? fmt(v.expiresAt) : '—'}</td>
                <td className="px-3 py-2"><span className={`rounded px-2 py-0.5 text-xs font-medium ${VSTATE[v.state] ?? ''}`}>{EN ? VSTATE_LABEL(v.state) : v.state}</span>{v.usedBy && <div className="text-[11px] text-slate-400">{v.usedBy}{v.usedNote ? `: ${v.usedNote}` : ''}</div>}</td>
                <td className="px-3 py-2 text-right">{v.state === 'aktif' && <button type="button" className={btnGhost} onClick={() => void use(v)}>{L('Tandai dipakai', 'Mark as used')}</button>}</td>
              </tr>
            ))}</tbody></table>
        </div>
      )}
    </div>
  );
}

// ── Tukar poin tab ───────────────────────────────────────────────────────────
// The catalog customers exchange points for (TUKAR POIN in chat) + manual requests.
type RewardDraft = Partial<PointReward> & { name: string; cost: number };
const EMPTY_REWARD: RewardDraft = { name: '', description: '', cost: 100, rewardMode: 'voucher', stock: null, voucherPrefix: '', voucherValidDays: 30, active: true, sort: 0 };
function Rewards({ canEdit, canReview, companies }: { canEdit: boolean; canReview: boolean; companies: CompanyWhatsApp[] }) {
  const [list, setList] = useState<PointReward[] | null>(null);
  const [edit, setEdit] = useState<RewardDraft | null>(null);
  const [st, setSt] = useState('pending');
  const [reqs, setReqs] = useState<PointRedemption[] | null>(null);
  const [openConv, setOpenConv] = useState<number | null>(null);
  const load = useCallback(() => { api.pointRewards().then((r) => setList(r.rewards ?? [])).catch(() => setList([])); }, []);
  const loadReqs = useCallback(() => { api.pointRedemptions(st).then((r) => setReqs(r.redemptions ?? [])).catch(() => setReqs([])); }, [st]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadReqs(); }, [loadReqs]);
  const save = async () => {
    if (!edit) return;
    const r = await api.savePointReward(edit.id ?? null, edit).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string }));
    if (r.ok) { showToast(L('Hadiah disimpan.', 'Reward saved.')); setEdit(null); load(); } else showToast(r.reason ?? L('Gagal.', 'Failed.'), 'error');
  };
  const del = async (r: PointReward) => {
    if (!(await confirmDialog({ title: L(`Hapus "${r.name}"?`, `Delete "${r.name}"?`), message: L('Hadiah yang sudah pernah ditukar hanya dinonaktifkan.', 'Rewards that have already been redeemed are only deactivated.'), okLabel: L('Hapus', 'Delete'), tone: 'danger' }))) return;
    const x = await api.deletePointReward(r.id).catch(() => ({ ok: false }));
    if (x.ok) { showToast('deactivated' in x && x.deactivated ? L('Hadiah dinonaktifkan.', 'Reward deactivated.') : L('Hadiah dihapus.', 'Reward deleted.')); load(); }
  };
  const review = async (d: PointRedemption, approve: boolean) => {
    const note = window.prompt(approve ? L('Catatan untuk pelanggan (opsional), mis. "Bonus sudah masuk ke akun Anda":', 'Note for the customer (optional), e.g. "The bonus has been added to your account":') : L('Alasan penolakan (dikirim ke pelanggan, poin dikembalikan):', 'Rejection reason (sent to the customer, points are refunded):'), '');
    if (note === null) return;
    const r = await api.reviewRedemption(d.id, approve, note).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string; notified?: boolean }));
    if (r.ok) { showToast(L(`Penukaran #${d.id} ${approve ? 'disetujui' : 'ditolak, poin dikembalikan'}.`, `Redemption #${d.id} ${approve ? 'approved' : 'rejected, points refunded'}.`)); loadReqs(); load(); } else showToast(r.reason ?? L('Gagal.', 'Failed.'), 'error');
  };
  const th = 'px-3 py-2 text-left font-medium';
  return (
    <div className="space-y-4">
      <div className="max-w-3xl text-xs text-slate-500">{EN ? <>Customers type <b>REDEEM POINTS</b> in chat, pick a reward number, then reply <b>YES</b>. Voucher rewards get a unique code instantly; manual rewards go to the request list below for an agent to process (rejected = points refunded). A customer&apos;s level does not drop when points are redeemed.</> : <>Pelanggan mengetik <b>TUKAR POIN</b> di chat, memilih nomor hadiah, lalu membalas <b>YA</b>. Hadiah voucher langsung mendapat kode unik; hadiah manual masuk daftar permintaan di bawah untuk diproses agent (ditolak = poin dikembalikan). Level pelanggan tidak turun saat poin ditukar.</>}</div>
      <Card title={L('Katalog hadiah', 'Reward catalog')} right={canEdit ? <button type="button" className={btnPrimary} onClick={() => setEdit({ ...EMPTY_REWARD })}>{L('Hadiah baru', 'New reward')}</button> : undefined}>
        {!list ? <div className="text-sm text-slate-500">Loading…</div> : !list.length ? <div className="text-sm text-slate-500">{L('Belum ada hadiah. Tambahkan, mis. "Voucher 20rb" seharga 100 poin.', 'No rewards yet. Add one, e.g. "20k voucher" for 100 points.')}</div> : (
          <div className="overflow-x-auto"><table className="w-full text-sm"><thead className="border-b border-line text-xs text-slate-500"><tr>
            <th className={th}>{L('Hadiah', 'Reward')}</th><th className={`${th} text-right`}>{L('Harga', 'Cost')}</th><th className={th}>{L('Jenis', 'Type')}</th><th className={`${th} text-right`}>{L('Stok', 'Stock')}</th><th className={`${th} text-right`}>{L('Ditukar', 'Redeemed')}</th><th className={th}>Status</th><th className="px-3 py-2" /></tr></thead>
            <tbody>{list.map((r) => (
              <tr key={r.id} className="border-t border-line">
                <td className="px-3 py-2"><div className="font-medium text-slate-800">{r.name}</div>{r.description && <div className="text-xs text-slate-500">{r.description}</div>}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.cost.toLocaleString(EN ? 'en-GB' : 'id-ID')} {L('poin', 'points')}</td>
                <td className="px-3 py-2 text-xs">{r.rewardMode === 'voucher' ? L(`Voucher otomatis (${r.voucherValidDays} hari)`, `Automatic voucher (${r.voucherValidDays} days)`) : L('Manual oleh agent', 'Manual by agent')}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.stock ?? '∞'}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.redeemed ?? 0}{r.pending ? <span className="text-amber-700"> ({r.pending} {L('menunggu', 'pending')})</span> : null}</td>
                <td className="px-3 py-2 text-xs">{r.active ? L('Aktif', 'Active') : <span className="text-slate-400">{L('Nonaktif', 'Inactive')}</span>}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right">{canEdit && <>
                  <button type="button" className={btnGhost} onClick={() => setEdit({ ...r, voucherPrefix: r.voucherPrefix ?? '' })}>Edit</button>
                  <button type="button" className={`${btn} ml-1 text-red-600 hover:bg-red-50`} onClick={() => void del(r)}>{L('Hapus', 'Delete')}</button></>}</td>
              </tr>
            ))}</tbody></table></div>
        )}
      </Card>
      {edit && (
        <Card title={edit.id ? `Edit "${edit.name}"` : L('Hadiah baru', 'New reward')}>
          <div className="grid gap-3 text-sm sm:grid-cols-3">
            <Field label={L('Nama hadiah', 'Reward name')}><input className={inp} value={edit.name} maxLength={80} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder={L('Voucher 20rb', '20k voucher')} /></Field>
            <Field label={L('Harga (poin)', 'Cost (points)')}><input type="number" min={1} className={inp} value={edit.cost} onChange={(e) => setEdit({ ...edit, cost: Math.max(1, Number(e.target.value) || 1) })} /></Field>
            <Field label={L('Stok (kosong = tanpa batas)', 'Stock (empty = unlimited)')}><input type="number" min={0} className={inp} value={edit.stock ?? ''} onChange={(e) => setEdit({ ...edit, stock: e.target.value === '' ? null : Math.max(0, Number(e.target.value) || 0) })} /></Field>
            <Field label={L('Jenis', 'Type')}><select className={inp} value={edit.rewardMode} onChange={(e) => setEdit({ ...edit, rewardMode: e.target.value as 'voucher' | 'manual' })}>
              <option value="voucher">{L('Voucher otomatis (kode langsung keluar)', 'Automatic voucher (code issued instantly)')}</option><option value="manual">{L('Manual (agent memproses, mis. bonus di BO)', 'Manual (agent processes, e.g. a bonus in the BO)')}</option></select></Field>
            {edit.rewardMode === 'voucher' && <>
              <Field label={L('Awalan kode', 'Code prefix')}><input className={`${inp} uppercase`} maxLength={6} value={edit.voucherPrefix ?? ''} onChange={(e) => setEdit({ ...edit, voucherPrefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} placeholder={L('otomatis dari nama', 'auto from name')} /></Field>
              <Field label={L('Berlaku (hari)', 'Valid for (days)')}><input type="number" min={1} className={inp} value={edit.voucherValidDays ?? 30} onChange={(e) => setEdit({ ...edit, voucherValidDays: Math.max(1, Number(e.target.value) || 30) })} /></Field>
            </>}
            <Field label={L('Perusahaan', 'Company')}><select className={inp} value={edit.companyId ?? ''} onChange={(e) => setEdit({ ...edit, companyId: e.target.value ? Number(e.target.value) : null })}>
              <option value="">{L('Semua perusahaan', 'All companies')}</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
            <Field label={L('Keterangan (opsional)', 'Description (optional)')}><input className={inp} maxLength={300} value={edit.description ?? ''} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
            <label className="flex items-center gap-2 self-end pb-2"><input type="checkbox" checked={edit.active !== false} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> {L('Aktif', 'Active')}</label>
          </div>
          <div className="mt-3 flex gap-2"><button type="button" className={btnPrimary} onClick={() => void save()}>{L('Simpan', 'Save')}</button><button type="button" className={btnGhost} onClick={() => setEdit(null)}>{L('Batal', 'Cancel')}</button></div>
        </Card>
      )}
      <Card title={L('Permintaan penukaran', 'Redemption requests')} right={<select className={`${inp} w-40`} value={st} onChange={(e) => setSt(e.target.value)}>
        <option value="pending">{L('Menunggu', 'Pending')}</option><option value="">{L('Semua', 'All')}</option><option value="issued">{L('Kode keluar', 'Code issued')}</option><option value="approved">{L('Disetujui', 'Approved')}</option><option value="rejected">{L('Ditolak', 'Rejected')}</option></select>}>
        {!reqs ? <div className="text-sm text-slate-500">Loading…</div> : !reqs.length ? <div className="text-sm text-slate-500">{L('Tidak ada permintaan.', 'No requests.')}</div> : (
          <div className="overflow-x-auto"><table className="w-full text-sm"><thead className="border-b border-line text-xs text-slate-500"><tr>
            <th className={th}>{L('Waktu', 'Time')}</th><th className={th}>{L('Pelanggan', 'Customer')}</th><th className={th}>{L('Hadiah', 'Reward')}</th><th className={`${th} text-right`}>{L('Poin', 'Points')}</th><th className={th}>Status</th><th className="px-3 py-2" /></tr></thead>
            <tbody>{reqs.map((d) => (
              <tr key={d.id} className="border-t border-line align-top">
                <td className="whitespace-nowrap px-3 py-2 text-xs">{fmt(d.createdAt)}</td>
                <td className="px-3 py-2 font-mono text-xs">{d.customerKey.replace(/^wa:/, '+').replace(/@.*$/, '').replace(/^member:/, 'username ').slice(0, 28)}</td>
                <td className="px-3 py-2">{d.reward}{d.voucherCode && <div className="font-mono text-xs text-brand-700">{d.voucherCode}</div>}</td>
                <td className="px-3 py-2 text-right tabular-nums">{d.cost}</td>
                <td className="px-3 py-2 text-xs">{({ pending: L('Menunggu', 'Pending'), issued: L('Kode keluar', 'Code issued'), approved: L('Disetujui', 'Approved'), rejected: L('Ditolak', 'Rejected') } as Record<string, string>)[d.status] ?? d.status}{d.reviewedBy && <div className="text-[11px] text-slate-400">{d.reviewedBy}{d.reviewNote ? `: ${d.reviewNote}` : ''}</div>}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right space-x-1">
                  {d.conversationId && <button type="button" className={btnGhost} onClick={() => setOpenConv(d.conversationId)}>Chat</button>}
                  {canReview && d.status === 'pending' && <>
                    <button type="button" className={btnPrimary} onClick={() => void review(d, true)}>{L('Setujui', 'Approve')}</button>
                    <button type="button" className={`${btn} text-red-600 hover:bg-red-50`} onClick={() => void review(d, false)}>{L('Tolak', 'Reject')}</button></>}
                </td>
              </tr>
            ))}</tbody></table></div>
        )}
      </Card>
      {openConv != null && <ConversationModal id={openConv} canEdit={canReview} onClose={() => setOpenConv(null)} />}
    </div>
  );
}

// ── Broadcast tab ────────────────────────────────────────────────────────────
function Broadcast({ campaigns, companies }: { campaigns: Campaign[]; companies: CompanyWhatsApp[] }) {
  const numbers = useMemo(() => companies.flatMap((c) => c.numbers.map((n) => ({ ...n, company: c.name }))), [companies]);
  const [bots, setBots] = useState<Array<{ id: number; name: string; enabled: boolean }>>([]);
  useEffect(() => { api.broadcastSenders().then((r) => setBots(r.telegram ?? [])).catch(() => {}); }, []);
  const [channel, setChannel] = useState<'whatsapp' | 'telegram'>('whatsapp');
  const [numberId, setNumberId] = useState<number | ''>('');
  const [brandId, setBrandId] = useState<number | ''>('');
  const [campaignId, setCampaignId] = useState<number | ''>('');
  const [days, setDays] = useState(30);
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState<{ count: number; perDay: number } | null>(null);
  const [confirm, setConfirm] = useState('');
  const [list, setList] = useState<CampaignBroadcast[]>([]);
  const [busy, setBusy] = useState(false);
  const tg = channel === 'telegram';
  const pick = (): BroadcastSenderPick | null => (tg ? (brandId ? { channel: 'telegram', brandId: Number(brandId) } : null) : (numberId ? { channel: 'whatsapp', numberId: Number(numberId) } : null));
  const load = useCallback(() => { api.campaignBroadcasts().then((r) => setList(r.broadcasts ?? [])).catch(() => {}); }, []);
  useEffect(() => { load(); const t = setInterval(load, 10_000); return () => clearInterval(t); }, [load]);
  useEffect(() => {
    const c = campaigns.find((x) => x.id === campaignId);
    if (c && !message) setMessage(`🎁 ${c.name}${c.description ? `\n${c.description}` : ''}\n\n${L(`Balas *${TRIGGER(c)}* untuk ikut sekarang!`, `Reply *${TRIGGER(c)}* to join now!`)}${c.terms ? `\n${L('S&K', 'T&C')}: ${c.terms}` : ''}`);
  }, [campaignId, campaigns, message]);
  useEffect(() => { setPreview(null); setConfirm(''); }, [channel, numberId, brandId, days]);
  const doPreview = async () => {
    const t = pick();
    if (!t) return;
    const r = await api.previewBroadcast(t, days).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string; count?: number; perDay?: number }));
    if (r.ok) setPreview({ count: r.count ?? 0, perDay: r.perDay ?? 200 }); else showToast(r.reason ?? L('Gagal.', 'Failed.'), 'error');
  };
  const start = async () => {
    const t = pick();
    if (!t) return;
    setBusy(true);
    const r = await api.startBroadcast({ ...t, campaignId: campaignId ? Number(campaignId) : null, days, message, confirmCount: Number(confirm) }).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string; total?: number }));
    setBusy(false);
    if (r.ok) { showToast(L(`Broadcast dimulai ke ${r.total} kontak.`, `Broadcast started to ${r.total} contacts.`)); setPreview(null); setConfirm(''); load(); } else showToast(r.reason ?? L('Gagal.', 'Failed.'), 'error');
  };
  const setSt = async (b: CampaignBroadcast, s: 'stopped' | 'paused' | 'running') => { await api.setBroadcastStatus(b.id, s).catch(() => {}); load(); };
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-lg border border-line bg-white p-0.5 text-sm">
        {(['whatsapp', 'telegram'] as const).map((c) => (
          <button key={c} type="button" onClick={() => setChannel(c)}
            className={`rounded-md px-4 py-1.5 ${channel === c ? 'bg-brand-600 font-medium text-white' : 'text-slate-600 hover:text-slate-900'}`}>{c === 'whatsapp' ? 'WhatsApp' : 'Telegram'}</button>
        ))}
      </div>
      {tg ? (
        <div className="max-w-3xl space-y-1 rounded-lg border border-line bg-slate-50 p-3 text-xs text-slate-600">
          {EN ? <>Telegram uses the official Bot API, so there is no risk of being blocked like on WhatsApp. Broadcasts are sent from the brand bot
          to customers who chatted with that bot in the last N days · 1 message every 1–3 seconds · only between 08:00–21:00 · max {preview?.perDay ?? 1000} messages/bot/day ·
          skips anyone who typed STOP and customers with a risk escalation. Customers who blocked the bot are skipped automatically.</> : <>Telegram memakai Bot API resmi, jadi tidak ada risiko diblokir seperti WhatsApp. Broadcast dikirim dari bot brand
          ke pelanggan yang pernah chat ke bot itu dalam N hari terakhir · 1 pesan tiap 1–3 detik · hanya jam 08:00–21:00 · maks {preview?.perDay ?? 1000} pesan/bot/hari ·
          melewati yang mengetik STOP dan pelanggan dengan eskalasi risiko. Pelanggan yang sudah memblokir bot otomatis dilewati.</>}
        </div>
      ) : (
        <div className="max-w-3xl space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
          {EN ? <><b>Important — risk of the number being blocked by WhatsApp.</b> The WhatsApp connection here is unofficial (WhatsApp Web). To stay safe, broadcasts automatically:
          go only to contacts who chatted with that number in the last N days · 1 message every 8–20 seconds · only between 08:00–21:00 · max {preview?.perDay ?? 200} messages/number/day ·
          skip anyone who typed STOP and customers with a risk escalation · stop by themselves after 5 failures in a row. Do not use your main number for large broadcasts.</> : <><b>Penting — risiko nomor diblokir WhatsApp.</b> Koneksi WhatsApp di sini tidak resmi (WhatsApp Web). Supaya aman, broadcast otomatis:
          hanya ke kontak yang pernah chat ke nomor itu dalam N hari terakhir · 1 pesan tiap 8–20 detik · hanya jam 08:00–21:00 · maks {preview?.perDay ?? 200} pesan/nomor/hari ·
          melewati yang mengetik STOP dan pelanggan dengan eskalasi risiko · berhenti sendiri jika 5x gagal berturut-turut. Jangan pakai nomor utama untuk broadcast besar.</>}
        </div>
      )}
      <Card title={L(`Broadcast ${tg ? 'Telegram' : 'WhatsApp'} baru`, `New ${tg ? 'Telegram' : 'WhatsApp'} broadcast`)}>
        <div className="grid sm:grid-cols-3 gap-3 text-sm">
          {tg ? (
            <Field label={L('Kirim dari bot', 'Send from bot')} hint={bots.length ? undefined : L('Belum ada bot Telegram di market ini. Pasang token bot di Team › Chatbots.', 'No Telegram bot in this market yet. Add a bot token in Team › Chatbots.')}><select className={inp} value={brandId} onChange={(e) => setBrandId(e.target.value ? Number(e.target.value) : '')}>
              <option value="">{L('Pilih bot…', 'Choose a bot…')}</option>{bots.map((b) => <option key={b.id} value={b.id} disabled={!b.enabled}>{b.name}{b.enabled ? '' : ' (OFF)'}</option>)}</select></Field>
          ) : (
            <Field label={L('Kirim dari nomor', 'Send from number')}><select className={inp} value={numberId} onChange={(e) => setNumberId(e.target.value ? Number(e.target.value) : '')}>
              <option value="">{L('Pilih nomor…', 'Choose a number…')}</option>{numbers.map((n) => <option key={n.id} value={n.id} disabled={n.status !== 'WORKING'}>{n.company} · {n.label || (n.me ? `+${n.me}` : `#${n.id}`)}{n.status !== 'WORKING' ? L(' (tidak terhubung)', ' (not connected)') : ''}</option>)}</select></Field>
          )}
          <Field label={L('Campaign (opsional)', 'Campaign (optional)')}><select className={inp} value={campaignId} onChange={(e) => { setCampaignId(e.target.value ? Number(e.target.value) : ''); setMessage(''); }}>
            <option value="">—</option>{campaigns.filter((c) => c.status === 'active').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label={L('Kontak aktif dalam (hari)', 'Contacts active within (days)')}><input type="number" min={1} max={90} className={inp} value={days} onChange={(e) => setDays(Math.min(90, Math.max(1, Number(e.target.value) || 30)))} /></Field>
        </div>
        <div className="mt-3 space-y-2 text-sm">
          <Field label={L('Pesan', 'Message')} hint={L('"Ketik STOP untuk berhenti" ditambahkan otomatis di akhir pesan.', 'An opt-out line ("Ketik STOP untuk berhenti…") is added automatically at the end of the message.')}><textarea className={`${inp} h-32`} value={message} onChange={(e) => setMessage(e.target.value)} maxLength={1500} /></Field>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={btnGhost} disabled={!pick()} onClick={() => void doPreview()}>{L('Hitung penerima', 'Count recipients')}</button>
            {preview && <span className="text-slate-700"><b>{preview.count}</b> {L('penerima', 'recipients')} · {L('perkiraan', 'approx.')} ±{Math.max(1, Math.ceil(preview.count / preview.perDay))} {L('hari', 'days')}</span>}
          </div>
          {preview && preview.count > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-600">{L('Ketik', 'Type')} <b>{preview.count}</b> {L('untuk konfirmasi:', 'to confirm:')}</span>
              <input className={`${inp} w-24`} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              <button type="button" className={btnPrimary} disabled={busy || Number(confirm) !== preview.count || message.trim().length < 10} onClick={() => void start()}>{L('Mulai broadcast', 'Start broadcast')}</button>
            </div>
          )}
        </div>
      </Card>
      <Card title={L('Riwayat broadcast', 'Broadcast history')}>
        {!list.length ? <div className="text-sm text-slate-500">{L('Belum ada broadcast.', 'No broadcasts yet.')}</div> : (
          <div className="space-y-2">{list.map((b) => {
            const pct = b.total ? Math.round(((b.sent + b.failed + b.skipped) / b.total) * 100) : 0;
            return (
              <div key={b.id} className="rounded-lg border border-line p-3 text-sm space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div><b>#{b.id}</b> · <span className="text-slate-500">{b.channel === 'telegram' ? 'Telegram' : 'WhatsApp'}</span> · {b.company} {b.channel === 'telegram' ? '' : b.numberLabel || (b.me ? `+${b.me}` : '')} {b.campaign && <span className="text-slate-500">· {b.campaign}</span>}</div>
                  <div className="flex items-center gap-2"><span className="text-xs font-semibold uppercase text-slate-500">{b.status}</span>
                    {b.status === 'running' && <button type="button" className={btnGhost} onClick={() => void setSt(b, 'paused')}>{L('Jeda', 'Pause')}</button>}
                    {b.status === 'paused' && <button type="button" className={btnGhost} onClick={() => void setSt(b, 'running')}>{L('Lanjutkan', 'Resume')}</button>}
                    {(b.status === 'running' || b.status === 'paused') && <button type="button" className={`${btn} text-red-600 hover:bg-red-50`} onClick={() => void setSt(b, 'stopped')}>{L('Hentikan', 'Stop')}</button>}</div>
                </div>
                <div className="h-2 rounded bg-slate-100 overflow-hidden"><div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} /></div>
                <div className="text-xs text-slate-500">{EN ? <>Sent {b.sent} · failed {b.failed} · skipped {b.skipped} · total {b.total} · created {fmt(b.createdAt)} by {b.createdBy ?? '—'}{b.lastError ? ` · last error: ${b.lastError}` : ''}</> : <>Terkirim {b.sent} · gagal {b.failed} · dilewati {b.skipped} · total {b.total} · dibuat {fmt(b.createdAt)} oleh {b.createdBy ?? '—'}{b.lastError ? ` · error terakhir: ${b.lastError}` : ''}</>}</div>
              </div>
            );
          })}</div>
        )}
      </Card>
    </div>
  );
}

// ── page ─────────────────────────────────────────────────────────────────────
type Tab = 'campaigns' | 'gamification' | 'ideas' | 'claims' | 'vouchers' | 'rewards' | 'customers' | 'players' | 'broadcast';
export function CampaignsPage({ canEdit, canReview }: { canEdit: boolean; canReview: boolean }) {
  const [tab, setTab] = useState<Tab>(canEdit ? 'campaigns' : 'claims');
  const [list, setList] = useState<Campaign[] | null>(null);
  const [companies, setCompanies] = useState<CompanyWhatsApp[]>([]);
  const [edit, setEdit] = useState<Draft | null>(null);
  const [custCampaign, setCustCampaign] = useState<number | undefined>(undefined);
  const [bizDesc, setBizDesc] = useState<string | null>(null);
  const [lang, setLang] = useState<string | null>(null);
  const en = lang === 'en';
  EN = en; // synchronous, before any child renders (see L above)
  const biz = bizOf(bizDesc ?? '');
  const bizLabel = bizDesc == null ? '' : businessLabel(bizDesc);
  const load = useCallback(() => { api.campaigns().then((r) => setList(r.campaigns ?? [])).catch(() => setList([])); }, []);
  useEffect(() => { api.markets().then((r) => { const m = r.markets?.find((x) => x.code === MARKET); setBizDesc(m?.businessDescription ?? ''); setLang(m?.defaultLang ?? 'id'); }).catch(() => { setBizDesc(''); setLang('id'); }); }, []);
  useEffect(() => { load(); api.teamWhatsApp().then((r) => setCompanies(r.wa?.companies ?? [])).catch(() => {}); }, [load]);
  const pending = (list ?? []).reduce((s, c) => s + (c.pending ?? 0), 0);
  const tabs: Array<{ id: Tab; label: string; show: boolean }> = [
    { id: 'campaigns', label: 'Campaign', show: true },
    { id: 'gamification', label: 'Gamification', show: true },
    { id: 'ideas', label: L('Ide campaign', 'Campaign ideas'), show: canEdit },
    { id: 'claims', label: `${L('Klaim', 'Claims')}${pending ? ` (${pending})` : ''}`, show: true },
    { id: 'vouchers', label: 'Voucher', show: true },
    { id: 'rewards', label: L('Tukar poin', 'Redeem points'), show: true },
    { id: 'customers', label: L('Pelanggan', 'Customers'), show: true },
    { id: 'players', label: L('Pemain & leaderboard', 'Players & leaderboard'), show: true },
    { id: 'broadcast', label: 'Broadcast', show: canEdit },
  ];
  const all = list ?? [];
  const kpis = [
    { label: L('Campaign aktif', 'Active campaigns'), value: all.filter((c) => c.status === 'active').length, hint: `${all.length} total` },
    { label: L('Total klaim', 'Total claims'), value: all.reduce((s, c) => s + (c.claims ?? 0), 0), hint: L('semua campaign', 'all campaigns') },
    { label: L('Perlu review', 'Needs review'), value: pending, hint: L('klaim manual', 'manual claims') },
    { label: L('Pemain', 'Players'), value: all.reduce((s, c) => s + (c.players ?? 0), 0), hint: L('per campaign, dijumlah', 'per campaign, summed') },
  ];
  const [filter, setFilter] = useState<'all' | 'active' | 'draft' | 'ended'>('all');
  const shown = all.filter((c) => filter === 'all' || (filter === 'draft' ? c.status === 'draft' || c.status === 'paused' : c.status === filter));
  const newFrom = (d: Partial<Draft>) => setEdit({ ...EMPTY, ...d, config: JSON.parse(JSON.stringify(d.config ?? {})) } as Draft);
  return (
    <div key={en ? 'en' : 'id'} className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-2xl">
          <h2 className="text-lg font-semibold text-slate-900">{L('Campaign', 'Campaigns')}</h2>
          <p className="mt-0.5 text-sm text-slate-500">{L('Pelanggan ikut campaign dan mini game langsung di chat (widget, WhatsApp, Telegram, LINE). Hadiah diundi oleh server; pelanggan dengan eskalasi risiko tidak pernah ditawari.', 'Customers join campaigns and mini games right in chat (widget, WhatsApp, Telegram, LINE). Prizes are drawn by the server; customers with a risk escalation are never offered one.')}</p>
        </div>
        {canEdit && <button type="button" className="rounded-lg bg-brand-600 px-3.5 py-2 text-sm font-medium text-white shadow-sm hover:bg-brand-700" onClick={() => { setEdit({ ...EMPTY }); setTab('campaigns'); }}>{L('Campaign baru', 'New campaign')}</button>}
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-xl border border-line bg-white px-4 py-3 shadow-card">
            <div className="text-xs font-medium text-slate-500">{k.label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{list ? k.value : '–'}</div>
            <div className="text-[11px] text-slate-400">{k.hint}</div>
          </div>
        ))}
      </div>
      <div className="flex gap-6 border-b border-line">
        {tabs.filter((t) => t.show).map((t) => <button key={t.id} type="button" onClick={() => { setTab(t.id); if (t.id === 'customers') setCustCampaign(undefined); }}
          className={`-mb-px border-b-2 pb-2.5 pt-1 text-sm transition ${tab === t.id ? 'border-brand-600 font-medium text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>{t.label}</button>)}
      </div>
      {tab === 'campaigns' && <>
        {canEdit && (
          <div className="rounded-xl border border-line bg-white p-4 shadow-card">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">{L('Template game', 'Game templates')}</h3>
              <span className="text-xs text-slate-500">{L('Animasi tampil di widget; di WhatsApp, Telegram dan LINE lewat link game.', 'Animations play in the widget; on WhatsApp, Telegram and LINE via a game link.')}</span>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {GAMES().map((g) => (
                <div key={g.key} className="flex gap-3 rounded-lg border border-line p-3 transition hover:border-slate-300 hover:bg-slate-50/60">
                  <div className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-slate-100 text-slate-600"><GameIcon k={g.key} /></div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2"><span className="text-sm font-medium text-slate-900">{g.name}</span><span className="font-mono text-[10px] text-slate-400">{g.trigger}</span></div>
                    <div className="text-xs leading-snug text-slate-500">{g.tag}</div>
                    <div className="mt-1.5 flex gap-3 text-xs font-medium">
                      <button type="button" className="text-brand-600 hover:text-brand-700" onClick={() => newFrom(g.draft)}>{L('Buat campaign', 'Create campaign')}</button>
                      {g.preview && <a href={previewUrl(g.preview)} target="_blank" rel="noreferrer" className="text-slate-500 hover:text-slate-800">Preview ↗</a>}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">{L('Daftar campaign', 'Campaign list')}</h3>
          <div className="inline-flex rounded-lg border border-line bg-white p-0.5 text-xs">
            {([['all', L('Semua', 'All')], ['active', L('Aktif', 'Active')], ['draft', L('Draft / dijeda', 'Draft / paused')], ['ended', L('Selesai', 'Ended')]] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => setFilter(k)} className={`rounded-md px-3 py-1 ${filter === k ? 'bg-slate-100 font-medium text-slate-900' : 'text-slate-500 hover:text-slate-800'}`}>{l}</button>
            ))}
          </div>
        </div>
        {!list ? <div className="text-sm text-slate-500">Loading…</div> : <CampaignList list={shown} canEdit={canEdit} onEdit={setEdit} onReload={load} onCustomers={(c) => { setCustCampaign(c.id); setTab('customers'); }} />}
      </>}
      {tab === 'ideas' && (
        <div className="space-y-3">
          <div className="text-sm text-slate-500 max-w-3xl">{EN ? <>Campaign ideas for <b>{bizLabel || 'this market'}</b> (business type is set in the Markets menu). Click <b>Use this idea</b> — the form is pre-filled (status Draft); adjust the prizes & period, then Activate.</> : <>Ide campaign untuk <b>{bizLabel || 'market ini'}</b> (jenis usaha diatur di menu Markets). Klik <b>Pakai ide ini</b> — form terisi otomatis (status Draft), sesuaikan hadiah & periode, lalu Aktifkan.</>}</div>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {ideasFor(biz, en).map((i) => (
              <div key={i.title} className="rounded-xl border border-line bg-white p-4 shadow-card flex flex-col gap-2 text-sm">
                <div className="flex items-center gap-2.5"><span className="grid h-8 w-8 place-items-center rounded-md bg-slate-100 text-slate-600"><GameIcon k={ideaKey(i.draft)} size={16} /></span><span className="font-semibold text-slate-900">{i.title}</span></div>
                <div className="text-slate-600 flex-1">{i.why}</div>
                <div className="flex items-center justify-between text-xs text-slate-500"><span>{i.draft.type === 'spin' ? gameOf({ type: 'spin', config: i.draft.config }).name : TYPE_LABEL()[i.draft.type as CampaignType]}</span>
                  <button type="button" className={btnPrimary} onClick={() => { setEdit({ ...EMPTY, ...i.draft, config: JSON.parse(JSON.stringify(i.draft.config ?? {})) } as Draft); setTab('campaigns'); }}>{L('Pakai ide ini', 'Use this idea')}</button></div>
              </div>
            ))}
          </div>
        </div>
      )}
      {tab === 'gamification' && <GamificationTab canEdit={canEdit} companies={companies.map((c) => ({ id: c.id, name: c.name }))} />}
      {tab === 'claims' && <Claims campaigns={list ?? []} canReview={canReview} canEdit={canEdit} />}
      {tab === 'vouchers' && <Vouchers campaigns={list ?? []} canEdit={canEdit} />}
      {tab === 'rewards' && <Rewards canEdit={canEdit} canReview={canReview} companies={companies} />}
      {tab === 'customers' && <Customers campaigns={list ?? []} canEdit={canEdit} canReview={canReview} initialCampaign={custCampaign} />}
      {tab === 'players' && <Players canEdit={canEdit} />}
      {tab === 'broadcast' && canEdit && <Broadcast campaigns={list ?? []} companies={companies} />}
      {edit && <CampaignForm initial={edit} companies={companies} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}
