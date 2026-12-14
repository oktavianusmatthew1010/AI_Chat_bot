  // ── Campaign games in the chat (owner 2026-12-03: "game animasi muncul di
  // chat bot"). Inlined into chatbotPluginJs (src/server.ts) inside its IIFE:
  // uses add() and sendText() from that scope. The RESULT is decided by the
  // server (src/campaigns/engine.ts) before the card is drawn — the animation
  // only travels to it. Every label is set with textContent (never innerHTML).
  var gameCss = document.createElement('style');
  gameCss.textContent = [
    '.ai-cs-game{position:relative;overflow:hidden;margin-top:6px;border-radius:14px;background:linear-gradient(160deg,#1e1b4b,#312e81);color:#fff;padding:12px 12px 14px;width:236px;box-sizing:border-box;font-family:system-ui,sans-serif}',
    '.ai-cs-game h4{margin:0 0 8px;font:800 13px system-ui;letter-spacing:.2px;text-align:center}',
    // spin wheel (graphics 2026-12-14): rim + bulbs, SVG face, pointer, hub, stand
    '.ai-cs-wheel-wrap{position:relative;width:212px;height:236px;margin:8px auto 0}',
    '.ai-cs-wheel-stand{position:absolute;left:50%;bottom:0;width:120px;height:62px;margin-left:-60px;z-index:0}',
    '.ai-cs-wheel-rim{position:absolute;left:0;top:0;width:212px;height:212px;z-index:1;filter:drop-shadow(0 6px 10px rgba(0,0,0,.45))}',
    '.ai-cs-wheel{position:absolute;left:16px;top:16px;width:180px;height:180px;border-radius:50%;background-size:100% 100%;z-index:2;transition:transform 4.2s cubic-bezier(.12,.7,.08,1)}',
    '.ai-cs-wheel span{position:absolute;left:50%;top:50%;width:65px;margin-top:-7px;padding-right:6px;box-sizing:border-box;transform-origin:0 50%;text-align:right;font:800 8.5px/14px system-ui;letter-spacing:-.1px;color:#fff;text-shadow:0 1px 2px rgba(0,0,0,.7),0 0 3px rgba(0,0,0,.5);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.ai-cs-wheel-glow{position:absolute;left:0;top:0;width:180px;height:180px;opacity:0;pointer-events:none;transition:opacity .3s;filter:drop-shadow(0 0 5px #fde047) drop-shadow(0 0 10px rgba(253,224,71,.8))}',
    '.ai-cs-wheel-wrap.win .ai-cs-wheel-glow{opacity:1;animation:aiCsGlow .7s ease-in-out infinite alternate}@keyframes aiCsGlow{to{opacity:.55}}',
    '.ai-cs-wheel-hub{position:absolute;left:50%;top:106px;width:46px;height:46px;margin:-23px 0 0 -23px;z-index:4;filter:drop-shadow(0 2px 3px rgba(0,0,0,.5))}',
    '.ai-cs-wheel-pin{position:absolute;left:50%;top:-6px;width:28px;height:38px;margin-left:-14px;z-index:5;transform-origin:50% 22%;filter:drop-shadow(0 2px 2px rgba(0,0,0,.5))}',
    '.ai-cs-wheel-wrap.spin .ai-cs-wheel-pin{animation:aiCsTick .11s ease-in-out infinite alternate}@keyframes aiCsTick{from{transform:rotate(0)}to{transform:rotate(-16deg)}}',
    '.ai-cs-wheel-bulbs i{position:absolute;left:50%;top:106px;width:7px;height:7px;margin:-3.5px 0 0 -3.5px;border-radius:50%;z-index:2;background:#fef9c3;box-shadow:0 0 5px 1.5px #facc15;animation:aiCsBulb 1s steps(1) infinite}',
    '.ai-cs-wheel-bulbs i:nth-child(odd){animation-delay:-.5s}.ai-cs-wheel-wrap.spin .ai-cs-wheel-bulbs i{animation-duration:.3s}.ai-cs-wheel-wrap.win .ai-cs-wheel-bulbs i{animation-duration:.4s}',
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
    // slot — cabinet (owner 2026-12-14: better graphics). Symbols are the
    // SVGs in SLOT_ART below, so every phone shows the same art (emoji differ
    // per OS).
    '.ai-cs-slot{position:relative;margin:4px auto 0;padding:24px 9px 16px;border-radius:16px;background:linear-gradient(180deg,#dc2626 0%,#991b1b 55%,#7f1d1d 100%);border:3px solid #fcd34d;box-shadow:0 0 0 2px #92400e,inset 0 2px 0 rgba(255,255,255,.35),inset 0 -3px 0 rgba(0,0,0,.25),0 8px 18px rgba(0,0,0,.45)}',
    '.ai-cs-slot-top{position:absolute;left:50%;top:4px;transform:translateX(-50%);padding:1px 12px;border-radius:999px;background:linear-gradient(180deg,#1c1917,#44403c);border:1.5px solid #fcd34d;font:900 10px/14px system-ui;letter-spacing:2.5px;color:#fde68a;text-shadow:0 0 6px #f59e0b,0 0 2px #fbbf24;white-space:nowrap}',
    '.ai-cs-bulbs{position:absolute;display:flex;justify-content:space-between;pointer-events:none}.ai-cs-bulbs.t{top:6px;left:10px;width:40px}.ai-cs-bulbs.t2{top:6px;right:10px;width:40px}.ai-cs-bulbs.b{bottom:5px;left:12px;right:12px}',
    '.ai-cs-bulbs i{width:5px;height:5px;border-radius:50%;background:#fef9c3;box-shadow:0 0 4px 1px #facc15;animation:aiCsBulb 1s steps(1) infinite}.ai-cs-bulbs i:nth-child(odd){animation-delay:-.5s}',
    '@keyframes aiCsBulb{0%{background:#fef9c3;box-shadow:0 0 5px 1.5px #facc15}50%{background:#a16207;box-shadow:none}}',
    '.ai-cs-slot.lit .ai-cs-bulbs i{animation-duration:.24s}.ai-cs-slot.lit .ai-cs-bulbs i:nth-child(odd){animation-delay:-.12s}',
    '.ai-cs-slot.lit{animation:aiCsLights .35s steps(2) infinite}@keyframes aiCsLights{0%{border-color:#fcd34d}100%{border-color:#fffbeb}}',
    '.ai-cs-reels{position:relative;display:flex;gap:4px;justify-content:center;padding:5px;border-radius:10px;background:#1c1917;box-shadow:inset 0 2px 6px rgba(0,0,0,.85),0 0 0 2px #fcd34d,0 0 0 3px #92400e}',
    '.ai-cs-reel{position:relative;width:56px;height:62px;overflow:hidden;border-radius:7px;background:#fffdf7;transition:box-shadow .3s}',
    '.ai-cs-reel:after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(180deg,rgba(0,0,0,.5),rgba(0,0,0,0) 30%,rgba(255,255,255,.18) 46%,rgba(0,0,0,0) 56%,rgba(0,0,0,0) 70%,rgba(0,0,0,.5))}',
    '.ai-cs-strip{display:flex;flex-direction:column;will-change:transform}.ai-cs-strip.spin{filter:blur(.7px)}',
    '.ai-cs-strip b{display:flex;height:62px;align-items:center;justify-content:center;line-height:1}',
    '.ai-cs-strip img{width:44px;height:44px;display:block;-webkit-user-drag:none;user-select:none;filter:drop-shadow(0 2px 1.5px rgba(0,0,0,.3))}',
    '.ai-cs-slot-line{position:absolute;left:4px;right:4px;top:50%;height:2px;margin-top:-1px;background:linear-gradient(90deg,rgba(250,204,21,0),rgba(250,204,21,.55) 12%,rgba(250,204,21,.55) 88%,rgba(250,204,21,0));pointer-events:none;z-index:2}',
    '.ai-cs-slot-arw{position:absolute;top:50%;margin-top:-7px;width:0;height:0;border-top:7px solid transparent;border-bottom:7px solid transparent;filter:drop-shadow(0 1px 1px rgba(0,0,0,.5));z-index:3}',
    '.ai-cs-slot-arw.l{left:-6px;border-left:9px solid #fcd34d}.ai-cs-slot-arw.r{right:-6px;border-right:9px solid #fcd34d}',
    '.ai-cs-slot.win .ai-cs-reel{outline:2.5px solid #facc15;outline-offset:-1px;box-shadow:0 0 14px 4px rgba(250,204,21,.9)}',
    '.ai-cs-slot.win .ai-cs-strip b:last-child img{animation:aiCsSymPop .55s cubic-bezier(.2,1.8,.4,1) 3}@keyframes aiCsSymPop{50%{transform:scale(1.22) rotate(-6deg)}}',
    '.ai-cs-legend{display:flex;flex-wrap:wrap;gap:4px;justify-content:center;margin-top:9px}',
    '.ai-cs-legend span{display:inline-flex;align-items:center;gap:1px;font:700 10px system-ui;background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.14);border-radius:999px;padding:2px 8px 2px 5px}',
    '.ai-cs-legend img{width:13px;height:13px;display:block}.ai-cs-legend i{font-style:normal;margin-left:4px}',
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
  // Graphics (owner 2026-12-14 "graphic asset untuk game spin wheel"): the
  // face, rim, pointer, hub and stand are original SVG drawn here, as data:
  // images built from colours and numbers only. Prize labels are NOT in the
  // SVG: they stay spans set with textContent, so customer-visible text never
  // passes through markup.
  var WHEEL_COLORS = ['#dc2626', '#f59e0b', '#7c3aed', '#059669', '#2563eb', '#db2777', '#ea580c', '#0d9488'];
  function svgUri(viewBox, body) { return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + viewBox + '">' + body + '</svg>'); }
  function svgImg(cls, uri) { var im = gEl('img', cls); im.src = uri; im.alt = ''; im.setAttribute && im.setAttribute('aria-hidden', 'true'); return im; }
  function wheelPt(deg, r) { var a = (deg - 90) * Math.PI / 180; return (r * Math.cos(a)).toFixed(2) + ' ' + (r * Math.sin(a)).toFixed(2); }
  function wedge(a0, a1, r) { return 'M0 0L' + wheelPt(a0, r) + 'A' + r + ' ' + r + ' 0 ' + (a1 - a0 > 180 ? 1 : 0) + ' 1 ' + wheelPt(a1, r) + 'Z'; }
  function wheelColor(i, n) { var k = i % WHEEL_COLORS.length; if (n > 1 && i === n - 1 && k === 0) k = 2; return WHEEL_COLORS[k]; }
  var WHEEL_RIM = svgUri('-100 -100 200 200',
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fef3c7"/><stop offset=".45" stop-color="#f59e0b"/><stop offset=".7" stop-color="#fde68a"/><stop offset="1" stop-color="#92400e"/></linearGradient>'
    + '<radialGradient id="r"><stop offset=".85" stop-color="#7f1d1d"/><stop offset=".93" stop-color="#b91c1c"/><stop offset="1" stop-color="#7f1d1d"/></radialGradient></defs>'
    + '<circle r="99" fill="url(#g)" stroke="#78350f" stroke-width="1.5"/><circle r="94" fill="url(#r)"/><circle r="86.5" fill="url(#g)"/><circle r="85" fill="#1f1235"/>');
  var WHEEL_PIN = svgUri('0 0 28 38',
    '<defs><linearGradient id="p" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fde68a"/><stop offset=".5" stop-color="#f59e0b"/><stop offset="1" stop-color="#b45309"/></linearGradient></defs>'
    + '<path d="M14 37 3.5 15A11 11 0 1 1 24.5 15z" fill="url(#p)" stroke="#78350f" stroke-width="1.6" stroke-linejoin="round"/>'
    + '<circle cx="14" cy="11" r="5.5" fill="#dc2626" stroke="#7f1d1d" stroke-width="1.2"/><circle cx="12.3" cy="9.3" r="1.8" fill="#fecaca"/>');
  var WHEEL_HUB = svgUri('-23 -23 46 46',
    '<defs><radialGradient id="h" cx=".35" cy=".3"><stop offset="0" stop-color="#fffbeb"/><stop offset=".5" stop-color="#fbbf24"/><stop offset="1" stop-color="#92400e"/></radialGradient>'
    + '<radialGradient id="c" cx=".4" cy=".35"><stop offset="0" stop-color="#f87171"/><stop offset="1" stop-color="#7f1d1d"/></radialGradient></defs>'
    + '<circle r="22" fill="url(#h)" stroke="#78350f" stroke-width="1.5"/><circle r="15" fill="url(#c)" stroke="#fde68a" stroke-width="2"/>'
    + '<path d="M0-10 2.9-4 9.5-3.1 4.7 1.5 5.9 8.1 0 5 -5.9 8.1 -4.7 1.5 -9.5-3.1 -2.9-4z" fill="#fde68a" stroke="#92400e" stroke-width=".8" stroke-linejoin="round"/>');
  var WHEEL_STAND = svgUri('0 0 120 62',
    '<defs><linearGradient id="s" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#7f1d1d"/><stop offset=".5" stop-color="#dc2626"/><stop offset="1" stop-color="#7f1d1d"/></linearGradient>'
    + '<linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fde68a"/><stop offset="1" stop-color="#b45309"/></linearGradient></defs>'
    + '<path d="M46 0h28l14 48H32z" fill="url(#s)" stroke="#450a0a" stroke-width="1.5"/>'
    + '<rect x="12" y="46" width="96" height="14" rx="7" fill="url(#b)" stroke="#78350f" stroke-width="1.5"/>');
  function wheelFace(n, step) {
    var defs = '', body = '';
    for (var i = 0; i < n; i++) {
      var c = wheelColor(i, n);
      defs += '<radialGradient id="s' + i + '" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="85"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset=".35" stop-color="' + c + '"/><stop offset=".92" stop-color="' + c + '"/><stop offset="1" stop-color="#000" stop-opacity=".45"/></radialGradient>';
      body += n === 1 ? '<circle r="85" fill="url(#s0)"/>' : '<path d="' + wedge(i * step, (i + 1) * step, 85) + '" fill="url(#s' + i + ')"/>';
    }
    // dividers, pegs, inner ring and a soft top sheen
    for (var j = 0; n > 1 && j < n; j++) {
      body += '<path d="M0 0L' + wheelPt(j * step, 85) + '" stroke="#fde68a" stroke-width="1.6"/>';
      var peg = wheelPt(j * step, 79).split(' ');
      body += '<circle cx="' + peg[0] + '" cy="' + peg[1] + '" r="3" fill="#fef3c7" stroke="#92400e" stroke-width="1"/>';
    }
    body += '<circle r="84" fill="none" stroke="#fde68a" stroke-width="1.5" stroke-opacity=".8"/>'
      + '<path d="M-60-60A85 85 0 0 1 60-60L0 0z" fill="#fff" fill-opacity=".07"/>';
    return svgUri('-85 -85 170 170', '<defs>' + defs + '</defs>' + body);
  }
  function wheelGlow(step) {
    var half = Math.min(step, 359.9) / 2;
    return svgUri('-85 -85 170 170', '<path d="' + wedge(-half, half, 84) + '" fill="#fef9c3" fill-opacity=".3" stroke="#fde047" stroke-width="4.5" stroke-linejoin="round"/>');
  }
  function spinWheelCard(g, done) {
    var card = gameCard('🎡 ' + g.title);
    var wrap = gEl('div', 'ai-cs-wheel-wrap'); var wheel = gEl('div', 'ai-cs-wheel');
    var segs = (g.segments && g.segments.length ? g.segments : ['🎁']); var n = segs.length; var step = 360 / n;
    wheel.style.backgroundImage = 'url("' + wheelFace(n, step) + '")';
    var win = Math.max(0, Math.min(n - 1, Number(g.win) || 0));
    // the win highlight rides on the wheel, under the winning slice, so the
    // stop jitter can never put it beside the prize
    var glow = svgImg('ai-cs-wheel-glow', wheelGlow(step));
    glow.style.transform = 'rotate(' + ((win + 0.5) * step) + 'deg)';
    wheel.appendChild(glow);
    segs.forEach(function (label, i) {
      var s = gEl('span', null, String(label).slice(0, 14));
      s.style.transform = 'rotate(' + ((i + 0.5) * step - 90) + 'deg) translateX(25px)';
      wheel.appendChild(s);
    });
    var bulbs = gEl('div', 'ai-cs-wheel-bulbs');
    for (var b = 0; b < 16; b++) { var bi = gEl('i'); bi.style.transform = 'rotate(' + (b * 22.5) + 'deg) translateY(-96px)'; bulbs.appendChild(bi); }
    wrap.appendChild(svgImg('ai-cs-wheel-stand', WHEEL_STAND));
    wrap.appendChild(svgImg('ai-cs-wheel-rim', WHEEL_RIM));
    wrap.appendChild(bulbs);
    wrap.appendChild(wheel);
    wrap.appendChild(svgImg('ai-cs-wheel-hub', WHEEL_HUB));
    wrap.appendChild(svgImg('ai-cs-wheel-pin', WHEEL_PIN));
    card.appendChild(wrap);
    var res = gEl('div', 'ai-cs-game-res', ''); card.appendChild(res);
    add('bot', null, null, null, card); scrollLog();
    var jitter = (Math.random() - 0.5) * step * 0.6;
    var target = 360 * 6 + (360 - ((win + 0.5) * step)) + jitter;
    var finished = false;
    function finish() {
      if (finished) return; finished = true;
      wrap.classList.remove('spin');
      if (g.won) wrap.classList.add('win');
      res.textContent = g.won ? '🎉 ' + segs[win] : '🍀 ' + segs[win];
      res.classList.add('show');
      if (g.won) confetti(card);
      setTimeout(function () { if (done) done(); scrollLog(); }, 650);
    }
    setTimeout(function () { wrap.classList.add('spin'); wheel.style.transform = 'rotate(' + target + 'deg)'; }, 350);
    setTimeout(function () { wrap.classList.remove('spin'); }, 350 + 3300); // the pointer stops ticking as the wheel crawls
    wheel.addEventListener('transitionend', function (e) { if (!e || e.target === wheel) finish(); });
    setTimeout(finish, 5200); // reduced-motion / no transition fallback
  }

  // Slot symbols: original SVG art (owner 2026-12-14), drawn for this widget.
  // Each is its own data: image, so gradient ids never clash. The emoji is the
  // img's alt text (screen readers / an image that fails to load).
  var SLOT_SYMBOLS = ['💎', '🍒', '⭐', '🔔', '👑', '🍋', '🍀', '7'];
  var SLOT_ART = [
    // diamond
    '<defs><linearGradient id="a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a5f3fc"/><stop offset=".5" stop-color="#38bdf8"/><stop offset="1" stop-color="#0369a1"/></linearGradient></defs>'
    + '<path d="M12 23 21 10h22l9 13-20 32z" fill="url(#a)" stroke="#0c4a6e" stroke-width="2.2" stroke-linejoin="round"/>'
    + '<path d="M21 10l6 13H12z" fill="#e0f2fe" opacity=".85"/><path d="M12 23h15l5 32z" fill="#7dd3fc" opacity=".7"/><path d="M37 23h15L32 55z" fill="#075985" opacity=".5"/><path d="M27 23 32 10l5 13z" fill="#bae6fd" opacity=".8"/>'
    + '<path d="M12 23h40M21 10l6 13 5 32 5-32 6-13M27 23l5-13 5 13" fill="none" stroke="#f0f9ff" stroke-width="1.2" stroke-linejoin="round" opacity=".75"/>'
    + '<path d="M47 6l1.5 3.5L52 11l-3.5 1.5L47 16l-1.5-3.5L42 11l3.5-1.5z" fill="#fff"/>',
    // cherries
    '<defs><radialGradient id="r" cx=".35" cy=".3" r=".75"><stop offset="0" stop-color="#fecaca"/><stop offset=".4" stop-color="#ef4444"/><stop offset="1" stop-color="#7f1d1d"/></radialGradient></defs>'
    + '<path d="M21 36C23 24 31 15 42 9M44 37c-2-12-4-20-2-28" fill="none" stroke="#3f6212" stroke-width="3.2" stroke-linecap="round"/>'
    + '<path d="M42 9c7-5 16-2 17 5-8 3-14 1-17-5z" fill="#84cc16" stroke="#365314" stroke-width="1.6" stroke-linejoin="round"/><path d="M44 10c5 0 9 1 13 3" stroke="#365314" stroke-width="1" fill="none"/>'
    + '<circle cx="20" cy="44" r="11.5" fill="url(#r)" stroke="#7f1d1d" stroke-width="1.6"/><circle cx="44" cy="46" r="11.5" fill="url(#r)" stroke="#7f1d1d" stroke-width="1.6"/>'
    + '<ellipse cx="15.5" cy="39.5" rx="3.4" ry="2.2" fill="#fff" opacity=".85" transform="rotate(-30 15.5 39.5)"/><ellipse cx="39.5" cy="41.5" rx="3.4" ry="2.2" fill="#fff" opacity=".85" transform="rotate(-30 39.5 41.5)"/>',
    // star
    '<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fef08a"/><stop offset=".55" stop-color="#facc15"/><stop offset="1" stop-color="#ea580c"/></linearGradient></defs>'
    + '<path d="M32 6l7 17.6 19 1.2-14.6 12.1L48 55.5 32 45.3 16 55.5l4.6-18.6L6 24.8l19-1.2z" fill="url(#s)" stroke="#9a3412" stroke-width="2.4" stroke-linejoin="round"/>'
    + '<path d="M32 13l4.8 12.3-4.8 2.7zM14 27l11.5.7 1.5 4.8z" fill="#fff" opacity=".6"/><circle cx="26" cy="33" r="2.2" fill="#7c2d12"/><circle cx="38" cy="33" r="2.2" fill="#7c2d12"/><path d="M28 39c2.5 2.5 5.5 2.5 8 0" stroke="#7c2d12" stroke-width="2" fill="none" stroke-linecap="round"/>',
    // bell
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fde68a"/><stop offset=".45" stop-color="#f59e0b"/><stop offset="1" stop-color="#b45309"/></linearGradient></defs>'
    + '<circle cx="32" cy="8" r="3.6" fill="#d97706" stroke="#78350f" stroke-width="1.8"/><circle cx="32" cy="54" r="5.5" fill="#b45309" stroke="#78350f" stroke-width="2"/>'
    + '<path d="M32 10c-10 0-15 9-15 19v9l-6 8h42l-6-8v-9c0-10-5-19-15-19z" fill="url(#g)" stroke="#78350f" stroke-width="2.2" stroke-linejoin="round"/>'
    + '<rect x="9" y="45" width="46" height="6.5" rx="3.2" fill="#f59e0b" stroke="#78350f" stroke-width="2"/><path d="M24 17c-3 4-3.5 11-3.5 17" stroke="#fff" stroke-width="3.2" stroke-linecap="round" opacity=".65" fill="none"/>',
    // crown
    '<defs><linearGradient id="c" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fef08a"/><stop offset=".6" stop-color="#f59e0b"/><stop offset="1" stop-color="#b45309"/></linearGradient></defs>'
    + '<path d="M10 45 7 19l14 12 11-19 11 19 14-12-3 26z" fill="url(#c)" stroke="#78350f" stroke-width="2.2" stroke-linejoin="round"/>'
    + '<rect x="9" y="43" width="46" height="10" rx="2.5" fill="#f59e0b" stroke="#78350f" stroke-width="2.2"/>'
    + '<circle cx="7" cy="18" r="3.6" fill="#fde68a" stroke="#78350f" stroke-width="1.6"/><circle cx="32" cy="11" r="3.8" fill="#fde68a" stroke="#78350f" stroke-width="1.6"/><circle cx="57" cy="18" r="3.6" fill="#fde68a" stroke="#78350f" stroke-width="1.6"/>'
    + '<circle cx="32" cy="48" r="3.3" fill="#ef4444" stroke="#7f1d1d" stroke-width="1"/><circle cx="20" cy="48" r="2.6" fill="#3b82f6" stroke="#1e3a8a" stroke-width="1"/><circle cx="44" cy="48" r="2.6" fill="#10b981" stroke="#064e3b" stroke-width="1"/>'
    + '<path d="M15 39l-1.5-12" stroke="#fff" stroke-width="2.6" stroke-linecap="round" opacity=".6"/>',
    // lemon
    '<defs><radialGradient id="y" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fefce8"/><stop offset=".45" stop-color="#facc15"/><stop offset="1" stop-color="#a16207"/></radialGradient></defs>'
    + '<g transform="rotate(-22 32 36)"><path d="M6 36c4-1 5-3 7-6 5-8 13-11 19-11s14 3 19 11c2 3 3 5 7 6-4 1-5 3-7 6-5 8-13 11-19 11s-14-3-19-11c-2-3-3-5-7-6z" fill="url(#y)" stroke="#a16207" stroke-width="2.2" stroke-linejoin="round"/>'
    + '<ellipse cx="25" cy="29" rx="8" ry="3.4" fill="#fff" opacity=".6"/></g>'
    + '<path d="M38 15c4-8 14-9 18-5-4 5-12 7-18 5z" fill="#84cc16" stroke="#365314" stroke-width="1.6" stroke-linejoin="round"/>',
    // four-leaf clover
    '<defs><linearGradient id="k" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#86efac"/><stop offset="1" stop-color="#15803d"/></linearGradient></defs>'
    + '<path d="M33 31c4 9 9 17 15 23" stroke="#166534" stroke-width="3.4" fill="none" stroke-linecap="round"/>'
    + '<g transform="translate(32 30)" fill="url(#k)" stroke="#14532d" stroke-width="1.8" stroke-linejoin="round">'
    + '<path d="M0 0C-13-5-14-21-6-22c3 0 5 2 6 5 1-3 3-5 6-5 8 1 7 17-6 22z"/><path d="M0 0C-13-5-14-21-6-22c3 0 5 2 6 5 1-3 3-5 6-5 8 1 7 17-6 22z" transform="rotate(90)"/>'
    + '<path d="M0 0C-13-5-14-21-6-22c3 0 5 2 6 5 1-3 3-5 6-5 8 1 7 17-6 22z" transform="rotate(180)"/><path d="M0 0C-13-5-14-21-6-22c3 0 5 2 6 5 1-3 3-5 6-5 8 1 7 17-6 22z" transform="rotate(270)"/></g>'
    + '<ellipse cx="27" cy="13" rx="3.5" ry="2" fill="#fff" opacity=".7"/><circle cx="32" cy="30" r="2.4" fill="#166534"/>',
    // lucky seven
    '<defs><linearGradient id="v" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fca5a5"/><stop offset=".45" stop-color="#ef4444"/><stop offset="1" stop-color="#991b1b"/></linearGradient></defs>'
    + '<path d="M13 9h39v9C41 29 35 40 32 56H18c3-15 10-28 19-36H13z" fill="url(#v)" stroke="#fcd34d" stroke-width="5" stroke-linejoin="round" paint-order="stroke"/>'
    + '<path d="M13 9h39v9C41 29 35 40 32 56H18c3-15 10-28 19-36H13z" fill="none" stroke="#7f1d1d" stroke-width="1.6" stroke-linejoin="round"/>'
    + '<path d="M17 12.5h30" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity=".65"/>'
  ];
  var slotArtUri = [];
  function slotImg(i) {
    var k = i % SLOT_ART.length;
    if (!slotArtUri[k]) slotArtUri[k] = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' + SLOT_ART[k] + '</svg>');
    var im = document.createElement('img'); im.src = slotArtUri[k]; im.alt = SLOT_SYMBOLS[k]; im.draggable = false;
    return im;
  }
  // Jackpot slot: 3 reels; three of the same symbol = that prize. The server
  // already drew it — a "lost" draw lands on three different symbols.
  function slotCard(g, done) {
    var card = gameCard('🎰 ' + g.title);
    var segs = (g.segments && g.segments.length ? g.segments : ['🎁']);
    var n = segs.length, win = Math.max(0, Math.min(n - 1, Number(g.win) || 0));
    var symOf = function (i) { return i % SLOT_SYMBOLS.length; };
    var box = gEl('div', 'ai-cs-slot');
    [['t', 4], ['t2', 4], ['b', 16]].forEach(function (x) { var row = gEl('div', 'ai-cs-bulbs ' + x[0]); for (var q = 0; q < x[1]; q++) row.appendChild(gEl('i')); box.appendChild(row); });
    box.appendChild(gEl('div', 'ai-cs-slot-top', 'JACKPOT'));
    var reels = gEl('div', 'ai-cs-reels'); box.appendChild(reels);
    reels.appendChild(gEl('div', 'ai-cs-slot-line')); reels.appendChild(gEl('div', 'ai-cs-slot-arw l')); reels.appendChild(gEl('div', 'ai-cs-slot-arw r'));
    var finals;
    if (g.won) finals = [win, win, win];
    else { var a = win, b = (win + 1) % Math.max(n, 3), c = (win + 2) % Math.max(n, 3); finals = [a, b, c]; if (symOf(a) === symOf(b) && symOf(b) === symOf(c)) finals[2] = a + 1; }
    var strips = [];
    for (var r = 0; r < 3; r++) {
      var reel = gEl('div', 'ai-cs-reel'); var strip = gEl('div', 'ai-cs-strip');
      var count = 14 + r * 5;
      for (var k = 0; k < count; k++) { var cell = gEl('b'); cell.appendChild(slotImg(symOf(Math.floor(Math.random() * Math.max(n, 3))))); strip.appendChild(cell); }
      var last = gEl('b'); last.appendChild(slotImg(symOf(finals[r]))); strip.appendChild(last);
      reel.appendChild(strip); reels.appendChild(reel); strips.push({ el: strip, count: count });
    }
    card.appendChild(box);
    var legend = gEl('div', 'ai-cs-legend');
    segs.slice(0, 8).forEach(function (l, i) {
      var pill = gEl('span');
      for (var j = 0; j < 3; j++) pill.appendChild(slotImg(symOf(i)));
      pill.appendChild(gEl('i', null, String(l).slice(0, 16)));
      legend.appendChild(pill);
    });
    card.appendChild(legend);
    var res = gEl('div', 'ai-cs-game-res', ''); card.appendChild(res);
    add('bot', null, null, null, card); scrollLog();
    setTimeout(function () {
      strips.forEach(function (s, r) {
        var dur = 1.5 + r * 0.6;
        s.el.classList.add('spin');
        s.el.style.transition = 'transform ' + dur + 's cubic-bezier(.15,.75,.2,1.04)';
        s.el.style.transform = 'translateY(-' + (s.count * 62) + 'px)';
        setTimeout(function () { s.el.classList.remove('spin'); }, dur * 1000 - 250);
      });
    }, 300);
    setTimeout(function () {
      res.textContent = g.won ? '🎉 JACKPOT! ' + segs[win] : '🍀 ' + segs[win];
      res.classList.add('show');
      if (g.won) { box.classList.add('lit'); box.classList.add('win'); confetti(card); setTimeout(function () { box.classList.remove('lit'); }, 2600); }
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
