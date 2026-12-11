// Server monitoring page (owner request 2026-11-03): CPU, memory and storage
// of this server at https://dash-chat.96ghq.com/monitoring (nginx sends
// /monitoring to this API, not to the Next dashboard).
//
// Only the owner: a password of its own (bcrypt hash in MONITOR_PASSWORD_HASH,
// never the dashboard login) and an HMAC-signed cookie scoped to /monitoring.
// Guard context: protects server details from anyone with a dashboard login.
// False trigger: the owner forgets the password — a new one is set by
// replacing the hash in .env. Lockout: 5 wrong passwords per IP (20 overall)
// in 15 min → 429 until the window passes. Either env var unset → 404 (staging).
import os from 'node:os';
import { statfsSync, readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHmac, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../config/env.js';

const COOKIE = 'aics_monitor';
const SESSION_MS = 12 * 3600_000;
const SAMPLE_MS = 10_000;
const HISTORY_POINTS = 6 * 360; // 6 h at 10 s

export interface Sample { t: number; cpu: number; mem: number; disk: number }
export interface Snapshot {
  at: string; host: string; uptimeSec: number; cores: number; load: [number, number, number];
  cpuPct: number; mem: { totalB: number; usedB: number; availableB: number; pct: number };
  swap: { totalB: number; usedB: number; pct: number };
  disk: { mount: string; totalB: number; usedB: number; freeB: number; pct: number };
  top: Array<{ pid: number; user: string; cpuPct: number; memPct: number; rssB: number; command: string }>;
  history: Sample[];
}

// ── Readings ────────────────────────────────────────────────────────────────
/** CPU busy share between two /proc/stat "cpu" lines (0–100). */
export function cpuBusyPct(prev: number[], cur: number[]): number {
  const idle = (v: number[]) => (v[3] ?? 0) + (v[4] ?? 0); // idle + iowait
  const total = (v: number[]) => v.reduce((a, b) => a + b, 0);
  const dt = total(cur) - total(prev);
  if (dt <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round(((dt - (idle(cur) - idle(prev))) / dt) * 1000) / 10));
}
function readCpuLine(): number[] {
  const line = readFileSync('/proc/stat', 'utf8').split('\n')[0] ?? '';
  return line.trim().split(/\s+/).slice(1, 9).map(Number);
}
/** MemTotal / MemAvailable / Swap from /proc/meminfo text, in bytes. */
export function parseMeminfo(text: string): { totalB: number; availableB: number; swapTotalB: number; swapFreeB: number } {
  const kb = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0) * 1024;
  return { totalB: kb('MemTotal'), availableB: kb('MemAvailable'), swapTotalB: kb('SwapTotal'), swapFreeB: kb('SwapFree') };
}
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
function readMem() {
  const m = parseMeminfo(readFileSync('/proc/meminfo', 'utf8'));
  const usedB = m.totalB - m.availableB;
  const swapUsed = m.swapTotalB - m.swapFreeB;
  return { mem: { totalB: m.totalB, usedB, availableB: m.availableB, pct: pct(usedB, m.totalB) }, swap: { totalB: m.swapTotalB, usedB: swapUsed, pct: pct(swapUsed, m.swapTotalB) } };
}
function readDisk(mount = '/') {
  const s = statfsSync(mount);
  const totalB = s.blocks * s.bsize;
  const freeB = s.bavail * s.bsize; // what non-root users can still write
  const usedB = (s.blocks - s.bfree) * s.bsize;
  return { mount, totalB, usedB, freeB, pct: pct(usedB, usedB + freeB) }; // same % as `df`
}
const execFileP = promisify(execFile);
/** "node --require x /opt/aics/src/index.ts" → "node index.ts". Arguments can
 *  carry secrets (tokens on a command line), so only the program and its first
 *  non-flag argument are shown, each cut to its file name. */
