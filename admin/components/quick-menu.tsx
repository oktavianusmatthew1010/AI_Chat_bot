'use client';
// Team > Suggested Services (owner 2026-11-16): the topic menu customers tap
// in the chat widget and on Telegram — one per market, and any brand can get
// its own copy. Server: src/lib/quick-menu-store.ts (+ validateMenu limits).
import React, { useEffect, useState } from 'react';
import { confirmDialog } from '../lib/dialog';
import { showToast } from '../lib/toast';
import { api, MARKET, type QuickMenuConfig, type QuickMenuNode } from '../lib/api';

const MAX_DEPTH = 3;
const TOPIC_ICONS: Record<string, string> = { Deposit: '⬇️', Withdrawal: '⬆️', Register: '📝', Account: '👤', Promotions: '✨', 'Referral Bonus': '🎁' };
const input = 'rounded-lg border border-line px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-200';
const small = 'rounded-md border border-line px-2 py-1 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40';

const clone = (t: QuickMenuNode[]): QuickMenuNode[] => JSON.parse(JSON.stringify(t)) as QuickMenuNode[];

function NodeList({ nodes, depth, onChange, readOnly }: { nodes: QuickMenuNode[]; depth: number; onChange: (n: QuickMenuNode[]) => void; readOnly: boolean }) {
  const set = (i: number, patch: Partial<QuickMenuNode> | null) => {
    const next = nodes.slice();
    if (patch === null) next.splice(i, 1);
    else next[i] = { ...next[i]!, ...patch };
    onChange(next);
  };
  const move = (i: number, d: -1 | 1) => {
    const j = i + d; if (j < 0 || j >= nodes.length) return;
    const next = nodes.slice(); [next[i], next[j]] = [next[j]!, next[i]!]; onChange(next);
  };
  return (
    <div className={depth > 1 ? 'ml-6 pl-3 border-l-2 border-indigo-100 space-y-2' : 'space-y-2'}>
      {nodes.map((n, i) => {
        const isMenu = !!n.subs;
        return (
          <div key={i} className="rounded-xl border border-line bg-white p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              {depth === 1 && (
                <input className={`${input} w-14 text-center`} value={n.icon ?? ''} placeholder={TOPIC_ICONS[n.label] ?? '🙂'} disabled={readOnly}
                  title="Emoji shown on the card (optional)" onChange={(e) => set(i, { icon: e.target.value || undefined })} />
              )}
              <input className={`${input} flex-1 min-w-[160px]`} value={n.label} placeholder="Button label" maxLength={40} disabled={readOnly}
                onChange={(e) => set(i, { label: e.target.value })} />
              <select className={input} value={isMenu ? 'menu' : 'question'} disabled={readOnly}
                onChange={(e) => set(i, e.target.value === 'menu' ? { subs: n.subs ?? [], text: undefined } : { subs: undefined, text: n.text ?? '' })}>
                <option value="question">Sends a question</option>
                <option value="menu" disabled={depth >= MAX_DEPTH}>Opens more buttons</option>
              </select>
              {!readOnly && (
                <span className="flex gap-1">
                  <button type="button" className={small} disabled={i === 0} onClick={() => move(i, -1)} title="Move up">↑</button>
                  <button type="button" className={small} disabled={i === nodes.length - 1} onClick={() => move(i, 1)} title="Move down">↓</button>
                  <button type="button" className={`${small} text-rose-600`} onClick={() => set(i, null)} title="Delete">✕</button>
                </span>
              )}
            </div>
            {!isMenu && (
              <input className={`${input} w-full`} value={n.text ?? ''} maxLength={300} disabled={readOnly}
                placeholder="The question sent to the AI when tapped, e.g. What is the minimum deposit amount?"
                onChange={(e) => set(i, { text: e.target.value })} />
            )}
            {isMenu && <NodeList nodes={n.subs ?? []} depth={depth + 1} readOnly={readOnly} onChange={(subs) => set(i, { subs })} />}
          </div>
        );
      })}
      {!readOnly && (
        <button type="button" className={small} disabled={nodes.length >= 13} onClick={() => onChange([...nodes, { label: '', text: '' }])}>
          + Add button{depth > 1 ? ' here' : ''}
        </button>
      )}
    </div>
  );
}

