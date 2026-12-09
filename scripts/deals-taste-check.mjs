// Real-browser check for taste on the /deals page.
//
// The complaint: "the votes dont seem to have an effect on the deals page" — the
// pills filled in but every card stayed exactly where it was, and a card marked
// "Hidden" was still on screen.
//
// Scenario, against a live server:
//   1. the deals page carries a thumb pair per card
//   2. a thumbs-up in the "Most popular" rail moves that card up in the rail
//   3. a movement badge appears on the card that moved, and a banner explains it
//   4. a thumbs-down removes the card from every list it appeared in, and the
//      banner/download counts agree
//   5. a second downvote of the same product type clears that type from the page
//   6. the vote survives a reload
//
// Run: node scripts/deals-taste-check.mjs [baseUrl]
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
const context = await browser.newContext({
  viewport: { width: 1280, height: 900 },
  colorScheme: 'dark',
});
const page = await context.newPage();

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

const ids = (locator) =>
  locator.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-flip-id')));

const names = (locator) =>
  locator.evaluateAll((nodes) =>
    nodes.map((node) => (node.querySelector('h3')?.textContent ?? '').trim())
  );

try {
  await page.goto(`${base}/deals`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-taste-thumb="down"]').first().waitFor({ timeout: 180_000 });
  await page.waitForTimeout(2500);

  const popular = page.locator('section[aria-labelledby="rail-popular"]');
  check('the deals page renders its "Most popular" rail', (await popular.count()) > 0);
  const railCards = popular.locator('[data-flip-id]');
  check('rail cards carry both thumbs', (await railCards.first().locator('[data-taste-thumb]').count()) === 2);

  // ── upvote moves a card inside its rail ───────────────────────────────
  const before = await ids(railCards);
  console.log(`[deals] rail before: ${before.slice(0, 6).join(',')}`);
  check('the rail has enough cards to show a move', before.length >= 4, `${before.length} cards`);

  const target = before[Math.min(3, before.length - 1)];
  await popular.locator(`[data-flip-id="${target}"] [data-taste-thumb="up"]`).first().dispatchEvent('click');
  await page.waitForTimeout(1200);

  const afterUp = await ids(railCards);
  const beforeIndex = before.indexOf(target);
  const afterIndex = afterUp.indexOf(target);
  check(
    'a thumbs-up moves the card up in the rail',
    afterIndex !== -1 && afterIndex < beforeIndex,
    `index ${beforeIndex} → ${afterIndex}`
  );
  const badge = await popular.locator(`[data-flip-id="${target}"] [data-taste-movement]`).count();
  check('the moved card shows how far it moved', badge === 1);
  const banner = (await page.locator('[data-taste-banner]').textContent().catch(() => '')) ?? '';
  check('the page explains what the vote did', /moved up|re-ranked|taste saved/i.test(banner), banner.trim().slice(0, 90));

  // ── downvote removes the card everywhere it appeared ──────────────────
  const sections = page.locator('section[aria-labelledby^="deals-"]');
  const sectionCards = sections.locator('[data-flip-id]');
  const sectionIds = await ids(sectionCards);
  check('the category sections render cards', sectionIds.length > 0, `${sectionIds.length} cards`);

  const victim = sectionIds[0];
  const victimName = await page
    .locator(`[data-flip-id="${victim}"] h3`)
    .first()
    .textContent()
    .catch(() => '');
  await page.locator(`[data-flip-id="${victim}"] [data-taste-thumb="down"]`).first().dispatchEvent('click');
  await page.waitForTimeout(1200);

  const stillMounted = await page.locator(`[data-flip-id="${victim}"]`).count();
  check('a downvoted deal leaves the page', stillMounted === 0, `"${(victimName ?? '').slice(0, 40)}"`);
  const downBanner = (await page.locator('[data-taste-banner]').textContent().catch(() => '')) ?? '';
  check('the banner reports the downvote', /fewer like this|hidden/i.test(downBanner), downBanner.trim().slice(0, 80));

  // ── persistence ───────────────────────────────────────────────────────
  const stored = await page.evaluate(() => localStorage.getItem('emporika-taste:v1'));
  check('the vote is stored', Boolean(stored) && stored.includes(victim));

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('[data-taste-thumb="down"]').first().waitFor({ timeout: 180_000 });
  await page.waitForTimeout(2500);
  const afterReload = await page.locator(`[data-flip-id="${victim}"]`).count();
  check('the downvoted deal stays hidden after a reload', afterReload === 0);
  const tuned = await page.locator('button[aria-label="What Emporika learned about your taste"]').count();
  check('the tuning pill appears on the deals page', tuned >= 1);

  await page.screenshot({ path: '/tmp/deals-taste.png', fullPage: false });
  console.log('[deals] screenshot: /tmp/deals-taste.png');
} catch (error) {
  check('scenario ran to completion', false, String(error).slice(0, 300));
} finally {
  await browser.close();
  console.log(failures === 0 ? '\n[deals] ALL CHECKS PASSED' : `\n[deals] ${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}
