// The mini-game page behind a game link on WhatsApp / Telegram / LINE
// (src/campaigns/play.ts). It reuses the widget's game renderer
// (widget-games.client.js), so every style (wheel, slot, mystery box, scratch,
// angpao) looks the same as in the web chat. Flow: GET /play/<token>/info →
// "MAIN" → POST /play/<token>/spin → the SERVER draws the prize → the card
// animates to it. /play/demo?g=<style> is a preview for admins: a local random
// draw, no token, nothing is awarded. All server text is set with textContent.
import { readFileSync } from 'node:fs';

const GAMES_JS = readFileSync(new URL('./widget-games.client.js', import.meta.url), 'utf8');

export function playPageHtml(): string {
  return `<!DOCTYPE html>
<html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<meta name="robots" content="noindex">
<title>Mini game</title>
<style>
*{box-sizing:border-box}html,body{margin:0;min-height:100%}
body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:radial-gradient(circle at 50% 0,#4338ca,#1e1b4b 70%);color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 16px;text-align:center;min-height:100vh;overflow-x:hidden}
h1{font-size:22px;margin:0 0 4px}p.d{margin:0 0 10px;color:#c7d2fe;font-size:14px;max-width:340px}
#stage{zoom:1.35;min-height:40px}#stage .ai-cs-game{box-shadow:0 14px 40px rgba(0,0,0,.45)}
@media (max-width:360px){#stage{zoom:1.15}}
#b{margin-top:22px;border:0;border-radius:999px;background:#f59e0b;color:#1e1b4b;font:800 18px system-ui;padding:14px 46px;box-shadow:0 6px 0 #b45309;cursor:pointer;animation:pulse 1.4s ease-in-out infinite}
@keyframes pulse{50%{transform:scale(1.06)}}
#b:active{transform:translateY(3px);box-shadow:0 3px 0 #b45309}#b:disabled{opacity:.55;animation:none}
.note{margin-top:16px;font-size:13.5px;color:#e0e7ff;max-width:340px;white-space:pre-line}
.back{display:none;margin-top:18px;border-radius:999px;background:#25d366;color:#fff;font:800 16px system-ui;padding:13px 34px;text-decoration:none;box-shadow:0 5px 0 #128c7e}
.back:active{transform:translateY(2px);box-shadow:0 3px 0 #128c7e}
.hint{display:none;margin-top:14px;font-size:12.5px;color:#a5b4fc}
.demo{position:fixed;top:10px;left:50%;transform:translateX(-50%);background:#fde68a;color:#78350f;font:700 11px system-ui;border-radius:999px;padding:4px 12px}
</style></head><body>
<h1 id="t">…</h1><p class="d" id="d"></p>
<div id="stage"></div>
<button id="b" disabled>MAIN</button>
<div class="note" id="n"></div>
<a class="back" id="bk" href="#" rel="noopener">Kembali ke WhatsApp</a>
<div class="hint" id="hn"></div>
<script>
(function () {
  // Shims for the widget renderer: add() puts the card on the stage.
  var log = document.getElementById('stage');
  function add(kind, text, meta, img, extra) { while (log.firstChild) log.removeChild(log.firstChild); if (extra) log.appendChild(extra); }
  function sendText() {}
  var origin = location.origin;
${GAMES_JS}
  var parts = location.pathname.split('/').filter(Boolean);
  var token = parts[1] || '';
  var demo = token === 'demo';
  var base = '/play/' + encodeURIComponent(token);
  var b = document.getElementById('b'), n = document.getElementById('n');
  var en = false, info = null;
  var bk = document.getElementById('bk'), hn = document.getElementById('hn');
  // After the result (or on a used / expired link): one tap back to the chat.
  // WhatsApp → wa.me/<company number> opens the same chat in the app; other
  // channels → a hint to close the tab (the app is still underneath).
  function backToChat() {
    if (demo) return;
    if (info && info.back) { bk.href = info.back; bk.textContent = L('Kembali ke WhatsApp', 'Back to WhatsApp'); bk.style.display = 'inline-block'; }
    hn.textContent = info && info.back ? L('Atau tutup halaman ini.', 'Or just close this page.') : L('Tutup halaman ini untuk kembali ke chat.', 'Close this page to return to the chat.');
    hn.style.display = 'block';
  }
  var ICON = { wheel: '🎡', slot: '🎰', box: '🎁', scratch: '🪙', angpao: '🧧', circuit: '💡', fishing: '🎣' };
  var VERB = { wheel: ['PUTAR', 'SPIN'], slot: ['TARIK JACKPOT', 'PULL'], box: ['BUKA KOTAK', 'OPEN A BOX'], scratch: ['AMBIL KARTU', 'GET A CARD'], angpao: ['AMBIL ANGPAO', 'GET A PACKET'], circuit: ['MAIN PUZZLE', 'PLAY'], fishing: ['MAIN MANCING', 'GO FISHING'] };
  function L(id, eng) { return en ? eng : id; }
  function plain(t) { return String(t || '').replace(/\\*\\*/g, ''); }
  function msg(t) { b.style.display = 'none'; n.textContent = t; backToChat(); }
  function play(game, text, after) {
    b.style.display = 'none';
    if (!game) { n.textContent = plain(text); backToChat(); return; } // refused (limit / RG): no animation
    showGame(game, function () { n.textContent = plain(text) + (demo ? '' : '\\n\\n' + L('Hasil ini juga sudah dikirim ke chat kamu.', 'This result was also sent to your chat.')); backToChat(); if (after) after(); });
  }
  // Puzzle Sirkuit: the puzzle IS the gate. It shows at once; only when every
  // bulb is lit does the page ask the server to draw (drawFn), then reveals.
  function puzzle(title, level, drawFn) {
    b.style.display = 'none';
    showGame({ kind: 'spin', style: 'circuit', title: title, level: level, gate: true, onSolve: function (finish) {
      drawFn(function (game, text) {
        if (!game) { n.textContent = plain(text); backToChat(); return; }
        finish(game);
        setTimeout(function () { n.textContent = plain(text) + (demo ? '' : '\\n\\n' + L('Hasil ini juga sudah dikirim ke chat kamu.', 'This result was also sent to your chat.')); backToChat(); }, 900);
      });
    } }, function () {});
  }
  function ready(i) {
    en = i.lang === 'en';
    var st = i.style || 'wheel';
    document.getElementById('t').textContent = (ICON[st] || '🎁') + ' ' + i.title;
    document.getElementById('d').textContent = i.description || '';
    b.textContent = (VERB[st] || VERB.wheel)[en ? 1 : 0];
    b.disabled = false;
  }
  if (demo) {
    var q = new URLSearchParams(location.search); var st = ICON[q.get('g')] ? q.get('g') : 'wheel';
    var segs = ['Voucher 50rb', '+20 poin', 'Free ongkir', 'Coba lagi'];
    var badge = document.createElement('div'); badge.className = 'demo'; badge.textContent = 'PREVIEW — tidak ada hadiah'; document.body.appendChild(badge);
    ready({ title: 'Preview mini game', description: 'Begini tampilan game untuk pelanggan.', style: st, lang: 'id' });
    if (st === 'circuit') {
      fetch('/play/demo/level?d=' + encodeURIComponent(q.get('d') || 'mudah')).then(function (x) { return x.json(); }).then(function (lv) {
        puzzle('Preview mini game', lv, function (cb) {
          var w = Math.floor(Math.random() * segs.length), won = w !== 3;
          cb({ kind: 'spin', style: 'circuit', segments: segs, win: w, won: won }, won ? 'Anda mendapat ' + segs[w] + '!' : 'Belum beruntung kali ini.');
        });
      });
      return;
    }
    b.onclick = function () {
      var w = Math.floor(Math.random() * segs.length), won = w !== 3;
      // MAIN LAGI once the game is over (fishing waits for two taps)
      play({ kind: 'spin', style: st, title: 'Preview mini game', segments: segs, win: w, won: won }, won ? 'Anda mendapat ' + segs[w] + '!' : 'Belum beruntung kali ini.',
        function () { b.style.display = ''; b.disabled = false; b.textContent = 'MAIN LAGI'; });
    };
    if (q.get('auto') === '1') setTimeout(function () { b.onclick(); var t = log.querySelector('.ai-cs-mbox, .ai-cs-ang, .ai-cs-game-btn'); if (t) setTimeout(function () { t.click(); }, 600); }, 400);
    return;
  }
  fetch(base + '/info').then(function (x) { return x.json(); }).then(function (i) {
    if (!i.ok) { document.getElementById('t').textContent = '🎁'; return msg('Link tidak ditemukan. Ketik nama game-nya di chat untuk link baru.'); }
    info = i; ready(i);
    if (i.state === 'used') { b.style.display = 'none'; n.textContent = i.result ? plain(i.result.text) : L('Link ini sudah dipakai.', 'This link was already used.'); backToChat(); return; }
    if (i.state === 'expired') return msg(L('Link sudah kedaluwarsa. Ketik nama game-nya lagi di chat untuk link baru.', 'This link has expired. Type the game name in the chat again for a new one.'));
    if (i.state === 'ended') return msg(L('Campaign ini sudah berakhir.', 'This campaign has ended.'));
    if (i.style === 'circuit' && i.level) puzzle(i.title, i.level, function (cb) {
      fetch(base + '/spin', { method: 'POST' }).then(function (x) { return x.json(); }).then(function (res) {
        if (!res.ok) return msg(res.reason || L('Tidak bisa dimainkan sekarang.', 'Cannot play right now.'));
        cb(res.game || null, res.text);
      }).catch(function () { msg(L('Koneksi gagal. Buka lagi link-nya.', 'Connection failed. Open the link again.')); });
    });
  }).catch(function () { msg('Gagal memuat. Coba buka lagi link-nya.'); });
  b.onclick = function () {
    b.disabled = true;
    fetch(base + '/spin', { method: 'POST' }).then(function (x) { return x.json(); }).then(function (res) {
      if (!res.ok) return msg(res.reason || L('Tidak bisa dimainkan sekarang.', 'Cannot play right now.'));
      play(res.game || null, res.text);
    }).catch(function () { b.disabled = false; n.textContent = L('Koneksi gagal, coba lagi.', 'Connection failed, try again.'); });
  };
})();
</script></body></html>`;
}
