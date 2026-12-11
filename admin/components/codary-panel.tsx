// Codary side panel in the chat view (ReqAI TKT-0490): the agent finds a
// Codary response next to the chat — search, brand, English/Tagalog, category
// chips, their own ★ favourites — and inserts its text into the reply box
// ("Inserted from Codary - Review before sending"). Images are not attached:
// the agent previews them and copies one by hand (owner 2026-10-30).
// Read live from Codary, so it always matches what Codary shows.
'use client';
import React, { useEffect, useMemo, useState } from 'react';
import { api, type CodaryResponse } from '../lib/api';
import { codaryBrandFor, codaryLangMatches, DEFAULT_LOCAL, type CodaryLang, type MarketLocal } from '../lib/codary-panel';

type Lang = CodaryLang;
type Named = { id: number; name: string };

// Codary images are served with CORS *, so the real picture is copied; a
// non-PNG is redrawn as PNG (the clipboard only takes PNG). Blocked → new tab.
async function copyImage(url: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('no clipboard');
    const png = (async () => {
      const blob = await (await fetch(url, { mode: 'cors' })).blob();
      if (blob.type === 'image/png') return blob;
      const bmp = await createImageBitmap(blob);
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      c.getContext('2d')!.drawImage(bmp, 0, 0);
      return await new Promise<Blob>((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error('png'))), 'image/png'));
    })();
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    return true;
  } catch {
    window.open(url, '_blank', 'noopener');
    return false;
  }
}

function ResponseCard({ r, where, starred, onStar, canInsert, onInsert, onZoom, brandName }: {
  r: CodaryResponse; where: string; starred: boolean; onStar?: () => void;
  canInsert: boolean; onInsert: (text: string, imageUrl?: string | null) => void; onZoom: (url: string) => void; brandName: string | null;
}) {
  const [full, setFull] = useState(false);
  const [copied, setCopied] = useState<'' | 'ok' | 'tab'>('');
  const long = r.body.length > 220 || r.body.split('\n').length > 5;
  return (
    <div className="rounded-lg border border-line bg-white p-2.5 shadow-sm">
      <div className="flex items-start gap-1.5">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold text-slate-700 truncate" title={where}>{r.section_name}</div>
          <div className="text-[10px] text-slate-400 truncate" title={where}>{r.page_name}</div>
        </div>
        {onStar && (
          <button type="button" onClick={onStar} title={starred ? 'Remove from my favourites' : 'Add to my favourites'}
            className={`shrink-0 text-base leading-none ${starred ? 'text-amber-400' : 'text-slate-300 hover:text-amber-400'}`}>{starred ? '★' : '☆'}</button>
        )}
      </div>
      <div className="mt-1 flex flex-wrap gap-1">
        <span className="rounded-full bg-indigo-50 px-1.5 py-px text-[9px] font-semibold text-indigo-700">{r.language}</span>
        {brandName && <span className="rounded-full bg-teal-50 px-1.5 py-px text-[9px] font-semibold text-teal-700">{brandName}</span>}
      </div>
      <div className={`mt-1.5 whitespace-pre-wrap text-[12px] leading-snug text-slate-800 ${full ? '' : 'line-clamp-5'}`}>{r.body}</div>
      {r.image_url && (
        <div className="mt-2 flex items-end gap-2">
          <button type="button" onClick={() => onZoom(r.image_url!)} title="Preview image" className="cursor-zoom-in">
            <img src={r.image_url} alt="API image" className="h-16 max-w-[8rem] rounded border border-line object-contain hover:ring-2 hover:ring-indigo-300" />
          </button>
          <button type="button" title="Copy this image, then paste it into the reply box"
            onClick={async () => { setCopied((await copyImage(r.image_url!)) ? 'ok' : 'tab'); setTimeout(() => setCopied(''), 2500); }}
            className="rounded-md border border-line px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50">
            {copied === 'ok' ? '✓ Copied — paste it' : copied === 'tab' ? 'Opened in a new tab' : '⧉ Copy image'}
          </button>
        </div>
      )}
      <div className="mt-2 flex items-center gap-2">
        <button type="button" disabled={!canInsert} onClick={() => onInsert(r.body, r.image_url)}
          title={canInsert ? (r.image_url ? 'Put this text and its image in the reply box — review before sending' : 'Put this text in the reply box — review it before sending') : 'You can’t reply in this chat'}
          className="rounded-md bg-indigo-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500 disabled:opacity-40">Insert into reply</button>
        {long && <button type="button" onClick={() => setFull(!full)} className="text-[11px] font-semibold text-indigo-600 hover:underline">{full ? 'Show less' : 'Preview full response'}</button>}
      </div>
    </div>
  );
}

