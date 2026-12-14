'use client';
// Local support tickets (owner 2026-12-06): "create ticket secara local, tidak
// integrasi API". An agent raises a ticket from a chat to a Team group; the
// group picks it up, assigns it and moves its status. Server:
// src/admin/support-tickets.ts (+ -api.ts).
// 2026-12-07: internal comments, due time per priority (SLA) with a
// "Terlambat" badge, tickets without a chat, the customer told on create and
// on Resolved.
import React, { useEffect, useRef, useState } from 'react';
import { api, type SupportTicketDetail, type SupportTicketMeta, type SupportTicketPriority, type SupportTicketRow, type SupportTicketStatus, type TicketForm } from '../lib/api';
import { showToast } from '../lib/toast';
import { Card } from './charts';
import { ConversationModal, ImageLightbox } from './views';

export const STATUS_META: Record<SupportTicketStatus, { label: string; cls: string }> = {
  open: { label: 'Open', cls: 'bg-sky-100 text-sky-800' },
  in_progress: { label: 'In progress', cls: 'bg-amber-100 text-amber-800' },
  resolved: { label: 'Resolved', cls: 'bg-emerald-100 text-emerald-800' },
  closed: { label: 'Closed', cls: 'bg-slate-200 text-slate-600' },
};
export const PRIORITY_META: Record<SupportTicketPriority, { label: string; cls: string }> = {
  low: { label: 'Low', cls: 'bg-slate-100 text-slate-600' },
  normal: { label: 'Normal', cls: 'bg-indigo-50 text-indigo-700' },
  high: { label: 'High', cls: 'bg-orange-100 text-orange-800' },
  urgent: { label: 'Urgent', cls: 'bg-red-100 text-red-700' },
};
const OVERDUE = { label: 'Terlambat', cls: 'bg-red-600 text-white' };
const EVENT_LABEL: Record<string, string> = { created: 'membuat tiket', status: 'mengubah status', assignee: 'mengubah assignee', group: 'memindahkan group', priority: 'mengubah prioritas', comment: 'menambah komentar', notify: 'notifikasi customer' };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const fmtSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const inputCls = 'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus:border-indigo-400 focus:outline-none';
const label = (txt: string, req = false) => <span className="mb-0.5 block text-[11px] font-semibold text-slate-500">{txt}{req && <span className="text-red-500"> *</span>}</span>;
const valueLabel = (kind: string, v: string | null) => (v == null ? '—' : kind === 'status' ? (STATUS_META[v as SupportTicketStatus]?.label ?? v) : kind === 'priority' ? (PRIORITY_META[v as SupportTicketPriority]?.label ?? v) : v);
const isActive = (s: SupportTicketStatus) => s === 'open' || s === 'in_progress';
/** "2 jam lagi" / "terlambat 3 jam" — for the due column. */
function dueText(dueAt: string | null, status: SupportTicketStatus): string {
  if (!dueAt || !isActive(status)) return '—';
  const ms = Date.parse(dueAt) - Date.now();
  const abs = Math.abs(ms);
  const t = abs >= 86_400_000 ? `${Math.round(abs / 86_400_000)} hari` : abs >= 3_600_000 ? `${Math.round(abs / 3_600_000)} jam` : `${Math.max(1, Math.round(abs / 60_000))} menit`;
  return ms >= 0 ? `${t} lagi` : `lewat ${t}`;
}

function Badge({ m }: { m: { label: string; cls: string } }) {
  return <span className={`inline-block rounded px-1.5 py-px text-[10px] font-semibold ${m.cls}`}>{m.label}</span>;
}

