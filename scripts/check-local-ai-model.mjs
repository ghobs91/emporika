// Real-browser check of the on-device model policy (does a page load download
// the 0.9 GB model? does the opt-in tap start it?).
//
// Usage: node scripts/check-local-ai-model.mjs [baseUrl]     (default http://localhost:3000)
// Expect: phone UA -> 0 model requests, no caches; desktop -> 0 on load,
// download starts only after the "Enable on-device AI" click.

import { chromium, devices } from 'playwright';
const BASE = process.argv[2] ?? 'http://localhost:3000';
const browser = await chromium.launch({ executablePath: process.env.HOME + '/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' });
const MODEL_RE = /huggingface\.co|\.mlc|mlc-ai|tensor-cache|mlc-chat-config/;

async function cachesDump(page) {
  return page.evaluate(async () => {
    try {
      const names = await caches.keys();
      const out = {};
      for (const n of names) { const c = await caches.open(n); out[n] = (await c.keys()).length; }
      return out;
    } catch (e) { return { error: String(e).slice(0, 60) }; }
  });
}

// ── 1. Phone (iOS UA): nothing may touch the model ─────────────────────
{
  const ctx = await browser.newContext({ ...devices['iPhone 14'], hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  const modelReqs = [];
  page.on('request', (r) => { if (MODEL_RE.test(r.url())) modelReqs.push(r.url().slice(0, 100)); });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 140)));
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForTimeout(15000);
  console.log('[phone] model requests on load:', modelReqs.length, modelReqs.slice(0, 3));
  console.log('[phone] caches after load:', JSON.stringify(await cachesDump(page)));
  console.log('[phone] h2s:', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('h2')].map((h) => h.textContent?.trim()).slice(0, 4))));
  console.log('[phone] enable button present:', await page.locator('[data-testid="local-ai-enable"]').count());
  console.log('[phone] pageerrors:', errors.length ? errors : '(none)');
  await ctx.close();
}

// ── 2. Desktop: load must not download; tap must start it ──────────────
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const modelReqs = [];
  page.on('request', (r) => { if (MODEL_RE.test(r.url())) modelReqs.push(r.url()); });
  const apiReqs = [];
  page.on('request', (r) => { if (r.url().includes('/api/')) apiReqs.push(r.url().replace(BASE, '')); });
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForTimeout(12000);
  console.log('[desktop] model requests on load:', modelReqs.length);
  console.log('[desktop] caches after load:', JSON.stringify(await cachesDump(page)));

  // Real search, then look for the opt-in control.
  const input = page.locator('input[type="search"], input[placeholder*="Search"], input[placeholder*="search"]').first();
  await input.fill('robot vacuum');
  await input.press('Enter');
  await page.waitForTimeout(2000);
  const btn = page.locator('[data-testid="local-ai-enable"]');
  const deadline = Date.now() + 120000;
  while ((await btn.count()) === 0 && Date.now() < deadline) await page.waitForTimeout(2000);
  console.log('[desktop] search triggered, enable button count:', await btn.count(), '| label:', (await btn.count()) ? (await btn.innerText()).replace(/\s+/g, ' ') : '');
  console.log('[desktop] model requests before tap:', modelReqs.length);
  if (await btn.count()) {
    await btn.first().click();
    await page.waitForTimeout(15000);
    console.log('[desktop] model requests after tap:', modelReqs.length, modelReqs.slice(0, 2).map((u) => u.slice(0, 90)));
    console.log('[desktop] caches after tap:', JSON.stringify(await cachesDump(page)));
    console.log('[desktop] progress pill:', await page.locator('[data-testid="local-ai-progress"], [data-testid="local-ai-ready"]').count());
  }
  await ctx.close();
}
await browser.close();
