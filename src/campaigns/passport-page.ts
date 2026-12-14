// Paspor Stempel page (owner 2026-12-13, scripts/AICS_Gamification.md §3–5).
// ONE renderer for the customer page (/g/<token>, the published version) and
// the dashboard editor preview (draft config + a simulated state), so what
// the merchant edits is exactly what the customer sees.
//
// Every merchant text is HTML-escaped; asset URLs come from the caller (the
// public route only serves assets of the token's campaign version). Accessible
// by default: status in text + symbol (not colour only), buttons ≥ 48 px,
// prefers-reduced-motion respected, text colour forced readable (≥ 4.5:1).
import { type PassportConfig, type PassportScreen, type ScreenCfg, PASSPORT_SCREENS, contrastRatio, fillVars, readableOn } from './passport-rules.js';

export interface PageView {
  cfg: PassportConfig;
  screen: PassportScreen;
  stamps: number;
  vars: Record<string, string | number>;
  voucherCode: string | null;
  open: boolean;
  mode: 'live' | 'preview';
  /** live: the page token (join / stamp calls). */
  token?: string;
  /** Preview only: mark the selected object. */
  selected?: string | null;
  backUrl?: string | null;
  brandName?: string;
  /** A status line above the button (quota full, campaign closed…). */
  notice?: string | null;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const nl = (s: string) => esc(s).replace(/\n/g, '<br>');

export function screenColors(cfg: PassportConfig, sc: ScreenCfg): { bg: string; text: string; accent: string; onAccent: string } {
  const bg = sc.colors?.background ?? cfg.theme.background;
  const text = readableOn(bg, sc.colors?.text ?? cfg.theme.text);
  const accent = sc.colors?.accent ?? cfg.theme.accent;
  return { bg, text, accent, onAccent: readableOn(accent, bg) };
}

export function renderPassportPage(v: PageView, assetUrl: (id: number) => string): string {
  const { cfg } = v;
  const sc = cfg.screens[v.screen];
  const col = screenColors(cfg, sc);
  const vars = { ...v.vars, kode_voucher: v.voucherCode ?? '-' };
  const sel = (o: string) => (v.mode === 'preview' ? ` data-obj="${o}"${v.selected === o ? ' data-sel="1"' : ''}` : '');
  const logoId = cfg.logo.assetId != null && contrastRatio(col.bg, '#FFFFFF') < 3 && cfg.logo.darkAssetId ? cfg.logo.darkAssetId : cfg.logo.assetId;
  const logo = cfg.logo.visible && sc.showLogo !== false
    ? `<div class="logo" style="justify-content:${cfg.logo.alignment === 'center' ? 'center' : cfg.logo.alignment === 'right' ? 'flex-end' : 'flex-start'}"${sel('logo')}>${
      logoId != null ? `<img src="${esc(assetUrl(logoId))}" alt="${esc(v.brandName ?? 'Logo')}" style="width:${cfg.logo.widthPx}px">` : `<span class="logo-ph" style="width:${cfg.logo.widthPx}px">${esc(v.brandName ?? 'LOGO')}</span>`}</div>` : '';
  const heroId = sc.heroAssetId ?? (v.screen === 'welcome' ? null : null);
  const focus = sc.focus ?? [0.5, 0.5];
  const hero = heroId != null
    ? `<div class="hero"${sel('hero')}><img src="${esc(assetUrl(heroId))}" alt="" style="object-position:${Math.round(focus[0] * 100)}% ${Math.round(focus[1] * 100)}%"><div class="shade" style="background:${col.bg};opacity:${sc.overlay ?? 0}"></div></div>`
    : (v.mode === 'preview' && v.screen === 'welcome' ? `<div class="hero hero-ph"${sel('hero')}><span>Sampul (1536 × 1024)</span></div>` : '');
  const stampsHtml = ['play', 'success', 'ended', 'terms'].includes(v.screen)
    ? `<ol class="stamps" aria-label="Stempel"${sel('stamps')}>${cfg.stamps.map((s, i) => {
      const got = i < v.stamps;
      return `<li class="${got ? 'got' : ''}"><div class="disc">${s.assetId != null ? `<img src="${esc(assetUrl(s.assetId))}" alt="">` : `<span aria-hidden="true">${got ? '✓' : i + 1}</span>`}</div><b>${esc(s.label)}</b><small>${got ? '✓ Terkumpul' : '○ Belum'}</small></li>`;
    }).join('')}</ol>` : '';
  const voucher = (v.screen === 'voucher' || v.screen === 'success' || v.screen === 'redeemed')
    ? `<div class="voucher${v.screen === 'redeemed' ? ' used' : ''}"${sel('reward')}>${cfg.reward.imageAssetId != null ? `<img src="${esc(assetUrl(cfg.reward.imageAssetId))}" alt="">` : ''}
       <div class="vt">${esc(cfg.reward.title)}</div>${v.screen !== 'success' ? `<div class="code" aria-label="Kode voucher">${esc(v.voucherCode ?? (v.mode === 'preview' ? 'PASPOR-7K2QX' : '—'))}</div>` : ''}
       <div class="vn">${nl(cfg.reward.valueNote)}</div>${v.screen === 'redeemed' ? '<div class="badge">✓ Sudah dipakai</div>' : ''}</div>` : '';
  const codeForm = v.screen === 'play' && v.open
    ? `<form class="codef" id="codef"${sel('cta')}><label for="code">Kode stempel hari ini</label><div class="row"><input id="code" name="code" autocomplete="off" inputmode="text" maxlength="8" placeholder="contoh: K7Q2M" required><button type="submit">${esc(sc.cta)}</button></div><p class="msg" id="msg" role="status"></p></form>`
    : '';
  const nextScreen: Partial<Record<PassportScreen, PassportScreen>> = { welcome: 'terms', terms: 'play', success: 'voucher' };
  const ctaAction = v.screen === 'welcome' ? 'terms' : v.screen === 'terms' ? 'join' : v.screen === 'success' ? 'voucher' : 'back';
  const cta = v.screen === 'play' ? '' : `<button class="cta" data-act="${ctaAction}"${sel('cta')}${(v.screen === 'terms' || v.screen === 'welcome') && !v.open ? ' disabled' : ''}>${esc(sc.cta)}</button>`;
  const bgImg = cfg.backgroundAssetId != null ? `background-image:linear-gradient(${col.bg}cc,${col.bg}ee),url('${esc(assetUrl(cfg.backgroundAssetId))}');background-size:cover;background-position:center;` : '';
  const demo = v.mode === 'preview' ? '<div class="demo">Pratinjau — tidak mengubah data</div>' : '';
  const cfgJs = JSON.stringify({ mode: v.mode, token: v.token ?? null, back: v.backUrl ?? null, next: nextScreen }).replace(/</g, '\\u003c');
  return `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(sc.title)}</title>
<style>
*{box-sizing:border-box}html,body{margin:0}
body{min-height:100vh;background:${col.bg};${bgImg}color:${col.text};font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:flex;justify-content:center}
main{width:100%;max-width:480px;padding:16px 16px 32px;display:flex;flex-direction:column;gap:16px}
.logo{display:flex;min-height:40px;align-items:center}.logo img{max-height:72px;object-fit:contain;display:block}
.logo-ph{display:inline-flex;align-items:center;justify-content:center;height:40px;border:1px dashed ${col.accent};border-radius:8px;font:700 12px system-ui;letter-spacing:.08em;opacity:.8}
.hero{position:relative;border-radius:16px;overflow:hidden;aspect-ratio:3/2;background:${col.accent}22}.hero img{width:100%;height:100%;object-fit:cover;display:block}.shade{position:absolute;inset:0}
.hero-ph{display:grid;place-items:center;border:1px dashed ${col.accent};font-size:13px;opacity:.85}
h1{font-family:Georgia,'Times New Roman',serif;font-weight:700;font-size:clamp(32px,9vw,44px);line-height:1.1;margin:8px 0 0}
.body{margin:0;font-size:16px;opacity:.95}
.stamps{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(${Math.min(cfg.stamps.length, 5)},1fr);gap:10px}
.stamps li{display:flex;flex-direction:column;align-items:center;text-align:center;gap:4px}
.disc{width:72px;height:72px;border-radius:50%;border:2px dashed ${col.accent};display:grid;place-items:center;font:700 22px Georgia,serif;transition:transform .25s ease,background .25s ease;overflow:hidden}
.disc img{width:70%;height:70%;object-fit:contain;opacity:.35;filter:grayscale(1)}
.got .disc{border-style:solid;background:${col.accent};color:${col.onAccent}}.got .disc img{opacity:1;filter:none}
.stamps b{font-size:14px}.stamps small{font-size:12px;opacity:.85}
.cta,.codef button{min-height:48px;border:0;border-radius:999px;background:${col.accent};color:${col.onAccent};font:700 16px system-ui;padding:12px 24px;cursor:pointer;width:100%}
.cta:disabled{opacity:.5;cursor:not-allowed}
.codef label{display:block;font-weight:600;margin-bottom:6px}.codef .row{display:flex;flex-wrap:wrap;gap:8px}
.codef input{flex:1 1 200px;min-height:48px;border-radius:12px;border:2px solid ${col.accent};background:transparent;color:inherit;font:700 20px ui-monospace,monospace;letter-spacing:.2em;text-transform:uppercase;padding:0 12px;min-width:0}.codef input::placeholder{letter-spacing:normal;font:400 15px system-ui;text-transform:none;opacity:.7}
.codef button{width:auto;flex:1 1 140px}.msg{min-height:1.5em;margin:6px 0 0;font-size:14px}
.voucher{border:2px solid ${col.accent};border-radius:16px;padding:16px;text-align:center;display:flex;flex-direction:column;gap:6px}
.voucher img{width:100%;border-radius:10px;aspect-ratio:3/2;object-fit:cover}
.vt{font:700 22px Georgia,serif}.code{font:700 24px ui-monospace,monospace;letter-spacing:.12em;padding:10px;border-radius:10px;background:${col.accent};color:${col.onAccent};user-select:all}
.notice{margin:0;padding:10px 12px;border-radius:12px;border:1px solid ${col.accent};font-size:14px}.vn{font-size:14px;opacity:.9}.used{opacity:.75}.badge{font-weight:700}
.demo{position:fixed;top:8px;left:50%;transform:translateX(-50%);background:#FDE68A;color:#78350F;font:700 11px system-ui;border-radius:999px;padding:4px 12px;z-index:9}
[data-obj]{cursor:pointer;outline-offset:3px}[data-obj]:hover{outline:2px dashed ${col.accent}88}[data-sel]{outline:2px solid #6366F1!important}
@media (prefers-reduced-motion:reduce){.disc{transition:none}}
</style></head><body>${demo}<main>
${logo}${hero}
<h1${sel('title')}>${esc(fillVars(sc.title, vars))}</h1>
<p class="body"${sel('body')}>${nl(fillVars(sc.body, vars))}</p>
${stampsHtml}${voucher}${codeForm}${v.notice ? `<p class="notice" role="status">${esc(v.notice)}</p>` : ''}${cta}
</main>
<script>
(function(){
var C=${cfgJs};
function post(path,body){return fetch('/g/'+encodeURIComponent(C.token)+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})}).then(function(r){return r.json()})}
if(C.mode==='preview'){
  document.addEventListener('click',function(e){var el=e.target.closest('[data-obj]');if(el){e.preventDefault();parent.postMessage({aicsSelect:el.getAttribute('data-obj')},'*')}},true);
  document.addEventListener('submit',function(e){e.preventDefault()},true);
  return;
}
var cta=document.querySelector('.cta');
if(cta)cta.addEventListener('click',function(){var a=cta.getAttribute('data-act');
  if(a==='terms'){location.search='?s=terms';return}
  if(a==='voucher'){location.search='?s=voucher';return}
  if(a==='join'){cta.disabled=true;post('/join').then(function(r){if(r.ok)location.search='';else{cta.disabled=false;alert(r.message||'Gagal bergabung.')}});return}
  if(C.back)location.href=C.back;else history.back();
});
var f=document.getElementById('codef');
if(f)f.addEventListener('submit',function(e){e.preventDefault();var m=document.getElementById('msg');var b=f.querySelector('button');b.disabled=true;
  post('/stamp',{code:document.getElementById('code').value}).then(function(r){m.textContent=r.message||'';b.disabled=false;if(r.ok)setTimeout(function(){location.search=''},900)}).catch(function(){b.disabled=false;m.textContent='Koneksi terputus, coba lagi.'})});
})();
</script></body></html>`;
}

/** Simulated states for the editor's "Coba sebagai pelanggan" (spec §2 step 5). */
export const PREVIEW_STATES = {
  new: { label: 'Pemain baru', screen: 'welcome', stamps: 0, open: true },
  terms: { label: 'Persetujuan', screen: 'terms', stamps: 0, open: true },
  partial: { label: 'Progres sebagian', screen: 'play', stamps: 1, open: true },
  almost: { label: 'Satu lagi', screen: 'play', stamps: -1, open: true },
  success: { label: 'Berhasil', screen: 'success', stamps: 99, open: true },
  voucher: { label: 'Voucher', screen: 'voucher', stamps: 99, open: true },
  redeemed: { label: 'Sudah ditukar', screen: 'redeemed', stamps: 99, open: true },
  full: { label: 'Kuota habis', screen: 'welcome', stamps: 0, open: false },
  ended: { label: 'Masa berlaku berakhir', screen: 'ended', stamps: 2, open: false },
} as const;
export type PreviewState = keyof typeof PREVIEW_STATES;
export function previewView(cfg: PassportConfig, state: PreviewState, screenOverride: PassportScreen | null, selected: string | null, brandName: string): PageView {
  const st = PREVIEW_STATES[state] ?? PREVIEW_STATES.new;
  const target = cfg.rules.target;
  const stamps = st.stamps === -1 ? target - 1 : Math.min(target, st.stamps);
  const screen = screenOverride && (PASSPORT_SCREENS as readonly string[]).includes(screenOverride) ? screenOverride : (st.screen as PassportScreen);
  const now = new Date();
  const d = (days: number) => new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(now.getTime() + days * 86_400_000));
  const vars = {
    target, durasi: cfg.rules.durationDays, hadiah: cfg.reward.title, syarat: cfg.rules.minimumNote, jumlah: stamps,
    batas_misi: d(cfg.rules.durationDays), batas_voucher: d(cfg.reward.validDays), waktu_tukar: d(0), outlet: 'Outlet Utama',
  };
  const notice = state === 'full' ? 'Maaf, kuota peserta sudah penuh.' : null;
  return { cfg, screen, stamps, vars, voucherCode: null, open: st.open, mode: 'preview', selected, brandName, notice };
}
