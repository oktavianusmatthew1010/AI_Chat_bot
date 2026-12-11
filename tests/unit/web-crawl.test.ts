// Knowledge base from a website (owner 2026-12-05). No network: pure helpers
// + the SSRF guard on a local server (which the guard must refuse).
import { describe, it, expect } from 'vitest';
import http from 'node:http';
import { extractPage, normalizeUrl, inScope, parseRobots, robotsAllows, parseSitemap, contentHash, sourceKey } from '../../src/ingest/web-crawl.js';
import { isPublicIp, checkUrlShape, safeFetch } from '../../src/ingest/web-fetch.js';
import { dominantLang } from '../../src/ingest/kb-language.js';

const HTML = `<!doctype html><html><head><title>Bantuan | Toko</title><script>var x=1</script><style>.a{}</style></head><body>
<header><nav><a href="/">Home</a><a href="/promo?utm_source=x#top">Promo</a></nav></header>
<main><h1>Pengiriman</h1><p>Pesanan dikirim dalam 1–2 hari kerja setelah pembayaran dikonfirmasi.</p>
<h2>Ongkos kirim</h2><ul><li>Jabodetabek: Rp10.000</li><li>Luar Jawa: Rp35.000</li></ul>
<table><tr><th>Kurir</th><th>Estimasi</th></tr><tr><td>JNE</td><td>2 hari</td></tr></table>
<a href="/bantuan/retur">Retur</a><a href="https://other.com/x">Other</a><a href="/file.pdf">PDF</a></main>
<footer>© 2026 Toko — semua hak dilindungi</footer><div class="cookie-banner">Kami memakai cookie</div></body></html>`;

