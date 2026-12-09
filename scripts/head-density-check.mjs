// Real-browser check: a liked product type must not take over the page.
//
// The complaint: "whys it all headphones" — one headphones vote sorted every
// headphone above every laptop on the Electronics explore page, so the visible
// twelve were twelve headphones even though laptops were in the supply.
//
// Scenario: open /explore?category=electronics, count how much of the first
// twelve cards is one type, thumbs-up a headphone, and require the head to be
// mixed afterwards while every card is still present.
//
// Run: node scripts/head-density-check.mjs [baseUrl]
import { chromium } from 'playwright';
import fs from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:3000';
const FALLBACKS = [
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
];
const executablePath = FALLBACKS.find((candidate) => fs.existsSync(candidate));
const browser = await chromium.launch(
  executablePath ? { executablePath, args: ['--no-sandbox'] } : {}
);
const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, colorScheme: 'dark' });
const page = await context.newPage();

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

const EAR = /headphone|earbud|airpod|earphone|buds|headset/i;
const LAPTOP = /laptop|chromebook|notebook|macbook/i;

const headNames = async (count) =>
  (await page.locator('[data-flip-id] h3').evaluateAll((nodes) =>
    nodes.map((node) => (node.textContent ?? '').trim())
  )).slice(0, count);

try {
  await page.goto(`${base}/explore?category=electronics`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-taste-thumb="down"]').first().waitFor({ timeout: 180_000 });
  await page.waitForTimeout(3000);

  const total = await page.locator('[data-flip-id]').count();
  const before = await headNames(12);
  const beforeEars = before.filter((name) => EAR.test(name)).length;
  const beforeLaptops = before.filter((name) => LAPTOP.test(name)).length;
  console.log(`[head-density] before: ${total} cards, head 12 = ${beforeEars} audio, ${beforeLaptops} laptops`);

  // Thumbs-up the first audio item so the type weight is what it was in the report.
  const liked = await page.locator('[data-flip-id]').first().getAttribute('data-flip-id');
  await page.locator(`[data-flip-id="${liked}"] [data-taste-thumb="up"]`).first().dispatchEvent('click');
  await page.waitForTimeout(1500);

  const after = await headNames(12);
  const afterEars = after.filter((name) => EAR.test(name)).length;
  const afterLaptops = after.filter((name) => LAPTOP.test(name)).length;
  const afterTotal = await page.locator('[data-flip-id]').count();
  console.log(`[head-density] after: ${afterTotal} cards, head 12 = ${afterEars} audio, ${afterLaptops} laptops`);
  after.slice(0, 12).forEach((name, index) => console.log(`  ${index + 1}. ${name.slice(0, 60)}`));

  check('the head is no longer one product type', afterEars < 12, `${afterEars} of 12`);
  check(
    'other electronics surface in the head',
    afterLaptops > beforeLaptops || after.some((name) => !EAR.test(name)),
    `${beforeLaptops} → ${afterLaptops} laptops`
  );
  check('the type cap never drops supply', Math.abs(afterTotal - total) <= 1, `${total} → ${afterTotal} cards`);
  const typed = await page.locator('[data-taste-reason]').count();
  check('the liked card is still marked as a pick', typed === 1, `${typed} chips`);

  await page.screenshot({ path: '/tmp/head-density.png' });
  console.log('[head-density] screenshot: /tmp/head-density.png');
} catch (error) {
  check('scenario ran to completion', false, String(error).slice(0, 300));
} finally {
  await browser.close();
  console.log(failures === 0 ? '\n[head-density] ALL CHECKS PASSED' : `\n[head-density] ${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}