/** Up to 4 files: picker + paste; shown as removable chips. */
function FilePicker({ files, setFiles, max }: { files: File[]; setFiles: (f: File[]) => void; max: number }) {
  const ref = useRef<HTMLInputElement>(null);
  const add = (list: FileList | null) => setFiles([...files, ...Array.from(list ?? []).filter((f) => /^image\//.test(f.type) || f.type === 'application/pdf')].slice(0, max));
  return (
    <div className="flex flex-wrap items-center gap-2">
      {files.map((f, i) => <span key={i} className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700">{f.name} <button type="button" onClick={() => setFiles(files.filter((_, k) => k !== i))} className="text-slate-400 hover:text-red-600">×</button></span>)}
      {files.length < max && <button type="button" onClick={() => ref.current?.click()} className="rounded-lg border border-dashed border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50">📎 Tambah file</button>}
      <input ref={ref} type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
    </div>
  );
}

// ── SLA settings (owner / manager) ───────────────────────────────────────────
function SlaEditor({ meta, onSaved, onClose }: { meta: SupportTicketMeta; onSaved: (sla: SupportTicketMeta['sla']) => void; onClose: () => void }) {
  const [v, setV] = useState<Record<SupportTicketPriority, string>>(() => Object.fromEntries(meta.priorities.map((p) => [p, String(meta.sla[p])])) as Record<SupportTicketPriority, string>);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    setBusy(true); setErr('');
    try {
      const r = await api.saveSupportTicketSla(Object.fromEntries(meta.priorities.map((p) => [p, Number(v[p])])) as Record<SupportTicketPriority, number>);
      if (!r.ok || !r.sla) { setErr(r.reason ?? 'Gagal menyimpan.'); return; }
      showToast('SLA tiket disimpan.', 'success'); onSaved(r.sla);
    } finally { setBusy(false); }
  };
  return (
    <div className="mb-3 rounded-lg border border-indigo-100 bg-indigo-50/40 p-3">
      <div className="mb-2 text-sm font-semibold text-slate-800">Batas waktu penyelesaian (jam) per prioritas</div>
      <div className="flex flex-wrap items-end gap-3">
        {meta.priorities.slice().reverse().map((p) => (
          <label key={p} className="block w-24">{label(PRIORITY_META[p].label)}
            <input value={v[p]} onChange={(e) => setV({ ...v, [p]: e.target.value.replace(/[^\d.]/g, '') })} inputMode="decimal" className={inputCls} /></label>
        ))}
        <button type="button" onClick={() => void save()} disabled={busy} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Menyimpan…' : 'Simpan'}</button>
        <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100">Tutup</button>
      </div>
      <div className="mt-1.5 text-[11px] text-slate-500">Dihitung dari waktu tiket dibuat (jam kalender). Berlaku untuk tiket baru dan saat prioritas diubah.</div>
      {err && <div className="mt-1 text-sm text-red-600">{err}</div>}
    </div>
  );
}

// ── Page: Ticket Support ──────────────────────────────────────────────────────
export function SupportTicketsPage({ canEdit, canManage = false }: { canEdit: boolean; canManage?: boolean }) {
  const [meta, setMeta] = useState<SupportTicketMeta | null>(null);
  const [rows, setRows] = useState<SupportTicketRow[] | null>(null);
  const [err, setErr] = useState('');
  const [status, setStatus] = useState('active');
  const [groupId, setGroupId] = useState(0);
  const [mine, setMine] = useState(false);
  const [overdue, setOverdue] = useState(false);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [chat, setChat] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [slaOpen, setSlaOpen] = useState(false);
  const load = () => {
    setErr('');
    api.supportTickets({ status: status === 'all' ? undefined : status, groupId: groupId || undefined, mine, overdue, q: q.trim() || undefined })
      .then((r) => setRows(r.tickets)).catch((e) => { setRows([]); setErr(String(e)); });
  };
  useEffect(() => { api.supportTicketMeta().then(setMeta).catch(() => setMeta(null)); }, []);
  useEffect(() => { const t = window.setTimeout(load, q ? 300 : 0); return () => window.clearTimeout(t); }, [status, groupId, mine, overdue, q]); // eslint-disable-line react-hooks/exhaustive-deps

  const counts = (rows ?? []).reduce<Record<string, number>>((a, r) => { a[r.status] = (a[r.status] ?? 0) + 1; return a; }, {});
  const late = (rows ?? []).filter((r) => r.overdue).length;
  return (
    <div className="space-y-4">
      <Card title="Ticket Support" icon="🎫" tint="#6366f1" right={
        <div className="flex items-center gap-2">
          {canManage && meta && <button type="button" onClick={() => setSlaOpen((o) => !o)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50" title="Atur batas waktu per prioritas">⏱ SLA</button>}
          {canEdit && meta && <button type="button" onClick={() => setCreating(true)} className="rounded-lg bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-700">+ Buat tiket</button>}
        </div>
      }>
        {slaOpen && meta && <SlaEditor meta={meta} onClose={() => setSlaOpen(false)} onSaved={(sla) => { setMeta({ ...meta, sla }); setSlaOpen(false); }} />}
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <select value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm">
            <option value="active">Aktif (Open + In progress)</option>
            <option value="all">Semua status</option>
            {(Object.keys(STATUS_META) as SupportTicketStatus[]).map((s) => <option key={s} value={s}>{STATUS_META[s].label}</option>)}
          </select>
          <select value={groupId} onChange={(e) => setGroupId(Number(e.target.value))} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm">
            <option value={0}>Semua group</option>
            {meta?.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
          <label className="flex items-center gap-1.5 text-sm text-slate-700"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Tiket saya</label>
          <label className="flex items-center gap-1.5 text-sm text-slate-700"><input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} /> Terlambat saja</label>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari no. tiket, judul, customer…" className="ml-auto w-64 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm" />
          <button type="button" onClick={load} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-50">↻</button>
        </div>
        {rows && rows.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2 text-xs text-slate-500">
            {(Object.keys(STATUS_META) as SupportTicketStatus[]).filter((s) => counts[s]).map((s) => <span key={s}><Badge m={STATUS_META[s]} /> {counts[s]}</span>)}
            {late > 0 && <span><Badge m={OVERDUE} /> {late}</span>}
          </div>
        )}
        {meta && meta.groups.length === 0 && <div className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Belum ada Group di Team › Groups. Buat group (mis. &quot;Support&quot;) dan masukkan agent ke dalamnya agar tiket bisa dikirim.</div>}
        {err && <div className="mb-2 text-sm text-red-600">{err}</div>}
        {!rows ? <div className="py-6 text-center text-sm text-slate-400">Memuat…</div> : rows.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-400">Belum ada tiket. Buat dari panel detail chat (&quot;+ Create ticket&quot;) atau tombol &quot;+ Buat tiket&quot; di atas.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-slate-200 text-left text-[11px] uppercase tracking-wide text-slate-400">
                <th className="py-2 pr-3">Tiket</th><th className="py-2 pr-3">Judul</th><th className="py-2 pr-3">Kategori</th><th className="py-2 pr-3">Prioritas</th>
                <th className="py-2 pr-3">Group</th><th className="py-2 pr-3">Assignee</th><th className="py-2 pr-3">Status</th><th className="py-2 pr-3">Batas waktu</th><th className="py-2 pr-3">Dibuat</th>
              </tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} onClick={() => setOpen(r.ref)} className={`cursor-pointer border-b border-slate-100 hover:bg-indigo-50/40 ${r.overdue ? 'bg-red-50/50' : ''}`}>
                    <td className="py-2 pr-3 font-mono text-xs font-semibold text-indigo-700">{r.ref}</td>
                    <td className="max-w-[280px] py-2 pr-3">
                      <div className="truncate font-medium text-slate-800">{r.title}</div>
                      <div className="truncate text-[11px] text-slate-400">{[r.customer, r.commentCount ? `💬 ${r.commentCount}` : null, r.conversationId == null ? 'tanpa chat' : null].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="py-2 pr-3 text-slate-600">{r.category}</td>
                    <td className="py-2 pr-3"><Badge m={PRIORITY_META[r.priority]} /></td>
                    <td className="py-2 pr-3 text-slate-600">{r.groupName ?? '—'}</td>
                    <td className="py-2 pr-3 text-slate-600">{r.assigneeName ?? <span className="text-slate-400">belum</span>}</td>
                    <td className="py-2 pr-3"><Badge m={STATUS_META[r.status]} /></td>
                    <td className="whitespace-nowrap py-2 pr-3 text-xs">{r.overdue ? <><Badge m={OVERDUE} /> <span className="text-red-700">{dueText(r.dueAt, r.status)}</span></> : <span className="text-slate-500">{dueText(r.dueAt, r.status)}</span>}</td>
                    <td className="whitespace-nowrap py-2 pr-3 text-xs text-slate-500">{when(r.createdAt)}<div className="text-[10px] text-slate-400">{r.createdBy}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {open && meta && <SupportTicketDetailModal refNo={open} meta={meta} onClose={() => setOpen(null)} onChanged={load} onOpenChat={(id) => setChat(id)} />}
      {chat != null && <ConversationModal key={chat} id={chat} canEdit={false} onClose={() => setChat(null)} />}
      {creating && meta && <CreateSupportTicketModal conversationId={null} meta={meta} onClose={() => setCreating(false)} onCreated={(ref) => { setCreating(false); load(); setOpen(ref); }} />}
    </div>
  );
}

// ── Detail: status / assignee, comments, history ────────────────────────────
export function SupportTicketDetailModal({ refNo, meta, onClose, onChanged, onOpenChat }: {
  refNo: string; meta: SupportTicketMeta; onClose: () => void; onChanged?: () => void; onOpenChat?: (id: number) => void;
}) {
  const [t, setT] = useState<SupportTicketDetail | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [img, setImg] = useState<{ url: string; name: string } | null>(null);
  const [comment, setComment] = useState('');
  const [cFiles, setCFiles] = useState<File[]>([]);
  const [cBusy, setCBusy] = useState(false);
  const load = () => api.supportTicket(refNo).then((r) => { if (r.ok && r.ticket) setT(r.ticket); else setErr(r.reason ?? 'Tidak bisa membuka tiket.'); }).catch((e) => setErr(String(e)));
  useEffect(() => { void load(); }, [refNo]); // eslint-disable-line react-hooks/exhaustive-deps
  const change = async (body: Parameters<typeof api.updateSupportTicket>[1]) => {
    setBusy(true);
    try {
      const r = await api.updateSupportTicket(refNo, body);
      if (!r.ok) { showToast(r.reason ?? 'Gagal menyimpan.', 'error'); return; }
      if (r.notified) showToast('Customer sudah dikabari bahwa tiket selesai.', 'success');
      else if (r.notifyError) showToast(`Status tersimpan, tapi customer gagal dikabari: ${r.notifyError}`, 'error');
      await load(); onChanged?.();
    } finally { setBusy(false); }
  };
  const postComment = async () => {
    if (!comment.trim() && !cFiles.length) return;
    setCBusy(true);
    try {
      const r = await api.supportTicketComment(refNo, comment, cFiles);
      if (!r.ok) { showToast(r.reason ?? 'Komentar gagal dikirim.', 'error'); return; }
      setComment(''); setCFiles([]); await load(); onChanged?.();
    } finally { setCBusy(false); }
  };
  const groupAgents = t ? meta.agents.filter((a) => t.groupId != null && a.groupIds.includes(t.groupId)) : [];
  const fileTile = (f: { id: number; name: string; mime: string; size: number }) => {
    const url = api.supportTicketFileUrl(refNo, f.id);
    return f.mime.startsWith('image/') ? (
      <button key={f.id} type="button" onClick={() => setImg({ url, name: f.name })} title={f.name} className="h-20 w-20 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
        <img src={url} alt={f.name} className="h-full w-full object-cover" />
      </button>
    ) : (
      <a key={f.id} href={url} target="_blank" rel="noopener noreferrer" className="flex h-20 items-center rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs text-indigo-700 hover:underline">📄 {f.name} <span className="ml-1 text-slate-400">{fmtSize(f.size)}</span></a>
    );
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div className="flex max-h-full w-full max-w-2xl flex-col rounded-xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-slate-200 px-5 py-3">
          <div className="font-mono text-base font-bold text-slate-900">{refNo}</div>
          {t && <><Badge m={STATUS_META[t.status]} /><Badge m={PRIORITY_META[t.priority]} />{t.overdue && <Badge m={OVERDUE} />}</>}
          <button type="button" onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 text-2xl leading-none text-slate-500 hover:bg-slate-100">×</button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {err && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>}
          {!t && !err && <div className="py-6 text-center text-sm text-slate-400">Memuat…</div>}
          {t && <>
            <div>
              <div className="text-lg font-semibold text-slate-900">{t.title}</div>
              <div className="mt-0.5 text-xs text-slate-500">
                {t.category} · dibuat {when(t.createdAt)} oleh {t.createdBy}
                {t.customer && <> · customer <span className="font-medium text-slate-700">{t.customer}</span></>}
                {t.conversationId != null && <> · {onOpenChat ? <button type="button" onClick={() => onOpenChat(t.conversationId!)} className="text-indigo-700 hover:underline">chat #{t.conversationId}</button> : <>chat #{t.conversationId}</>}</>}
              </div>
              <div className={`mt-0.5 text-xs ${t.overdue ? 'font-semibold text-red-700' : 'text-slate-500'}`}>
                Batas waktu: {when(t.dueAt)}{isActive(t.status) ? ` (${dueText(t.dueAt, t.status)})` : ''}
                {t.conversationId != null && <span className="font-normal text-slate-400"> · {t.notifyCustomer ? 'customer dikabari saat Resolved' : 'customer tidak dikabari otomatis'}</span>}
              </div>
            </div>
            <div className="whitespace-pre-wrap rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-800">{t.description}</div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">{label('Status')}
                <select value={t.status} disabled={!t.canChange || busy} onChange={(e) => void change({ status: e.target.value })} className={inputCls}>
                  {meta.statuses.map((s) => <option key={s} value={s}>{STATUS_META[s].label}</option>)}
                </select></label>
              <label className="block">{label('Prioritas')}
                <select value={t.priority} disabled={!t.canChange || busy} onChange={(e) => void change({ priority: e.target.value })} className={inputCls}>
                  {meta.priorities.map((p) => <option key={p} value={p}>{PRIORITY_META[p].label} ({meta.sla[p]} jam)</option>)}
                </select></label>
              <label className="block">{label('Group')}
                <select value={t.groupId ?? ''} disabled={!t.canChange || busy} onChange={(e) => void change({ groupId: Number(e.target.value) })} className={inputCls}>
                  {t.groupId == null && <option value="">— (group dihapus)</option>}
                  {meta.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                </select></label>
              <label className="block">{label('Assignee')}
                <select value={t.assigneeId ?? ''} disabled={!t.canChange || busy} onChange={(e) => void change({ assigneeId: e.target.value === '' ? null : Number(e.target.value) })} className={inputCls}>
                  <option value="">— belum di-assign</option>
                  {groupAgents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select></label>
            </div>
            {!t.canChange && <div className="text-[11px] text-slate-400">Hanya anggota group tujuan, agent yang ditugaskan, atau owner/manager yang bisa mengubah tiket ini.</div>}

            {t.files.length > 0 && (
              <div>
                {label(`Lampiran (${t.files.length})`)}
                <div className="flex flex-wrap gap-2">{t.files.map(fileTile)}</div>
              </div>
            )}

            <div>
              {label(`Komentar internal (${t.comments.length})`)}
              <div className="space-y-2">
                {t.comments.map((c) => (
                  <div key={c.id} className="rounded-lg border border-slate-200 px-3 py-2">
                    <div className="text-[11px] text-slate-400"><span className="font-semibold text-slate-700">{c.author}</span> · {when(c.createdAt)}</div>
                    {c.body && <div className="mt-0.5 whitespace-pre-wrap text-sm text-slate-800">{c.body}</div>}
                    {c.files.length > 0 && <div className="mt-1.5 flex flex-wrap gap-2">{c.files.map(fileTile)}</div>}
                  </div>
                ))}
                {!t.comments.length && <div className="text-xs text-slate-400">Belum ada komentar.</div>}
              </div>
              {t.canComment && (
                <div className="mt-2 space-y-1.5">
                  <textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} maxLength={4000} placeholder="Tulis komentar untuk tim (tidak terlihat oleh customer)…" className={inputCls}
                    onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void postComment(); } }} />
                  <div className="flex items-center gap-2">
                    <FilePicker files={cFiles} setFiles={setCFiles} max={4} />
                    <button type="button" onClick={() => void postComment()} disabled={cBusy || (!comment.trim() && !cFiles.length)}
                      className="ml-auto rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">{cBusy ? 'Mengirim…' : 'Kirim komentar'}</button>
                  </div>
                </div>
              )}
            </div>

            <div>
              {label('Riwayat')}
              <ol className="space-y-1 border-l border-slate-200 pl-3">
                {t.events.map((e, i) => (
                  <li key={i} className="text-xs text-slate-600">
                    <span className="text-slate-400">{when(e.at)}</span> · <span className="font-medium text-slate-800">{e.actor}</span> {EVENT_LABEL[e.kind] ?? e.kind}
                    {(e.kind === 'status' || e.kind === 'assignee' || e.kind === 'group' || e.kind === 'priority') && <>: {valueLabel(e.kind, e.from)} → <span className="font-medium">{valueLabel(e.kind, e.to)}</span></>}
                    {(e.kind === 'notify' || e.kind === 'comment') && e.to && <>: <span className="text-slate-500">{e.to}</span></>}
                  </li>
                ))}
              </ol>
            </div>
          </>}
        </div>
      </div>
      {img && <ImageLightbox url={img.url} name={img.name} onClose={() => setImg(null)} />}
    </div>
  );
}

// ── Create (from a chat, or from the page without a chat) ────────────────────
export function CreateSupportTicketModal({ conversationId, meta, onClose, onCreated }: {
  conversationId: number | null; meta: SupportTicketMeta; onClose: () => void; onCreated: (ref: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('');
  const [priority, setPriority] = useState<SupportTicketPriority>('normal');
  const [description, setDescription] = useState('');
  const [customer, setCustomer] = useState('');
  const [groupId, setGroupId] = useState(meta.groups.length === 1 ? meta.groups[0]!.id : 0);
  const [assigneeId, setAssigneeId] = useState(0);
  const [notify, setNotify] = useState(true);
  const [images, setImages] = useState<TicketForm['images']>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const total = picked.length + files.length;
  const maxFileBytes = 25 * 1024 * 1024;
  const updateFiles = (next: File[]) => {
    const oversized = next.find((file) => file.size > maxFileBytes);
    setFiles(next.filter((file) => file.size <= maxFileBytes));
    setErr(oversized ? `${oversized.name}: file melebihi 25 MB.` : '');
  };
  useEffect(() => {
    if (conversationId == null) return;
    api.supportTicketPrefill(conversationId).then((r) => { if (r.ok) { setCustomer(r.customer ?? ''); setImages(r.images ?? []); } }).catch(() => {});
  }, [conversationId]);
  const togglePick = (key: string) => setPicked((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : total >= 4 ? cur : [...cur, key]));
  const groupAgents = meta.agents.filter((a) => groupId && a.groupIds.includes(groupId));
  const submit = async () => {
    setBusy(true); setErr('');
    try {
      const r = await api.createSupportTicket({
        conversationId, title, category, priority, description, customer, groupId, assigneeId: assigneeId || null, notifyCustomer: conversationId != null && notify,
        chatImages: picked.map((k) => { const [m, i] = k.split(':'); return { messageId: Number(m), index: Number(i) }; }),
      }, files);
      if (!r.ok || !r.ref) { setErr(r.reason ?? 'Gagal membuat tiket.'); return; }
      if (r.notifyError) showToast(`Tiket ${r.ref} dibuat, tapi nomor tiket gagal dikirim ke customer: ${r.notifyError}`, 'error');
      else showToast(`Tiket ${r.ref} dibuat${r.notified ? ' — nomor tiket dikirim ke customer' : ''}.`, 'success');
      onCreated(r.ref);
    } catch (e) { setErr(String(e)); } finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div className="flex max-h-full w-full max-w-xl flex-col rounded-xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}
        onPaste={(e) => { const add = Array.from(e.clipboardData?.files ?? []).filter((f) => /^image\//.test(f.type) || f.type === 'application/pdf'); if (add.length) updateFiles([...files, ...add].slice(0, Math.max(0, 4 - picked.length))); }}>
        <div className="flex items-center border-b border-slate-200 px-5 py-3">
          <div className="text-base font-bold text-slate-900">Create ticket {conversationId != null && <span className="font-normal text-slate-400">· chat #{conversationId}</span>}</div>
          <button type="button" onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 text-2xl leading-none text-slate-500 hover:bg-slate-100">×</button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {meta.groups.length === 0 && <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Belum ada Group di Team › Groups — minta owner/manager membuat group support dulu.</div>}
          <label className="block">{label('Judul', true)}<input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={150} className={inputCls} placeholder="Ringkasan masalah" /></label>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">{label('Kategori', true)}
              <input value={category} onChange={(e) => setCategory(e.target.value)} list="support-ticket-categories" maxLength={60} className={inputCls} placeholder="Pilih atau ketik" />
              <datalist id="support-ticket-categories">{meta.categories.map((c) => <option key={c} value={c} />)}</datalist></label>
            <label className="block">{label('Prioritas', true)}
              <select value={priority} onChange={(e) => setPriority(e.target.value as SupportTicketPriority)} className={inputCls}>
                {meta.priorities.map((p) => <option key={p} value={p}>{PRIORITY_META[p].label} — selesai dalam {meta.sla[p]} jam</option>)}
              </select></label>
            <label className="block">{label('Kirim ke group', true)}
              <select value={groupId} onChange={(e) => { setGroupId(Number(e.target.value)); setAssigneeId(0); }} className={inputCls}>
                <option value={0}>— pilih —</option>
                {meta.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select></label>
            <label className="block">{label('Assign ke agent')}
              <select value={assigneeId} onChange={(e) => setAssigneeId(Number(e.target.value))} disabled={!groupId} className={inputCls}>
                <option value={0}>— siapa saja di group —</option>
                {groupAgents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select></label>
            <label className="block sm:col-span-2">{label('Customer (username / kontak)')}<input value={customer} onChange={(e) => setCustomer(e.target.value)} maxLength={120} className={inputCls} /></label>
          </div>
          <label className="block">{label('Deskripsi untuk tim support', true)}<textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={5} maxLength={4000} className={inputCls} placeholder="Jelaskan masalahnya dan apa yang perlu dicek…" /></label>
          <div>
            {label(`Lampiran (${total}/4) · maks. 25 MB per file`)}
            {images.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {images.map((im) => { const key = `${im.messageId}:${im.index}`; const on = picked.includes(key); return (
                  <button key={key} type="button" onClick={() => togglePick(key)} title={`Dari customer, ${new Date(im.at).toLocaleString()}`}
                    className={`relative flex h-16 w-16 items-center justify-center overflow-hidden rounded-lg border-2 bg-slate-50 text-[9px] text-slate-500 ${on ? 'border-indigo-500' : 'border-slate-200'}`}>
                    {im.preview ? <img src={im.preview} alt={im.filename} className="h-full w-full object-cover" /> : <span className="break-all px-1">{im.filename}</span>}
                    {on && <span className="absolute right-0.5 top-0.5 rounded-full bg-indigo-600 px-1 text-[10px] font-bold text-white">✓</span>}
                  </button>
                ); })}
              </div>
            )}
            <FilePicker files={files} setFiles={updateFiles} max={Math.max(0, 4 - picked.length)} />
            {images.length > 0 && <div className="mt-1 text-[10px] text-slate-400">Klik gambar customer di atas untuk melampirkannya. File juga bisa di-paste.</div>}
          </div>
          {conversationId != null && (
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className="mt-0.5" />
              <span>Kirim nomor tiket ke customer sekarang, dan kabari otomatis saat tiket <b>Resolved</b></span>
            </label>
          )}
          {err && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100">Batal</button>
          <button type="button" disabled={busy || title.trim().length < 3 || !category.trim() || !groupId || !description.trim()} onClick={() => void submit()}
            className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">{busy ? 'Membuat…' : 'Create ticket'}</button>
        </div>
      </div>
    </div>
  );
}

// ── Chat details panel block ─────────────────────────────────────────────────
export function ChatSupportTickets({ conversationId, meta }: { conversationId: number; meta: SupportTicketMeta }) {
  const [rows, setRows] = useState<SupportTicketRow[]>([]);
  const [canCreate, setCanCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const load = () => api.supportTickets({ conversationId }).then((r) => setRows(r.tickets)).catch(() => setRows([]));
  useEffect(() => {
    void load();
    setCanCreate(false);
    // The prefill answers 403 for a chat this user may not raise a ticket from.
    api.supportTicketPrefill(conversationId).then((r) => setCanCreate(!!r.ok)).catch(() => setCanCreate(false));
  }, [conversationId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!rows.length && !canCreate) return null;
  return (
    <div className="rounded-lg border border-indigo-100 bg-indigo-50/50 px-2.5 py-2">
      <div className="flex items-center gap-2">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-indigo-500">Ticket</div>
        {canCreate && <button type="button" onClick={() => setCreating(true)} className="ml-auto rounded-md border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50" title="Buat tiket ke tim support untuk chat ini">+ Create ticket</button>}
      </div>
      {rows.map((r) => (
        <div key={r.id} className="mt-1 flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={() => setOpen(r.ref)} className="font-mono text-xs font-semibold text-indigo-700 hover:underline">{r.ref}</button>
          <Badge m={STATUS_META[r.status]} />
          {r.overdue && <Badge m={OVERDUE} />}
          <span className="truncate text-[11px] text-slate-500">{r.groupName ?? ''}{r.assigneeName ? ` · ${r.assigneeName}` : ''}</span>
        </div>
      ))}
      {!rows.length && <div className="mt-1 text-[11px] text-slate-400">Belum ada tiket untuk chat ini.</div>}
      {open && <SupportTicketDetailModal refNo={open} meta={meta} onClose={() => setOpen(null)} onChanged={load} />}
      {creating && <CreateSupportTicketModal conversationId={conversationId} meta={meta} onClose={() => setCreating(false)} onCreated={(ref) => { setCreating(false); void load(); setOpen(ref); }} />}
    </div>
  );
}
