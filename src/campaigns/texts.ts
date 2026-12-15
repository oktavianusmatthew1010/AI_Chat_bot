// Customer-facing campaign texts (Bahasa Indonesia / English). Fixed
// templates — names, prizes and codes come from the campaign rows. Markdown
// bold (**x**) is turned into WhatsApp/Telegram formatting by each channel.
import { type CampaignConfig, type CheckinDay, type GameStyle, type QuizQuestion, type SpinPrize, STYLE_TRIGGER, levelOf, styleOf } from './rules.js';

export type Lang = 'id' | 'en';
interface C { name: string; type: string; keyword: string | null; description: string; terms: string; rewardLabel: string; limitPeriod: string; endsAt: string | null; config?: CampaignConfig | null }
interface A { status: string; code: string | null; expiresAt?: string | null; points: number; totalPoints: number }

/** What the customer types to join this campaign. */
export function triggerOf(c: Pick<C, 'type' | 'keyword'> & { config?: C['config'] | null }): string {
  return c.keyword ?? (c.type === 'spin' ? STYLE_TRIGGER[styleOf(c)] : c.type === 'checkin' ? 'CHECKIN' : c.type === 'quiz' ? 'KUIS' : '');
}
/** How each mini-game opens its result line. */
const PLAY_INTRO: Record<GameStyle, { id: string; en: string; emoji: string }> = {
  wheel: { id: 'Roda berputar…', en: 'Spinning…', emoji: '🎡' },
  slot: { id: 'Mesin jackpot berputar…', en: 'The jackpot reels spin…', emoji: '🎰' },
  box: { id: 'Kotak misteri dibuka…', en: 'The mystery box opens…', emoji: '🎁' },
  scratch: { id: 'Kartu digosok…', en: 'Scratching…', emoji: '🪙' },
  angpao: { id: 'Angpao dibuka…', en: 'The red packet opens…', emoji: '🧧' },
  circuit: { id: 'Semua lampu menyala…', en: 'Every bulb lights up…', emoji: '💡' },
  fishing: { id: 'Kail ditarik…', en: 'The line comes up…', emoji: '🎣' },
};
const intro = (c: C, lang: Lang) => { const x = PLAY_INTRO[styleOf(c)]; return `${x.emoji} ${x[lang]}`; };
const pick = <X>(xs: X[]): X => xs[Math.floor(Math.random() * xs.length)]!;
const until = (c: Pick<C, 'endsAt'>, lang: Lang) => {
  if (!c.endsAt) return '';
  const d = new Date(c.endsAt).toLocaleDateString(lang === 'en' ? 'en-GB' : 'id-ID', { day: 'numeric', month: 'short', timeZone: 'Asia/Jakarta' });
  return lang === 'en' ? ` (until ${d})` : ` (s/d ${d})`;
};
const period = { id: { once: '', day: ' hari ini', week: ' minggu ini' }, en: { once: '', day: ' today', week: ' this week' } } as Record<Lang, Record<string, string>>;
const again = { id: { once: '', day: ' Coba lagi besok ya!', week: ' Coba lagi minggu depan ya!' }, en: { once: '', day: ' Try again tomorrow!', week: ' Try again next week!' } } as Record<Lang, Record<string, string>>;

function rewardLine(a: A, label: string | null, lang: Lang): string {
  const pts = a.points > 0 ? (lang === 'en' ? ` +${a.points} points (total ${a.totalPoints}).` : ` +${a.points} poin (total ${a.totalPoints}).`) : '';
  if (a.status === 'issued' && a.code) {
    const exp = a.expiresAt ? new Date(a.expiresAt).toLocaleDateString(lang === 'en' ? 'en-GB' : 'id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' }) : null;
    return lang === 'en'
      ? `Your code: **${a.code}**${label ? ` — ${label}` : ''}. ${exp ? `Valid until ${exp}.` : 'Keep it safe and use it before it expires.'}${pts}`
      : `Kode Anda: **${a.code}**${label ? ` — ${label}` : ''}. ${exp ? `Berlaku s/d ${exp}.` : 'Simpan baik-baik dan pakai sebelum masa berlaku habis.'}${pts}`;
  }
  if (a.status === 'pending') return lang === 'en'
    ? `Your claim${label ? ` for **${label}**` : ''} is recorded and waiting for verification by our team — we will message you here once it is processed.${pts}`
    : `Klaim Anda${label ? ` untuk **${label}**` : ''} sudah tercatat dan sedang menunggu verifikasi tim kami — kami kabari di chat ini setelah diproses.${pts}`;
  return pts.trim() ? (lang === 'en' ? `You earned${pts}` : `Anda mendapat${pts}`) : '';
}

