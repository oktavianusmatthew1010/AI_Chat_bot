// Copy one element as a PNG (owner 2026-10-23, the MTD report's per-card
// "Copy image"; shared with the Chat response times report 2026-10-30, ReqAI
// TKT-0481). Clipboard blocked → the PNG downloads instead.
'use client';
import React, { useState } from 'react';

// One element as a PNG: scroll boxes shown in full (globals.css .mtd-capture),
// copy buttons left out (data-no-capture), and an optional caption line on top
// with the filters — a single card copied for one brand still says which.
export async function captureBlob(el: HTMLElement, caption?: string): Promise<Blob> {
  const { toBlob } = await import('html-to-image');
  const boxes = Array.from(el.querySelectorAll<HTMLElement>('.overflow-x-auto, .overflow-auto'));
  const extra = Math.max(0, ...boxes.map((b) => b.scrollWidth - b.clientWidth));
  const prevWidth = el.style.width;
  el.style.width = `${el.offsetWidth + extra}px`;
  el.classList.add('mtd-capture');
  let cap: HTMLDivElement | null = null;
  if (caption) {
    cap = document.createElement('div');
    cap.textContent = caption;
    cap.style.cssText = 'font:600 12px system-ui,sans-serif;color:#475569;margin:0 0 10px 2px';
    el.prepend(cap);
  }
  try {
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    const pad = 24;
    const opts = {
      pixelRatio: 2, backgroundColor: '#f8fafc', cacheBust: true,
      width: el.offsetWidth + pad * 2, height: el.scrollHeight + pad * 2,
      style: { padding: `${pad}px`, margin: '0', boxSizing: 'content-box', width: `${el.offsetWidth}px` },
      filter: (n: HTMLElement) => !(n instanceof HTMLElement && n.dataset?.noCapture === '1'),
    };
    // Web fonts are embedded when they can be fetched; otherwise the image
    // falls back to the system font rather than failing.
    const blob = await toBlob(el, opts).catch(() => toBlob(el, { ...opts, skipFonts: true }));
    if (!blob) throw new Error('empty image');
    return blob;
  } finally {
    cap?.remove();
    el.classList.remove('mtd-capture');
    el.style.width = prevWidth;
  }
}

/** "Copy image" for the element in `target`: copies a PNG (with an optional
 *  caption on top), or downloads it when the clipboard is blocked. */
export function CopyImageButton({ target, caption, file }: { target: React.RefObject<HTMLElement | null>; caption?: string; file: string }) {
  const [state, setState] = useState<'' | 'busy' | 'copied' | 'saved' | 'failed'>('');
  const copy = async () => {
    const el = target.current;
    if (!el || state === 'busy') return;
    setState('busy');
    const blobP = captureBlob(el, caption);
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('no clipboard');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobP })]);
      setState('copied');
    } catch {
      try {
        const url = URL.createObjectURL(await blobP);
        const a = document.createElement('a');
        a.href = url; a.download = `${file}.png`; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        setState('saved');
      } catch { setState('failed'); }
    }
    setTimeout(() => setState(''), 2500);
  };
  const label = state === 'busy' ? 'Copying…' : state === 'copied' ? '✓ Copied' : state === 'saved' ? '✓ Saved as PNG' : state === 'failed' ? 'Could not copy' : '⧉ Copy Image';
  return (
    <button type="button" data-no-capture="1" onClick={() => void copy()} disabled={state === 'busy'} title="Copy this card as an image — paste it into Word, email or chat"
      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">{label}</button>
  );
}