export function processLabel(args: string): string {
  const words = args.trim().split(/\s+/);
  const prog = (words[0] ?? '').replace(/^.*\//, '');
  if (/^(postgres|chrome|chrome-headless-shell|nginx|next-server)/.test(prog) || prog.endsWith(':')) return [prog, ...words.slice(1, 2).filter((w) => !w.startsWith('-'))].join(' ').slice(0, 60);
  let first = '';
  for (let i = 1; i < words.length; i++) {
    const w = words[i]!;
    if (w.startsWith('-')) { if (/^--(require|import|loader|r)$/.test(w) || w === '-r') i++; continue; }
    first = w.replace(/^.*\//, ''); break;
  }
  return `${prog}${first ? ' ' + first : ''}`.slice(0, 60);
}
async function topProcesses(): Promise<Snapshot['top']> {
  try {
    const { stdout } = await execFileP('ps', ['-eo', 'pid=,user=,pcpu=,pmem=,rss=,args=', '--sort=-pcpu'], { timeout: 3000, maxBuffer: 2_000_000 });
    return stdout.split('\n').filter(Boolean).map((l) => {
      const m = /^\s*(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(.*)$/.exec(l);
      return { pid: Number(m?.[1]), user: m?.[2] ?? '', cpuPct: Number(m?.[3]), memPct: Number(m?.[4]), rssB: Number(m?.[5]) * 1024, command: processLabel(m?.[6] ?? '') };
    }).filter((p) => p.pid && !/^ps\b/.test(p.command)).slice(0, 8);
  } catch { return []; }
}

// ── Sampler (history for the charts) ──────────────────────────────────────
const history: Sample[] = [];
let lastCpu: number[] | null = null;
let lastCpuPct = 0;
let sampler: NodeJS.Timeout | null = null;
function sample(): void {
  try {
    const cur = readCpuLine();
    if (lastCpu) lastCpuPct = cpuBusyPct(lastCpu, cur);
    lastCpu = cur;
    history.push({ t: Date.now(), cpu: lastCpuPct, mem: readMem().mem.pct, disk: readDisk().pct });
    if (history.length > HISTORY_POINTS) history.splice(0, history.length - HISTORY_POINTS);
  } catch { /* /proc missing (not Linux) — the page shows what it can */ }
}

async function snapshot(): Promise<Snapshot> {
  const { mem, swap } = readMem();
  const load = os.loadavg().map((x) => Math.round(x * 100) / 100) as [number, number, number];
  return { at: new Date().toISOString(), host: os.hostname(), uptimeSec: Math.round(os.uptime()), cores: os.cpus().length, load, cpuPct: lastCpuPct, mem, swap, disk: readDisk(), top: await topProcesses(), history };
}

// ── Auth ────────────────────────────────────────────────────────────────────
export function signMonitorToken(secret: string, expMs: number): string {
  const p = String(expMs);
  return `${p}.${createHmac('sha256', secret).update(`monitor:${p}`).digest('base64url')}`;
}
export function verifyMonitorToken(secret: string, token: string | undefined, now = Date.now()): boolean {
  const [p, sig] = (token ?? '').split('.');
  if (!p || !sig || !/^\d+$/.test(p) || Number(p) < now) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(`monitor:${p}`).digest('base64url'));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}
function cookieOf(req: FastifyRequest): string | undefined {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
  return undefined;
}
const FAIL_WINDOW_MS = 15 * 60_000;
const fails: Array<{ ip: string; at: number }> = [];
function lockedOut(ip: string, now = Date.now()): boolean {
  while (fails.length && fails[0]!.at < now - FAIL_WINDOW_MS) fails.shift();
  return fails.filter((f) => f.ip === ip).length >= 5 || fails.length >= 20;
}

export function registerMonitoring(app: FastifyInstance): void {
  const cfg = () => { const e = env(); return e.MONITOR_PASSWORD_HASH && e.MONITOR_SESSION_SECRET ? { hash: e.MONITOR_PASSWORD_HASH, secret: e.MONITOR_SESSION_SECRET } : null; };
  if (cfg() && !sampler) { sample(); sampler = setInterval(sample, SAMPLE_MS); sampler.unref(); }
  const ipOf = (req: FastifyRequest) => String(req.headers['x-real-ip'] ?? req.ip);
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex, nofollow').header('X-Frame-Options', 'DENY');

  app.get('/monitoring', async (_req, reply) => {
    if (!cfg()) return reply.code(404).send('Not found');
    return noStore(reply).type('text/html; charset=utf-8').send(MONITOR_HTML);
  });
  app.post<{ Body: { password?: string } }>('/monitoring/login', async (req, reply) => {
    const c = cfg(); if (!c) return reply.code(404).send({ ok: false });
    noStore(reply);
    const ip = ipOf(req);
    if (lockedOut(ip)) return reply.code(429).send({ ok: false, reason: 'Too many attempts. Try again in 15 minutes.' });
    const pw = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!pw || pw.length > 200 || !(await bcrypt.compare(pw, c.hash))) {
      fails.push({ ip, at: Date.now() });
      req.log.warn({ ip }, 'monitoring: wrong password');
      return reply.code(401).send({ ok: false, reason: 'Wrong password.' });
    }
    const token = signMonitorToken(c.secret, Date.now() + SESSION_MS);
    reply.header('set-cookie', `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Strict; Path=/monitoring; Max-Age=${SESSION_MS / 1000}`);
    return { ok: true };
  });
  app.post('/monitoring/logout', async (_req, reply) => {
    noStore(reply).header('set-cookie', `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/monitoring; Max-Age=0`);
    return { ok: true };
  });
  app.get('/monitoring/api/stats', async (req, reply) => {
    const c = cfg(); if (!c) return reply.code(404).send({ ok: false });
    noStore(reply);
    if (!verifyMonitorToken(c.secret, cookieOf(req))) return reply.code(401).send({ ok: false });
    return { ok: true, stats: await snapshot() };
  });
}

// ── Page ────────────────────────────────────────────────────────────────────
// Self-contained (no external scripts). Three single-series line charts on a
// fixed 0–100 % axis, one hue each, hover tooltip; status words + colour on the
// tiles (OK < 80 % ≤ High < 90 % ≤ Critical), never colour alone.
const MONITOR_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Server Monitoring</title>
<style>
:root{--bg:#f4f6fb;--card:#fff;--line:#e3e8f0;--ink:#0f172a;--ink2:#475569;--ink3:#94a3b8;--grid:#eef2f7;
--cpu:#4f46e5;--mem:#0891b2;--disk:#b45309;--ok:#047857;--okbg:#ecfdf5;--warn:#b45309;--warnbg:#fffbeb;--crit:#be123c;--critbg:#fff1f2;--accent:#4f46e5}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#0b1020;--card:#121a2e;--line:#22304d;--ink:#e2e8f0;--ink2:#a5b4cb;--ink3:#64748b;--grid:#1b2640;
--cpu:#a5b4fc;--mem:#67e8f9;--disk:#fcd34d;--ok:#6ee7b7;--okbg:#06281f;--warn:#fcd34d;--warnbg:#2b2106;--crit:#fda4af;--critbg:#2d0b14;--accent:#818cf8}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
.wrap{max-width:1100px;margin:0 auto;padding:20px 16px 40px}
header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin-bottom:16px}
h1{font-size:20px;margin:0}.sub{color:var(--ink3);font-size:12px}
button{font:inherit;cursor:pointer;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--ink2);padding:6px 12px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px}
.label{font-size:12px;color:var(--ink2);display:flex;justify-content:space-between;align-items:center;gap:8px}
.big{font-size:30px;font-weight:700;font-variant-numeric:tabular-nums;margin-top:4px}.detail{font-size:12px;color:var(--ink3);margin-top:2px}
.bar{height:8px;border-radius:4px;background:var(--grid);margin-top:10px;overflow:hidden}.bar>div{height:100%;border-radius:4px}
.badge{font-size:11px;font-weight:600;border-radius:999px;padding:1px 8px}
.ok{color:var(--ok);background:var(--okbg)}.warn{color:var(--warn);background:var(--warnbg)}.crit{color:var(--crit);background:var(--critbg)}
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px;margin-top:12px}
.chart{position:relative;margin-top:8px}.chart svg{display:block;width:100%;height:150px}
.tip{position:absolute;pointer-events:none;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:4px 8px;font-size:12px;box-shadow:0 6px 20px rgba(0,0,0,.12);display:none;white-space:nowrap}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}th{font-size:11px;color:var(--ink3);text-transform:uppercase;letter-spacing:.04em;font-weight:600}
td.n{text-align:right;font-variant-numeric:tabular-nums}.scroll{overflow-x:auto}
.login{max-width:340px;margin:12vh auto 0}.login input{width:100%;font:inherit;padding:10px 12px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--ink);margin:10px 0}
.login button{width:100%;background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600;padding:10px}.err{color:var(--crit);font-size:13px;min-height:18px}
.hidden{display:none}
</style></head><body>
<div id="login" class="login card hidden">
  <h1>Server Monitoring</h1><div class="sub">Owner only</div>
  <form id="lf"><input id="pw" type="password" autocomplete="current-password" placeholder="Password" required><button type="submit">Sign in</button></form>
  <div id="lerr" class="err"></div>