export function CodaryPanel({ brand, lang: custLang, local = DEFAULT_LOCAL, canInsert, onInsert, onZoom }: {
  brand: string | null; lang: 'en' | 'tl'; local?: MarketLocal; canInsert: boolean;
  onInsert: (text: string, imageUrl?: string | null) => void; onZoom: (url: string) => void;
}) {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [inactive, setInactive] = useState<number[]>([]);
  const [categories, setCategories] = useState<Named[] | null>(null);
  const [brands, setBrands] = useState<Named[]>([]);
  const [brandId, setBrandId] = useState<number | null>(null);
  const [lang, setLang] = useState<Lang>(custLang);
  const [view, setView] = useState<'fav' | number>('fav'); // ★ favourites, or a category id
  const [pages, setPages] = useState<Named[] | null>(null);
  const [page, setPage] = useState<Named | null>(null);
  const [pageRows, setPageRows] = useState<CodaryResponse[] | null>(null);
  const [favIds, setFavIds] = useState<number[]>([]);
  const [favs, setFavs] = useState<CodaryResponse[] | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ pages: Array<Named & { category_id: number }>; rows: CodaryResponse[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const term = query.trim();

  useEffect(() => { setLang(custLang); }, [custLang]);
  useEffect(() => {
    api.codaryStatus().then((r) => { setConfigured(r.configured); setInactive(r.inactiveCategoryIds ?? []); }).catch(() => setConfigured(false));
  }, []);
  const loadFavs = () => api.codaryFavourites().then((r) => { setFavIds(r.ids ?? []); setFavs(r.favourites ?? []); if (!r.ok) setErr(r.reason || 'Could not load favourites'); }).catch(() => setFavs([]));
  useEffect(() => {
    if (!configured) return;
    api.codaryCategories().then((r) => { if (r.ok) setCategories(r.categories); else setErr(r.reason || 'Could not load categories'); }).catch(() => setErr('Could not load categories'));
    api.codaryBrands().then((r) => { if (r.ok) setBrands(r.brands); }).catch(() => {});
    void loadFavs();
  }, [configured]);
  // The chat's own brand first (agents answer only for that brand).
  useEffect(() => { setBrandId(codaryBrandFor(brand, brands)); }, [brand, brands]);

  const openCategory = (id: number) => {
    setView(id); setPage(null); setPageRows(null); setPages(null); setErr(''); setBusy(true);
    api.codaryPages(id).then((r) => { if (r.ok) setPages(r.pages); else setErr(r.reason || 'Could not load pages'); })
      .catch(() => setErr('Could not load pages')).finally(() => setBusy(false));
  };
  const openPage = (p: Named, categoryId: number) => {
    setPage(p); setPageRows(null); setErr(''); setBusy(true);
    api.codaryPageContent(p.id).then((r) => {
      if (!r.ok) { setErr(r.reason || 'Could not load page'); return; }
      const sec = new Map(r.sections.map((s) => [s.id, s.name]));
      const sub = new Map(r.subtabs.map((s) => [s.id, s.name]));
      setPageRows(r.variants.map((v) => ({
        section_id: v.section_id, section_name: [sec.get(v.section_id) ?? '', v.subtab_id != null ? sub.get(v.subtab_id) : null].filter(Boolean).join(' · '),
        page_id: p.id, page_name: p.name, category_id: categoryId, subtab_id: v.subtab_id, brand_id: v.brand_id,
        language: v.language, body: v.body, variant_id: v.id ?? null, image_url: v.image_url, hidden: v.hidden ?? null,
      })));
    }).catch(() => setErr('Could not load page')).finally(() => setBusy(false));
  };
  useEffect(() => {
    if (!configured || term.length < 2) { setHits(null); return; }
    setBusy(true);
    const t = setTimeout(() => {
      api.codarySearch(term).then((r) => { if (r.ok) setHits({ pages: r.pageMatches, rows: r.contentMatches }); else setErr(r.reason || 'Search failed'); })
        .catch(() => setErr('Search failed')).finally(() => setBusy(false));
    }, 300);
    return () => clearTimeout(t);
  }, [configured, term]);

  const toggleStar = (id: number) => {
    const on = !favIds.includes(id);
    setFavIds((ids) => (on ? [id, ...ids] : ids.filter((x) => x !== id)));
    api.codaryFavourite(id, on).then((r) => { if (r.ok) { setFavIds(r.ids ?? []); void loadFavs(); } }).catch(() => {});
  };
  const brandName = (id: number | null) => (id == null ? null : brands.find((b) => b.id === id)?.name ?? null);
  // Hidden variants, inactive categories, other brands and other languages
  // are left out; the agent's starred ones come first.
  const visible = (rows: CodaryResponse[]) => rows
    .filter((r) => !r.hidden && !inactive.includes(r.category_id) && r.body.trim()
      && (brandId == null || r.brand_id == null || r.brand_id === brandId) && codaryLangMatches(lang, r.language, local))
    .sort((a, b) => Number(favIds.includes(b.variant_id ?? -1)) - Number(favIds.includes(a.variant_id ?? -1)));
  const cats = useMemo(() => (categories ?? []).filter((c) => !inactive.includes(c.id)), [categories, inactive]);

  if (configured === null) return <div className="text-slate-400">Connecting to API…</div>;
  if (!configured) return <div className="text-slate-500">API isn’t connected on this server.</div>;

  const card = (r: CodaryResponse, i: number) => (
    <ResponseCard key={`${r.variant_id ?? 'x'}-${i}`} r={r} where={`${r.page_name} › ${r.section_name}`} brandName={brandName(r.brand_id)}
      starred={r.variant_id != null && favIds.includes(r.variant_id)} onStar={r.variant_id != null ? () => toggleStar(r.variant_id!) : undefined}
      canInsert={canInsert} onInsert={onInsert} onZoom={onZoom} />
  );
  const list = (rows: CodaryResponse[] | null, empty: string) => {
    if (!rows) return <div className="text-slate-400">Loading…</div>;
    const v = visible(rows);
    return v.length ? <div className="space-y-2">{v.map(card)}</div> : <div className="text-slate-400">{empty}</div>;
  };
  const chip = (on: boolean) => `shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${on ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300'}`;

  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search API responses…"
          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 pr-6 text-xs focus:border-indigo-400 focus:outline-none" />
        {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">✕</button>}
      </div>
      <div className="flex items-center gap-1.5">
        <select value={brandId ?? ''} onChange={(e) => setBrandId(e.target.value ? Number(e.target.value) : null)} title="Brand"
          className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-1.5 py-1 text-[11px]">
          <option value="">All brands</option>
          {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <div className="flex shrink-0 overflow-hidden rounded-lg border border-slate-200">
          {(['en', 'tl', 'all'] as const).map((l) => (
            <button key={l} type="button" onClick={() => setLang(l)}
              className={`px-1.5 py-1 text-[10px] font-semibold ${lang === l ? 'bg-teal-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>
              {l === 'en' ? 'English' : l === 'tl' ? local.name : 'All'}
            </button>
          ))}
        </div>
      </div>
      {err && <div className="rounded border border-red-200 bg-red-50 px-2 py-1 text-[11px] text-red-600">⚠ {err}</div>}
      {term.length >= 2 ? (
        <div className="space-y-2">
          <div className="text-[11px] font-semibold text-slate-500">Results for “{term}”{busy ? ' · searching…' : ''}</div>
          {hits && hits.pages.filter((p) => !inactive.includes(p.category_id)).map((p) => (
            <button key={p.id} type="button" onClick={() => { setQuery(''); setView(p.category_id); setPages(null); openPage(p, p.category_id); }}
              className="block w-full truncate rounded-md border border-line bg-white px-2 py-1 text-left text-[11px] font-medium text-slate-700 hover:border-indigo-300">📄 {p.name}</button>
          ))}
          {hits && list(hits.rows, 'No responses match.')}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-1">
            <button type="button" onClick={() => { setView('fav'); setPage(null); void loadFavs(); }} className={chip(view === 'fav')}>★ Favourites</button>
            {cats.map((c) => <button key={c.id} type="button" onClick={() => openCategory(c.id)} className={chip(view === c.id)} title={c.name}>{c.name}</button>)}
          </div>
          {view === 'fav' ? (
            list(favs, 'No favourites yet — star (☆) a response to keep it here.')
          ) : page ? (
            <div className="space-y-2">
              <button type="button" onClick={() => { setPage(null); setPageRows(null); }} className="text-[11px] font-semibold text-indigo-600 hover:underline">‹ {cats.find((c) => c.id === view)?.name ?? 'Back'}</button>
              <div className="text-[11px] font-semibold text-slate-700">{page.name}</div>
              {list(pageRows, 'Nothing for this brand and language on this page.')}
            </div>
          ) : !pages ? <div className="text-slate-400">{busy ? 'Loading…' : ''}</div> : pages.length === 0 ? <div className="text-slate-400">No pages in this category.</div> : (
            <div className="space-y-1">
              {pages.map((p) => (
                <button key={p.id} type="button" onClick={() => openPage(p, view)}
                  className="block w-full truncate rounded-md border border-line bg-white px-2 py-1.5 text-left text-[11px] font-medium text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/40" title={p.name}>{p.name}</button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
