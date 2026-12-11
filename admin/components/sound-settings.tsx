'use client';
// 🔔 Notification sounds (owner request 2026-10-05): one sound per event, each
// switchable on/off and testable, plus volume — saved in this browser.
import React, { useEffect, useRef, useState } from 'react';
import { SOUND_EVENTS, getSoundPrefs, setSoundPrefs, playAlertFile, preloadSounds, type SoundPrefs } from '../lib/sounds';

export function SoundSettingsButton({ isOwner = false }: { isOwner?: boolean }) {
  const events = SOUND_EVENTS.filter((e) => !e.ownerOnly || isOwner);
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState<SoundPrefs>({ volume: 1, off: {} });
  const [blocked, setBlocked] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const ctx = useRef<AudioContext | null>(null);
  useEffect(() => { setPrefs(getSoundPrefs()); }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);
  const save = (p: SoundPrefs) => { setPrefs(p); setSoundPrefs(p); };
  const test = async (kind: (typeof SOUND_EVENTS)[number]['kind']) => {
    try {
      ctx.current ??= new AudioContext();
      await ctx.current.resume();
      preloadSounds(ctx.current);
      setBlocked(!(await playAlertFile(ctx.current, kind, { force: true })));
    } catch { setBlocked(true); }
  };
  const allOff = events.every((e) => prefs.off[e.kind]) || prefs.volume <= 0;
  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} title="Notification sounds" aria-label="Notification sounds"
        className="grid h-9 w-9 place-items-center rounded-full border border-line bg-white text-base hover:bg-slate-50">
        {allOff ? '🔕' : '🔔'}
      </button>
      {open && (
        <div className="absolute right-0 top-full z-[90] mt-1.5 w-80 rounded-xl border border-slate-200 bg-white shadow-xl">
          <div className="border-b border-slate-100 px-3 py-2">
            <div className="text-xs font-semibold text-slate-800">Notification sounds</div>
            <div className="text-[11px] text-slate-500">Saved in this browser. Click anywhere on the dashboard once after opening it so the browser allows sound.</div>
          </div>
          <div className="py-1">
            {events.map((e) => {
              const on = !prefs.off[e.kind];
              return (
                <div key={e.kind} className="flex items-center gap-2 px-3 py-1.5" title={e.hint}>
                  <button type="button" role="switch" aria-checked={on} onClick={() => save({ ...prefs, off: { ...prefs.off, [e.kind]: on } })}
                    className={`relative h-4 w-7 shrink-0 rounded-full transition ${on ? 'bg-emerald-500' : 'bg-slate-300'}`}>
                    <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-all ${on ? 'left-3.5' : 'left-0.5'}`} />
                  </button>
                  <div className="min-w-0 flex-1">
                    <div className={`text-xs font-semibold ${on ? 'text-slate-800' : 'text-slate-400'}`}>{e.label}</div>
                    <div className="truncate text-[10px] text-slate-400">{e.hint}</div>
                  </div>
                  <button type="button" onClick={() => void test(e.kind)} title="Play this sound"
                    className="shrink-0 rounded-md border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50">▶</button>
                </div>
              );
            })}
          </div>
          <div className="flex items-center gap-2 border-t border-slate-100 px-3 py-2">
            <span className="text-[11px] text-slate-500">Volume</span>
            <input type="range" min={0} max={1} step={0.05} value={prefs.volume} onChange={(ev) => save({ ...prefs, volume: Number(ev.target.value) })} className="flex-1" />
            <span className="w-8 text-right text-[11px] tabular-nums text-slate-500">{Math.round(prefs.volume * 100)}%</span>
          </div>
          {blocked && <div className="px-3 pb-2 text-[11px] text-red-600">The browser blocked the sound — check the tab isn’t muted and sound is allowed for this site.</div>}
        </div>
      )}
    </div>
  );
}