</div>
<div id="app" class="wrap hidden">
  <header><div><h1>Server Monitoring</h1><div class="sub" id="meta">Loading…</div></div>
    <div><span class="sub" id="upd"></span> <button id="out" type="button">Sign out</button></div></header>
  <div class="tiles">
    <div class="card"><div class="label">CPU <span id="cpuB" class="badge"></span></div><div class="big" id="cpuV">–</div><div class="detail" id="cpuD"></div><div class="bar"><div id="cpuBar" style="background:var(--cpu)"></div></div></div>
    <div class="card"><div class="label">Memory <span id="memB" class="badge"></span></div><div class="big" id="memV">–</div><div class="detail" id="memD"></div><div class="bar"><div id="memBar" style="background:var(--mem)"></div></div></div>
    <div class="card"><div class="label">Storage (/) <span id="diskB" class="badge"></span></div><div class="big" id="diskV">–</div><div class="detail" id="diskD"></div><div class="bar"><div id="diskBar" style="background:var(--disk)"></div></div></div>
  </div>
  <div class="charts">
    <div class="card"><div class="label"><span>CPU usage · last <span class="span"></span></span></div><div class="chart" id="cCpu"></div></div>
    <div class="card"><div class="label"><span>Memory usage · last <span class="span"></span></span></div><div class="chart" id="cMem"></div></div>
    <div class="card"><div class="label"><span>Storage usage · last <span class="span"></span></span></div><div class="chart" id="cDisk"></div></div>
  </div>
  <div class="card" style="margin-top:12px"><div class="label">Top processes (by CPU)</div>
    <div class="scroll"><table><thead><tr><th>Process</th><th>User</th><th class="n">CPU %</th><th class="n">Mem %</th><th class="n">Memory</th><th class="n">PID</th></tr></thead><tbody id="top"></tbody></table></div></div>
