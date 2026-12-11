// AI CS Review (ReqAI TKT-0555): Leaders (and owner / manager) review the AI's
// closed chats one after another — pick the closed dates, see how many are
// still unreviewed, Start Review opens the oldest in a popup from its FIRST
// message, and "Mark as error" / "Not an error" (always visible at the bottom)
// saves the decision and opens the next one. Closing the popup without a
// decision leaves the chat unreviewed. Decisions are the same ai_reviews marks
// as the chat panel's (reviewer name and time recorded; errors go to ReqAI).
'use client';
import React, { useEffect, useRef, useState } from 'react';
import { api, AI_ERROR_CATEGORIES, reqAiReportText, copyText, type AiReviewDay } from '../lib/api';
import { MessageAttachments, fmtMsgTime } from './views';
import { useTranscriptTranslation, TranslateToggle, TranslationLine, TranslateButton } from './translate';
import { reportToday, reportTzText } from '../lib/report-tz';
import { CopyImageButton } from './copy-image';

const manilaDay = (offsetDays = 0) => reportToday(offsetDays);

type Queue = { samplePct?: number; pending: number; next: { conversationId: number; brand: string | null; customer: string; closedAt: string } | null; daily: AiReviewDay[] };

function ReviewPopup({ id, remaining, onDecided, onClose }: { id: number; remaining: number; onDecided: () => void; onClose: () => void }) {
  const [conv, setConv] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [errForm, setErrForm] = useState(false);
  const [issue, setIssue] = useState('');
  const [improvement, setImprovement] = useState('');
  const [expected, setExpected] = useState('');
  const [category, setCategory] = useState('');
  // After "Save as error": copy the ReqAI report, then continue (owner 2026-10-31 —
  // Leaders raise the ReqAI ticket right away).
  const [savedError, setSavedError] = useState(false);
  // TKT-1023: the ReqAI ticket made automatically on save (setting Active) — no copy step then.
  const [ticket, setTicket] = useState<{ code: string | null; url: string | null } | null>(null);
  const [copied, setCopied] = useState<'' | 'ok' | 'fail'>('');
  const scroller = useRef<HTMLDivElement>(null);
  // Translate, like the chat view (owner 2026-10-31): only the reviewer sees it.
  const tr = useTranscriptTranslation(id, conv?.messages, conv?.localLang);
  useEffect(() => {
    setConv(null); setErr(''); setErrForm(false); setIssue(''); setImprovement(''); setExpected(''); setCategory(''); setSavedError(false); setTicket(null); setCopied('');
    api.conversation(id).then((r) => { setConv(r.conversation); requestAnimationFrame(() => { if (scroller.current) scroller.current.scrollTop = 0; }); })
      .catch(() => setErr('Could not load this conversation.'));
  }, [id]);
  const decide = async (verdict: 'error' | 'not_error') => {
    if (busy) return;
    // Same checks as the Archive review form.
    if (verdict === 'error' && !category) { setErr('Pick what went wrong.'); return; }
    if (verdict === 'error' && !issue.trim()) { setErr('Write the issue identified — what the AI did wrong.'); return; }
    if (verdict === 'error' && !expected.trim()) { setErr('Write the expected result — what the AI should have done.'); return; }
    setBusy(true); setErr('');
    const r = await api.setAiReview(id, verdict === 'error'
      ? { verdict, category, issue: issue.trim(), improvement: improvement.trim() || null, note: expected.trim() }
      : { verdict }).catch(() => null);
    setBusy(false);
    if (!r?.ok) { setErr(r?.reason || 'Could not save — try again.'); return; }
    if (verdict === 'error') { setTicket(r.review?.reqaiTicket?.status === 'created' ? { code: r.review.reqaiTicket.code, url: r.review.reqaiTicket.url } : null); setSavedError(true); return; }
    onDecided();
  };
  const copyReport = async () => {
    const ok = await copyText(reqAiReportText({ conversationId: id, brand: conv?.brand ?? null, category: category || null, issue: issue.trim(), improvement: improvement.trim() || null, note: expected.trim() }));
    setCopied(ok ? 'ok' : 'fail');
  };
  const msgs: any[] = conv?.messages ?? [];
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col rounded-xl bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-line px-6 py-4">
          <div className="min-w-0">
            <div className="text-lg font-bold text-slate-900">Review conversation</div>
            <div className="truncate text-xs text-slate-500">#{id}{conv?.brand ? ` · ${conv.brand}` : ''}{conv?.customerAgentName ? ` · AI agent ${conv.customerAgentName}` : ''}</div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="rounded-full border border-line px-2.5 py-0.5 text-[11px] text-slate-500">{remaining} remaining</span>
            <button type="button" onClick={onClose} title="Close — the chat stays unreviewed" className="rounded-lg border border-line px-2 py-1 text-slate-500 hover:bg-slate-50">✕</button>
          </div>
        </div>
        {conv && <TranslateToggle localName={tr.local.name} on={tr.on} onChange={tr.setOn} target={tr.toggleTarget} error={tr.error} choice={tr.choice} onChoice={tr.setChoice} canReply={false} custLang={tr.custLang} />}
        <div ref={scroller} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 py-4">
          {!conv ? <div className="text-sm text-slate-500">{err || 'Loading…'}</div> : msgs.length === 0 ? <div className="text-sm text-slate-500">No messages.</div> : msgs.map((m, i) => (
            <div key={i} className={`group flex gap-1.5 ${m.role === 'customer' ? 'justify-start' : 'justify-end'}`}>
              <div className={`max-w-[80%] rounded-xl px-3.5 py-2 text-sm ${m.role === 'customer' ? 'bg-slate-100 text-slate-800' : m.role === 'agent' ? 'bg-emerald-600 text-white' : 'bg-indigo-600 text-white'}`}>
                <div className={`mb-0.5 text-[10px] font-semibold ${m.role === 'customer' ? 'text-slate-500' : 'text-white/80'}`}>
                  {m.role === 'customer' ? 'Customer' : m.role === 'agent' ? `👤 ${m.authorName || 'Agent'}` : `AI${conv.customerAgentName ? ` · ${conv.customerAgentName}` : ''}`} · {fmtMsgTime(m.whenIso)}
                </div>
                <MessageAttachments items={m.attachments} />
                {m.text && <div className="whitespace-pre-wrap">{m.text}</div>}
                <TranslationLine line={tr.lineFor(m.id, m.text)} dark={m.role !== 'customer'} />
              </div>
              {m.id && m.text?.trim() && <TranslateButton active={!!tr.shown[m.id]} before={m.role !== 'customer'} target={tr.targetOf(m.text)} localName={tr.local.name} onClick={() => tr.toggleOne(m.id, m.text)} />}
            </div>
          ))}
        </div>
        <div className="border-t border-line bg-white px-6 py-3">
          <div className="mb-2 text-[11px] text-slate-500">Review decision · saves and opens the next conversation</div>
          {savedError ? (
            <div className="space-y-2">
              {ticket ? (
                <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2 text-xs text-indigo-800">🚩 Saved as an AI error — ReqAI ticket {ticket.url ? <a href={ticket.url} target="_blank" rel="noreferrer" className="font-semibold underline">{ticket.code ?? 'created'}</a> : <b>{ticket.code ?? 'created'}</b>} was created automatically.</div>
              ) : (
                <div className="rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 text-xs text-rose-800">🚩 Saved as an AI error. Copy the report and raise the ticket in ReqAI, then continue.</div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" onClick={() => void copyReport()} title="Copy in the ReqAI format — Chat ID, Brand, Issue Identified, Requested Improvement, Expected Result"
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">{copied === 'ok' ? '✓ Copied' : copied === 'fail' ? 'Copy failed — try again' : '📋 Copy for ReqAI'}</button>
                <button type="button" disabled={!copied && !ticket} onClick={onDecided} title={copied || ticket ? '' : 'Copy the report for ReqAI first'}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-40">{ticket ? 'Continue reviewing →' : 'I have raised a ticket to ReqAI, continue reviewing →'}</button>
              </div>
            </div>
          ) : <>
          {errForm && (
            <div className="mb-2 space-y-1.5">
              <select value={category} onChange={(e) => setCategory(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800">
                <option value="">What went wrong?</option>
                {AI_ERROR_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
              <div className="text-[11px] font-semibold text-slate-600">Issue identified</div>
              <textarea value={issue} onChange={(e) => setIssue(e.target.value)} rows={2} maxLength={1000} placeholder="What the member said and what the AI did wrong" className="w-full resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <div className="text-[11px] font-semibold text-slate-600">Requested improvement <span className="font-normal text-slate-400">(optional)</span></div>
              <textarea value={improvement} onChange={(e) => setImprovement(e.target.value)} rows={2} maxLength={1000} placeholder="How the AI should handle this kind of case" className="w-full resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <div className="text-[11px] font-semibold text-slate-600">Expected result (English)</div>
              <textarea value={expected} onChange={(e) => setExpected(e.target.value)} rows={2} maxLength={1000} placeholder="What the AI should have replied / done (sent to ReqAI)" className="w-full resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </div>
          )}
          {err && <div className="mb-2 text-xs text-red-600">{err}</div>}
          <div className="flex items-center justify-between gap-3">
            {errForm
              ? <div className="flex gap-2"><button type="button" disabled={busy} onClick={() => void decide('error')} className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">{busy ? 'Saving…' : '🚩 Save as error'}</button>
                  <button type="button" disabled={busy} onClick={() => { setErrForm(false); setErr(''); }} className="rounded-lg border border-line px-3 py-2 text-sm text-slate-600">Cancel</button></div>
              : <button type="button" disabled={busy || !conv} onClick={() => setErrForm(true)} className="rounded-lg border border-rose-300 px-4 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-40">🚩 Mark as error</button>}
            <button type="button" disabled={busy || !conv || errForm} onClick={() => void decide('not_error')} className="rounded-lg border border-emerald-300 px-4 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 disabled:opacity-40">{busy && !errForm ? 'Saving…' : '✓ Not an error'}</button>
          </div>
          </>}
        </div>
      </div>
    </div>
  );
}

export function AiCsReview() {
  const [from, setFrom] = useState(manilaDay(-6));
  const [to, setTo] = useState(manilaDay(0));
  const [q, setQ] = useState<Queue | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const [done, setDone] = useState(false);
  const load = async (): Promise<Queue | null> => {
    setErr('');
    const r = await api.aiReviewQueue(from, to).catch(() => null);
    if (!r?.ok) { setErr(r?.reason || 'Could not load the review queue.'); return null; }
    const v = { samplePct: r.samplePct, pending: r.pending, next: r.next, daily: r.daily ?? [] };
    setQ(v);
    return v;
  };
  useEffect(() => { setDone(false); void load(); }, [from, to]);
  const start = async () => { const v = await load(); if (v?.next) { setDone(false); setOpen(v.next.conversationId); } else setDone(true); };
  const next = async () => { const v = await load(); if (v?.next) setOpen(v.next.conversationId); else { setOpen(null); setDone(true); } };
  const field = 'mt-1 w-full rounded-lg border border-line px-3 py-2 text-sm';
  // One picture for the daily report (ReqAI TKT-1112): the awaiting card, the
  // three steps and the daily progress table; the Start Review row is left out.
  const overviewRef = useRef<HTMLDivElement>(null);
  const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-bold text-slate-900">AI CS Review</h2>
        <p className="text-sm text-slate-500">Review completed AI conversations · Leaders only</p>
      </div>
      <div className="grid gap-4 rounded-xl border border-line bg-white p-5 sm:grid-cols-2">
        <label className="text-xs font-semibold text-slate-500">From<input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={field} /></label>
        <label className="text-xs font-semibold text-slate-500">To<input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className={field} /></label>
      </div>
      <p className="text-xs text-slate-400">Filter by conversation start date · {reportTzText()}</p>
      {q && q.samplePct != null && q.samplePct < 100 && (
        <div className="rounded-xl border border-indigo-100 bg-indigo-50 px-4 py-3 text-xs text-indigo-900">
          <span className="font-semibold">Sample review:</span> every chat with a risk flag, complaint, KYC / OTP, low rating, 5+ AI replies, a withdrawal delay / rejection or a Secret Code question, plus {q.samplePct}% of the other chats (picked at random). The error rate is estimated from these.
        </div>
      )}
      <div ref={overviewRef} className="space-y-4">
      {q && !err && (
        <div data-no-capture="1" className="flex items-center justify-between gap-3">
          <span className="text-xs font-semibold text-slate-500">AI CS Review · {dmy(from)} – {dmy(to)}</span>
          <CopyImageButton target={overviewRef} caption={`AI CS Review · ${dmy(from)} – ${dmy(to)} · ${reportTzText()}`} file={`ai-cs-review-${from}_${to}`} />
        </div>
      )}
      <div className="rounded-xl border border-line bg-white p-6">
        {err ? <div className="text-sm text-red-600">{err}</div> : !q ? <div className="text-sm text-slate-500">Loading…</div> : (
          <>
            <div className="text-xs font-semibold text-slate-500">Awaiting review</div>
            <div className="my-1 text-5xl font-bold text-slate-900">{q.pending.toLocaleString()}</div>
            <div className="text-sm text-slate-700">AI conversations selected for review haven't been reviewed yet.</div>
            {done || q.pending === 0
              ? <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">🎉 All selected AI conversations in these dates have been reviewed.</div>
              : <div className="mt-5 flex items-center justify-between gap-3">
                  <span className="text-xs text-slate-500">Start with the oldest unreviewed conversation</span>
                  <button type="button" onClick={() => void start()} className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500">Start Review →</button>
                </div>}
          </>
        )}
      </div>
      <div className="flex flex-wrap gap-6 text-xs text-slate-500"><span>1 · Open from the first message</span><span>2 · Read from top to bottom</span><span>3 · Mark and continue</span></div>
      {q && q.daily.length > 0 && <DailyProgress days={q.daily} />}
      </div>
      {open != null && q && <ReviewPopup id={open} remaining={q.pending} onDecided={() => void next()} onClose={() => { setOpen(null); void load(); }} />}
    </div>
  );
}

// Daily review progress (Auren 2026-10-31, TKT-0555 follow-up): one row per
// closed date in the filter — the same AI chats as "Awaiting review".
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
function DailyProgress({ days }: { days: AiReviewDay[] }) {
  const sum = days.reduce((a, d) => ({ total: a.total + d.total, inReview: a.inReview + (d.inReview ?? d.total), reviewedIn: a.reviewedIn + (d.reviewedIn ?? d.reviewed), reviewed: a.reviewed + d.reviewed, errors: a.errors + d.errors, notErrors: a.notErrors + d.notErrors, pending: a.pending + d.pending }), { total: 0, inReview: 0, reviewedIn: 0, reviewed: 0, errors: 0, notErrors: 0, pending: 0 });
  const pctOf = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  const bar = (p: number) => (
    <div className="flex items-center gap-2">
      <div className="h-2 w-24 overflow-hidden rounded-full bg-slate-100"><div className={`h-full rounded-full ${p >= 100 ? 'bg-emerald-500' : 'bg-indigo-500'}`} style={{ width: `${Math.min(100, p)}%` }} /></div>
      <span className="w-12 text-right tabular-nums">{p}%</span>
    </div>
  );
  const th = 'px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500';
  const td = 'px-3 py-2 tabular-nums';
  return (
    <div className="rounded-xl border border-line bg-white p-5">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">Daily review progress</h3>
        <span className="text-xs text-slate-400">AI conversations by start date · {reportTzText()}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[800px] text-sm">
          <thead className="border-b border-line"><tr>
            <th className={th}>Date</th><th className={th}>AI conversations</th><th className={th}>In review</th><th className={th}>Reviewed</th><th className={th}>Errors</th><th className={th}>Not errors</th><th className={th}>Pending</th><th className={th}>Progress</th><th className={th}>Reviewed by</th>
          </tr></thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.date} className="border-b border-slate-100">
                <td className="px-3 py-2 font-medium text-slate-800 whitespace-nowrap">{dayLabel(d.date)}</td>
                <td className={td}>{d.total.toLocaleString()}</td>
                <td className={td}>{(d.inReview ?? d.total).toLocaleString()}</td>
                <td className={td}>{(d.reviewedIn ?? d.reviewed).toLocaleString()}{d.reviewedIn != null && d.reviewed > d.reviewedIn && <span className="ml-1 text-[11px] text-slate-400" title="Reviewed chats outside the sample (still counted in errors / not errors)">+{(d.reviewed - d.reviewedIn).toLocaleString()} extra</span>}</td>
                <td className={`${td} ${d.errors ? 'font-semibold text-red-600' : 'text-slate-400'}`}>{d.errors.toLocaleString()}</td>
                <td className={td}>{d.notErrors.toLocaleString()}</td>
                <td className={`${td} ${d.pending ? 'font-semibold text-amber-700' : 'text-emerald-700'}`}>{d.pending ? d.pending.toLocaleString() : '✓ 0'}</td>
                <td className={td}>{bar(d.reviewedPct)}</td>
                <td className="px-3 py-2 text-xs text-slate-500" title={d.reviewers.join(', ')}>{d.reviewers.length ? (d.reviewers.length > 3 ? `${d.reviewers.slice(0, 3).join(', ')} +${d.reviewers.length - 3}` : d.reviewers.join(', ')) : '—'}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr className="bg-slate-50 font-semibold text-slate-900">
            <td className="px-3 py-2">Total</td><td className={td}>{sum.total.toLocaleString()}</td><td className={td}>{sum.inReview.toLocaleString()}</td><td className={td}>{sum.reviewedIn.toLocaleString()}{sum.reviewed > sum.reviewedIn && <span className="ml-1 text-[11px] text-slate-400">+{(sum.reviewed - sum.reviewedIn).toLocaleString()} extra</span>}</td>
            <td className={`${td} text-red-600`}>{sum.errors.toLocaleString()}</td><td className={td}>{sum.notErrors.toLocaleString()}</td>
            <td className={`${td} text-amber-700`}>{sum.pending.toLocaleString()}</td><td className={td}>{bar(pctOf(sum.reviewedIn, sum.inReview))}</td><td />
          </tr></tfoot>
        </table>
      </div>
    </div>
  );
}
