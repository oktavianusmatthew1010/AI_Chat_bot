'use client';
import React, { useEffect, useRef, useState } from 'react';
import { api, type CannedLang, type CannedResponse, type CannedVariant, type FastReplyEvent, type FastReply } from '../lib/api';
import { confirmDialog } from '../lib/dialog';
import { showToast } from '../lib/toast';
import type { HashSuggestion } from '../lib/canned-hash';
export { hashSuggestions, hashTokenAt, type HashSuggestion } from '../lib/canned-hash';

const LANG_LABEL: Record<CannedLang, string> = { en: 'EN', tl: 'TL' };
const FAST_EVENT_LABEL: Record<FastReplyEvent, string> = { handoff: 'When chat handoff to CS', transfer: 'When chat transferred to other CS' };
const FAST_EVENT_SHORT: Record<FastReplyEvent, string> = { handoff: 'Handoff', transfer: 'Transfer' };

// Fast Reply (owner request 2026-10-18, LiveChat's "suggested responses"):
// the canned responses set for this chat's latest event (an AI→CS handoff,
// or a transfer after a missed chat) show as chips above the reply box. Gone
// once an agent replies (the server stops offering it) or on ✕.
// One click SENDS (owner 2026-10-20: it is the first response — FRT — so no
// review step; the agent sees it in the chat right after). ✎ next to a chip
// opens the old path: full text → Use → into the reply box to edit first.
export function FastReplyBar({ replies, lang, onUse, onSend }: { replies: FastReply[]; lang: CannedLang; onUse: (text: string) => void; onSend?: (text: string) => Promise<boolean> }) {
  const [open, setOpen] = useState<number | null>(null);
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  const [sending, setSending] = useState<number | null>(null);
  // Hover a chip → its full text in a card above it (owner 2026-10-20:
  // review by hovering; click still sends at once).
  const [hover, setHover] = useState<number | null>(null);
  const sendNow = async (r: FastReply) => {
    if (!onSend || sending !== null) return;
    setSending(r.id);
    try {
      if (await onSend(textOf(r))) setHidden((h) => new Set(h).add(r.id));
    } finally { setSending(null); }
  };
  const textOf = (r: FastReply) => (r.variants.find((v) => v.lang === lang) ?? r.variants[0])?.text ?? '';
  const shown = replies.filter((r) => !hidden.has(r.id) && textOf(r).trim());
  if (!shown.length) return null;
  const cur = shown.find((r) => r.id === open);
  return (
    <div className="mb-2">
      {cur ? (
        <div className="w-full max-w-md rounded-xl border border-indigo-200 bg-white shadow-card p-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 mb-1.5">⚡ #{cur.title}<span className="ml-auto text-[10px] font-normal text-slate-400">Fast Reply</span></div>
          <div className="text-xs text-slate-700 whitespace-pre-wrap max-h-48 overflow-y-auto">{textOf(cur)}</div>
          <div className="flex items-center gap-3 mt-2">
            <button type="button" onClick={() => { onUse(textOf(cur)); setOpen(null); setHidden((h) => new Set(h).add(cur.id)); }}
              className="text-xs font-semibold text-indigo-600 hover:text-indigo-500">Use</button>
            <button type="button" onClick={() => setOpen(null)} className="text-xs text-slate-500 hover:text-slate-700">Back</button>
            <button type="button" aria-label="Dismiss" title="Don't suggest this here" onClick={() => { setOpen(null); setHidden((h) => new Set(h).add(cur.id)); }}
              className="ml-auto text-sm text-slate-400 hover:text-slate-700">✕</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {shown.map((r) => onSend ? (
            <span key={r.id} className="relative inline-flex max-w-[18rem] items-stretch rounded-lg border border-indigo-200 bg-white shadow-sm"
              onMouseEnter={() => setHover(r.id)} onMouseLeave={() => setHover((h) => (h === r.id ? null : h))}>
              {hover === r.id && sending === null && (
                <span role="tooltip" className="pointer-events-none absolute bottom-full left-0 z-30 mb-2 block w-[22rem] max-w-[80vw] rounded-xl border border-indigo-200 bg-white p-3 text-left shadow-xl">
                  <span className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-slate-800">⚡ #{r.title}<span className="ml-auto font-normal text-indigo-600">Click to send</span></span>
                  <span className="block max-h-56 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-slate-700">{textOf(r)}</span>
                </span>
              )}
              <button type="button" disabled={sending !== null} onClick={() => void sendNow(r)}
                aria-label={`Send now: ${textOf(r)}`}
                className="truncate rounded-l-lg px-2.5 py-1 text-left text-xs text-slate-700 hover:bg-indigo-50 disabled:opacity-50">
                {sending === r.id ? 'Sending…' : <>⚡ {textOf(r)}</>}
              </button>
              <button type="button" disabled={sending !== null} onClick={() => setOpen(r.id)} title="See it in full / edit before sending"
                className="rounded-r-lg border-l border-indigo-100 px-1.5 text-[11px] text-slate-400 hover:bg-indigo-50 hover:text-indigo-600 disabled:opacity-50">✎</button>
            </span>
          ) : (
            <button key={r.id} type="button" onClick={() => setOpen(r.id)} title={`Fast Reply #${r.title} — click to see it in full`}
              className="max-w-[16rem] truncate rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-xs text-slate-700 shadow-sm hover:border-indigo-400 hover:bg-indigo-50">
              ⚡ {textOf(r)}
            </button>
          ))}
          {onSend && <span className="self-center text-[10px] text-slate-400">Hover to read · click to send · ✎ to edit first</span>}
        </div>
      )}
    </div>
  );
}