</div>
<script>
(function(){
  var $=function(id){return document.getElementById(id)};
  function gb(b){return b>=1073741824?(b/1073741824).toFixed(1)+' GB':(b/1048576).toFixed(0)+' MB'}
  function dur(s){var d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60);return (d?d+'d ':'')+h+'h '+m+'m'}
  function status(p){return p>=90?['Critical','crit']:p>=80?['High','warn']:['OK','ok']}
  function esc(s){return String(s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
  function tile(k,p,v,d){var s=status(p);$(k+'V').textContent=v;$(k+'D').textContent=d;$(k+'B').textContent=s[0];$(k+'B').className='badge '+s[1];$(k+'Bar').style.width=Math.min(100,p)+'%'}
  function hm(t){return new Date(t).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}
  function chart(el,hist,key,color,name){
    var W=Math.max(200,el.clientWidth||600),H=150,L=36,R=8,T=8,B=20,n=hist.length;
    var x=function(i){return L+(n<2?0:i*(W-L-R)/(n-1))},y=function(v){return T+(100-v)*(H-T-B)/100};
    var g='';[0,25,50,75,100].forEach(function(v){g+='<line x1="'+L+'" x2="'+(W-R)+'" y1="'+y(v)+'" y2="'+y(v)+'" stroke="var(--grid)"/><text x="'+(L-6)+'" y="'+(y(v)+4)+'" text-anchor="end"  font-size="11" fill="var(--ink3)">'+v+'%</text>'});
    var d='';hist.forEach(function(h,i){d+=(i?'L':'M')+x(i).toFixed(1)+' '+y(h[key]).toFixed(1)});
    var lab=n?'<text x="'+L+'" y="'+(H-4)+'" font-size="11" fill="var(--ink3)">'+hm(hist[0].t)+'</text><text x="'+(W-R)+'" y="'+(H-4)+'" text-anchor="end" font-size="11" fill="var(--ink3)">'+hm(hist[n-1].t)+'</text>':'';
    el.innerHTML='<svg viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+name+' over time">'+g+lab+'<path d="'+d+'" fill="none" stroke="'+color+'" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/><line class="xh" y1="'+T+'" y2="'+(H-B)+'" stroke="var(--ink3)" stroke-dasharray="3 3" visibility="hidden" vector-effect="non-scaling-stroke"/></svg><div class="tip"></div>';
    var svg=el.querySelector('svg'),tip=el.querySelector('.tip'),xh=el.querySelector('.xh');
    el.onmousemove=function(e){if(!n)return;var r=svg.getBoundingClientRect(),px=(e.clientX-r.left)/r.width*W,i=Math.max(0,Math.min(n-1,Math.round((px-L)/((W-L-R)/Math.max(1,n-1)))));
      xh.setAttribute('x1',x(i));xh.setAttribute('x2',x(i));xh.setAttribute('visibility','visible');
      tip.style.display='block';tip.innerHTML=hm(hist[i].t)+' · <b>'+hist[i][key]+'%</b> '+name;
      var left=e.clientX-el.getBoundingClientRect().left+12;tip.style.left=Math.min(left,el.clientWidth-tip.offsetWidth)+'px';tip.style.top='4px'};
    el.onmouseleave=function(){tip.style.display='none';xh.setAttribute('visibility','hidden')};
  }
  function render(s){
    $('meta').textContent=s.host+' · '+s.cores+' CPU cores · up '+dur(s.uptimeSec);
    $('upd').textContent='Updated '+new Date(s.at).toLocaleTimeString();
    tile('cpu',s.cpuPct,s.cpuPct+'%','Load '+s.load.join(' / ')+' (1 / 5 / 15 min)');
    tile('mem',s.mem.pct,s.mem.pct+'%',gb(s.mem.usedB)+' used of '+gb(s.mem.totalB)+' · '+gb(s.mem.availableB)+' free'+(s.swap.totalB?' · swap '+s.swap.pct+'%':''));
    tile('disk',s.disk.pct,s.disk.pct+'%',gb(s.disk.usedB)+' used of '+gb(s.disk.usedB+s.disk.freeB)+' · '+gb(s.disk.freeB)+' free');
    var h=s.history,mins=h.length>1?Math.round((h[h.length-1].t-h[0].t)/60000):0;
    [].forEach.call(document.querySelectorAll('.span'),function(e){e.textContent=mins>=60?(mins/60).toFixed(1)+' h':mins+' min'});
    chart($('cCpu'),h,'cpu','var(--cpu)','CPU');chart($('cMem'),h,'mem','var(--mem)','memory');chart($('cDisk'),h,'disk','var(--disk)','storage');
    $('top').innerHTML=s.top.map(function(p){return '<tr><td>'+esc(p.command)+'</td><td>'+esc(p.user)+'</td><td class="n">'+p.cpuPct+'</td><td class="n">'+p.memPct+'</td><td class="n">'+gb(p.rssB)+'</td><td class="n">'+p.pid+'</td></tr>'}).join('');
  }
  var timer=null;
  function show(which){$('login').classList.toggle('hidden',which!=='login');$('app').classList.toggle('hidden',which!=='app')}
  function load(){fetch('/monitoring/api/stats',{credentials:'same-origin',cache:'no-store'}).then(function(r){
      if(r.status===401){clearInterval(timer);timer=null;show('login');$('pw').focus();return null}return r.json()})
    .then(function(j){if(j&&j.ok){show('app');render(j.stats);if(!timer)timer=setInterval(load,10000)}})
    .catch(function(){$('upd').textContent='Connection problem — retrying…'})}
  $('lf').onsubmit=function(e){e.preventDefault();$('lerr').textContent='';
    fetch('/monitoring/login',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({password:$('pw').value})})
      .then(function(r){return r.json().then(function(j){return [r.status,j]})}).then(function(x){if(x[1].ok){$('pw').value='';load()}else $('lerr').textContent=x[1].reason||'Sign in failed.'})
      .catch(function(){$('lerr').textContent='Connection problem.'})};
  $('out').onclick=function(){fetch('/monitoring/logout',{method:'POST',credentials:'same-origin'}).then(function(){clearInterval(timer);timer=null;show('login')})};
  load();
})();
</script></body></html>`;
