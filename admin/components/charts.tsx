'use client';
import React from 'react';

// Vivid but tasteful palette for a clean-light SaaS look.
const PALETTE = ['#2557d6', '#10b981', '#f59e0b', '#ef4444', '#06b6d4', '#a855f7', '#ec4899', '#84cc16', '#64748b'];

export function StatCard({ label, value, sub, accent, icon }: { label: string; value: React.ReactNode; sub?: string; accent?: string; icon?: React.ReactNode }) {
  const tint = accent ?? '#2557d6';
  return (
    <div className="card-in relative overflow-hidden rounded-xl bg-white border border-line shadow-card p-4">
      {/* Plain metric tile (owner 2026-12-02: professional look — no colour bar, no emoji). */}
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 tabular-nums" style={accent ? { color: accent } : undefined}>{value}</div>
      {sub && <div className="text-xs text-slate-500 mt-1">{sub}</div>}
      {void tint}{void icon}
    </div>
  );
}

export function Gauge({ pct, label }: { pct: number; label: string }) {
  const p = Math.max(0, Math.min(100, pct));
  const color = p > 50 ? '#10b981' : p > 20 ? '#f59e0b' : '#ef4444';
  const r = 46, c = 2 * Math.PI * r, off = c * (1 - p / 100);
  return (
    <div className="flex flex-col items-center">
      <svg width="120" height="120" viewBox="0 0 120 120">
        <circle cx="60" cy="60" r={r} fill="none" stroke="#eef1f6" strokeWidth="10" />
        <circle cx="60" cy="60" r={r} fill="none" stroke={color} strokeWidth="10" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={off} transform="rotate(-90 60 60)" />
        <text x="60" y="58" textAnchor="middle" fontSize="22" fontWeight="600" fill="#0f172a">{Math.round(p)}%</text>
        <text x="60" y="76" textAnchor="middle" fontSize="10" fill="#94a3b8">{label}</text>
      </svg>
    </div>
  );
}

export function BarChart({ data, height = 140, format }: { data: Array<{ label: string; value: number }>; height?: number; format?: (n: number) => string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className="flex items-end gap-1.5" style={{ height }}>
      {data.length === 0 && <div className="text-slate-400 text-sm self-center">No data</div>}
      {data.map((d, i) => (
        <div key={i} className="flex-1 flex flex-col items-center justify-end group min-w-0">
          <div className="text-[10px] text-slate-500 opacity-0 group-hover:opacity-100 transition">{format ? format(d.value) : d.value}</div>
          <div className="w-full rounded-t-md" style={{ height: `${(d.value / max) * (height - 28)}px`, minHeight: d.value > 0 ? 3 : 0, background: PALETTE[i % PALETTE.length] }} />
          <div className="text-[9px] text-slate-400 mt-1 truncate w-full text-center">{d.label}</div>
        </div>
      ))}
    </div>
  );
}

export function LineChart({ data, height = 160 }: { data: Array<{ t: string; a: number; b?: number; c?: number }>; height?: number }) {
  const w = 600;
  const max = Math.max(1, ...data.map((d) => Math.max(d.a, d.b ?? 0, d.c ?? 0)));
  const x = (i: number) => (data.length <= 1 ? 0 : (i / (data.length - 1)) * w);
  const y = (v: number) => height - 24 - (v / max) * (height - 36);
  const line = (key: 'a' | 'b' | 'c') => data.map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y((d[key] ?? 0)).toFixed(1)}`).join(' ');
  const area = (key: 'a' | 'b' | 'c') => `${line(key)} L${x(data.length - 1).toFixed(1)},${(height - 24).toFixed(1)} L0,${(height - 24).toFixed(1)} Z`;
  const hasB = data.some((d) => d.b != null);
  const hasC = data.some((d) => d.c != null);
  return (
    <svg viewBox={`0 0 ${w} ${height}`} className="w-full" style={{ height }}>
      <defs>
        <linearGradient id="lcA" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#6366f1" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#6366f1" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* baseline */}
      <line x1="0" y1={height - 24} x2={w} y2={height - 24} stroke="#eef1f6" strokeWidth="1" />
      {data.length > 1 && <>
        <path d={area('a')} fill="url(#lcA)" stroke="none" />
        <path d={line('a')} fill="none" stroke="#6366f1" strokeWidth="2.5" strokeLinejoin="round" />
        {hasB && <path d={line('b')} fill="none" stroke="#10b981" strokeWidth="2.5" strokeLinejoin="round" />}
        {hasC && <path d={line('c')} fill="none" stroke="#f59e0b" strokeWidth="2.5" strokeLinejoin="round" />}
      </>}
      {data.length <= 1 && <text x={w / 2} y={height / 2} textAnchor="middle" fill="#94a3b8" fontSize="13">Not enough data yet</text>}
    </svg>
  );
}

export function Donut({ data }: { data: Array<{ label: string; value: number }> }) {
  const total = data.reduce((s, d) => s + d.value, 0) || 1;
  let acc = 0;
  const r = 50, c = 2 * Math.PI * r;
  return (
    <div className="flex items-center gap-4">
      <svg width="120" height="120" viewBox="0 0 120 120">
        <circle cx="60" cy="60" r={r} fill="none" stroke="#eef1f6" strokeWidth="16" />
        {data.map((d, i) => {
          const frac = d.value / total;
          const seg = <circle key={i} cx="60" cy="60" r={r} fill="none" stroke={PALETTE[i % PALETTE.length]} strokeWidth="16"
            strokeDasharray={`${c * frac} ${c}`} strokeDashoffset={-c * acc} transform="rotate(-90 60 60)" strokeLinecap="butt" />;
          acc += frac;
          return seg;
        })}
      </svg>
      <div className="text-xs space-y-1">
        {data.slice(0, 6).map((d, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-sm" style={{ background: PALETTE[i % PALETTE.length] }} />
            <span className="text-slate-600">{d.label}</span>
            <span className="text-slate-400">{Math.round((d.value / total) * 100)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Card({ title, children, right, icon, tint }: { title?: string; children: React.ReactNode; right?: React.ReactNode; icon?: React.ReactNode; tint?: string }) {
  const c = tint ?? '#2557d6';
  return (
    <div className="card-in rounded-xl bg-white border border-line shadow-card p-5">
      {(title || right) && (
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2.5 min-w-0">
            {/* Emoji icon tiles dropped (owner 2026-12-02: professional look). */}
            {void icon}{void c}
            {title && <h3 className="text-sm font-semibold text-slate-900 truncate">{title}</h3>}
          </div>
          {right}
        </div>
      )}
      {children}
    </div>
  );
}
