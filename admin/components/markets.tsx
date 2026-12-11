'use client';
// Market menu (owner request 2026-10-20): every market and the companies
// (brands) it owns. The existing market is PH, shown as "PHP". The owner adds a
// market (code + name + language) and renames one; managers manage the
// companies of whichever market is picked. A market other than this server's
// own (`live`) is an admin record only — it takes no chats until it gets its
// own config, BO adapter and instance.
import React, { useEffect, useState } from 'react';
import { api, type MarketRow, type StarterResult } from '../lib/api';
import { Companies } from './views';
import { confirmDialog } from '../lib/dialog';
import { showToast } from '../lib/toast';

// Company type (owner 2026-11-17): what the market's companies do. The AI's
// prompts were written for an online casino; any other type replaces that
// wording in every prompt (src/llm/business.ts), e.g. so a broker's "What is
// RRFX?" answer isn't judged off-topic. Stored as business_description.
// Each preset becomes "<market name>, <suffix>" — the suffix identifies the
// preset again when the market is edited. '' = online casino (prompts as written).
const BUSINESS_TYPES = [
  { id: 'casino', icon: '🎰', label: 'Online casino / betting', suffix: '' },
  { id: 'broker', icon: '📈', label: 'Forex & futures broker', suffix: 'a futures and forex brokerage' },
  { id: 'securities', icon: '💹', label: 'Stock / crypto exchange & investment', suffix: 'an investment, stock and crypto trading platform' },
  { id: 'bank', icon: '🏦', label: 'Bank / fintech / e-wallet', suffix: 'a bank, fintech and digital payments company' },
  { id: 'lending', icon: '💳', label: 'Loans / financing / leasing', suffix: 'a loans, financing and leasing company' },
  { id: 'insurance', icon: '🛡️', label: 'Insurance', suffix: 'an insurance company' },
  { id: 'ecommerce', icon: '🛒', label: 'E-commerce / online shop', suffix: 'an online shop (e-commerce)' },
  // owner 2026-12-08: E-commerce and Marketplace markets get the "Katalog & Order"
  // menu (server: src/commerce/store.ts SHOP_BUSINESS_SUFFIXES — keep in step).
  { id: 'marketplace', icon: '🏪', label: 'Marketplace (multi-seller)', suffix: 'an online marketplace' },
  { id: 'retail', icon: '🏬', label: 'Retail / store chain', suffix: 'a retail store chain' },
  { id: 'fnb', icon: '🍽️', label: 'Restaurant / F&B / food delivery', suffix: 'a restaurant and food & beverage business' },
  { id: 'travel', icon: '✈️', label: 'Travel / airline / hotel', suffix: 'a travel, airline and hotel booking company' },
  { id: 'logistics', icon: '📦', label: 'Logistics / courier / delivery', suffix: 'a logistics, courier and delivery company' },
  { id: 'telco', icon: '📶', label: 'Telco / internet provider', suffix: 'a telecommunications and internet provider' },
  { id: 'saas', icon: '💻', label: 'Software / SaaS / app', suffix: 'a software and app (SaaS) company' },
  { id: 'games', icon: '🎮', label: 'Video games / top-up', suffix: 'a video game and game top-up service' },
  { id: 'education', icon: '🎓', label: 'Education / courses', suffix: 'an education and online course provider' },
  { id: 'healthcare', icon: '🩺', label: 'Healthcare / clinic / pharmacy', suffix: 'a healthcare clinic and pharmacy' },
  { id: 'beauty', icon: '💆', label: 'Beauty / salon / spa', suffix: 'a beauty, salon and spa business' },
  { id: 'property', icon: '🏠', label: 'Property / real estate', suffix: 'a property and real estate company' },
  { id: 'automotive', icon: '🚗', label: 'Automotive / dealer / workshop', suffix: 'an automotive dealer and service workshop' },
  { id: 'government', icon: '🏛️', label: 'Government / public service', suffix: 'a government public service office' },
  { id: 'nonprofit', icon: '💝', label: 'Non-profit / community', suffix: 'a non-profit organisation' },
  { id: 'other', icon: '✏️', label: 'Other (describe)', suffix: '' },
] as const;
type BusinessType = typeof BUSINESS_TYPES[number]['id'];
export function businessTypeOf(desc: string): BusinessType {
  const d = desc.trim();
  if (!d) return 'casino';
  return BUSINESS_TYPES.find((b) => b.suffix && d.endsWith(`, ${b.suffix}`))?.id ?? 'other';
}
function businessDesc(type: BusinessType, name: string, custom: string): string {
  if (type === 'casino') return '';
  if (type === 'other') return custom.trim();
  const b = BUSINESS_TYPES.find((x) => x.id === type)!;
  return `${name.trim() || 'The company'}, ${b.suffix}`;
}
export function businessLabel(desc: string): string {
  const t = businessTypeOf(desc);
  return t === 'other' ? desc : BUSINESS_TYPES.find((b) => b.id === t)!.label;
}