function Preview({ tree }: { tree: QuickMenuNode[] }) {
  if (!tree.length) return <div className="text-sm text-slate-400">No menu — customers see no Suggested Services.</div>;
  return (
    <div>
      <div className="text-[11px] font-semibold tracking-wide text-slate-400 uppercase mb-2">Suggested Services</div>
      <div className="grid grid-cols-2 gap-2">
        {tree.map((n, i) => (
          <div key={i} className="rounded-xl border border-line bg-white px-3 py-2 text-sm flex items-center gap-2">
            <span aria-hidden>{n.icon || TOPIC_ICONS[n.label] || ''}</span><span className="truncate">{n.label || '…'}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function TeamQuickMenu() {
  const [companies, setCompanies] = useState<string[]>([]);
  const [company, setCompany] = useState<string>(''); // '' = the market menu
  const [cfg, setCfg] = useState<QuickMenuConfig | null>(null);
  const [draft, setDraft] = useState<QuickMenuNode[]>([]);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => { api.companies().then((r) => setCompanies((r.companies ?? []).map((c) => c.name))).catch(() => {}); }, []);
  const load = (c = company) => {
    setCfg(null); setErr('');
    api.quickMenu(c || null).then((r) => {
      if (!r.ok || !r.tree) { setErr(r.reason ?? 'Could not load the menu.'); return; }
      const conf = r as unknown as QuickMenuConfig;
      setCfg(conf); setDraft(clone(conf.tree));
      // A brand that uses the market menu is read-only until "Customise".
      setEditing(!c || conf.source === 'brand');
    }).catch(() => setErr('Could not load the menu.'));
  };
  useEffect(() => { load(company); }, [company]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = !!cfg && JSON.stringify(draft) !== JSON.stringify(cfg.tree);
  const save = async () => {
    setBusy(true);
    const r = await api.saveQuickMenu(company || null, draft).catch(() => ({ ok: false, reason: 'Network error' }));
    setBusy(false);
    if (!r.ok) { showToast(r.reason ?? 'Could not save.', 'error'); return; }
    showToast(company ? `${company} now uses its own menu.` : `${MARKET} menu saved.`);
    load();
  };
  const reset = async () => {
    const msg = company
      ? `${company} goes back to the ${MARKET} market menu. Its own copy is deleted.`
      : `The ${MARKET} menu is deleted. Brands without their own copy then show ${cfg?.source === 'market' ? 'the built-in menu (home market) or no menu' : 'no menu'}.`;
    if (!(await confirmDialog({ title: company ? `Reset ${company}?` : `Delete the ${MARKET} menu?`, message: msg, okLabel: 'Reset', tone: 'danger' }))) return;
    const r = await api.resetQuickMenu(company || null);
    if (!r.ok) { showToast(r.reason ?? 'Could not reset.', 'error'); return; }
    showToast('Reset.'); load();
  };

  const sourceText = !cfg ? '' : company
    ? (cfg.source === 'brand' ? `${company} uses its own menu.` : `${company} uses the ${MARKET} market menu${cfg.source === 'builtin' ? ' (built-in)' : cfg.source === 'none' ? ' — there is none yet' : ''}.`)
    : (cfg.source === 'market' ? `The ${MARKET} menu, used by every brand without its own copy.`
      : cfg.source === 'builtin' ? `${MARKET} uses the built-in menu. Edit and save to make it this market's own.`
        : `${MARKET} has no menu yet, so its chats show no Suggested Services. Add buttons and save.`);

  return (
    <div className="space-y-4">
      <div className="text-sm text-slate-500">
        The buttons customers tap instead of typing (web chat and Telegram). Each tap sends its question to the AI, which answers from this market&apos;s knowledge base.
        Set the menu for <b>{MARKET}</b>, then give any brand its own copy if it needs different buttons.
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm font-medium text-slate-700">Menu for</label>
        <select className={input} value={company} onChange={(e) => setCompany(e.target.value)}>
          <option value="">{MARKET} — all brands</option>
          {companies.map((c) => <option key={c} value={c}>{c}{cfg?.customised.includes(c) ? ' ✎ own menu' : ''}</option>)}
        </select>
        <a href={`/admin/api/markets/${MARKET}/quick-menu.xlsx`} className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
          title="Semua menu market ini (menu market + menu brand sendiri), satu baris per tombol, dengan kolom review">⬇ Export Excel</a>
        {cfg?.updatedAt && <span className="text-xs text-slate-400">Saved {new Date(cfg.updatedAt).toLocaleString()}{cfg.updatedBy ? ` by ${cfg.updatedBy}` : ''}</span>}
      </div>
      {err && <div className="text-sm text-rose-600">{err}</div>}
      {!cfg && !err && <div className="text-sm text-slate-500">Loading…</div>}
      {cfg && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="rounded-xl border border-line bg-slate-50 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm text-slate-600">{sourceText}</div>
              <div className="flex gap-2">
                {company && !editing && (
                  <button type="button" className="rounded-lg bg-indigo-600 text-white px-3 py-1.5 text-sm" onClick={() => setEditing(true)}>Customise for {company}</button>
                )}
                {((company && cfg.source === 'brand') || (!company && cfg.source === 'market')) && (
                  <button type="button" className="rounded-lg border border-line px-3 py-1.5 text-sm text-rose-600" onClick={() => void reset()}>
                    {company ? 'Reset to market menu' : 'Delete market menu'}
                  </button>
                )}
              </div>
            </div>
            <NodeList nodes={draft} depth={1} readOnly={!editing} onChange={setDraft} />
            {editing && (
              <div className="flex items-center gap-2 pt-1">
                <button type="button" className="rounded-lg bg-indigo-600 text-white px-4 py-1.5 text-sm disabled:opacity-50" disabled={busy || (!dirty && cfg.source !== 'builtin' && !(company && cfg.source !== 'brand'))}
                  onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
                {dirty && <button type="button" className="text-sm text-slate-500" onClick={() => { setDraft(clone(cfg.tree)); if (company && cfg.source !== 'brand') setEditing(false); }}>Cancel</button>}
              </div>
            )}
          </div>
          <div className="rounded-xl border border-line bg-white p-4 h-fit">
            <div className="text-xs text-slate-400 mb-3">Preview (top level)</div>
            <Preview tree={draft} />
          </div>
        </div>
      )}
    </div>
  );
}
