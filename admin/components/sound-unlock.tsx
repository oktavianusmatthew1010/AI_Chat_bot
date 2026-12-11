'use client';
// Browsers keep every sound off until the page has been clicked or typed in
// since it loaded (owner 2026-10-22: after a reload the agent heard nothing
// at hand-off, only the missed-chat reminder after clicking the chat). Until
// then this banner says so; one click anywhere turns the sounds on.
import { useEffect, useState } from 'react';
import { soundsUnlocked } from '../lib/sounds';

export function SoundUnlockBanner() {
  const [locked, setLocked] = useState(false);
  useEffect(() => {
    if (soundsUnlocked()) return;
    setLocked(true);
    const on = () => setLocked(false);
    window.addEventListener('pointerdown', on, { once: true });
    window.addEventListener('keydown', on, { once: true });
    return () => { window.removeEventListener('pointerdown', on); window.removeEventListener('keydown', on); };
  }, []);
  if (!locked) return null;
  return (
    <button type="button" onClick={() => setLocked(false)}
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[70] rounded-full bg-amber-500 px-4 py-2 text-sm font-semibold text-white shadow-lg hover:bg-amber-600 animate-pulse">
      🔇 Chat sounds are off — click anywhere to turn them on
    </button>
  );
}
