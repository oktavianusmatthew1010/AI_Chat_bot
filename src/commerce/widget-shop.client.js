  // ── Shop in the chat: catalog card, cart, checkout, payment proof ─────────
  // (owner 2026-11-27). Inlined into chatbotPluginJs (src/server.ts) inside its
  // IIFE, so it uses that scope: box, log, add, origin, company, sessionId,
  // sendText. Every product text is set with textContent (never innerHTML) —
  // names / descriptions come from the company's catalog. Prices shown here are
  // display only: the server recomputes the order total (commerce/store.ts).
  var shopCss = document.createElement('style');
  shopCss.textContent = [
    '.ai-cs-shop-btn{position:relative;border:0;background:transparent;font-size:20px;line-height:1;cursor:pointer;padding:4px;display:none}.ai-cs-shop-btn.show{display:inline-flex}',
    '.ai-cs-cart-badge{position:absolute;top:-4px;right:-6px;min-width:16px;height:16px;padding:0 4px;border-radius:999px;background:#ef4444;color:#fff;font:700 10px/16px system-ui;text-align:center;display:none}.ai-cs-cart-badge.show{display:block}',
    '.ai-cs-shop{position:absolute;inset:0;z-index:20;background:#fff;display:none;flex-direction:column}.ai-cs-shop.open{display:flex}',
    '.ai-cs-shop-head{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid #e2e8f0;background:#f8fafc}.ai-cs-shop-head b{flex:1;font-size:15px}',
    '.ai-cs-shop-icon{border:0;background:transparent;font-size:18px;cursor:pointer;padding:4px 6px;border-radius:8px;color:#334155}.ai-cs-shop-icon:hover{background:#eef1f5}',
    '.ai-cs-shop-tools{padding:10px 14px 6px;display:flex;flex-direction:column;gap:8px}.ai-cs-shop-search{width:100%;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:10px;padding:8px 10px;font:13px inherit}',
    '.ai-cs-shop-cats{display:flex;gap:6px;overflow-x:auto;padding-bottom:2px}.ai-cs-shop-cat{flex-shrink:0;border:1px solid #e2e8f0;background:#fff;color:#475569;border-radius:999px;padding:5px 11px;font:600 12px system-ui;cursor:pointer}.ai-cs-shop-cat.on{background:var(--aics-p,#4f46e5);border-color:var(--aics-p,#4f46e5);color:var(--aics-on,#fff)}',
    '.ai-cs-shop-body{flex:1;overflow-y:auto;padding:8px 14px 14px}.ai-cs-shop-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}',
    '.ai-cs-pcard{border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;background:#fff;display:flex;flex-direction:column}.ai-cs-pimg{width:100%;aspect-ratio:1/1;object-fit:cover;background:#f1f5f9;display:flex;align-items:center;justify-content:center;font-size:30px}',
    '.ai-cs-pinfo{padding:8px 9px 9px;display:flex;flex-direction:column;gap:3px;flex:1}.ai-cs-pname{font:600 12.5px/1.3 inherit;color:#0f172a;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.ai-cs-pprice{font:800 13px system-ui;color:var(--aics-p,#4f46e5)}.ai-cs-pnote{font-size:10.5px;color:#94a3b8}',
    '.ai-cs-padd{margin-top:auto;border:0;border-radius:8px;background:var(--aics-p,#4f46e5);color:var(--aics-on,#fff);font:700 12px system-ui;padding:7px 8px;cursor:pointer}.ai-cs-padd:disabled{background:#cbd5e1;color:#fff;cursor:not-allowed}',
    '.ai-cs-step{margin-top:auto;display:flex;align-items:center;justify-content:space-between;border:1px solid var(--aics-border,#c7d2fe);border-radius:8px;overflow:hidden}.ai-cs-step button{border:0;background:var(--aics-soft,#eef2ff);color:var(--aics-p,#4f46e5);width:30px;height:28px;font:700 16px system-ui;cursor:pointer}.ai-cs-step span{font:700 13px system-ui}',
    '.ai-cs-shop-bar{border-top:1px solid #e2e8f0;padding:10px 14px;display:flex;align-items:center;gap:10px;background:#fff}.ai-cs-shop-bar div{flex:1;font-size:12px;color:#64748b}.ai-cs-shop-bar b{display:block;font-size:15px;color:#0f172a}',
    '.ai-cs-shop-primary{border:0;border-radius:10px;background:var(--aics-p,#4f46e5);color:var(--aics-on,#fff);font:700 13px system-ui;padding:10px 16px;cursor:pointer}.ai-cs-shop-primary:disabled{opacity:.5;cursor:not-allowed}',
    '.ai-cs-cline{display:flex;gap:10px;align-items:center;padding:10px 0;border-bottom:1px solid #f1f5f9}.ai-cs-cline img,.ai-cs-cline .ai-cs-pimg{width:52px;height:52px;border-radius:10px;flex-shrink:0;font-size:22px}.ai-cs-cline .ai-cs-cinfo{flex:1;min-width:0}.ai-cs-cline .ai-cs-step{width:96px;margin:0}',
    '.ai-cs-field{display:flex;flex-direction:column;gap:4px;margin-bottom:10px;font:600 12px system-ui;color:#334155}.ai-cs-field input,.ai-cs-field textarea{border:1px solid #cbd5e1;border-radius:10px;padding:9px 10px;font:13px inherit;resize:vertical}',
    '.ai-cs-shop-empty{text-align:center;color:#94a3b8;font-size:13px;padding:40px 10px}.ai-cs-shop-err{color:#e11d48;font-size:12px;margin:6px 0}',
    '.ai-cs-ccard{display:flex;flex-direction:column;gap:8px;margin-top:8px}.ai-cs-crow{display:flex;gap:8px;overflow-x:auto;padding-bottom:4px;max-width:100%}.ai-cs-crow .ai-cs-pcard{width:132px;flex-shrink:0}',
    // "showcase" style (owner 2026-12-08): big rounded card, photo on a soft
    // backdrop, bold name, large price + pill button that turns green once added.
    // Colours / radius / labels come from the company's catalog design (dashboard).
    '.ai-cs-sc .ai-cs-pcard{border:0;border-radius:var(--sc-r,18px);background:#fff;box-shadow:0 1px 3px rgba(15,23,42,.08),0 6px 18px rgba(15,23,42,.07);padding:7px}',
    '.ai-cs-sc .ai-cs-pimg{border-radius:calc(var(--sc-r,18px) - 5px);background:var(--sc-img,#efe6da);font-size:34px}',
    '.ai-cs-sc .ai-cs-pinfo{padding:10px 5px 4px;gap:8px}.ai-cs-sc .ai-cs-pname{font-weight:700;font-size:14px;line-height:1.3;color:#111827}.ai-cs-sc .ai-cs-pdesc{font-size:11.5px;line-height:1.35;color:#64748b;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
    '.ai-cs-sc .ai-cs-pcard{container-type:inline-size}.ai-cs-pfoot{margin-top:auto;display:flex;flex-direction:column;align-items:stretch;gap:8px}.ai-cs-pfoot .ai-cs-pbtn{width:100%}@container (min-width:240px){.ai-cs-pfoot{flex-direction:row;align-items:center;justify-content:space-between}.ai-cs-pfoot .ai-cs-pbtn{width:auto;padding:9px 16px;font-size:13px}.ai-cs-sc .ai-cs-pprice{font-size:18px}}.ai-cs-sc .ai-cs-shop-primary{background:var(--sc-btn,#2b2f26);color:var(--sc-btn-on,#fff);border-radius:12px}.ai-cs-sc .ai-cs-pprice{font:800 15px/1.2 system-ui;color:#111827;letter-spacing:-.02em}',
    '.ai-cs-pbtn{border:0;border-radius:11px;background:var(--sc-btn,#2b2f26);color:var(--sc-btn-on,#fff);font:700 12px system-ui;padding:8px 11px;cursor:pointer;white-space:nowrap;transition:background .15s,transform .1s}.ai-cs-pbtn:active{transform:scale(.96)}',
    '.ai-cs-pbtn.added{background:var(--sc-add,#0b8a3e);color:var(--sc-add-on,#fff)}.ai-cs-pbtn:disabled{background:#cbd5e1;color:#fff;cursor:not-allowed}',
    '.ai-cs-sc .ai-cs-shop-cart{background:var(--sc-btn,#2b2f26);color:var(--sc-btn-on,#fff);border-radius:999px;padding:5px 12px;font:700 13px system-ui}.ai-cs-sc .ai-cs-shop-cart:hover{background:var(--sc-btn,#2b2f26);opacity:.9}',
    '.ai-cs-sc .ai-cs-shop-grid.one{grid-template-columns:minmax(0,1fr)}.ai-cs-sc .ai-cs-shop-grid{gap:12px}.ai-cs-sc .ai-cs-shop-body{background:#f6f7f9}.ai-cs-sc .ai-cs-crow .ai-cs-pcard{width:176px;margin:2px 0 6px}',
    '.ai-cs-clink{align-self:flex-start;border:1px solid var(--aics-border,#c7d2fe);background:var(--aics-soft,#eef2ff);color:var(--aics-p,#4f46e5);border-radius:999px;padding:7px 13px;font:700 12px system-ui;cursor:pointer}'
  ].join('');
  document.head.appendChild(shopCss);

  var shop = { data: null, view: 'catalog', q: '', cat: '' };
  var HEX = /^#[0-9a-f]{6}$/i;
  function design() {
    var d = (shop.data && shop.data.design) || {};
    return {
      style: d.style === 'compact' ? 'compact' : 'showcase', columns: d.columns === 1 ? 1 : 2,
      buttonColor: HEX.test(d.buttonColor || '') ? d.buttonColor : '#2b2f26', addedColor: HEX.test(d.addedColor || '') ? d.addedColor : '#0b8a3e',
      imageBg: HEX.test(d.imageBg || '') ? d.imageBg : '#efe6da', radius: typeof d.radius === 'number' ? Math.max(0, Math.min(28, d.radius)) : 18,
      addLabel: d.addLabel || 'Tambah', addedLabel: d.addedLabel || 'Ditambahkan', showDescription: !!d.showDescription
    };
  }
  // Readable text on a coloured button (dark text on light colours).
  function onColor(hex) { var n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16 & 255) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) > 165 ? '#111827' : '#ffffff'; }
  // Showcase look on a container (the shop panel or a catalog card in the chat).
  function applyDesign(node) {
    var d = design(); var on = d.style === 'showcase';
    node.classList.toggle('ai-cs-sc', on);
    if (!on) return;
    node.style.setProperty('--sc-r', d.radius + 'px'); node.style.setProperty('--sc-img', d.imageBg);
    node.style.setProperty('--sc-btn', d.buttonColor); node.style.setProperty('--sc-btn-on', onColor(d.buttonColor));
    node.style.setProperty('--sc-add', d.addedColor); node.style.setProperty('--sc-add-on', onColor(d.addedColor));
    // Every other shop control (cart − / + stepper, 🛒 button, category chips,
    // "Lihat semua produk", checkout buttons) follows the same theme colour
    // (owner 2026-12-08: "tombol keranjang juga samakan dengan warna tema").
    node.style.setProperty('--aics-p', d.buttonColor); node.style.setProperty('--aics-on', onColor(d.buttonColor));
    node.style.setProperty('--aics-soft', mix(d.buttonColor, 0.1)); node.style.setProperty('--aics-border', mix(d.buttonColor, 0.3));
  }
  // hex colour blended with white: k = share of the colour (0.1 = a light tint).
  function mix(hex, k) {
    var n = parseInt(hex.slice(1), 16), out = '#';
    [n >> 16 & 255, n >> 8 & 255, n & 255].forEach(function (c) { out += ('0' + Math.round(255 - (255 - c) * k).toString(16)).slice(-2); });
    return out;
  }
  function cartKey() { return 'aics_cart_' + String(company || '').toLowerCase(); }
  function readCart() { try { var c = JSON.parse(localStorage.getItem(cartKey()) || '{}'); return c && typeof c === 'object' ? c : {}; } catch (e) { return {}; } }
  var cart = readCart();
  function saveCart() { try { localStorage.setItem(cartKey(), JSON.stringify(cart)); } catch (e) { /* private mode */ } updateBadge(); }
  function el(tag, cls, text) { var x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; }
  function money(n) {
    var cur = (shop.data && shop.data.currency) || 'IDR';
    try { return new Intl.NumberFormat('id-ID', { style: 'currency', currency: cur, maximumFractionDigits: cur === 'IDR' ? 0 : 2 }).format(n); } catch (e) { return cur + ' ' + n; }
  }
  function product(id) { var l = (shop.data && shop.data.products) || []; for (var i = 0; i < l.length; i++) if (l[i].id === Number(id)) return l[i]; return null; }
  function cartLines() { var out = []; for (var id in cart) { var p = product(id); if (p && cart[id] > 0) out.push({ p: p, qty: cart[id] }); } return out; }
  function cartCount() { return cartLines().reduce(function (s, l) { return s + l.qty; }, 0); }
  function cartTotal() { return cartLines().reduce(function (s, l) { return s + l.qty * l.p.price; }, 0); }
  function maxQty(p) { return p.stock == null ? 99 : Math.max(0, p.stock); }
  function setQty(p, q) { q = Math.max(0, Math.min(maxQty(p), q)); if (q) cart[p.id] = q; else delete cart[p.id]; saveCart(); renderShop(); refreshCards(); }
  function imgOf(p) {
    if (!p.image) return el('div', 'ai-cs-pimg', '🛍️');
    var im = el('img', 'ai-cs-pimg'); im.alt = ''; im.loading = 'lazy';
    im.src = p.image.charAt(0) === '/' ? origin + p.image : p.image;
    im.onerror = function () { var ph = el('div', 'ai-cs-pimg', '🛍️'); if (im.parentNode) im.parentNode.replaceChild(ph, im); };
    return im;
  }

  // Header button + cart badge.
  var shopBtn = el('button', 'ai-cs-shop-btn'); shopBtn.type = 'button'; shopBtn.title = 'Katalog & keranjang'; shopBtn.textContent = '🛍️';
  var badge = el('span', 'ai-cs-cart-badge'); shopBtn.appendChild(badge);
  var headEl = box.querySelector('.ai-cs-head'); var closeEl = box.querySelector('.ai-cs-close');
  if (headEl) headEl.insertBefore(shopBtn, closeEl || null);
  shopBtn.onclick = function () { openShop(cartCount() ? 'cart' : 'catalog'); };
  function updateBadge() {
    var n = cartCount(); badge.textContent = n > 99 ? '99+' : String(n); badge.className = 'ai-cs-cart-badge' + (n ? ' show' : '');
    var d = design(); // cart count badge in the theme colour too (showcase)
    badge.style.background = d.style === 'showcase' ? d.buttonColor : ''; badge.style.color = d.style === 'showcase' ? onColor(d.buttonColor) : '';
    badge.style.boxShadow = d.style === 'showcase' ? '0 0 0 2px #fff' : '';
  }

  var panel = el('div', 'ai-cs-shop'); box.appendChild(panel);

  function loadShop(force) {
    if (!company) { shop.data = null; shopBtn.classList.remove('show'); return Promise.resolve(null); }
    if (shop.data && !force) return Promise.resolve(shop.data);
    return fetch(origin + '/chatbot/catalog?company=' + encodeURIComponent(company)).then(function (r) { return r.json(); }).then(function (d) {
      shop.data = d && d.enabled && d.products && d.products.length ? d : null;
      if (shop.data) {
        cart = readCart();
        for (var id in cart) { var p = product(id); if (!p || !p.inStock) delete cart[id]; else if (cart[id] > maxQty(p)) cart[id] = maxQty(p); }
        saveCart();
      }
      shopBtn.classList.toggle('show', !!shop.data); updateBadge();
      return shop.data;
    }).catch(function () { return null; });
  }

  function openShop(view) { loadShop(true).then(function (d) { if (!d) return; shop.view = view || 'catalog'; panel.classList.add('open'); renderShop(); }); }
  function closeShop() { panel.classList.remove('open'); }

  function addButton(p) {
    var q = cart[p.id] || 0;
    if (!p.inStock) { var b0 = el('button', 'ai-cs-padd', 'Stok habis'); b0.type = 'button'; b0.disabled = true; return b0; }
    if (!q) { var b = el('button', 'ai-cs-padd', '+ Keranjang'); b.type = 'button'; b.onclick = function (e) { e.stopPropagation(); setQty(p, 1); }; return b; }
    var s = el('div', 'ai-cs-step');
    var minus = el('button', null, '−'); minus.type = 'button'; minus.onclick = function (e) { e.stopPropagation(); setQty(p, q - 1); };
    var plus = el('button', null, '+'); plus.type = 'button'; plus.disabled = q >= maxQty(p); plus.onclick = function (e) { e.stopPropagation(); setQty(p, q + 1); };
    s.appendChild(minus); s.appendChild(el('span', null, String(q))); s.appendChild(plus);
    return s;
  }
  // Showcase pill: "Tambah" → in the cart it turns green ("✓ Ditambahkan");
  // tapping it then opens the cart, where the quantity is changed.
  function pillButton(p) {
    var d = design(); var q = cart[p.id] || 0;
    var b = el('button', 'ai-cs-pbtn'); b.type = 'button';
    if (!p.inStock) { b.textContent = 'Stok habis'; b.disabled = true; return b; }
    if (!q) { b.textContent = d.addLabel; b.onclick = function (e) { e.stopPropagation(); setQty(p, 1); }; return b; }
    b.className = 'ai-cs-pbtn added'; b.textContent = '✓ ' + d.addedLabel + (q > 1 ? ' · ' + q : '');
    b.title = 'Lihat keranjang'; b.onclick = function (e) { e.stopPropagation(); openShop('cart'); };
    return b;
  }
  function productCard(p) {
    var d = design();
    if (d.style === 'showcase') {
      var sc = el('div', 'ai-cs-pcard'); sc.setAttribute('data-pid', String(p.id));
      sc.appendChild(imgOf(p));
      var si = el('div', 'ai-cs-pinfo');
      si.appendChild(el('div', 'ai-cs-pname', p.name));
      if (d.showDescription && p.description) si.appendChild(el('div', 'ai-cs-pdesc', p.description));
      else if (p.description) sc.title = p.description;
      if (p.stock != null && p.stock > 0 && p.stock <= 5) si.appendChild(el('div', 'ai-cs-pnote', 'Sisa ' + p.stock));
      var foot = el('div', 'ai-cs-pfoot');
      foot.appendChild(el('div', 'ai-cs-pprice', p.priceText || money(p.price)));
      foot.appendChild(pillButton(p));
      si.appendChild(foot); sc.appendChild(si);
      return sc;
    }
    var c = el('div', 'ai-cs-pcard'); c.setAttribute('data-pid', String(p.id));
    c.appendChild(imgOf(p));
    var info = el('div', 'ai-cs-pinfo');
    info.appendChild(el('div', 'ai-cs-pname', p.name));
    info.appendChild(el('div', 'ai-cs-pprice', p.priceText || money(p.price)));
    if (p.stock != null && p.stock > 0 && p.stock <= 5) info.appendChild(el('div', 'ai-cs-pnote', 'Sisa ' + p.stock));
    if (p.description) { c.title = p.description; }
    info.appendChild(addButton(p));
    c.appendChild(info);
    return c;
  }
  // Keep the catalog cards inside chat bubbles in step with the cart.
  function refreshCards() {
    var cards = log.querySelectorAll('.ai-cs-crow .ai-cs-pcard');
    for (var i = 0; i < cards.length; i++) { var p = product(cards[i].getAttribute('data-pid')); if (p) cards[i].parentNode.replaceChild(productCard(p), cards[i]); }
  }

  function shopHead(title, back) {
    var h = el('div', 'ai-cs-shop-head');
    var b = el('button', 'ai-cs-shop-icon', back ? '←' : '✕'); b.type = 'button'; b.title = back ? 'Kembali' : 'Tutup';
    b.onclick = function () { if (back) { shop.view = back; renderShop(); } else closeShop(); };
    h.appendChild(b); h.appendChild(el('b', null, title));
    if (shop.view === 'catalog') { var cb = el('button', 'ai-cs-shop-icon ai-cs-shop-cart', '🛒 ' + cartCount()); cb.type = 'button'; cb.onclick = function () { shop.view = 'cart'; renderShop(); }; h.appendChild(cb); }
    return h;
  }
  function cartBar(label, onClick, disabled) {
    var bar = el('div', 'ai-cs-shop-bar');
    var t = el('div', null, cartCount() + ' item'); t.appendChild(el('b', null, money(cartTotal()))); bar.appendChild(t);
    var go = el('button', 'ai-cs-shop-primary', label); go.type = 'button'; go.disabled = !!disabled; go.onclick = onClick; bar.appendChild(go);
    return bar;
  }

  function renderShop() {
    if (!panel.classList.contains('open') || !shop.data) return;
    var keepFocus = document.activeElement && document.activeElement.className === 'ai-cs-shop-search';
    panel.innerHTML = '';
    applyDesign(panel);
    if (shop.view === 'catalog') {
      panel.appendChild(shopHead('Katalog'));
      var tools = el('div', 'ai-cs-shop-tools');
      var search = el('input', 'ai-cs-shop-search'); search.placeholder = 'Cari produk…'; search.value = shop.q;
      search.oninput = function () { shop.q = search.value; renderShop(); };
      tools.appendChild(search);
      if (shop.data.categories.length > 1) {
        var cats = el('div', 'ai-cs-shop-cats');
        [''].concat(shop.data.categories).forEach(function (c) {
          var b = el('button', 'ai-cs-shop-cat' + (shop.cat === c ? ' on' : ''), c || 'Semua'); b.type = 'button';
          b.onclick = function () { shop.cat = c; renderShop(); }; cats.appendChild(b);
        });
        tools.appendChild(cats);
      }
      panel.appendChild(tools);
      var body = el('div', 'ai-cs-shop-body'); var grid = el('div', 'ai-cs-shop-grid' + (design().columns === 1 ? ' one' : ''));
      var q = shop.q.trim().toLowerCase();
      var list = shop.data.products.filter(function (p) { return (!shop.cat || p.category === shop.cat) && (!q || (p.name + ' ' + (p.description || '') + ' ' + (p.category || '')).toLowerCase().indexOf(q) >= 0); });
      list.forEach(function (p) { grid.appendChild(productCard(p)); });
      body.appendChild(list.length ? grid : el('div', 'ai-cs-shop-empty', 'Produk tidak ditemukan.'));
      panel.appendChild(body);
      panel.appendChild(cartBar('Lihat keranjang', function () { shop.view = 'cart'; renderShop(); }, !cartCount()));
      if (keepFocus) { search.focus(); search.setSelectionRange(search.value.length, search.value.length); }
    } else if (shop.view === 'cart') {
      panel.appendChild(shopHead('Keranjang', 'catalog'));
      var body2 = el('div', 'ai-cs-shop-body');
      var lines = cartLines();
      if (!lines.length) body2.appendChild(el('div', 'ai-cs-shop-empty', 'Keranjang masih kosong.'));
      lines.forEach(function (l) {
        var row = el('div', 'ai-cs-cline'); row.appendChild(imgOf(l.p));
        var info = el('div', 'ai-cs-cinfo'); info.appendChild(el('div', 'ai-cs-pname', l.p.name)); info.appendChild(el('div', 'ai-cs-pprice', money(l.p.price * l.qty)));
        row.appendChild(info); row.appendChild(addButton(l.p)); body2.appendChild(row);
      });
      panel.appendChild(body2);
      panel.appendChild(cartBar('Checkout', function () { shop.view = 'checkout'; renderShop(); }, !lines.length));
    } else {
      panel.appendChild(shopHead('Data pemesan', 'cart'));
      var form = el('form', 'ai-cs-shop-body');
      var saved = {}; try { saved = JSON.parse(localStorage.getItem('aics_buyer') || '{}') || {}; } catch (e) { saved = {}; }
      function field(label, name, type, required, ph) {
        var f = el('label', 'ai-cs-field', label + (required ? ' *' : ''));
        var i = el(type === 'textarea' ? 'textarea' : 'input'); i.name = name; if (type !== 'textarea') i.type = type; else i.rows = 3;
        i.required = !!required; i.placeholder = ph || ''; i.value = saved[name] || ''; f.appendChild(i); form.appendChild(f); return i;
      }
      var fn = field('Nama lengkap', 'name', 'text', true);
      var fp = field('Nomor HP / WhatsApp', 'phone', 'tel', true, '08…');
      var fa = field('Alamat pengiriman', 'address', 'textarea', shop.data.requireAddress, 'Jalan, nomor, kelurahan, kota, kode pos');
      var fnote = field('Catatan (opsional)', 'note', 'textarea', false);
      var err = el('div', 'ai-cs-shop-err'); form.appendChild(err);
      var sum = el('div', 'ai-cs-pnote'); sum.textContent = cartLines().map(function (l) { return l.p.name + ' × ' + l.qty; }).join(', '); form.appendChild(sum);
      panel.appendChild(form);
      var submit;
      var bar = cartBar('Buat pesanan', function () {
        if (!form.reportValidity()) return;
        submit.disabled = true; submit.textContent = 'Memproses…'; err.textContent = '';
        var buyer = { name: fn.value.trim(), phone: fp.value.trim(), address: fa.value.trim(), note: fnote.value.trim() };
        try { localStorage.setItem('aics_buyer', JSON.stringify({ name: buyer.name, phone: buyer.phone, address: buyer.address })); } catch (e) { /* private mode */ }
        fetch(origin + '/chatbot/order', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ company: company, sessionId: sessionId, items: cartLines().map(function (l) { return { productId: l.p.id, qty: l.qty }; }), customer: buyer }) })
          .then(function (r) { return r.json(); }).then(function (d) {
            if (!d || !d.ok) { err.textContent = (d && d.reason) || 'Pesanan gagal dibuat, coba lagi.'; submit.disabled = false; submit.textContent = 'Buat pesanan'; loadShop(true).then(function () { /* stock may have changed */ }); return; }
            cart = {}; saveCart(); closeShop(); refreshCards();
            add('bot', d.instructions);
            if (d.qrisUrl) add('bot', null, 'QRIS', origin + d.qrisUrl);
            addProofCard(d.order.code);
            loadShop(true);
          }).catch(function () { err.textContent = 'Koneksi bermasalah, coba lagi.'; submit.disabled = false; submit.textContent = 'Buat pesanan'; });
      });
      submit = bar.querySelector('button');
      panel.appendChild(bar);
    }
  }

  // "Upload bukti transfer" under the payment instructions.
  function addProofCard(code) {
    var wrap = el('div', 'ai-cs-card-btns');
    var file = el('input'); file.type = 'file'; file.accept = 'image/*,application/pdf'; file.style.display = 'none';
    var b = el('button', 'ai-cs-card-btn', '📎 Upload bukti transfer'); b.type = 'button';
    b.onclick = function () { file.click(); };
    file.onchange = function () {
      var f = file.files && file.files[0]; if (!f) return;
      b.disabled = true; b.textContent = 'Mengunggah…';
      var fd = new FormData(); fd.append('company', company); fd.append('sessionId', sessionId); fd.append('code', code); fd.append('file', f);
      fetch(origin + '/chatbot/order/proof', { method: 'POST', body: fd }).then(function (r) { return r.json(); }).then(function (d) {
        if (d && d.ok) { b.textContent = '✅ Bukti terkirim'; add('user', '📎 Bukti transfer ' + code); add('bot', d.message); }
        else { b.disabled = false; b.textContent = '📎 Upload bukti transfer'; add('bot', (d && d.reason) || 'Upload gagal, coba lagi.'); }
      }).catch(function () { b.disabled = false; b.textContent = '📎 Upload bukti transfer'; });
    };
    wrap.appendChild(b); wrap.appendChild(file);
    add('bot', 'Pesanan ' + code + ' — sudah transfer? Kirim buktinya di sini:', null, null, wrap);
  }

  // The catalog card the AI sends ("lihat produk", "mau order"…).
  function showCatalogCard() {
    loadShop(true).then(function (d) {
      if (!d) return;
      var wrap = el('div', 'ai-cs-ccard'); applyDesign(wrap); var row = el('div', 'ai-cs-crow');
      d.products.slice(0, 8).forEach(function (p) { row.appendChild(productCard(p)); });
      wrap.appendChild(row);
      var more = el('button', 'ai-cs-clink', 'Lihat semua ' + d.products.length + ' produk →'); more.type = 'button';
      more.onclick = function () { openShop('catalog'); };
      wrap.appendChild(more);
      add('bot', null, null, null, wrap);
    });
  }
  loadShop(false);
  updateBadge();