export const T = {
  needUsername: {
    id: (kw: string) => `Untuk klaim ini kami perlu username akun Anda. Silakan kirim username Anda, lalu ketik **${kw}** lagi ya.`,
    en: (kw: string) => `To claim this we need your account username. Please send your username, then type **${kw}** again.`,
  },
  quotaFull: {
    id: (n: string) => `Maaf, kuota **${n}** sudah habis. Ketik **EVENT** untuk melihat event lain yang masih berjalan.`,
    en: (n: string) => `Sorry, **${n}** is fully claimed. Type **EVENT** to see the other running events.`,
  },
  limitReached: {
    id: (n: string, p: string) => `Anda sudah ikut **${n}**${period.id[p] ?? ''}.${again.id[p] ?? ''} Ketik **POIN** untuk melihat poin Anda.`,
    en: (n: string, p: string) => `You have already joined **${n}**${period.en[p] ?? ''}.${again.en[p] ?? ''} Type **POINTS** to see your points.`,
  },
  notAvailable: {
    id: 'Maaf, event ini sedang tidak tersedia untuk akun Anda. Jika ada yang bisa kami bantu, silakan sampaikan ya.',
    en: 'Sorry, this event is not available for your account right now. If there is anything else we can help with, just let us know.',
  },
  optedOut: { id: 'Baik, Anda tidak akan menerima info promo/event dari kami lagi. Ketik **MULAI PROMO** kapan saja untuk berlangganan kembali.', en: 'Done — you will no longer receive promo/event messages from us. Type **START PROMO** anytime to subscribe again.' },
  optedIn: { id: 'Siap! Anda akan kembali menerima info promo/event dari kami. Ketik **STOP** untuk berhenti.', en: 'Great! You will receive our promo/event messages again. Type **STOP** to unsubscribe.' },
  claimed: {
    id: (c: C, a: A) => `🎉 Selamat! Klaim **${c.name}** berhasil.\n${rewardLine(a, c.rewardLabel || null, 'id')}${c.terms ? `\n\n_S&K: ${c.terms}_` : ''}`,
    en: (c: C, a: A) => `🎉 Congratulations! Your **${c.name}** claim was successful.\n${rewardLine(a, c.rewardLabel || null, 'en')}${c.terms ? `\n\n_T&C: ${c.terms}_` : ''}`,
  },
  spinResult: {
    id: (c: C, p: SpinPrize, a: A) => a.status === 'lost'
      ? `${intro(c, 'id')} ${pick(['🍀', '🎯', '✨'])}\n\nHasil: **${p.label}**. Belum beruntung kali ini.${again.id[c.limitPeriod] ?? ''}`
      : `${intro(c, 'id')} 🎉\n\nAnda mendapat **${p.label}**!\n${rewardLine(a, null, 'id')}${again.id[c.limitPeriod] ?? ''}`,
    en: (c: C, p: SpinPrize, a: A) => a.status === 'lost'
      ? `${intro(c, 'en')} ${pick(['🍀', '🎯', '✨'])}\n\nResult: **${p.label}**. Not this time.${again.en[c.limitPeriod] ?? ''}`
      : `${intro(c, 'en')} 🎉\n\nYou won **${p.label}**!\n${rewardLine(a, null, 'en')}${again.en[c.limitPeriod] ?? ''}`,
  },
  spinLink: {
    id: (name: string, url: string, style: GameStyle = 'wheel') => `${PLAY_INTRO[style].emoji} **${name}** — ${style === 'wheel' ? 'putar roda hadiahmu' : style === 'circuit' ? 'nyalakan semua lampunya untuk membuka hadiah' : style === 'fishing' ? 'lempar kail dan tangkap hadiahmu' : 'mainkan game-nya'} di sini:\n${url}\n\n(Link khusus untuk Anda, berlaku 30 menit. Hasilnya otomatis dikirim ke chat ini.)`,
    en: (name: string, url: string, style: GameStyle = 'wheel') => `${PLAY_INTRO[style].emoji} **${name}** — ${style === 'wheel' ? 'spin your prize wheel' : style === 'circuit' ? 'light every bulb to unlock your prize' : style === 'fishing' ? 'cast the line and reel in your prize' : 'play it'} here:\n${url}\n\n(Personal link, valid for 30 minutes. The result is sent to this chat automatically.)`,
  },
  alreadyCheckedIn: {
    id: (streak: number, day: number, days: number) => `✅ Anda sudah check-in hari ini (hari ke-${day} dari ${days}, streak ${streak} hari). Balik lagi besok supaya streak tidak putus! 🔥`,
    en: (streak: number, day: number, days: number) => `✅ You already checked in today (day ${day} of ${days}, ${streak}-day streak). Come back tomorrow to keep it going! 🔥`,
  },
  checkedIn: {
    id: (st: { kind: string; streak: number }, day: number, days: number, rw: CheckinDay, a: A, next: CheckinDay | null) =>
      `${st.kind === 'reset' && st.streak === 1 ? '📅 Check-in hari ke-1!' : `🔥 Check-in hari ke-${day} dari ${days}! Streak ${st.streak} hari.`}\n` +
      `${rw.label ? `Hadiah hari ini: **${rw.label}**. ` : ''}${rewardLine(a, null, 'id')}` +
      `${next ? `\n\nCheck-in terus sampai hari ke-${next.day} untuk **${next.label || 'hadiah berikutnya'}** 🎁` : ''}`,
    en: (st: { kind: string; streak: number }, day: number, days: number, rw: CheckinDay, a: A, next: CheckinDay | null) =>
      `${st.kind === 'reset' && st.streak === 1 ? '📅 Day 1 check-in!' : `🔥 Day ${day} of ${days} checked in! ${st.streak}-day streak.`}\n` +
      `${rw.label ? `Today's reward: **${rw.label}**. ` : ''}${rewardLine(a, null, 'en')}` +
      `${next ? `\n\nKeep checking in until day ${next.day} for **${next.label || 'the next reward'}** 🎁` : ''}`,
  },
  quizIntro: {
    id: (c: C, n: number) => `🧠 **${c.name}** — ${n} pertanyaan. Balas dengan angka pilihan Anda.${c.rewardLabel ? ` Hadiah: ${c.rewardLabel}.` : ''}`,
    en: (c: C, n: number) => `🧠 **${c.name}** — ${n} question${n > 1 ? 's' : ''}. Reply with the number of your answer.${c.rewardLabel ? ` Reward: ${c.rewardLabel}.` : ''}`,
  },
  question: {
    id: (i: number, n: number, q: QuizQuestion) => `**Pertanyaan ${i}/${n}:** ${q.q}\n${q.options.map((o, k) => `${k + 1}. ${o}`).join('\n')}`,
    en: (i: number, n: number, q: QuizQuestion) => `**Question ${i}/${n}:** ${q.q}\n${q.options.map((o, k) => `${k + 1}. ${o}`).join('\n')}`,
  },
  answerFeedback: {
    id: (ok: boolean, right: string) => (ok ? '✅ Benar!' : `❌ Kurang tepat — jawabannya: ${right}.`),
    en: (ok: boolean, right: string) => (ok ? '✅ Correct!' : `❌ Not quite — the answer is: ${right}.`),
  },
  quizDone: {
    id: (c: C, k: number, n: number, passed: boolean, a: A) => `🏁 Selesai! Skor Anda ${k}/${n}. ${passed ? `🎉 Anda lolos!\n${rewardLine(a, c.rewardLabel || null, 'id')}` : `Belum lolos kali ini.${a.points ? ` +${a.points} poin.` : ''}${again.id[c.limitPeriod] ?? ''}`}`,
    en: (c: C, k: number, n: number, passed: boolean, a: A) => `🏁 Done! Your score: ${k}/${n}. ${passed ? `🎉 You passed!\n${rewardLine(a, c.rewardLabel || null, 'en')}` : `Not this time.${a.points ? ` +${a.points} points.` : ''}${again.en[c.limitPeriod] ?? ''}`}`,
  },
  points: {
    id: (pts: number, lv: ReturnType<typeof levelOf>, streak: number, rank: number | null, live: C[], x: { canRedeem?: boolean; saved?: boolean } = {}) =>
      `⭐ Poin Anda: **${pts}** — Level **${lv.name}**${lv.next ? ` (${lv.next.need} poin lagi ke ${lv.next.name})` : ' (level tertinggi!)'}` +
      `${streak ? `\n🔥 Streak check-in: ${streak} hari` : ''}${rank ? `\n🏆 Peringkat #${rank}` : ''}` +
      `${live.length ? `\n\nKumpulkan poin dari: ${live.slice(0, 4).filter((c) => triggerOf(c)).map((c) => `**${triggerOf(c)}**`).join(', ')}` : ''}` +
      `${x.canRedeem ? `\n🎁 Ketik **TUKAR POIN** untuk menukar poin dengan hadiah.` : ''}` +
      `${x.saved === false && pts > 0 ? `\n💾 Ketik **SIMPAN POIN** supaya poin tidak hilang saat ganti HP/browser.` : ''}`,
    en: (pts: number, lv: ReturnType<typeof levelOf>, streak: number, rank: number | null, live: C[], x: { canRedeem?: boolean; saved?: boolean } = {}) =>
      `⭐ Your points: **${pts}** — **${lv.name}** level${lv.next ? ` (${lv.next.need} more to ${lv.next.name})` : ' (top level!)'}` +
      `${streak ? `\n🔥 Check-in streak: ${streak} day${streak > 1 ? 's' : ''}` : ''}${rank ? `\n🏆 Rank #${rank}` : ''}` +
      `${live.length ? `\n\nEarn points with: ${live.slice(0, 4).filter((c) => triggerOf(c)).map((c) => `**${triggerOf(c)}**`).join(', ')}` : ''}` +
      `${x.canRedeem ? `\n🎁 Type **REDEEM** to exchange points for rewards.` : ''}` +
      `${x.saved === false && pts > 0 ? `\n💾 Type **SAVE POINTS** so you keep them on a new phone or browser.` : ''}`,
  },
  saveHowTo: {
    id: (pts: number, code: string, url: string) => `💾 Simpan poin Anda (${pts} poin) ke nomor WhatsApp supaya tidak hilang saat ganti HP atau browser.\n\n1. Buka link ini: ${url}\n2. Kirim pesan **SIMPAN ${code}** yang sudah terisi dari WhatsApp Anda.\n\nKode berlaku 30 menit. Atau, untuk member: ketik **SIMPAN POIN username-anda**.`,
    en: (pts: number, code: string, url: string) => `💾 Save your points (${pts}) to your WhatsApp number so you keep them on a new phone or browser.\n\n1. Open this link: ${url}\n2. Send the pre-filled message **SIMPAN ${code}** from your WhatsApp.\n\nThe code is valid for 30 minutes. Members can also type **SAVE POINTS your-username**.`,
  },
  saveUsernameOnly: {
    id: (pts: number) => `💾 Untuk menyimpan poin Anda (${pts} poin), ketik **SIMPAN POIN** diikuti username akun Anda, contoh: **SIMPAN POIN budi88**.`,
    en: (pts: number) => `💾 To save your points (${pts}), type **SAVE POINTS** followed by your account username, e.g. **SAVE POINTS budi88**.`,
  },
  saveOnWa: {
    id: (pts: number) => `✅ Poin Anda (${pts} poin) sudah tersimpan di nomor WhatsApp ini, jadi tidak akan hilang. Punya akun member? Ketik **SIMPAN POIN username-anda** untuk menghubungkannya.`,
    en: (pts: number) => `✅ Your points (${pts}) are already saved to this WhatsApp number. Have a member account? Type **SAVE POINTS your-username** to link it.`,
  },
  saveAlready: {
    id: (pts: number) => `✅ Poin Anda sudah tersimpan (saldo ${pts} poin).`,
    en: (pts: number) => `✅ Your points are already saved (balance ${pts}).`,
  },
  savedToWa: {
    id: (moved: number, total: number) => `✅ Berhasil! ${moved ? `${moved} poin dari chat sebelumnya sudah digabung ke nomor WhatsApp ini. ` : 'Chat Anda sudah terhubung ke nomor WhatsApp ini. '}Total poin Anda sekarang **${total}**.`,
    en: (moved: number, total: number) => `✅ Done! ${moved ? `${moved} points from your other chat were moved to this WhatsApp number. ` : 'Your chat is now linked to this WhatsApp number. '}Your total is now **${total}** points.`,
  },
  savedToUsername: {
    id: (u: string, total: number) => `✅ Poin Anda sudah tersimpan ke username **${u}**. Total poin: **${total}**. Kalau nanti chat dari HP/browser lain, hubungi CS kami untuk menghubungkan poinnya lagi.`,
    en: (u: string, total: number) => `✅ Your points are saved to username **${u}**. Total: **${total}** points. If you later chat from another phone or browser, contact our support to link them again.`,
  },
  saveUsernameTaken: {
    id: 'Username itu sudah tersimpan di akun lain. Jika itu memang akun Anda, hubungi CS kami untuk verifikasi dan pemindahan poin.',
    en: 'That username is already saved to another account. If it is yours, contact our support to verify and move your points.',
  },
  saveUsernameBad: {
    id: 'Username tidak valid. Gunakan 3–32 huruf/angka, contoh: **SIMPAN POIN budi88**.',
    en: 'Invalid username. Use 3–32 letters/numbers, e.g. **SAVE POINTS budi88**.',
  },
  saveCodeOnlyWa: {
    id: 'Kode simpan poin harus dikirim dari WhatsApp. Ketik **SIMPAN POIN** untuk mendapatkan link-nya.',
    en: 'The save code must be sent from WhatsApp. Type **SAVE POINTS** to get the link.',
  },
  saveCodeBad: {
    id: (e: string) => e === 'expired' ? 'Kode simpan poin sudah kedaluwarsa. Ketik **SIMPAN POIN** lagi di chat sebelumnya untuk kode baru.' : e === 'used' ? 'Kode ini sudah dipakai.' : 'Kode simpan poin tidak dikenal. Cek lagi kodenya ya.',
    en: (e: string) => e === 'expired' ? 'That code has expired. Type **SAVE POINTS** again in your other chat for a new one.' : e === 'used' ? 'That code was already used.' : 'Unknown code. Please check it again.',
  },
  eventList: {
    id: (live: C[]) => `🎁 Event yang sedang berjalan:\n${live.slice(0, 8).map((c, i) => `${i + 1}. **${c.name}**${until(c, 'id')}${c.description ? ` — ${c.description}` : ''}${triggerOf(c) ? `\n   Ketik **${triggerOf(c)}**` : ''}`).join('\n')}\n\nKetik **POIN** untuk melihat poin & level Anda.`,
    en: (live: C[]) => `🎁 Running events:\n${live.slice(0, 8).map((c, i) => `${i + 1}. **${c.name}**${until(c, 'en')}${c.description ? ` — ${c.description}` : ''}${triggerOf(c) ? `\n   Type **${triggerOf(c)}**` : ''}`).join('\n')}\n\nType **POINTS** to see your points & level.`,
  },
  offer: {
    id: (list: C[]) => `🎁 Psst, ada event untuk Anda: ${list.map((c) => `**${c.name}** (ketik **${triggerOf(c)}**)`).join(', ')}. Ketik **EVENT** untuk info lengkap.`,
    en: (list: C[]) => `🎁 Psst, there's an event for you: ${list.map((c) => `**${c.name}** (type **${triggerOf(c)}**)`).join(', ')}. Type **EVENT** for details.`,
  },
  reviewApproved: {
    id: (name: string, note: string | null) => `🎉 Klaim "${name}" Anda sudah disetujui dan diproses.${note ? `\n${note}` : ''} Terima kasih!`,
    en: (name: string, note: string | null) => `🎉 Your "${name}" claim has been approved and processed.${note ? `\n${note}` : ''} Thank you!`,
  },
  reviewRejected: {
    id: (name: string, note: string | null) => `Mohon maaf, klaim "${name}" Anda belum dapat kami setujui.${note ? `\nAlasan: ${note}` : ''} Jika ada pertanyaan, balas chat ini ya.`,
    en: (name: string, note: string | null) => `Sorry, your "${name}" claim could not be approved.${note ? `\nReason: ${note}` : ''} If you have questions, just reply here.`,
  },
};