describe('extractPage', () => {
  const p = extractPage(HTML);
  it('keeps title, headings, lists and table rows', () => {
    expect(p.title).toBe('Bantuan | Toko');
    expect(p.text).toMatch(/# Pengiriman/);
    expect(p.text).toMatch(/# Ongkos kirim/);
    expect(p.text).toMatch(/- Jabodetabek: Rp10\.000/);
    expect(p.text).toMatch(/JNE \| 2 hari/);
  });
  it('drops nav, footer, scripts, styles and cookie banners', () => {
    expect(p.text).not.toMatch(/var x|\.a\{\}|semua hak|cookie|Home/);
  });
  it('collects links for the crawl', () => expect(p.links).toContain('/bantuan/retur'));
});

describe('extractPage main-content pick (rrfx.co.id 2026-12-07)', () => {
  it('a small <article> card does not replace the whole landing page', () => {
    const long = 'Kenapa memilih kami? Teregulasi resmi, eksekusi cepat, support 24 jam. '.repeat(10);
    const html = `<html><body><section><h2>Keunggulan</h2><p>${long}</p></section><article><h3>Andi</h3><p>Testimoni singkat.</p></article></body></html>`;
    const p = extractPage(html);
    expect(p.text).toContain('Keunggulan');
    expect(p.text).toContain('Testimoni singkat');
  });
  it('a real <main>/<article> that holds the content still narrows the page', () => {
    const html = `<html><body><div class="promo">Promo kecil</div><main><h1>Artikel</h1><p>${'isi artikel panjang '.repeat(30)}</p></main></body></html>`;
    expect(extractPage(html).text).not.toContain('Promo kecil');
  });
});

describe('URL scope', () => {
  it('normalises: no hash / tracking, no files, no trailing slash', () => {
    expect(normalizeUrl('/promo?utm_source=x&id=2#top', 'https://Toko.com/bantuan')).toBe('https://toko.com/promo?id=2');
    expect(normalizeUrl('/file.pdf', 'https://toko.com/')).toBeNull();
    expect(normalizeUrl('mailto:a@b.c', 'https://toko.com/')).toBeNull();
    expect(normalizeUrl('https://toko.com/bantuan/', 'https://toko.com/')).toBe('https://toko.com/bantuan');
  });
  it('same host (www ignored), under the start path', () => {
    expect(inScope('https://www.toko.com/bantuan/retur', 'https://toko.com/bantuan/')).toBe(true);
    expect(inScope('https://toko.com/blog/x', 'https://toko.com/bantuan/')).toBe(false);
    expect(inScope('https://other.com/bantuan/x', 'https://toko.com/bantuan/')).toBe(false);
    expect(inScope('https://toko.com/anything', 'https://toko.com/')).toBe(true);
  });
  it('one knowledge source per page', () => expect(sourceKey('https://www.toko.com/bantuan?x=1')).toBe('web:toko.com/bantuan?x=1'));
});

describe('robots.txt + sitemap', () => {
  const r = parseRobots('User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin\nDisallow: /*.php$\nAllow: /admin/help\nSitemap: https://toko.com/sm.xml');
  it('applies the * group only', () => {
    expect(robotsAllows(r, 'https://toko.com/bantuan')).toBe(true);
    expect(robotsAllows(r, 'https://toko.com/admin/users')).toBe(false);
    expect(robotsAllows(r, 'https://toko.com/admin/help')).toBe(true);
    expect(robotsAllows(r, 'https://toko.com/x.php')).toBe(false);
    expect(r.sitemaps).toEqual(['https://toko.com/sm.xml']);
  });
  it('reads urlset and sitemap index', () => {
    expect(parseSitemap('<urlset><url><loc>https://t.com/a?x=1&amp;y=2</loc></url><url><loc> https://t.com/b </loc></url></urlset>').pages).toEqual(['https://t.com/a?x=1&y=2', 'https://t.com/b']);
    expect(parseSitemap('<sitemapindex><sitemap><loc>https://t.com/s1.xml</loc></sitemap></sitemapindex>').sitemaps).toEqual(['https://t.com/s1.xml']);
  });
  it('content hash is stable', () => expect(contentHash('a')).toBe(contentHash('a')));
});

describe('SSRF guard (rule 4c)', () => {
  it.each(['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '224.0.0.1'])('%s is not public', (ip) => expect(isPublicIp(ip)).toBe(false));
  it.each(['8.8.8.8', '104.16.1.1', '2606:4700::1111'])('%s is public', (ip) => expect(isPublicIp(ip)).toBe(true));
  it.each(['http://localhost:3000', 'http://169.254.169.254/latest', 'ftp://toko.com', 'https://user:pw@toko.com', 'https://toko.com:8443/', 'http://db.internal/', 'http://[::1]/'])('refuses %s', (u) => expect(() => checkUrlShape(u)).toThrow());
  it('a host resolving to a private address is refused at connect time', async () => {
    await expect(safeFetch('http://localhost.localtest.me/')).rejects.toThrow(); // resolves to 127.0.0.1
  });
  it('a redirect to an internal address is refused', async () => {
    // Even a local server we reach directly by IP is refused before connecting.
    const srv = http.createServer((_q, res) => { res.writeHead(302, { location: 'http://169.254.169.254/' }); res.end(); }).listen(0);
    const port = (srv.address() as { port: number }).port;
    await expect(safeFetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
    srv.close();
  });
});

describe('knowledge language (owner 2026-12-05)', () => {
  it('tells Indonesian and English pages apart', () => {
    expect(dominantLang('Pesanan dikirim dalam 1–2 hari kerja setelah pembayaran.\nBagaimana cara retur barang yang rusak?\nSilakan hubungi kami untuk bantuan.')).toBe('id');
    expect(dominantLang('Orders ship within 1-2 business days after payment.\nHow do I return a damaged item?\nPlease contact us for help with your order.')).toBe('en');
    expect(dominantLang('OK')).toBeNull();
  });
});

describe('knowledge chunk language (KB follows market language)', () => {
  it('tags Indonesian text as id, English as en, Tagalog as tl', async () => {
    const { detectKnowledgeLang } = await import('../../src/ingest/knowledge.js');
    expect(detectKnowledgeLang('Pengiriman', 'Pesanan Anda akan dikirim dalam 2 hari kerja setelah pembayaran diterima.\nJika paket belum sampai, silakan hubungi kami dengan nomor resi.')).toBe('id');
    expect(detectKnowledgeLang('Shipping', 'Your order will be shipped within 2 business days after payment is received.\nIf your package has not arrived, please contact us with your tracking number.')).toBe('en');
    expect(detectKnowledgeLang(null, 'Salamat po sa inyong paghihintay.')).toBe('tl');
  });
});

describe('JavaScript sites (React / SPA)', () => {
  it('recognises an app shell', async () => {
    const { looksLikeAppShell } = await import('../../src/ingest/web-render.js');
    expect(looksLikeAppShell('<html><body><div id="root"></div><script type="module" src="/assets/index.js"></script></body></html>')).toBe(true);
    expect(looksLikeAppShell('<html><body><div id="__next"></div></body></html>')).toBe(true);
    expect(looksLikeAppShell('<html><body><p>Hello</p></body></html>')).toBe(false);
  });
  it('reads sitemap entries of the production host from the host being crawled', async () => {
    const { onOrigin } = await import('../../src/ingest/web-crawl.js');
    expect(onOrigin('https://www.rrexpress.com.sg/contact-us', 'https://staging.rrexpress.com.sg')).toBe('https://staging.rrexpress.com.sg/contact-us');
    expect(onOrigin('/faq?x=1', 'https://a.com')).toBe('https://a.com/faq?x=1');
  });
});

describe('listing pages go to the back of the crawl queue', () => {
  it('recognises tag / category / author / pagination URLs', async () => {
    const { isListingUrl } = await import('../../src/ingest/web-crawl.js');
    for (const u of ['https://optimark.ai/blog/tag/seo', 'https://optimark.ai/blog/kategori/seo', 'https://x.com/category/news/', 'https://x.com/author/budi', 'https://x.com/blog/page/2', 'https://x.com/blog?page=3'])
      expect(isListingUrl(u), u).toBe(true);
    for (const u of ['https://optimark.ai/blog/cara-riset-keyword', 'https://optimark.ai/harga', 'https://optimark.ai/', 'https://x.com/tagihan', 'https://x.com/pages/about'])
      expect(isListingUrl(u), u).toBe(false);
  });
});