// The reply box's "#" icon: search saved canned responses and insert one
// into the draft (never auto-sends — the operator still hits the existing
// Send button). Used by ConversationModal.
// A response with an English AND a Tagalog wording opens a small submenu of
// its variants (like LiveChat's "#" picker, owner request 2026-10-14); one
// with a single wording inserts straight away.
// Shared / Private switch, like LiveChat's "Save reply as canned response"
// (owner request 2026-10-27): private = only you see and use it.
function VisibilityToggle({ value, onChange, small }: { value: boolean; onChange: (priv: boolean) => void; small?: boolean }) {
  const btn = (priv: boolean, label: string) => (
    <button type="button" onClick={() => onChange(priv)}
      className={`${small ? 'px-2 py-0.5 text-[11px]' : 'px-3 py-1 text-sm'} rounded-md font-medium ${value === priv ? 'bg-white text-slate-900 shadow-sm border border-slate-200' : 'text-slate-500 hover:text-slate-700'}`}>
      {label}
    </button>
  );
  return (
    <div>
      <div className="inline-flex gap-0.5 rounded-lg bg-slate-100 p-0.5">{btn(false, '👥 Shared')}{btn(true, '👤 Private')}</div>
      <div className={`${small ? 'text-[10px]' : 'text-xs'} text-slate-500 mt-1`}>{value ? 'Only you will have access to this canned response' : 'Everyone in the team can see and use this canned response'}</div>
    </div>
  );
}

export const PrivateBadge = ({ small }: { small?: boolean }) => (
  <span title="Private — only you can see it" className={`${small ? 'text-[9px] px-1' : 'text-[11px] px-1.5 py-0.5'} font-semibold text-slate-600 bg-slate-100 rounded-full whitespace-nowrap`}>👤 Private</span>
);

