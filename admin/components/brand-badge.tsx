'use client';
// Company name badge (owner request 2026-10-21): each company's colour from the
// Companies page (default black), used wherever a chat's brand is shown. The
// colours are fetched once per tab and shared; the Companies page refreshes
// them after a save (refreshBrandColors).
import { useEffect, useState } from 'react';
import { api } from '../lib/api';

let colors: Record<string, string> = {};
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function load(force = false): Promise<void> {
  if (loading && !force) return loading;
  loading = api.brandColors()
    .then((r) => { if (r.ok) { colors = r.colors ?? {}; listeners.forEach((l) => l()); } })
    .catch(() => { loading = null; });
  return loading;
}
export function refreshBrandColors(): void { void load(true); }

/** White text on a dark badge, near-black on a light one. */
function textOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.6 ? '#0f172a' : '#ffffff';
}

const SIZE = {
  lg: 'px-2.5 py-1 rounded-md text-sm tracking-wide',
  md: 'px-2 py-0.5 rounded-md text-[10px]',
  xs: 'px-1.5 py-px rounded text-[9px]',
} as const;

export function BrandBadge({ name, size = 'md', className = '' }: { name: string | null | undefined; size?: keyof typeof SIZE; className?: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    void load();
    return () => { listeners.delete(l); };
  }, []);
  if (!name) return null;
  const bg = colors[name.toLowerCase()] ?? '#000000';
  return (
    <span className={`inline-block font-bold uppercase whitespace-nowrap ${SIZE[size]} ${className}`} style={{ background: bg, color: textOn(bg) }}>
      {name}
    </span>
  );
}
