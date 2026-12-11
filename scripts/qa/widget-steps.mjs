const pw = await import('/root/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core/index.js');
const chromium = pw.chromium ?? pw.default.chromium;
const b = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell' });
const p = await (await b.newContext({ viewport: { width: 430, height: 1250 } })).newPage();
await p.addInitScript((s) => { try { sessionStorage.setItem('aics_sandbox_session_id', s); } catch {} }, process.argv[2]);
await p.goto(process.argv[3], { waitUntil: 'networkidle' }); await p.waitForTimeout(1500);
const bots = () => p.locator('.ai-cs-log .ai-cs-bot');
const wait = async (n) => { for (let i = 0; i < 90; i++) { await p.waitForTimeout(1000); if (await bots().count() > n && !(await p.locator('.ai-cs-typing').count())) break; } await p.waitForTimeout(5000); };
for (const s of JSON.parse(process.argv[4])) {
  const n = await bots().count();
  if (s.startsWith('imgtext:')) { const [f, ...t] = s.slice(8).split('|'); await p.setInputFiles('.ai-cs-file', f); await p.waitForTimeout(800); await p.fill('.ai-cs-input', t.join('|')); await p.click('.ai-cs-send'); }
  else if (s.startsWith('img:')) { await p.setInputFiles('.ai-cs-file', s.slice(4)); await p.waitForTimeout(800); await p.click('.ai-cs-send'); }
  else { await p.fill('.ai-cs-input', s); await p.click('.ai-cs-send'); }
  await wait(n);
  console.log(`MEMBER: ${s.startsWith('img') ? '[screenshot] ' + (s.split('|')[1] ?? '').slice(0, 80) : s}\n` + (await bots().allTextContents()).slice(n).map((x) => '  AI: ' + x.replace(/\s+/g, ' ').slice(0, 200)).join('\n'));
}
await p.evaluate(() => { const l = document.querySelector('.ai-cs-log'); if (l) l.scrollTop = l.scrollHeight; }); await p.waitForTimeout(1500);
await p.screenshot({ path: process.argv[5] }); await b.close();