const businessIcon = (desc: string) => BUSINESS_TYPES.find((b) => b.id === businessTypeOf(desc))!.icon;

// Languages the bot answers in (server: src/admin/markets.ts SUPPORTED_LANGS).
// Tagalog removed from the choices (owner 2026-11-23); Indonesian is the default.
const LANGS = [
  { code: 'id', flag: '🇮🇩', label: 'Bahasa Indonesia' },
  { code: 'en', flag: '🇬🇧', label: 'English' },
  { code: 'ms', flag: '🇲🇾', label: 'Bahasa Melayu' },
  { code: 'th', flag: '🇹🇭', label: 'ไทย Thai' },
  { code: 'es', flag: '🇲🇽', label: 'Español' },
  { code: 'bn', flag: '🇧🇩', label: 'বাংলা Bangla' },
  { code: 'ur', flag: '🇵🇰', label: 'اردو Urdu' },
] as const;
const langOf = (c: string) => LANGS.find((l) => l.code === c);

// Stable accent per market code (avatar + top stripe).
const PALETTE = ['#2557d6', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#14b8a6', '#ef4444'];
const colorOf = (code: string) => PALETTE[[...code].reduce((n, ch) => n + ch.charCodeAt(0), 0) % PALETTE.length]!;
const initials = (name: string) => name.trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?';

type Pack = { title: string; questions: number; categories: string[] };
type Draft = { mode: 'add' | 'edit'; code: string; name: string; lang: string; type: BusinessType; custom: string; pack: boolean; fromType: BusinessType; fromLang: string; fromName: string };

const inputCls = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 disabled:bg-slate-50 disabled:text-slate-500';

function Section({ n, title, hint, children }: { n: number; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2.5">
      <div className="flex items-baseline gap-2">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-[10px] font-bold text-white">{n}</span>
        <h4 className="text-sm font-semibold text-slate-800">{title}</h4>
        {hint && <span className="truncate text-[11px] text-slate-400">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

function MarketModal({ draft, setDraft, packs, busy, onClose, onSave, liveName }: {
  draft: Draft; setDraft: (d: Draft) => void; packs: Record<string, Pack>; busy: boolean;
  onClose: () => void; onSave: () => void; liveName: string | null;
}) {
  const [q, setQ] = useState('');
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const types = BUSINESS_TYPES.filter((b) => !q.trim() || b.label.toLowerCase().includes(q.trim().toLowerCase()));
  const pack = packs[draft.type];
  const typeChanged = draft.mode === 'add' || draft.type !== draft.fromType;
  const valid = draft.code.length >= 2 && draft.name.trim().length > 0 && (draft.type !== 'other' || draft.custom.trim().length > 0);
  const setType = (t: BusinessType) => setDraft({ ...draft, type: t, pack: !!packs[t] && (draft.mode === 'add' || t !== draft.fromType) });

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-[2px]" onClick={onClose}>
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        {/* header */}
        <div className="flex items-center gap-3 border-b border-slate-100 px-6 py-4">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl text-sm font-bold text-white" style={{ background: colorOf(draft.code || 'NEW') }}>{initials(draft.name || draft.code || '+')}</span>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-base font-semibold text-slate-900">{draft.mode === 'add' ? 'New market' : `Edit ${draft.fromName}`}</h3>
            <p className="text-xs text-slate-500">{draft.mode === 'add' ? 'Language, business type and starter knowledge for its AI.' : `Code ${draft.code}`}</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Close">✕</button>
        </div>

        {/* body */}
        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          <Section n={1} title="Identity">
            <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
              <label className="block"><span className="mb-1 block text-xs text-slate-500">Code</span>
                <input value={draft.code} disabled={draft.mode === 'edit'} onChange={(e) => setDraft({ ...draft, code: e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 5) })} placeholder="KZ" className={`${inputCls} font-mono uppercase tracking-wider`} />
                <span className="mt-1 block text-[10px] text-slate-400">2–5 letters, cannot change later</span></label>
              <label className="block"><span className="mb-1 block text-xs text-slate-500">Market name</span>
                <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={40} placeholder="e.g. Kaizen" className={inputCls} autoFocus={draft.mode === 'add'} /></label>
            </div>
          </Section>

          <Section n={2} title="Customer language" hint="Greeting and every AI reply use it">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {LANGS.map((l) => {
                const on = draft.lang === l.code;
                return (
                  <button key={l.code} type="button" onClick={() => setDraft({ ...draft, lang: l.code })}
                    className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm transition ${on ? 'border-indigo-500 bg-indigo-50 ring-2 ring-indigo-100' : 'border-slate-200 hover:border-indigo-300 hover:bg-slate-50'}`}>
                    <span className="text-lg leading-none">{l.flag}</span>
                    <span className="min-w-0"><span className={`block truncate ${on ? 'font-semibold text-indigo-700' : 'text-slate-700'}`}>{l.label}</span>
</span>
                  </button>
                );
              })}
            </div>
          </Section>

          <Section n={3} title="Business type" hint="Tells the AI what the company does">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a type… (restaurant, bank, clinic)" className={inputCls} />
            <div className="grid max-h-64 grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
              {types.map((b) => {
                const on = draft.type === b.id;
                return (
                  <button key={b.id} type="button" onClick={() => setType(b.id)}
                    className={`flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition ${on ? 'border-indigo-500 bg-indigo-50 ring-2 ring-indigo-100' : 'border-slate-200 hover:border-indigo-300 hover:bg-slate-50'}`}>
                    <span className="text-xl leading-none">{b.icon}</span>
                    <span className="min-w-0">
                      <span className={`block text-[13px] leading-tight ${on ? 'font-semibold text-indigo-700' : 'text-slate-700'}`}>{b.label}</span>
                      {packs[b.id] && <span className="block text-[10px] text-emerald-600">📚 {packs[b.id]!.questions} starter FAQ</span>}
                    </span>
                  </button>
                );
              })}
              {!types.length && <div className="col-span-full py-4 text-center text-xs text-slate-400">No type matches — pick “Other (describe)”.</div>}
            </div>
            {draft.type === 'other' && (
              <label className="block"><span className="mb-1 block text-xs text-slate-500">Describe the company for the AI</span>
                <input value={draft.custom} onChange={(e) => setDraft({ ...draft, custom: e.target.value })} maxLength={200} placeholder="e.g. Acme, an online electronics shop" className={inputCls} /></label>
            )}
          </Section>

          <Section n={4} title="Starter knowledge" hint="So the AI can answer from the first chat">
            {pack ? (
              <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition ${draft.pack ? 'border-emerald-300 bg-emerald-50/60' : 'border-slate-200 hover:bg-slate-50'}`}>
                <input type="checkbox" className="mt-1 h-4 w-4 accent-emerald-600" checked={draft.pack} onChange={(e) => setDraft({ ...draft, pack: e.target.checked })} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-slate-800">{typeChanged ? 'Install' : 'Re-install'} the default knowledge for “{pack.title}”</span>
                  <span className="mt-0.5 block text-xs text-slate-500">{pack.questions} general FAQ (Bahasa Indonesia) + a Suggested Services menu if the market has none. It never states prices, hours or policies — upload the company’s own FAQ in Knowledge Base for those.</span>
                  <span className="mt-2 flex flex-wrap gap-1.5">{pack.categories.map((c) => <span key={c} className="rounded-full bg-white px-2 py-0.5 text-[11px] text-slate-600 ring-1 ring-slate-200">{c}</span>)}</span>
                </span>
              </label>
            ) : (
              <p className="rounded-xl border border-dashed border-slate-200 px-3.5 py-3 text-xs text-slate-500">
                {draft.type === 'casino' ? 'Online casino uses the built-in knowledge and menu.' : 'No starter knowledge for this type.'} Upload FAQ in Knowledge Base.
              </p>
            )}
          </Section>

          {draft.mode === 'add' && liveName && (
            <p className="rounded-xl bg-slate-50 px-3.5 py-2.5 text-[11px] text-slate-500">ℹ️ The new market runs on the {liveName} AI engine — its companies get a chat URL right away. Turn AI off on the market card anytime.</p>
          )}
        </div>

        {/* footer */}
        <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/60 px-6 py-3.5">
          <button type="button" onClick={onClose} className="rounded-xl px-4 py-2 text-sm text-slate-600 hover:bg-slate-100">Cancel</button>
          <button type="button" onClick={onSave} disabled={busy || !valid} className="rounded-xl bg-indigo-600 px-5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-50">
            {busy ? 'Saving…' : draft.mode === 'add' ? 'Create market' : 'Save changes'}
          </button>
        </div>
      </div>
    </div>
  );
}

function Toggle({ on, onClick, title }: { on: boolean; onClick: () => void; title: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} title={title} onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${on ? 'bg-emerald-500' : 'bg-slate-300'}`}>
      <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${on ? 'translate-x-4' : 'translate-x-0.5'}`} />
    </button>
  );
}

// The page follows the console's active market: clicking a card switches the
// whole console to it (onSwitch), and its companies are listed below.
export function Markets({ isOwner, active, onSwitch, onChanged }: { isOwner: boolean; active: string; onSwitch: (code: string) => void; onChanged: () => void }) {
  const [markets, setMarkets] = useState<MarketRow[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  // Default knowledge per company type (src/kb/starter-packs.ts).
  const [packs, setPacks] = useState<Record<string, Pack>>({});
  const reload = () => api.markets().then((r) => setMarkets(r.markets)).catch(() => showToast('Could not load markets.', 'error'));
  useEffect(() => {
    reload();
    api.starterPacks().then((r) => setPacks(Object.fromEntries(r.packs.map((p) => [p.type, { title: p.title, questions: p.questions, categories: p.categories }])))).catch(() => {});
  }, []);
  const list = markets ?? [];
  const pick = (code: string) => { if (code !== active) onSwitch(code); };
  const current = list.find((m) => m.code === active);
  const liveCode = list.find((m) => m.live)?.code ?? null;
  const nameOf = (code: string) => list.find((m) => m.code === code)?.name ?? code;
  const packNote = (r: StarterResult | null | undefined): string => !r ? '' : r.ok
    ? ` Default knowledge installed: ${r.faq} FAQ${r.menu ? ' + Suggested Services menu' : ''}.`
    : ` ${r.reason}`;

  const openAdd = () => setDraft({ mode: 'add', code: '', name: '', lang: 'id', type: 'fnb', custom: '', pack: true, fromType: 'fnb', fromLang: 'id', fromName: '' });
  const openEdit = (m: MarketRow) => {
    const t = businessTypeOf(m.businessDescription ?? '');
    setDraft({ mode: 'edit', code: m.code, name: m.name, lang: langOf(m.defaultLang) ? m.defaultLang : 'id', type: t, custom: t === 'other' ? m.businessDescription : '', pack: false, fromType: t, fromLang: m.defaultLang, fromName: m.name });
  };

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const desc = businessDesc(draft.type, draft.name, draft.custom);
      if (draft.mode === 'add') {
        const r: { ok: boolean; reason?: string; starter?: StarterResult | null } = await api.addMarket({ code: draft.code, name: draft.name.trim(), defaultLang: draft.lang, businessDescription: desc, starterPack: draft.pack && packs[draft.type] ? draft.type : undefined }).catch(() => ({ ok: false, reason: 'Could not add market.' }));
        if (!r.ok) { showToast(r.reason ?? 'Could not add market.', 'error'); return; }
        showToast(`Market ${draft.name.trim()} created.${packNote(r.starter)}`, r.starter && !r.starter.ok ? 'error' : undefined);
        onSwitch(draft.code);
      } else {
        const m = list.find((x) => x.code === draft.code);
        const patch: { name?: string; defaultLang?: string; businessDescription?: string } = {};
        if (draft.name.trim() !== draft.fromName) patch.name = draft.name.trim();
        if (draft.lang !== draft.fromLang) patch.defaultLang = draft.lang;
        if (desc !== (m?.businessDescription ?? '')) patch.businessDescription = desc;
        if (Object.keys(patch).length) {
          const r = await api.updateMarket(draft.code, patch).catch(() => ({ ok: false, reason: 'Could not save.' }));
          if (!r.ok) { showToast(r.reason ?? 'Could not save.', 'error'); return; }
        }
        let note = '';
        if (draft.pack && packs[draft.type]) {
          const p: StarterResult = await api.applyStarterPack(draft.code, draft.type).catch(() => ({ ok: false as const, reason: 'Default knowledge not installed.' }));
          note = packNote(p);
        }
        showToast(`${draft.name.trim()} saved.${note}`);
      }
      setDraft(null); reload(); onChanged();
    } finally { setBusy(false); }
  };

  // Borrowed AI (owner decision 2026-10-20): the market's company chat URLs are
  // answered by the live market's AI engine with this market's own knowledge.
  const toggleAi = async (m: MarketRow) => {
    const on = !m.aiMarket;
    if (!(await confirmDialog(on
      ? { title: `Turn AI on for ${m.name}?`, message: `${m.name} company chat URLs start working, answered by the ${nameOf(liveCode!)} AI engine. Chats show under ${m.name}.`, okLabel: 'Turn on', tone: 'primary' }
      : { title: `Turn AI off for ${m.name}?`, message: `${m.name} company chat URLs stop working until the AI is turned back on.`, okLabel: 'Turn off', tone: 'danger' }))) return;
    const r = await api.updateMarket(m.code, { aiMarket: on ? liveCode : null }).catch(() => ({ ok: false, reason: 'Could not save.' }));
    if (!r.ok) { showToast(r.reason ?? 'Could not save.', 'error'); return; }
    showToast(on ? `AI on for ${m.name}.` : `AI off for ${m.name}.`);
    reload(); onChanged();
  };

  const totals = list.reduce((t, m) => ({ companies: t.companies + m.companies, chats: t.chats + m.conversations }), { companies: 0, chats: 0 });
  const shown = list.filter((m) => !filter.trim() || `${m.name} ${m.code} ${businessLabel(m.businessDescription ?? '')}`.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <div className="space-y-5">
      {/* header + totals */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Markets</h2>
          <p className="mt-0.5 max-w-xl text-sm text-slate-500">Each market has its own customer language, business type and knowledge. Select one to manage its companies.</p>
        </div>
        {isOwner && <button type="button" onClick={openAdd} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700">New market</button>}
      </div>
      <div className="grid grid-cols-3 divide-x divide-line overflow-hidden rounded-xl border border-line bg-white sm:max-w-lg">
        {[['Markets', list.length], ['Companies', totals.companies], ['Chats', totals.chats]].map(([l, v]) => (
          <div key={l as string} className="px-4 py-3">
            <div className="text-xs font-medium text-slate-500">{l}</div>
            <div className="mt-0.5 text-xl font-semibold tabular-nums text-slate-900">{markets ? (v as number).toLocaleString() : '–'}</div>
          </div>
        ))}
      </div>

      {/* market cards */}
      {list.length > 6 && <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search markets…" className={`${inputCls} max-w-xs`} />}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {!markets && [0, 1, 2].map((i) => <div key={i} className="h-44 animate-pulse rounded-xl bg-white/70" />)}
        {shown.map((m) => {
          const sel = current?.code === m.code;
          const lang = langOf(m.defaultLang);
          const color = colorOf(m.code);
          const aiOn = m.live || !!m.aiMarket;
          return (
            <div key={m.code} role="button" tabIndex={0} onClick={() => pick(m.code)} onKeyDown={(e) => { if (e.key === 'Enter') pick(m.code); }}
              className={`card-in group relative cursor-pointer overflow-hidden rounded-xl border bg-white shadow-card transition hover:-translate-y-0.5 hover:shadow-soft ${sel ? 'border-indigo-400 ring-2 ring-indigo-200' : 'border-line'}`}>
              <div className="h-1.5" style={{ background: color }} />
              <div className="p-4">
                <div className="flex items-start gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white shadow-sm" style={{ background: color }}>{initials(m.name)}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-base font-semibold text-slate-900">{m.name}</span>
                      <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-500">{m.code}</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-xs">
                      <span className={`h-1.5 w-1.5 rounded-full ${aiOn ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                      <span className={aiOn ? 'text-emerald-700' : 'text-slate-400'}>{m.live ? 'Main AI engine' : aiOn ? 'AI on' : 'AI off · chat URLs disabled'}</span>
                    </div>
                  </div>
                  {sel && <span className="shrink-0 rounded-full bg-indigo-600 px-2 py-0.5 text-[10px] font-semibold text-white">Open</span>}
                </div>

                <div className="mt-3.5 space-y-1.5 text-[13px] text-slate-600">
                  <div className="flex items-center gap-2"><span className="w-5 text-center">{lang?.flag ?? '🌐'}</span><span className="truncate">{lang?.label ?? m.defaultLang}</span></div>
                  <div className="flex items-center gap-2" title={m.businessDescription || 'Online casino / betting'}><span className="w-5 text-center">{businessIcon(m.businessDescription ?? '')}</span><span className="truncate">{businessLabel(m.businessDescription ?? '')}</span></div>
                </div>

                <div className="mt-3.5 grid grid-cols-2 gap-2">
                  <div className="rounded-xl bg-slate-50 px-3 py-2"><div className="text-base font-semibold tabular-nums text-slate-900">{m.companies}</div><div className="text-[11px] text-slate-500">compan{m.companies === 1 ? 'y' : 'ies'}</div></div>
                  <div className="rounded-xl bg-slate-50 px-3 py-2"><div className="text-base font-semibold tabular-nums text-slate-900">{m.conversations.toLocaleString()}</div><div className="text-[11px] text-slate-500">chats</div></div>
                </div>

                {isOwner && (
                  <div className="mt-3.5 flex items-center justify-between border-t border-slate-100 pt-3" onClick={(e) => e.stopPropagation()}>
                    {!m.live && liveCode
                      ? <label className="flex items-center gap-2 text-xs text-slate-600"><Toggle on={!!m.aiMarket} onClick={() => void toggleAi(m)} title={m.aiMarket ? 'Turn AI off' : 'Turn AI on'} />AI</label>
                      : <span className="text-[11px] text-slate-400">Runs on this server</span>}
                    <button type="button" onClick={() => openEdit(m)} className="rounded-lg px-3 py-1.5 text-xs font-medium text-indigo-600 transition hover:bg-indigo-50">✎ Edit</button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
        {isOwner && markets && (
          <button type="button" onClick={openAdd} className="flex min-h-[11rem] flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 text-slate-500 transition hover:border-indigo-400 hover:bg-indigo-50/50 hover:text-indigo-600">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-xl shadow-sm">+</span>
            <span className="text-sm font-medium">New market</span>
            <span className="text-[11px] text-slate-400">Language · type · starter knowledge</span>
          </button>
        )}
      </div>

      {current && (
        <div className="space-y-3 pt-1">
          <div className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg text-[11px] font-bold text-white" style={{ background: colorOf(current.code) }}>{initials(current.name)}</span>
            <h2 className="text-sm font-semibold text-slate-900">Companies / brands in {current.name}</h2>
            <span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-500">{current.code}</span>
          </div>
          <Companies key={`${current.code}:${current.servedHere}`} market={current.code} live={current.servedHere} followFrom={current.aiMarket} />
        </div>
      )}

      {draft && <MarketModal draft={draft} setDraft={setDraft} packs={packs} busy={busy} onClose={() => setDraft(null)} onSave={() => void save()} liveName={liveCode ? nameOf(liveCode) : null} />}
    </div>
  );
}
