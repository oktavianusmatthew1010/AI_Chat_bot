  // ── Campaign games in the chat (owner 2026-12-03: "game animasi muncul di
  // chat bot"). Inlined into chatbotPluginJs (src/server.ts) inside its IIFE:
  // uses add() and sendText() from that scope. The RESULT is decided by the
  // server (src/campaigns/engine.ts) before the card is drawn — the animation
  // only travels to it. Every label is set with textContent (never innerHTML).
  var gameCss = document.createElement('style');
  gameCss.textContent = [
    '.ai-cs-game{position:relative;overflow:hidden;margin-top:6px;border-radius:14px;background:linear-gradient(160deg,#1e1b4b,#312e81);color:#fff;padding:12px 12px 14px;width:236px;box-sizing:border-box;font-family:system-ui,sans-serif}',
    '.ai-cs-game h4{margin:0 0 8px;font:800 13px system-ui;letter-spacing:.2px;text-align:center}',
    '.ai-cs-wheel-wrap{position:relative;width:200px;height:200px;margin:6px auto 2px}',
    '.ai-cs-wheel{position:absolute;inset:0;border-radius:50%;border:5px solid #fde68a;box-shadow:0 0 0 3px #f59e0b,0 6px 18px rgba(0,0,0,.35);transition:transform 4.2s cubic-bezier(.12,.7,.08,1)}',
    '.ai-cs-wheel span{position:absolute;left:50%;top:50%;width:76px;margin-left:-38px;margin-top:-7px;text-align:center;font:700 9.5px/14px system-ui;color:#fff;text-shadow:0 1px 2px rgba(0,0,0,.45);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.ai-cs-wheel-hub{position:absolute;left:50%;top:50%;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;background:#fde68a;border:3px solid #f59e0b;display:flex;align-items:center;justify-content:center;font-size:15px;z-index:2}',
    '.ai-cs-wheel-pin{position:absolute;left:50%;top:-10px;margin-left:-11px;width:0;height:0;border-left:11px solid transparent;border-right:11px solid transparent;border-top:22px solid #ef4444;filter:drop-shadow(0 2px 2px rgba(0,0,0,.4));z-index:3}',
    '.ai-cs-game-res{margin-top:8px;text-align:center;font:800 14px system-ui;min-height:18px;opacity:0;transform:scale(.6);transition:all .35s cubic-bezier(.2,1.6,.4,1)}.ai-cs-game-res.show{opacity:1;transform:scale(1)}',
    '.ai-cs-scratch{position:relative;height:96px;border-radius:12px;background:#fff;color:#1e1b4b;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:6px}',
    '.ai-cs-scratch b{font:900 18px/1.2 ui-monospace,monospace;letter-spacing:.5px;word-break:break-all}.ai-cs-scratch small{font:600 11px system-ui;color:#6366f1;margin-top:4px}',
    '.ai-cs-scratch canvas{position:absolute;inset:0;width:100%;height:100%;border-radius:12px;cursor:grab;touch-action:none}',
    '.ai-cs-game-btn{display:block;margin:9px auto 0;border:0;border-radius:999px;background:#f59e0b;color:#1e1b4b;font:800 12px system-ui;padding:7px 16px;cursor:pointer}.ai-cs-game-btn:disabled{opacity:.5;cursor:default}',
    '.ai-cs-cal{display:grid;grid-template-columns:repeat(7,1fr);gap:5px}',
    '.ai-cs-cal div{position:relative;aspect-ratio:1/1;border-radius:9px;background:rgba(255,255,255,.12);display:flex;flex-direction:column;align-items:center;justify-content:center;font:700 10px system-ui;color:#c7d2fe}',
    '.ai-cs-cal div i{font-style:normal;font-size:13px;line-height:1}',
    '.ai-cs-cal .done{background:#10b981;color:#fff}.ai-cs-cal .now{background:#f59e0b;color:#1e1b4b;animation:aiCsPop .7s cubic-bezier(.2,1.8,.4,1)}.ai-cs-cal .gift{outline:2px dashed #fde68a;outline-offset:-3px}',
    '@keyframes aiCsPop{0%{transform:scale(.3) rotate(-20deg)}70%{transform:scale(1.18)}100%{transform:scale(1)}}',
    '.ai-cs-streak{margin-top:8px;text-align:center;font:800 13px system-ui}.ai-cs-streak em{font-style:normal;display:inline-block;animation:aiCsFlame 1s ease-in-out infinite alternate}',
    '@keyframes aiCsFlame{from{transform:scale(1) rotate(-6deg)}to{transform:scale(1.25) rotate(6deg)}}',
    '.ai-cs-quiz-q{font:700 12.5px/1.35 system-ui;margin-bottom:8px}.ai-cs-quiz-n{font:600 10.5px system-ui;color:#a5b4fc;margin-bottom:4px}',
    '.ai-cs-quiz-o{display:block;width:100%;text-align:left;margin-top:6px;border:0;border-radius:10px;background:rgba(255,255,255,.14);color:#fff;font:600 12px system-ui;padding:8px 10px;cursor:pointer;transition:background .2s,transform .15s}',
    '.ai-cs-quiz-o:hover{background:rgba(255,255,255,.24)}.ai-cs-quiz-o.picked{background:#f59e0b;color:#1e1b4b;transform:scale(1.03)}.ai-cs-quiz-o:disabled{cursor:default}',
    '.ai-cs-confetti{position:absolute;top:-10px;width:7px;height:11px;border-radius:2px;animation:aiCsFall 1.8s ease-in forwards;pointer-events:none}',
    '@keyframes aiCsFall{to{transform:translateY(330px) rotate(540deg);opacity:.2}}',
    // slot
    '.ai-cs-slot{position:relative;margin:4px auto 0;padding:10px 8px;border-radius:14px;background:linear-gradient(180deg,#7c2d12,#451a03);border:3px solid #fbbf24;box-shadow:inset 0 0 12px rgba(0,0,0,.6)}',
    '.ai-cs-slot.lit{animation:aiCsLights .35s steps(2) infinite}@keyframes aiCsLights{0%{border-color:#fbbf24}100%{border-color:#fef3c7}}',
    '.ai-cs-reels{display:flex;gap:6px;justify-content:center}',
    '.ai-cs-reel{width:58px;height:62px;overflow:hidden;border-radius:9px;background:linear-gradient(180deg,#e5e7eb,#fff 30%,#fff 70%,#e5e7eb);box-shadow:inset 0 3px 6px rgba(0,0,0,.35)}',
    '.ai-cs-strip{display:flex;flex-direction:column;will-change:transform}',
    '.ai-cs-strip b{display:flex;height:62px;align-items:center;justify-content:center;font-size:32px;line-height:1}',
    '.ai-cs-slot-line{position:absolute;left:6px;right:6px;top:50%;height:2px;margin-top:-1px;background:rgba(239,68,68,.55);pointer-events:none}',
    '.ai-cs-legend{display:flex;flex-wrap:wrap;gap:4px;justify-content:center;margin-top:8px}.ai-cs-legend span{font:600 10px system-ui;background:rgba(255,255,255,.14);border-radius:999px;padding:2px 7px}',
    // mystery box
    '.ai-cs-boxes{display:flex;gap:10px;justify-content:center;margin:14px 0 4px;perspective:400px}',
    '.ai-cs-mbox{position:relative;width:58px;height:54px;cursor:pointer;transition:transform .25s,opacity .4s}.ai-cs-mbox:hover{transform:translateY(-4px)}',
    '.ai-cs-mbox .bd{position:absolute;left:4px;right:4px;bottom:0;height:38px;border-radius:4px;background:var(--c);box-shadow:inset 0 -6px 0 rgba(0,0,0,.18)}',
    '.ai-cs-mbox .ld{position:absolute;left:0;right:0;top:6px;height:14px;border-radius:4px;background:var(--c);filter:brightness(1.15);box-shadow:0 2px 0 rgba(0,0,0,.2);transition:transform .6s cubic-bezier(.3,1.6,.5,1)}',
    '.ai-cs-mbox .rb{position:absolute;left:50%;top:6px;bottom:0;width:9px;margin-left:-4.5px;background:#fde68a}',
    '.ai-cs-mbox .bw{position:absolute;left:50%;top:-6px;margin-left:-11px;font-size:18px;line-height:1;transition:transform .6s}',
    '.ai-cs-mbox.shake{animation:aiCsShake .5s ease-in-out 2}@keyframes aiCsShake{0%,100%{transform:rotate(0)}25%{transform:rotate(-9deg)}75%{transform:rotate(9deg)}}',
    '.ai-cs-mbox.open .ld{transform:translateY(-30px) rotate(-25deg)}.ai-cs-mbox.open .bw{transform:translateY(-34px) rotate(-25deg)}',
    '.ai-cs-mbox.dim{opacity:.25;pointer-events:none}.ai-cs-boxes.done .ai-cs-mbox{pointer-events:none}',
    '.ai-cs-pop{position:absolute;left:50%;bottom:30px;transform:translate(-50%,0) scale(.2);opacity:0;white-space:nowrap;font:800 11px system-ui;background:#fff;color:#1e1b4b;border-radius:999px;padding:3px 8px;box-shadow:0 0 14px #fde68a;transition:all .5s cubic-bezier(.2,1.6,.4,1) .25s;z-index:2}',
    '.ai-cs-mbox.open .ai-cs-pop{transform:translate(-50%,-34px) scale(1);opacity:1}',
    '.ai-cs-hint{text-align:center;font:600 11px system-ui;color:#c7d2fe;animation:aiCsBlink 1.2s ease-in-out infinite}@keyframes aiCsBlink{50%{opacity:.4}}',
    // angpao
    '.ai-cs-ang{position:relative;width:120px;height:150px;margin:8px auto 4px;cursor:pointer;perspective:500px}',
    '.ai-cs-ang .env{position:absolute;inset:0;border-radius:10px;background:linear-gradient(160deg,#ef4444,#b91c1c);box-shadow:0 8px 18px rgba(0,0,0,.4);z-index:2}',
    '.ai-cs-ang .flap{position:absolute;left:0;right:0;top:0;height:56px;border-radius:10px 10px 50% 50%;background:linear-gradient(180deg,#dc2626,#991b1b);transform-origin:top;transition:transform .6s;z-index:4;box-shadow:0 3px 4px rgba(0,0,0,.25)}',
    '.ai-cs-ang .seal{position:absolute;left:50%;top:38px;width:38px;height:38px;margin-left:-19px;border-radius:50%;background:radial-gradient(circle at 35% 35%,#fef3c7,#f59e0b);color:#b91c1c;font:900 18px/38px serif;text-align:center;z-index:5;box-shadow:0 2px 4px rgba(0,0,0,.35);transition:opacity .3s}',
    '.ai-cs-ang .paper{position:absolute;left:12px;right:12px;top:14px;height:110px;border-radius:6px;background:#fffbeb;color:#991b1b;z-index:3;display:flex;align-items:center;justify-content:center;text-align:center;padding:6px;font:800 13px/1.25 system-ui;transition:transform .7s cubic-bezier(.2,1.3,.4,1) .35s}',
    '.ai-cs-ang.shake{animation:aiCsShake .45s ease-in-out 2}',
    '.ai-cs-ang.open .flap{transform:rotateX(180deg);z-index:1}.ai-cs-ang.open .seal{opacity:0}.ai-cs-ang.open .paper{transform:translateY(-78px);z-index:6}',
    '.ai-cs-circ{display:grid;gap:0;margin:4px auto 2px;width:212px;height:212px;border-radius:10px;background:#0f172a;padding:0;overflow:hidden;box-shadow:inset 0 0 0 2px rgba(253,230,138,.35)}',
    '.ai-cs-circ div{position:relative;touch-action:manipulation}.ai-cs-circ div.r{cursor:pointer}',
    '.ai-cs-circ img{position:absolute;inset:0;width:100%;height:100%;transition:transform .16s ease-out,filter .2s;-webkit-user-drag:none;user-select:none;pointer-events:none}',
    '.ai-cs-circ div.p img{filter:drop-shadow(0 0 4px #fde047) brightness(1.12)}',
    '.ai-cs-circ.done{box-shadow:inset 0 0 0 2px #fde047,0 0 18px rgba(253,224,71,.55)}',
    '.ai-cs-circ-bar{display:flex;justify-content:space-between;align-items:center;margin-top:6px;font:600 11px system-ui;color:#c7d2fe}',
    '.ai-cs-circ-bar button{border:0;background:none;color:#fde68a;font:700 11px system-ui;cursor:pointer;padding:2px 0}'
  ].join('');
  document.head.appendChild(gameCss);

  var GAME_COLORS = ['#6366f1', '#f59e0b', '#10b981', '#ef4444', '#0ea5e9', '#a855f7', '#f97316', '#14b8a6'];
  function gEl(tag, cls, text) { var x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; }
  function gameCard(title) { var c = gEl('div', 'ai-cs-game'); c.appendChild(gEl('h4', null, title || '')); return c; }
  function confetti(card) {
    for (var i = 0; i < 36; i++) {
      var p = gEl('span', 'ai-cs-confetti');
      p.style.left = Math.random() * 100 + '%';
      p.style.background = GAME_COLORS[i % GAME_COLORS.length];
      p.style.animationDelay = (Math.random() * 0.5) + 's';
      card.appendChild(p);
    }
  }
  function scrollLog() { try { log.scrollTop = log.scrollHeight; } catch (e) { /* no log */ } }

  // Spin wheel: segments = prize labels, win = the server's result index.
  function spinWheelCard(g, done) {
    var card = gameCard('🎡 ' + g.title);
    var wrap = gEl('div', 'ai-cs-wheel-wrap'); var wheel = gEl('div', 'ai-cs-wheel');
    var segs = (g.segments && g.segments.length ? g.segments : ['🎁']); var n = segs.length; var step = 360 / n;
    var stops = segs.map(function (_, i) { return GAME_COLORS[i % GAME_COLORS.length] + ' ' + (i * step) + 'deg ' + ((i + 1) * step) + 'deg'; });
    wheel.style.background = 'conic-gradient(' + stops.join(',') + ')';
    segs.forEach(function (label, i) {
      var s = gEl('span', null, String(label).slice(0, 14));
      s.style.transform = 'rotate(' + ((i + 0.5) * step) + 'deg) translateY(-58px)';
      wheel.appendChild(s);
    });
    wrap.appendChild(gEl('div', 'ai-cs-wheel-pin')); wrap.appendChild(wheel); wrap.appendChild(gEl('div', 'ai-cs-wheel-hub', '★'));
    card.appendChild(wrap);
    var res = gEl('div', 'ai-cs-game-res', ''); card.appendChild(res);
    add('bot', null, null, null, card); scrollLog();
    var win = Math.max(0, Math.min(n - 1, Number(g.win) || 0));
    var jitter = (Math.random() - 0.5) * step * 0.6;
    var target = 360 * 6 + (360 - ((win + 0.5) * step)) + jitter;
    var finished = false;
    function finish() {
      if (finished) return; finished = true;
      res.textContent = g.won ? '🎉 ' + segs[win] : '🍀 ' + segs[win];
      res.classList.add('show');
      if (g.won) confetti(card);
      setTimeout(function () { if (done) done(); scrollLog(); }, 650);
    }
    setTimeout(function () { wheel.style.transform = 'rotate(' + target + 'deg)'; }, 350);
    wheel.addEventListener('transitionend', finish);
    setTimeout(finish, 5200); // reduced-motion / no transition fallback
  }

  var SLOT_SYMBOLS = ['💎', '🍒', '⭐', '🔔', '👑', '🍋', '🍀', '💰'];
  // Jackpot slot: 3 reels; three of the same symbol = that prize. The server
  // already drew it — a "lost" draw lands on three different symbols.
  function slotCard(g, done) {
    var card = gameCard('🎰 ' + g.title);
    var segs = (g.segments && g.segments.length ? g.segments : ['🎁']);
    var n = segs.length, win = Math.max(0, Math.min(n - 1, Number(g.win) || 0));
    var sym = function (i) { return SLOT_SYMBOLS[i % SLOT_SYMBOLS.length]; };
    var box = gEl('div', 'ai-cs-slot'); var reels = gEl('div', 'ai-cs-reels'); box.appendChild(reels); box.appendChild(gEl('div', 'ai-cs-slot-line'));
    var finals;
    if (g.won) finals = [win, win, win];
    else { var a = win, b = (win + 1) % Math.max(n, 3), c = (win + 2) % Math.max(n, 3); finals = [a, b, c]; if (sym(a) === sym(b) && sym(b) === sym(c)) finals[2] = a + 1; }
    var strips = [];
    for (var r = 0; r < 3; r++) {
      var reel = gEl('div', 'ai-cs-reel'); var strip = gEl('div', 'ai-cs-strip');
      var count = 14 + r * 5;
      for (var k = 0; k < count; k++) strip.appendChild(gEl('b', null, sym(Math.floor(Math.random() * Math.max(n, 3)))));
      strip.appendChild(gEl('b', null, sym(finals[r])));
      reel.appendChild(strip); reels.appendChild(reel); strips.push({ el: strip, count: count });
    }
    card.appendChild(box);
    var legend = gEl('div', 'ai-cs-legend');
    segs.slice(0, 8).forEach(function (l, i) { legend.appendChild(gEl('span', null, sym(i) + sym(i) + sym(i) + ' ' + String(l).slice(0, 16))); });
    card.appendChild(legend);
    var res = gEl('div', 'ai-cs-game-res', ''); card.appendChild(res);
    add('bot', null, null, null, card); scrollLog();
    setTimeout(function () {
      strips.forEach(function (s, r) {
        s.el.style.transition = 'transform ' + (1.5 + r * 0.6) + 's cubic-bezier(.15,.75,.2,1.04)';
        s.el.style.transform = 'translateY(-' + (s.count * 62) + 'px)';
      });
    }, 300);
    setTimeout(function () {
      res.textContent = g.won ? '🎉 JACKPOT! ' + segs[win] : '🍀 ' + segs[win];
      res.classList.add('show');
      if (g.won) { box.classList.add('lit'); confetti(card); setTimeout(function () { box.classList.remove('lit'); }, 2600); }
      setTimeout(function () { if (done) done(); scrollLog(); }, 650);
    }, 300 + (1.5 + 2 * 0.6) * 1000 + 150);
  }

  // Mystery box: the customer picks one of three boxes; it shakes and opens.
  function boxCard(g, done) {
    var card = gameCard('🎁 ' + g.title);
    var segs = g.segments || []; var win = Math.max(0, Number(g.win) || 0); var label = segs[win] || '🎁';
    var hint = gEl('div', 'ai-cs-hint', 'Pilih satu kotak!'); card.appendChild(hint);
    var row = gEl('div', 'ai-cs-boxes'); var colors = ['#ef4444', '#10b981', '#6366f1'];
    var opened = false, boxes = [];
    function open(bx) {
      if (opened) return; opened = true; row.classList.add('done'); hint.textContent = '…';
      boxes.forEach(function (o) { if (o !== bx) o.classList.add('dim'); });
      bx.classList.add('shake');
      setTimeout(function () {
        bx.classList.remove('shake'); bx.classList.add('open'); hint.textContent = '';
        res.textContent = g.won ? '🎉 ' + label : '🍀 ' + label; res.classList.add('show');
        if (g.won) confetti(card);
        setTimeout(function () { if (done) done(); scrollLog(); }, 900);
      }, 1000);
    }
    for (var i = 0; i < 3; i++) {
      var bx = gEl('div', 'ai-cs-mbox'); bx.style.setProperty('--c', colors[i]);
      bx.appendChild(gEl('div', 'bd')); bx.appendChild(gEl('div', 'rb')); bx.appendChild(gEl('div', 'ld')); bx.appendChild(gEl('div', 'bw', '🎀'));
      bx.appendChild(gEl('div', 'ai-cs-pop', String(label).slice(0, 22)));
      (function (b) { b.onclick = function () { open(b); }; })(bx);
      boxes.push(bx); row.appendChild(bx);
    }
    card.appendChild(row);
    var res = gEl('div', 'ai-cs-game-res', ''); card.appendChild(res);
    add('bot', null, null, null, card); scrollLog();
    setTimeout(function () { open(boxes[1]); }, 30000); // nobody tapped: open the middle one
  }

  // Angpao (red packet): tap → it shakes, the flap opens, the note slides out.
  function angpaoCard(g, done) {
    var card = gameCard('🧧 ' + g.title);
    var segs = g.segments || []; var win = Math.max(0, Number(g.win) || 0); var label = segs[win] || '🧧';
    var hint = gEl('div', 'ai-cs-hint', 'Tap angpao untuk membuka'); card.appendChild(hint);
    var ang = gEl('div', 'ai-cs-ang');
    ang.appendChild(gEl('div', 'paper', (g.won ? '🎉 ' : '🍀 ') + label));
    ang.appendChild(gEl('div', 'env')); ang.appendChild(gEl('div', 'flap')); ang.appendChild(gEl('div', 'seal', '福'));
    card.appendChild(ang);
    var res = gEl('div', 'ai-cs-game-res', ''); card.appendChild(res);
    add('bot', null, null, null, card); scrollLog();
    var opened = false;
    function open() {
      if (opened) return; opened = true; hint.textContent = '';
      ang.classList.add('shake');
      setTimeout(function () {
        ang.classList.remove('shake'); ang.classList.add('open');
        setTimeout(function () {
          res.textContent = g.won ? '🎉 ' + label : '🍀 ' + label; res.classList.add('show');
          if (g.won) confetti(card);
          setTimeout(function () { if (done) done(); scrollLog(); }, 700);
        }, 900);
      }, 900);
    }
    ang.onclick = open;
    setTimeout(open, 30000);
  }

  // Scratch card: the reward under a silver layer; scratch or tap "Buka".
  function scratchCard(g, done) {
    var card = gameCard('🎁 ' + g.title);
    var area = gEl('div', 'ai-cs-scratch');
    area.appendChild(gEl('b', null, g.reveal || '🎁'));
    if (g.sub) area.appendChild(gEl('small', null, g.sub));
    var cv = document.createElement('canvas'); area.appendChild(cv);
    card.appendChild(area);
    var btn = gEl('button', 'ai-cs-game-btn', 'Gosok / Buka'); btn.type = 'button'; card.appendChild(btn);
    add('bot', null, null, null, card); scrollLog();
    var revealed = false;
    function reveal() {
      if (revealed) return; revealed = true;
      cv.style.transition = 'opacity .45s'; cv.style.opacity = '0';
      setTimeout(function () { if (cv.parentNode) cv.parentNode.removeChild(cv); }, 500);
      btn.disabled = true; if (g.won !== false) confetti(card);
      setTimeout(function () { if (done) done(); scrollLog(); }, 600);
    }
    btn.onclick = reveal;
    requestAnimationFrame(function () {
      var w = area.clientWidth || 210, h = area.clientHeight || 96;
      cv.width = w; cv.height = h;
      var ctx = cv.getContext('2d'); if (!ctx) { reveal(); return; }
      var gr = ctx.createLinearGradient(0, 0, w, h); gr.addColorStop(0, '#cbd5e1'); gr.addColorStop(0.5, '#f1f5f9'); gr.addColorStop(1, '#94a3b8');
      ctx.fillStyle = gr; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#475569'; ctx.font = '700 13px system-ui'; ctx.textAlign = 'center'; ctx.fillText('✨ Gosok di sini ✨', w / 2, h / 2 + 4);
      ctx.globalCompositeOperation = 'destination-out';
      var down = false, strokes = 0;
      function at(e) { var r = cv.getBoundingClientRect(); var t = e.touches ? e.touches[0] : e; return { x: t.clientX - r.left, y: t.clientY - r.top }; }
      function scratch(e) {
        if (!down || revealed) return; e.preventDefault();
        var p = at(e); ctx.beginPath(); ctx.arc(p.x, p.y, 16, 0, Math.PI * 2); ctx.fill();
        if (++strokes % 12 === 0) {
          var d = ctx.getImageData(0, 0, w, h).data, clear = 0;
          for (var i = 3; i < d.length; i += 32) if (d[i] === 0) clear++;
          if (clear / (d.length / 32) > 0.45) reveal();
        }
      }
      cv.addEventListener('pointerdown', function (e) { down = true; scratch(e); });
      cv.addEventListener('pointermove', scratch);
      window.addEventListener('pointerup', function () { down = false; });
    });
  }

  // Check-in calendar: past days ticked, today pops, gift days outlined.
  function checkinCard(g) {
    var card = gameCard('📅 ' + g.title);
    var cal = gEl('div', 'ai-cs-cal'); var days = Math.max(2, Math.min(30, Number(g.days) || 7));
    var gifts = {}; (g.rewards || []).forEach(function (r) { gifts[r.day] = r.label; });
    for (var d = 1; d <= days; d++) {
      var cls = d < g.day ? 'done' : d === g.day ? (g.today ? 'now' : 'done') : '';
      if (gifts[d]) cls += ' gift';
      var cell = gEl('div', cls.trim());
      cell.appendChild(gEl('i', null, d < g.day || (d === g.day) ? '✔' : gifts[d] ? '🎁' : '·'));
      cell.appendChild(document.createTextNode('H' + d));
      if (gifts[d]) cell.title = gifts[d];
      cal.appendChild(cell);
    }
    card.appendChild(cal);
    var st = gEl('div', 'ai-cs-streak'); var fl = gEl('em', null, '🔥'); st.appendChild(fl); st.appendChild(document.createTextNode(' Streak ' + g.streak + ' hari'));
    card.appendChild(st);
    add('bot', null, null, null, card); scrollLog();
    if (g.today && g.day === days) confetti(card);
  }

  // Quiz: tap an option → it is sent as the answer number.
  function quizCard(g) {
    var card = gameCard('🧠 ' + g.title);
    card.appendChild(gEl('div', 'ai-cs-quiz-n', 'Pertanyaan ' + (g.idx + 1) + ' / ' + g.total));
    card.appendChild(gEl('div', 'ai-cs-quiz-q', g.question));
    var btns = [];
    (g.options || []).forEach(function (o, i) {
      var b = gEl('button', 'ai-cs-quiz-o', (i + 1) + '. ' + o); b.type = 'button';
      b.onclick = function () { btns.forEach(function (x) { x.disabled = true; }); b.classList.add('picked'); sendText(String(i + 1)); };
      btns.push(b); card.appendChild(b);
    });
    add('bot', null, null, null, card); scrollLog();
  }

  /** The game card for this reply. Spin / scratch run first and call done() to show the text after the reveal. */
  // Puzzle Sirkuit (adapted from Circuit Craftsman, OhMyGame examples, Apache-2.0;
  // see src/campaigns/assets/circuit/CREDITS.md). Tap a tile to turn it 90°;
  // power flows only between facing ports; light every bulb to open the prize.
  // g.level = { size, source, goals, tiles: [[kind, initialRotation]…] } (no solution sent).
  // Widget: the SERVER already drew the prize; solving only reveals it. GUARD
  // (rule 4c): a "Lewati" button appears after 60 s so a stuck customer still
  // sees the prize already recorded for them (false trigger: a slow solver just
  // sees an extra button). Play page (g.gate): nothing is drawn yet; solving
  // calls g.onSolve(finish) and the page draws, then finish(result) reveals.
  var CIRC_BASE = { power: 2, straight: 10, elbow: 6, tee: 14, cross: 15, bulb: 4, obstacle: 0, empty: 0 };
  function circRot(m, t) { for (var i = 0; i < ((t % 4 + 4) % 4); i++) m = ((m << 1) & 15) | (m >> 3); return m; }
  function circSpin(k) { return k === 'straight' || k === 'elbow' || k === 'tee'; }
  function circEval(lv, rot) {
    var n = lv.size, masks = [], powered = {}, q = [lv.source], D = [[1, 4, 0, -1], [2, 8, 1, 0], [4, 1, 0, 1], [8, 2, -1, 0]];
    for (var i = 0; i < lv.tiles.length; i++) masks.push(circRot(CIRC_BASE[lv.tiles[i][0]] || 0, rot[i]));
    powered[lv.source] = true;
    for (var h = 0; h < q.length; h++) {
      var at = q[h];
      for (var d = 0; d < 4; d++) {
        if (!(masks[at] & D[d][0])) continue;
        var x = at % n + D[d][2], y = Math.floor(at / n) + D[d][3];
        if (x < 0 || y < 0 || x >= n || y >= n) continue;
        var nx = y * n + x;
        if (!(masks[nx] & D[d][1]) || powered[nx]) continue;
        powered[nx] = true; q.push(nx);
      }
    }
    var lit = 0; for (var j = 0; j < lv.goals.length; j++) if (powered[lv.goals[j]]) lit++;
    return { powered: powered, lit: lit, solved: lit === lv.goals.length };
  }
  function circuitCard(g, done) {
    var lv = g.level;
    var A = (typeof origin === 'string' ? origin : '') + '/play/assets/circuit/';
    var card = gameCard('💡 ' + g.title);
    var hint = gEl('div', 'ai-cs-hint', 'Putar ubin sampai semua lampu menyala'); card.appendChild(hint);
    var board = gEl('div', 'ai-cs-circ'); board.style.gridTemplateColumns = 'repeat(' + lv.size + ',1fr)';
    card.appendChild(board);
    var bar = gEl('div', 'ai-cs-circ-bar'); var info = gEl('span', null, ''); var reset = gEl('button', null, 'Mulai ulang'); reset.type = 'button';
    bar.appendChild(info); bar.appendChild(reset); card.appendChild(bar);
    var res = gEl('div', 'ai-cs-game-res', ''); card.appendChild(res);
    var turns = [], cells = [], imgs = [], moves = 0, over = false;
    function img(kind, on) { return A + (kind === 'bulb' ? (on ? 'tile-bulb-on' : 'tile-bulb-off') : 'tile-' + kind) + '.webp'; }
    lv.tiles.forEach(function (t, i) {
      turns.push(t[1]);
      var c = gEl('div', circSpin(t[0]) ? 'r' : ''); var im = document.createElement('img'); im.alt = ''; im.draggable = false;
      im.src = img(t[0], false); im.style.transform = 'rotate(' + (t[1] * 90) + 'deg)';
      c.appendChild(im); board.appendChild(c); cells.push(c); imgs.push(im);
      if (circSpin(t[0])) c.onclick = function () {
        if (over) return;
        turns[i]++; moves++; im.style.transform = 'rotate(' + (turns[i] * 90) + 'deg)';
        paint();
      };
    });
    function paint() {
      var r = circEval(lv, turns);
      for (var i = 0; i < cells.length; i++) {
        var on = !!r.powered[i];
        cells[i].className = (circSpin(lv.tiles[i][0]) ? 'r' : '') + (on && lv.tiles[i][0] !== 'empty' && lv.tiles[i][0] !== 'obstacle' ? ' p' : '');
        if (lv.tiles[i][0] === 'bulb') imgs[i].src = img('bulb', on);
      }
      info.textContent = r.lit + '/' + lv.goals.length + ' lampu · ' + moves + ' langkah';
      if (r.solved && !over) solved();
    }
    reset.onclick = function () {
      if (over) return;
      lv.tiles.forEach(function (t, i) { turns[i] = t[1]; imgs[i].style.transform = 'rotate(' + (t[1] * 90) + 'deg)'; });
      moves = 0; paint();
    };
    var skip = null, skipT = null;
    function drop(x) { if (x && x.parentNode) x.parentNode.removeChild(x); }
    function finish(r) {
      var label = (r.segments || [])[Math.max(0, Number(r.win) || 0)] || '🎁';
      res.textContent = (r.won ? '🎉 ' : '🍀 ') + label; res.classList.add('show');
      if (r.won) confetti(card);
      setTimeout(function () { if (done) done(); scrollLog(); }, 900);
    }
    function solved() {
      over = true; clearTimeout(skipT); drop(skip);
      board.className = 'ai-cs-circ done'; hint.textContent = 'Semua lampu menyala!'; reset.disabled = true;
      if (g.gate && g.onSolve) { hint.textContent = 'Semua lampu menyala! Membuka hadiah…'; g.onSolve(finish); }
      else setTimeout(function () { finish(g); }, 500);
    }
    if (!g.gate) {
      skipT = setTimeout(function () {
        if (over) return;
        skip = gEl('button', 'ai-cs-game-btn', 'Lewati, lihat hasil'); skip.type = 'button';
        skip.onclick = function () { if (over) return; over = true; drop(skip); hint.textContent = ''; finish(g); };
        card.appendChild(skip); scrollLog();
      }, 60000);
    }
    add('bot', null, null, null, card); scrollLog();
    paint();
  }

  function showGame(g, done) {
    try {
      if (g.kind === 'spin') {
        var st = g.style || 'wheel';
        if (st === 'slot') return slotCard(g, done);
        if (st === 'box') return boxCard(g, done);
        if (st === 'angpao') return angpaoCard(g, done);
        if (st === 'circuit' && g.level) return circuitCard(g, done);
        if (st === 'scratch') {
          var lbl = (g.segments || [])[Math.max(0, Number(g.win) || 0)] || '🎁';
          return scratchCard({ title: g.title, reveal: (g.won ? '🎉 ' : '🍀 ') + lbl, sub: g.won ? 'Selamat!' : 'Coba lagi lain waktu', won: g.won }, done);
        }
        return spinWheelCard(g, done);
      }
      if (g.kind === 'scratch') return scratchCard(g, done);
      if (done) done();
      if (g.kind === 'checkin') return checkinCard(g);
      if (g.kind === 'quiz') return quizCard(g);
    } catch (e) { if (done) done(); }
  }