export function CannedResponsePicker({ onInsert, canEdit, canDelete = false, compact }: { onInsert: (text: string) => void; canEdit: boolean; canDelete?: boolean; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<CannedResponse[]>([]);
  // Entry whose variant submenu is showing.
  const [expanded, setExpanded] = useState<number | null>(null);
  // Add/edit form: null = closed, 'new' = adding, a response = editing it.
  const [form, setForm] = useState<CannedResponse | 'new' | null>(null);
  const [fTitle, setFTitle] = useState('');
  const [fEn, setFEn] = useState('');
  const [fTl, setFTl] = useState('');
  const [fCompany, setFCompany] = useState('');
  const [fPrivate, setFPrivate] = useState(false);
  const [err, setErr] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const search = (query: string) => {
    api.cannedResponses(query).then((r) => setResults(r.responses ?? [])).catch(() => {});
  };

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => search(q), 200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, open]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onDoc = (e: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const close = () => { setOpen(false); setQ(''); setExpanded(null); setForm(null); };
  const insert = (text: string) => { onInsert(text); close(); };
  const pick = (r: CannedResponse) => {
    if (r.variants.length > 1) { setExpanded((id) => (id === r.id ? null : r.id)); return; }
    insert(r.variants[0]?.text ?? r.body);
  };

  const openForm = (r: CannedResponse | 'new') => {
    const text = (lang: CannedLang) => (r === 'new' ? '' : r.variants.find((v) => v.lang === lang)?.text ?? '');
    setForm(r);
    setFTitle(r === 'new' ? '' : r.title);
    setFEn(text('en'));
    setFTl(text('tl'));
    setFCompany(r === 'new' ? '' : r.company ?? '');
    setFPrivate(r === 'new' ? false : r.private);
    setErr('');
  };

  const submit = async () => {
    setErr('');
    const variants: CannedVariant[] = [];
    if (fEn.trim()) variants.push({ lang: 'en', text: fEn });
    if (fTl.trim()) variants.push({ lang: 'tl', text: fTl });
    if (!fTitle.trim() || !variants.length) { setErr('A title and at least one text (English or Tagalog) are required.'); return; }
    const input = { title: fTitle, variants, company: fCompany.trim() || null, private: fPrivate };
    const r = form === 'new' || !form
      ? await api.createCannedResponse(input)
      : await api.updateCannedResponse(form.id, input);
    if (!r.ok) { setErr(r.reason ?? 'Could not save.'); return; }
    setForm(null);
    search(q);
  };

  // Fold another saved entry (typically the same reply saved separately in
  // the other language) into the one being edited, then delete it.
  const merge = async (fromId: number) => {
    if (!form || form === 'new' || !fromId) return;
    const other = results.find((x) => x.id === fromId);
    if (!window.confirm(`Merge "${other?.title ?? 'that response'}" into "${form.title}"? Its text is added here and the other entry is deleted.`)) return;
    setErr('');
    const r = await api.mergeCannedResponse(form.id, fromId);
    if (!r.ok || !r.response) { setErr(r.reason ?? 'Could not merge.'); return; }
    openForm(r.response);
    search(q);
  };

  // Delete (owner/manager, like the server's rule) — owner request 2026-10-15.
  const remove = async () => {
    if (!form || form === 'new') return;
    const target = form;
    if (!(await confirmDialog({ title: `Delete "${target.title}"?`, message: target.private ? 'Your private response is removed. This cannot be undone.' : 'It is removed for everyone. This cannot be undone.', okLabel: 'Delete', tone: 'danger' }))) return;
    const r = await api.deleteCannedResponse(target.id);
    if (!r.ok) { setErr(r.reason ?? 'Could not delete.'); return; }
    setForm(null);
    search(q);
    showToast(`"${target.title}" deleted.`);
  };

  const size = compact ? 'w-7 h-7 text-xs' : 'w-8 h-8 text-sm';
  const field = 'w-full text-xs border border-slate-200 rounded-lg px-2 py-1.5 text-slate-900';

  return (
    <div className="relative" ref={boxRef}>
      <button
        type="button"
        title="Canned responses"
        onClick={() => setOpen((o) => !o)}
        className={`shrink-0 ${size} rounded-lg border border-line text-slate-500 hover:text-indigo-600 hover:border-indigo-300 flex items-center justify-center font-semibold`}
      >
        #
      </button>
      {open && (
        <div className="absolute bottom-full mb-2 left-0 w-80 bg-white border border-line rounded-xl shadow-xl z-50 overflow-hidden">
          <div className="p-2 border-b border-line">
            <input
              ref={inputRef}
              value={q}
              onChange={(e) => { setQ(e.target.value); setExpanded(null); }}
              placeholder="Search canned responses…"
              className="w-full text-sm border border-slate-200 rounded-lg px-2.5 py-1.5 text-slate-900"
            />
          </div>
          <div className="max-h-64 overflow-y-auto">
            {results.length === 0 ? (
              <div className="px-3 py-4 text-xs text-slate-400 text-center">No saved responses{q ? ' match that search' : ' yet'}.</div>
            ) : results.map((r) => (
              <div key={r.id} className="border-b border-slate-50 last:border-0">
                <div className={`flex items-start ${expanded === r.id ? 'bg-slate-50' : 'hover:bg-slate-50'}`}>
                  <button type="button" onClick={() => pick(r)} className="flex-1 min-w-0 text-left px-3 py-2">
                    <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                      <span className="truncate">{r.title}</span>
                      {r.private && <PrivateBadge small />}
                      {r.company && <span className="text-[10px] font-normal text-indigo-500 bg-indigo-50 px-1.5 rounded-full">{r.company}</span>}
                      {r.variants.map((v) => (
                        <span key={v.lang} className="text-[9px] font-semibold text-slate-500 bg-slate-100 px-1 rounded">{LANG_LABEL[v.lang]}</span>
                      ))}
                      {r.variants.length > 1 && <span className="ml-auto text-slate-400 text-[10px]">{expanded === r.id ? '▾' : '▸'}</span>}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">{r.variants[0]?.text ?? r.body}</div>
                  </button>
                  {canEdit && (
                    <button type="button" title="Edit" onClick={() => openForm(r)} className="shrink-0 px-2 py-2 text-[11px] text-slate-400 hover:text-indigo-600">✎</button>
                  )}
                </div>
                {expanded === r.id && (
                  <div className="pl-5 pr-2 pb-2 space-y-1 bg-slate-50">
                    {r.variants.map((v) => (
                      <button
                        key={v.lang}
                        type="button"
                        onClick={() => insert(v.text)}
                        className="w-full text-left flex gap-2 items-start rounded-lg border border-slate-200 bg-white px-2 py-1.5 hover:border-indigo-300 hover:bg-indigo-50"
                      >
                        <span className="shrink-0 text-[9px] font-semibold text-indigo-600 bg-indigo-50 px-1 rounded mt-0.5">{LANG_LABEL[v.lang]}</span>
                        <span className="text-[11px] text-slate-700 whitespace-pre-wrap line-clamp-3">{v.text}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
          {canEdit && (
            <div className="border-t border-line p-2">
              {!form ? (
                <button type="button" onClick={() => openForm('new')} className="text-xs text-indigo-600 font-medium hover:text-indigo-500">
                  + Add new canned response
                </button>
              ) : (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-600">{form === 'new' ? 'New canned response' : 'Edit canned response'}</div>
                  <VisibilityToggle small value={fPrivate} onChange={setFPrivate} />
                  <input value={fTitle} onChange={(e) => setFTitle(e.target.value)} placeholder="Title" className={field} />
                  <textarea value={fEn} onChange={(e) => setFEn(e.target.value)} placeholder="English text…" rows={2} className={field} />
                  <textarea value={fTl} onChange={(e) => setFTl(e.target.value)} placeholder="Tagalog text…" rows={2} className={field} />
                  <input value={fCompany} onChange={(e) => setFCompany(e.target.value)} placeholder="Brand (optional — leave blank for any brand)" className={field} />
                  {form !== 'new' && results.some((x) => x.id !== form.id) && (
                    <select value="" onChange={(e) => void merge(Number(e.target.value))} className={`${field} text-slate-500`}>
                      <option value="">Merge another response into this one…</option>
                      {results.filter((x) => x.id !== form.id).map((x) => (
                        <option key={x.id} value={x.id}>{x.title} ({x.variants.map((v) => LANG_LABEL[v.lang]).join(' + ')})</option>
                      ))}
                    </select>
                  )}
                  {err && <div className="text-[11px] text-red-600">{err}</div>}
                  <div className="flex gap-1.5 justify-end">
                    {form !== 'new' && (canDelete || form.private) && <button type="button" onClick={() => void remove()} className="mr-auto text-xs text-red-500 hover:text-red-600 px-1 py-1">Delete</button>}
                    <button type="button" onClick={() => { setForm(null); setErr(''); }} className="text-xs text-slate-500 px-2 py-1">Cancel</button>
                    <button type="button" onClick={submit} className="text-xs bg-indigo-600 text-white rounded-lg px-2.5 py-1 font-medium">Save</button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Typing "#holding" in the reply box (owner request 2026-10-15, like LiveChat):
// every response whose title or text contains "holding" pops up above the box.
// ↑/↓ move, Enter/Tab insert (in place of "#holding"), Esc closes. Each
// language of a bilingual response is its own row. ReplyComposer owns the
// keyboard; this renders the list and fetches the matches.
export function HashSuggestList({ items, active, onPick, onHover, loading }: { items: HashSuggestion[]; active: number; onPick: (s: HashSuggestion) => void; onHover: (i: number) => void; loading: boolean }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' }); }, [active]);
  return (
    <div className="absolute bottom-full mb-2 left-0 right-0 max-w-md bg-white border border-line rounded-xl shadow-xl z-50 overflow-hidden">
      <div className="px-3 py-1.5 border-b border-line text-[10px] text-slate-400">Canned responses · ↑↓ to move · Enter to insert · Esc to close</div>
      <div ref={list} className="max-h-64 overflow-y-auto">
        {!items.length ? (
          <div className="px-3 py-3 text-xs text-slate-400 text-center">{loading ? 'Searching…' : 'No canned response matches.'}</div>
        ) : items.map((it, i) => (
          <button key={it.key} data-i={i} type="button" onMouseDown={(e) => { e.preventDefault(); onPick(it); }} onMouseEnter={() => onHover(i)}
            className={`w-full text-left px-3 py-2 border-b border-slate-50 last:border-0 ${i === active ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}>
            <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
              <span className="truncate">#{it.title}</span>
              <span className="text-[9px] font-semibold text-slate-500 bg-slate-100 px-1 rounded">{LANG_LABEL[it.lang]}</span>
              {it.company && <span className="text-[10px] font-normal text-indigo-500 bg-indigo-50 px-1.5 rounded-full">{it.company}</span>}
            </div>
            <div className="text-[11px] text-slate-500 line-clamp-2 whitespace-pre-wrap">{it.text}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

// ─── Canned Responses page (owner request 2026-10-15) ─────────────────────
// One place to create, edit, delete and organise every saved response, like
// LiveChat's Canned Responses screen. Agents can add and edit; deleting is
// for owners/managers (canDelete), the same rule as the server.
export function CannedResponsesManager({ canDelete }: { canDelete: boolean }) {
  const [rows, setRows] = useState<CannedResponse[]>([]);
  const [companies, setCompanies] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [brand, setBrand] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [form, setForm] = useState<CannedResponse | 'new' | null>(null);
  const [fTitle, setFTitle] = useState('');
  const [fEn, setFEn] = useState('');
  const [fTl, setFTl] = useState('');
  const [fCompany, setFCompany] = useState('');
  const [fFast, setFFast] = useState(false);
  const [fEvents, setFEvents] = useState<FastReplyEvent[]>([]);
  const [fPrivate, setFPrivate] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const reload = () => api.allCannedResponses().then((r) => { setRows(r.responses ?? []); setCompanies(r.companies ?? []); setLoaded(true); }).catch(() => setLoaded(true));
  useEffect(() => { void reload(); }, []);
  const needle = q.trim().toLowerCase();
  const shown = rows.filter((r) => (!brand || (brand === '__private' ? r.private : brand === '__any' ? !r.company : r.company === brand))
    && (!needle || r.title.toLowerCase().includes(needle) || r.variants.some((v) => v.text.toLowerCase().includes(needle))));
  const openForm = (r: CannedResponse | 'new') => {
    const text = (lang: CannedLang) => (r === 'new' ? '' : r.variants.find((v) => v.lang === lang)?.text ?? '');
    setForm(r); setFTitle(r === 'new' ? '' : r.title); setFEn(text('en')); setFTl(text('tl')); setFCompany(r === 'new' ? '' : r.company ?? ''); setErr('');
    const ev = r === 'new' ? [] : r.fastReplyEvents ?? [];
    setFFast(ev.length > 0); setFEvents(ev); setFPrivate(r === 'new' ? false : r.private);
  };
  const save = async () => {
    setErr('');
    const variants: CannedVariant[] = [];
    if (fEn.trim()) variants.push({ lang: 'en', text: fEn });
    if (fTl.trim()) variants.push({ lang: 'tl', text: fTl });
    if (!fTitle.trim() || !variants.length) { setErr('A title and at least one text (English or Tagalog) are required.'); return; }
    if (fFast && !fEvents.length) { setErr('Fast Reply: tick when to show it (handoff to CS and/or transferred to other CS), or untick "Set as Fast Reply".'); return; }
    setBusy(true);
    const input = { title: fTitle, variants, company: fCompany.trim() || null, fastReplyEvents: fFast ? fEvents : [], private: fPrivate };
    const r = form === 'new' || !form ? await api.createCannedResponse(input) : await api.updateCannedResponse(form.id, input);
    setBusy(false);
    if (!r.ok) { setErr(r.reason ?? 'Could not save.'); return; }
    showToast(form === 'new' ? `"${fTitle.trim()}" added.` : `"${fTitle.trim()}" saved.`);
    setForm(null); void reload();
  };
  const del = async (r: CannedResponse) => {
    if (!(await confirmDialog({ title: `Delete "${r.title}"?`, message: r.private ? 'Your private response is removed. This cannot be undone.' : 'It is removed for everyone and no longer appears in the "#" list. This cannot be undone.', okLabel: 'Delete', tone: 'danger' }))) return;
    const res = await api.deleteCannedResponse(r.id);
    if (!res.ok) { showToast(res.reason ?? 'Could not delete.', 'error'); return; }
    if (form && form !== 'new' && form.id === r.id) setForm(null);
    showToast(`"${r.title}" deleted.`); void reload();
  };
  const field = 'w-full text-sm border border-slate-300 rounded-lg px-2.5 py-1.5 text-slate-900 bg-white';
  return (
    <div className="space-y-4">
      <div className="text-sm text-slate-500">
        Saved replies for the chat reply box. <b>Shared</b> ones are for the whole team; <b>Private</b> ones only you can see. Type <span className="font-mono text-slate-700">#</span> and a word in the reply box
        (e.g. <span className="font-mono text-slate-700">#holding</span>) to see every matching response, or use the # button.
      </div>
      <div className="rounded-xl bg-white border border-line shadow-card p-5">
        <div className="flex flex-wrap items-center gap-2 mb-4">
          <h3 className="text-sm font-semibold text-slate-800 mr-auto">Canned responses ({rows.length})</h3>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title or text…" className="w-56 text-sm border border-slate-300 rounded-lg px-2.5 py-1.5 text-slate-900" />
          <select value={brand} onChange={(e) => setBrand(e.target.value)} className="text-sm border border-slate-300 rounded-lg px-2 py-1.5 text-slate-700 bg-white">
            <option value="">All brands</option>
            <option value="__any">Any brand (not brand-specific)</option>
            <option value="__private">👤 My private responses</option>
            {companies.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <button type="button" onClick={() => openForm('new')} className="px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-500">+ New canned response</button>
        </div>
        {form && (
          <div className="mb-4 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-2">
            <div className="text-sm font-semibold text-slate-700">{form === 'new' ? 'New canned response' : `Edit "${form.title}"`}</div>
            <VisibilityToggle value={fPrivate} onChange={setFPrivate} />
            <div className="grid gap-2 sm:grid-cols-2">
              <div><label className="text-xs text-slate-500 block mb-1">Title (what agents type after #)</label><input value={fTitle} onChange={(e) => setFTitle(e.target.value)} placeholder="e.g. Holding" className={field} /></div>
              <div><label className="text-xs text-slate-500 block mb-1">Brand (blank = any brand)</label><input value={fCompany} onChange={(e) => setFCompany(e.target.value)} list="canned-brands" placeholder="Any brand" className={field} />
                <datalist id="canned-brands">{companies.map((c) => <option key={c} value={c} />)}</datalist></div>
            </div>
            <div><label className="text-xs text-slate-500 block mb-1">English text</label><textarea value={fEn} onChange={(e) => setFEn(e.target.value)} rows={3} className={field} /></div>
            <div><label className="text-xs text-slate-500 block mb-1">Tagalog text</label><textarea value={fTl} onChange={(e) => setFTl(e.target.value)} rows={3} className={field} /></div>
            <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
              <label className="flex items-center gap-2 text-sm font-medium text-slate-700 cursor-pointer">
                <input type="checkbox" checked={fFast} onChange={(e) => { setFFast(e.target.checked); if (e.target.checked && !fEvents.length) setFEvents(['handoff']); }} className="h-4 w-4 accent-indigo-600" />
                ⚡ Set as Fast Reply when…
              </label>
              <div className="text-[11px] text-slate-500 ml-6">Shown above the agent's reply box at that point in the chat — they click it, then <b>Use</b>, no # needed. It goes away once they reply.</div>
              {fFast && (
                <div className="ml-6 mt-1.5 flex flex-wrap gap-x-5 gap-y-1">
                  {(['handoff', 'transfer'] as FastReplyEvent[]).map((ev) => (
                    <label key={ev} className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                      <input type="checkbox" checked={fEvents.includes(ev)} className="h-4 w-4 accent-indigo-600"
                        onChange={(e) => setFEvents((cur) => e.target.checked ? [...cur, ev] : cur.filter((x) => x !== ev))} />
                      {FAST_EVENT_LABEL[ev]}
                    </label>
                  ))}
                </div>
              )}
            </div>
            {err && <div className="text-xs text-red-600">{err}</div>}
            <div className="flex gap-2 justify-end">
              <button type="button" onClick={() => { setForm(null); setErr(''); }} className="px-3 py-1.5 text-sm text-slate-600 rounded-lg border border-slate-300 bg-white">Cancel</button>
              <button type="button" disabled={busy} onClick={() => void save()} className="px-3 py-1.5 text-sm text-white rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
            </div>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-slate-400 text-left text-xs border-b border-slate-200">
              <th className="py-2 font-medium">Title</th><th className="font-medium">Brand</th><th className="font-medium">Fast Reply</th><th className="font-medium">English</th><th className="font-medium">Tagalog</th><th className="font-medium">Last change</th><th></th>
            </tr></thead>
            <tbody>
              {shown.map((r) => {
                const t = (lang: CannedLang) => r.variants.find((v) => v.lang === lang)?.text;
                return (
                  <tr key={r.id} className="border-b border-slate-100 last:border-0 align-top">
                    <td className="py-2.5 pr-3 font-medium text-slate-800 whitespace-nowrap">#{r.title}{r.private && <span className="ml-1.5"><PrivateBadge /></span>}</td>
                    <td className="py-2.5 pr-3 text-xs">{r.company ? <span className="text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded-full">{r.company}</span> : <span className="text-slate-400">Any</span>}</td>
                    <td className="py-2.5 pr-3 text-xs whitespace-nowrap">{r.fastReplyEvents?.length
                      ? r.fastReplyEvents.map((e) => <span key={e} title={FAST_EVENT_LABEL[e]} className="mr-1 text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded-full">⚡ {FAST_EVENT_SHORT[e]}</span>)
                      : <span className="text-slate-300">—</span>}</td>
                    <td className="py-2.5 pr-3 text-xs text-slate-600 max-w-xs"><div className="line-clamp-3 whitespace-pre-wrap">{t('en') ?? <span className="text-slate-300">—</span>}</div></td>
                    <td className="py-2.5 pr-3 text-xs text-slate-600 max-w-xs"><div className="line-clamp-3 whitespace-pre-wrap">{t('tl') ?? <span className="text-slate-300">—</span>}</div></td>
                    <td className="py-2.5 pr-3 text-[11px] text-slate-400 whitespace-nowrap">{(r.updatedAt || '').slice(0, 10)}{r.createdBy ? ` · ${r.createdBy}` : ''}</td>
                    <td className="py-2.5 text-right whitespace-nowrap">
                      <button type="button" onClick={() => openForm(r)} className="text-xs text-indigo-600 hover:text-indigo-500 mr-3">Edit</button>
                      {(canDelete || r.private) && <button type="button" onClick={() => void del(r)} className="text-xs text-red-500 hover:text-red-600">Delete</button>}
                    </td>
                  </tr>
                );
              })}
              {!shown.length && <tr><td colSpan={7} className="py-6 text-slate-400 text-center text-sm">{!loaded ? 'Loading…' : rows.length ? 'No canned response matches.' : 'No canned responses yet — add the first one.'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
