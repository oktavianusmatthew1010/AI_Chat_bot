'use client';
import React, { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';

// Console translator (owner request 2026-10-14): Tagalog ⇄ English for the
// agent reading a transcript. Both controls name the direction they go, from
// the language detected here (no AI call):
//   toggle       the customer writes Tagalog → "Translate to English" (English
//                under every Tagalog message); English → "Translate to Tagalog"
//   hover button a Tagalog message → "Translate to English", an English one →
//                "Translate to Tagalog"
// The translation shows under the message text. Internal only: the customer
// never sees it. Toggle on/off is remembered per browser.

type Tr = { text: string | null; targetLang: string | null };
type Msg = { id?: number; role?: string; text?: string | null };
export type Target = 'en' | 'tl';
const PREF_KEY = 'aics.translate.toEnglish';
// Owner 2026-10-19: the agent PICKS the languages instead of the console
// detecting them. 'auto' keeps the old detection.
//   choice       what the transcript is translated into
//   replyChoice  what the agent's reply is sent in ('off' = as typed; 'auto' =
//                THE CUSTOMER'S language — owner 2026-10-19: "if the user is
//                using Tagalog I just type in English and it goes in Tagalog,
//                and vice versa". From the customer's latest message, switch
//                on or off; a reply already in that language is sent as typed)
export type TargetChoice = 'auto' | Target;
export type ReplyChoice = 'auto' | Target | 'off';
const CHOICE_KEY = 'aics.translate.target';
// v2: 'auto' changed meaning, so everyone starts again from Auto once (an
// "As typed" picked under the old labels read as "translate what I typed").
// v3 (TKT-0474): Senior / CS agents' earlier choices reset once, so the new OFF default applies.
const REPLY_KEY = 'aics.translate.reply.v3';

// Same word list as the pipeline's hasTagalogMarkers (src/pipeline/stages/
// detect.ts) — keep the two in step. False trigger: an English line with a
// stray marker word ("sa", "na") reads as Tagalog; the translation then comes
// back as "No translation needed." and the other direction is one hover away.
const TL_MARKERS =
  /\b(po|opo|ako|akin|sakin|ko|mo|mong|ka|ikaw|kayo|niyo|nyo|iyo|inyo|natin|atin|namin|amin|tayo|siya|niya|sila|nila|yung|yun|iyon|ang|ng|nang|mga|sa|bakit|paano|pano|saan|nasaan|diyan|dyan|doon|dito|kailan|sino|ano|anong|naman|na|pa|din|rin|lang|nalang|kung|pero|hindi|di|huwag|wag|ayaw|alam|wala|meron|mayroon|pwede|puwede|salamat|kuya|ate|ba|kasi|talaga|ganito|ganyan|ganoon|ngayon|kanina|araw|bukas|oras|pera|laro|panalo|deposito|sana|magkano|ilan|gusto|tulong|paki|maganda|oo|gaano|gaanong|katagal|tagal|bago|pumasok|pasok|dumating|natanggap|kailangan|ulit|nga|ito|iyan|yan|sige|mag|nag|lagi|palagi|parin|padin|agad|pag|kapag|kpag|talo|natalo|nung|noong|dapat|daw|sya|nya|ung|lng|nmn|bkt|pno|hnd|kc|kse|dpt|sna|tlga|tsaka|saka|mali|pala|ay|tama|yata|siguro|muna|lahat|sabi|totoo|pangit|ayos|maayos|patunay|patunayan|katibayan|nako|naku|nakoo|poba|pobang|puba|pba|tig|kada|bawat|buwan|katapusan|kayu|kau|kyo|sayu|sayo|syo|nyu|naren|nanaman)\b/i;
export function isTagalog(text: string): boolean {
  return TL_MARKERS.test((text || '').replace(/(\d)(\p{L})/gu, '$1 $2').replace(/(\p{L})(\d)/gu, '$1 $2'));
}
// "tl" = the chat market's language (owner 2026-11-03, staging): Tagalog on
// PH, Bangla on BDT, Urdu on PK, Spanish on Mexico — from the conversation's
// localLang (src/admin/translate.ts localLangFor). Passed per chat window,
// never shared: a Traffic / Archive panel of a PH chat open behind a Mexico
// chat turned it back to Tagalog (owner report 2026-11-03, #4069).
// Romanised Bangla / Urdu are caught by common words; a short or mixed line
// may read as English — the hover button then offers the other direction.
export type LocalLang = { code: 'tl' | 'bn' | 'ur' | 'es' | 'th' | 'ms' | 'id' | 'en'; name: string };
export const TAGALOG: LocalLang = { code: 'tl', name: 'Tagalog' };
// Fallback when a chat's market language is not known yet (owner 2026-11-17: Indonesian is the default).
export const DEFAULT_LOCAL: LocalLang = { code: 'id', name: 'Indonesian' };
const LOCAL_MARKERS: Record<Exclude<LocalLang['code'], 'tl'>, RegExp> = {
  bn: /[\u0980-\u09FF]|\b(ami|amar|amake|apni|apnar|tumi|ki|keno|kivabe|kemne|koto|taka|ache|achhe|nai|nei|hobe|hoy|korbo|korte|koren|dhonnobad|bhai|vai|kotha|ekhon|kobe|pabo|pai|dibo|den)\b/i,
  ur: /[\u0600-\u06FF]|\b(assalam\w*|asalam\w*|salam|alaikum|alaykum|walaikum\w*|hai|hain|kya|kyun|kyon|nahi|nahin|mera|meri|mere|mujhe|aap|ap|apka|apki|karo|karein|raha|rahi|paise|bhai|shukriya|kaise|kab|abhi|hoga|gaya|gayi|wapis)\b/i,
  th: /[\u0E00-\u0E7F]/,
  ms: /\b(saya|aku|awak|anda|tak|tidak|boleh|nak|duit|akaun|kenapa|mengapa|bila|bilakah|sudah|dah|belum|terima\s*kasih|macam\s*mana|tolong|sila|wang|pengeluaran|keluarkan|bagaimana|berapa|mahu|hendak|baki|tunggu|lagi\s*belum|lah|kah|ini|masih|sahaja|cuma|dapat|masuk|mohon|salam|selamat|encik|cik|tuan|puan)\b/i,
  es: /[¿¡ñáéíóú]|\b(que|por|para|como|esta|estoy|mis|tengo|quiero|gracias|hola|retiro|deposito|cuenta|dinero|pero|cuando|donde|porque|ayuda|usted|necesito|puedo|ya|hace|pago|saldo|bueno|buenas)\b/i,
  en: /(?!)/, // English market: no local language to translate into
  // Same list as src/pipeline/stages/market-lang.ts — keep the two in step.
  id: /\b(halo|hallo|hai|saya|aku|gue|gw|anda|kamu|tidak|tdk|gak|nggak|ngga|enggak|bisa|bisakah|mau|ingin|uang|duit|rekening|akun|kenapa|mengapa|knp|bagaimana|gimana|gmn|berapa|brp|kapan|sudah|sdh|udah|udh|belum|blm|terima\s*kasih|makasih|trims|tolong|mohon|silakan|silahkan|penarikan|tarik\s*dana|setor|setoran|saldo|masih|dong|kok|sih|nih|deh|aja|saja|selamat|pagi|siang|sore|malam|bapak|ibu|kak|kakak|apa|apakah|yang|dengan|untuk|bagaimanakah|tanya|daftar|cara|biaya|akunnya|dananya|lupa|ganti|mengganti|ubah|tambah|menambah|hapus|kirim|buka|masuk|lewat|melalui|pakai|kenapa|minta|tolong|bagaimana|ya|iya|yaa|iyaa|oke|okey|baik|benar|bener|salah|ini|itu|ada|dan|atau|juga|lagi|sama|sekali|banget|bgt|kalau|kalo|klo|tapi|tp|karena|krn|jadi|terus|trus|sampai|sampe|datang|dateng|barang|barangnya|pesanan|pesan|paket|rusak|hilang|kacau|parah|mantap|gagal|kembali|kembalikan|dikembalikan|bayar|beli|harga|kurir|resi|ongkir|kapan|sudah|belom|bang|mas|mbak|gan|sis|min|cek|tunggu|lama|cepat|kok|dimana|di\s*mana|kemana|kenapa|mana|bukan|jangan|tolongin|bantu|bantuan|lihat|liat|dapat|dapet|tidak|nggak|enggak|gk|ga|udah|jam|hari|besok|kemarin|sekarang|nomor|transfer\s*ke|uangnya|saya)\b/i,
};
export function isLocalLang(text: string, local: LocalLang = DEFAULT_LOCAL): boolean { return local.code === 'tl' ? isTagalog(text) : LOCAL_MARKERS[local.code].test(text || ''); }
/** Where a message's translation goes: Tagalog → English, English → Tagalog. */
export function targetFor(text: string, local: LocalLang = DEFAULT_LOCAL): Target { return isLocalLang(text, local) ? 'en' : 'tl'; }
/** The customer's current language: their latest message with words in it (Tagalog unless it reads English). */
export function customerLang(messages: Msg[] | undefined, local: LocalLang = DEFAULT_LOCAL): Target {
  const last = [...(messages ?? [])].reverse().find((m) => m.role === 'customer' && /\p{L}{2,}/u.test(m.text ?? ''));
  return !last || isLocalLang(last.text!, local) ? 'tl' : 'en';
}
/** The toggle's direction: English unless most of the customer's messages are English. */
export function chatTarget(messages: Msg[] | undefined, local: LocalLang = DEFAULT_LOCAL): Target {
  const cust = (messages ?? []).filter((m) => m.role === 'customer' && /\p{L}{2,}/u.test(m.text ?? ''));
  const tl = cust.filter((m) => isLocalLang(m.text!, local)).length;
  return cust.length > 0 && tl * 2 < cust.length ? 'tl' : 'en';
}
/** 'en' → English, 'tl' → the chat market's language. */
export function targetName(t: Target, localName = DEFAULT_LOCAL.name): string { return t === 'en' ? 'English' : localName; }

export function useTranscriptTranslation(convId: number, messages: Msg[] | undefined, localLang?: LocalLang | null) {
  const local: LocalLang = localLang?.code && localLang.name ? localLang : DEFAULT_LOCAL;
  const [on, setOnState] = useState(false);
  const [done, setDone] = useState<Record<Target, Record<number, Tr>>>({ en: {}, tl: {} });
  const [shown, setShown] = useState<Record<number, boolean>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [error, setError] = useState('');
  const requested = useRef<Set<string>>(new Set());
  const [choice, setChoiceState] = useState<TargetChoice>('auto');
  const [replyChoice, setReplyChoiceState] = useState<ReplyChoice>('auto');
  // Auto outside PH = English (owner 2026-11-03: "change translate to
  // english") — agents there read English; PH keeps the detection.
  const toggleTarget: Target = choice === 'auto' ? (local.code === 'tl' ? chatTarget(messages, local) : 'en') : choice;

  useEffect(() => {
    try {
      setOnState(window.localStorage.getItem(PREF_KEY) === '1');
      const c = window.localStorage.getItem(CHOICE_KEY); if (c === 'en' || c === 'tl' || c === 'auto') setChoiceState(c);
      const r = window.localStorage.getItem(REPLY_KEY);
      if (r === 'en' || r === 'tl' || r === 'auto' || r === 'off') setReplyChoiceState(r);
      // No choice saved yet: Senior and CS agents start with reply translation
      // OFF (ReqAI TKT-0474, owner team 2026-10-30) — they reply in the
      // customer's language themselves. Other levels keep Auto.
      else api.me().then((m) => { if (m.agent?.level === 'senior' || m.agent?.level === 'cs') setReplyChoiceState('off'); }).catch(() => {});
    } catch { /* storage blocked */ }
  }, []);
  const setChoice = (v: TargetChoice) => { setChoiceState(v); try { window.localStorage.setItem(CHOICE_KEY, v); } catch { /* storage blocked */ } };
  const setReplyChoice = (v: ReplyChoice) => { setReplyChoiceState(v); try { window.localStorage.setItem(REPLY_KEY, v); } catch { /* storage blocked */ } };
  /** The language the agent's reply is sent in, or null = as typed. */
  const custLang = customerLang(messages, local);
  const replyTarget: Target | null = replyChoice === 'off' ? null : replyChoice === 'auto' ? custLang : replyChoice;
  useEffect(() => { setDone({ en: {}, tl: {} }); setShown({}); setBusy({}); requested.current = new Set(); }, [convId, local.code]);
  const setOn = (v: boolean) => {
    setOnState(v);
    try { window.localStorage.setItem(PREF_KEY, v ? '1' : '0'); } catch { /* storage blocked */ }
  };

  const run = async (ids: number[], target: Target) => {
    ids = ids.filter((i) => !requested.current.has(`${target}:${i}`));
    if (!ids.length) return;
    const keys = ids.map((i) => `${target}:${i}`);
    keys.forEach((k) => requested.current.add(k));
    setBusy((b) => ({ ...b, ...Object.fromEntries(keys.map((k) => [k, true])) }));
    setError('');
    try {
      const r = await api.translateMessages(convId, ids, target);
      if (!r.ok) { setError(r.reason || 'Translation failed.'); keys.forEach((k) => requested.current.delete(k)); return; }
      const got = Object.fromEntries((r.translations ?? []).map((t) => [t.id, { text: t.text, targetLang: t.targetLang }]));
      setDone((d) => ({ ...d, [target]: { ...d[target], ...got } }));
    } catch {
      setError('Translation failed.');
      keys.forEach((k) => requested.current.delete(k));
    } finally {
      setBusy((b) => { const n = { ...b }; keys.forEach((k) => delete n[k]); return n; });
    }
  };

  // Toggle on: translate every message with text not asked for yet — new ones too.
  const idsKey = (messages ?? []).map((m) => m.id ?? '').join(',');
  useEffect(() => {
    if (!on || !messages) return;
    void run(messages.filter((m) => m.id && m.text?.trim()).map((m) => m.id!), toggleTarget);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, idsKey, convId, toggleTarget]);

  /** Hover button: show/hide this message's translation (fetched once). */
  const toggleOne = (id: number, text: string) => {
    if (shown[id]) { setShown((s) => ({ ...s, [id]: false })); return; }
    setShown((s) => ({ ...s, [id]: true }));
    void run([id], targetFor(text, local));
  };

  /** What to show under a message: the hover translation wins over the toggle's. */
  const lineFor = (id?: number, text?: string | null): { text: string; label: string } | 'loading' | null => {
    if (!id) return null;
    const pick = (target: Target, hover: boolean) => {
      const t = done[target][id];
      if (!t) return busy[`${target}:${id}`] ? 'loading' as const : null;
      if (t.text) return { text: t.text, label: targetName(target, local.name) };
      return hover ? { text: 'No translation needed.', label: '' } : null;
    };
    if (shown[id]) return pick(targetFor(text ?? '', local), true);
    if (on) return pick(toggleTarget, false);
    return null;
  };

  return { on, setOn, toggleTarget, toggleOne, lineFor, shown, error, choice, setChoice, replyChoice, setReplyChoice, replyTarget, custLang, local, targetOf: (text: string) => targetFor(text, local) };
}

export function TranslateToggle({ on, onChange, target, error, choice, onChoice, replyChoice, onReplyChoice, canReply = true, custLang = 'tl', localName = DEFAULT_LOCAL.name }: {
  on: boolean; onChange: (v: boolean) => void; target: Target; error?: string; custLang?: Target; localName?: string;
  choice?: TargetChoice; onChoice?: (v: TargetChoice) => void; replyChoice?: ReplyChoice; onReplyChoice?: (v: ReplyChoice) => void; canReply?: boolean;
}) {
  const sel = 'border border-slate-300 rounded-md px-1.5 py-0.5 text-xs text-slate-700 bg-white';
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 px-5 py-1.5 border-b border-line bg-white text-xs text-slate-600">
      {error && <span className="text-rose-600 mr-auto">{error}</span>}
      {canReply && onReplyChoice && (
        <label className="flex items-center gap-1.5 mr-3" title="The language your typed reply is sent to the customer in">
          ✍️ Send my reply in
          <select value={replyChoice ?? 'auto'} onChange={(e) => onReplyChoice(e.target.value as ReplyChoice)} className={sel}>
            <option value="auto">Auto — customer's language ({targetName(custLang, localName)})</option><option value="tl">{targetName('tl', localName)}</option><option value="en">English</option><option value="off">Don't translate</option>
          </select>
        </label>
      )}
      {onChoice
        ? <label className="flex items-center gap-1.5" title="Shown under every message — only you see it">🌐 Translate to
            <select value={choice ?? 'auto'} onChange={(e) => onChoice(e.target.value as TargetChoice)} className={sel}>
              <option value="auto">{choice === 'auto' || !choice ? `Auto (${targetName(target, localName)})` : 'Auto'}</option><option value="en">English</option><option value="tl">{targetName('tl', localName)}</option>
            </select></label>
        : <span>🌐 Translate to {targetName(target, localName)}</span>}
      <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} title={`Show a ${targetName(target, localName)} translation under every message (only you see it)`}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${on ? 'bg-indigo-600' : 'bg-slate-300'}`}>
        <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
      </button>
    </div>
  );
}

/** The translation under a message's text (inside the bubble). */
export function TranslationLine({ line, dark }: { line: ReturnType<ReturnType<typeof useTranscriptTranslation>['lineFor']>; dark: boolean }) {
  if (!line) return null;
  const tone = dark ? 'border-indigo-400/60 text-indigo-100' : 'border-slate-300 text-slate-600';
  if (line === 'loading') return <div className={`mt-1.5 pt-1.5 border-t text-xs italic ${tone}`}>🌐 Translating…</div>;
  return (
    <div className={`mt-1.5 pt-1.5 border-t text-xs ${tone}`}>
      {line.label && <span className="font-semibold">🌐 {line.label}: </span>}
      <span className="whitespace-pre-wrap italic">{line.text}</span>
    </div>
  );
}

/** Hover button beside a message bubble. */
export function TranslateButton({ active, before, target, onClick, localName = DEFAULT_LOCAL.name }: { active: boolean; before?: boolean; target: Target; onClick: () => void; localName?: string }) {
  return (
    <button type="button" onClick={onClick} title={active ? 'Hide translation' : `Translate to ${targetName(target, localName)} (only you see it)`}
      className={`${before ? '-order-1 ' : ''}self-center shrink-0 rounded-md border px-1.5 py-0.5 text-[11px] transition-opacity ${active ? 'opacity-100 border-indigo-300 bg-indigo-50 text-indigo-700' : 'opacity-0 group-hover:opacity-100 focus:opacity-100 border-slate-200 bg-white text-slate-500 hover:text-indigo-700'}`}>
      🌐 {active ? 'Hide translation' : `Translate to ${targetName(target, localName)}`}
    </button>
  );
}
