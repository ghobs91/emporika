// Real-browser check for group suppression and the rank badges the shopper
// complained about ("no matter how many rugs I downvote there are still more",
// "the cards are now just skipping numbers").
//
// Scenario: the Popular carousel really is full of Walmart area rugs.
//   1. one thumbs-down removes exactly that card — the siblings stay
//   2. a second downvote on the same product type removes the whole group
//   3. the badges renumber, so the row reads #1..#N with no gaps
//   4. the banner names the group ("Rugs hidden from your lists")
//   5. "Show again" in the sheet brings the siblings back, leaving only the two
//      products the shopper actually voted on hidden
//
// Run against a live server: node scripts/suppression-check.mjs [baseUrl]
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
  viewport: { width: 420, height: 900 },
  deviceScaleFactor: 2,
  colorScheme: 'dark',
});
const page = await context.newPage();

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

const RUG = /area rug/i;

/** Cards in the Popular row: id, name, badge number. */
const rowCards = (section) =>
  section.locator('[data-flip-id]').evaluateAll((nodes) =>
    nodes.map((node) => {
      const badge = [...node.querySelectorAll('span')]
        .map((span) => (span.textContent ?? '').trim())
        .find((text) => /^#\d+$/.test(text));
      return {
        id: node.getAttribute('data-flip-id'),
        name: (node.querySelector('h3')?.textContent ?? '').trim(),
        badge: badge ? Number(badge.slice(1)) : null,
      };
    })
  );

try {
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  const section = page.locator('section[aria-label="Popular"]');
  await section.locator('[data-taste-thumb="down"]').first().waitFor({ timeout: 180_000 });
  await page.waitForTimeout(2500);

  const before = await rowCards(section);
  const rugsBefore = before.filter((card) => RUG.test(card.name));
  console.log(`[suppression] ${before.length} cards, ${rugsBefore.length} area rugs`);
  check('the row really contains several rugs to downvote', rugsBefore.length >= 3, `${rugsBefore.length} rugs`);
  if (rugsBefore.length < 3) throw new Error('not enough rugs in the Popular row for this scenario');

  const contiguous = (cards) => {
    const badges = cards.map((card) => card.badge);
    if (badges.some((badge) => badge === null)) return false;
    return badges.every((badge, index) => badge === index + 1);
  };
  check('badges start contiguous', contiguous(before), before.map((card) => card.badge).join(','));

  // ── one vote: only that product goes ──────────────────────────────────
  const first = rugsBefore[0];
  await section.locator(`[data-flip-id="${first.id}"] [data-taste-thumb="down"]`).click();
  await page.waitForTimeout(900);

  const afterOne = await rowCards(section);
  const rugsAfterOne = afterOne.filter((card) => RUG.test(card.name));
  check('the downvoted product is gone', !afterOne.some((card) => card.id === first.id));
  check(
    'one vote does not erase the whole product type',
    rugsAfterOne.length === rugsBefore.length - 1,
    `${rugsBefore.length} → ${rugsAfterOne.length} rugs`
  );
  check('badges are still contiguous after one vote', contiguous(afterOne), afterOne.map((card) => card.badge).join(','));
  const survivorsBefore = before.filter((card) => card.id !== first.id).map((card) => card.id);
  check(
    'the remaining cards actually re-order (not just a gap closed)',
    afterOne.map((card) => card.id).join() !== survivorsBefore.join(),
    `first 5 after: ${afterOne.slice(0, 5).map((card) => card.badge).join(',')}`
  );
  const bannerAfterOne = (await page.locator('[data-taste-banner]').textContent().catch(() => '')) ?? '';
  check('banner does not claim a group was hidden', !/hidden from your lists/i.test(bannerAfterOne), bannerAfterOne.trim().slice(0, 80));

  // ── second vote on the same type: the group goes ───────────────────────
  const second = rugsAfterOne[0];
  await section.locator(`[data-flip-id="${second.id}"] [data-taste-thumb="down"]`).click();
  await page.waitForTimeout(1200);

  const afterTwo = await rowCards(section);
  const rugsAfterTwo = afterTwo.filter((card) => RUG.test(card.name));
  check(
    'a second downvote hides every rug in the row',
    rugsAfterTwo.length === 0,
    `${rugsAfterOne.length} → ${rugsAfterTwo.length} rugs (was ${rugsBefore.length})`
  );
  check(
    'the row shrank by more than the two voted cards',
    afterTwo.length <= before.length - 3,
    `${before.length} → ${afterTwo.length} cards`
  );
  check('badges never skip a number', contiguous(afterTwo), afterTwo.map((card) => card.badge).join(','));

  const banner = (await page.locator('[data-taste-banner]').textContent().catch(() => '')) ?? '';
  console.log('[suppression] banner:', banner.trim().replace(/\s+/g, ' ').slice(0, 140));
  check('the banner names the hidden group', /rugs hidden from your lists/i.test(banner), banner.trim().slice(0, 90));

  // ── the sheet lists it, and "Show again" brings the siblings back ──────
  await page.locator('button[aria-label="What Emporika learned about your taste"]').first().click();
  await page.waitForTimeout(600);
  const hiddenSection = page.locator('[data-taste-hidden]');
  check('the sheet has a hidden-groups section', (await hiddenSection.count()) > 0);
  const hiddenText = (await hiddenSection.textContent().catch(() => '')) ?? '';
  console.log('[suppression] hidden section:', hiddenText.trim().replace(/\s+/g, ' ').slice(0, 120));
  check('it lists "rugs" with a way back', /rugs/i.test(hiddenText) && /show again/i.test(hiddenText));

  await hiddenSection.getByRole('button', { name: /show again/i }).first().click();
  await page.waitForTimeout(500);
  // The overlay button sits under the dialog, so close with Escape.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(900);

  const afterUnhide = await rowCards(section);
  const rugsAfterUnhide = afterUnhide.filter((card) => RUG.test(card.name));
  check(
    'unhiding restores the siblings but not the downvoted products',
    rugsAfterUnhide.length === Math.max(0, rugsBefore.length - 2) &&
      !rugsAfterUnhide.some((card) => card.id === first.id || card.id === second.id),
    `${rugsAfterTwo.length} → ${rugsAfterUnhide.length} rugs, voted cards still hidden`
  );
  check('badges are contiguous after unhide', contiguous(afterUnhide), afterUnhide.map((card) => card.badge).join(','));

  const stored = await page.evaluate(() => localStorage.getItem('emporika-taste:v1'));
  check('suppression survives in the stored ledger', Boolean(stored) && stored.includes('rugs'));

  // ── the same rule on a search: no surviving siblings ──────────────────
  const box = page.locator('textarea, input[type="text"], input[type="search"]').first();
  await box.click();
  await box.fill('area rug');
  await box.press('Enter');
  await page.waitForFunction(
    () => document.querySelectorAll('[data-flip-id]').length > 10,
    undefined,
    { timeout: 240_000 }
  );
  // Providers stream in waves, so wait for the count to stop moving — otherwise
  // a late arrival looks like a resurrected card.
  const settleGrid = async () => {
    let last = -1;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const count = await page.locator('[data-flip-id]').count();
      if (count === last && count > 10) return count;
      last = count;
      await page.waitForTimeout(700);
    }
    return last;
  };
  await settleGrid();

  const grid = page.locator('[data-flip-id]');
  const searchBefore = await grid.evaluateAll((nodes) =>
    nodes.map((node) => ({
      id: node.getAttribute('data-flip-id'),
      name: (node.querySelector('h3')?.textContent ?? '').trim(),
    }))
  );
  const searchRugs = searchBefore.filter((card) => RUG.test(card.name));
  console.log(`[suppression] search "area rug": ${searchBefore.length} cards, ${searchRugs.length} rugs`);
  check('search returns rugs to suppress', searchRugs.length >= 3, `${searchRugs.length} rugs`);

  // Re-read the grid between votes: streaming providers keep adding cards, and a
  // stale id from the first snapshot may not be mounted yet. `dispatchEvent`
  // avoids Playwright's stability wait, which on a long stream can burn the
  // whole timeout and then land the retry on a different card.
  const voteDown = async (id) => {
    await page.locator(`[data-flip-id="${id}"] [data-taste-thumb="down"]`).first().dispatchEvent('click');
    await page.waitForTimeout(900);
    return page.evaluate((productId) => {
      const raw = localStorage.getItem('emporika-taste:v1');
      if (!raw) return null;
      const vote = JSON.parse(raw).products?.[productId];
      return vote ? vote.vote : null;
    }, id);
  };

  const voted = new Set();
  for (let attempt = 0; attempt < 6 && voted.size < 2; attempt += 1) {
    const cards = await grid.evaluateAll((nodes) =>
      nodes.map((node) => ({
        id: node.getAttribute('data-flip-id'),
        name: (node.querySelector('h3')?.textContent ?? '').trim(),
      }))
    );
    const next = cards.find((card) => RUG.test(card.name) && !voted.has(card.id));
    if (!next) break;
    if ((await voteDown(next.id)) === -1) voted.add(next.id);
    else await page.waitForTimeout(1200);
  }
  console.log(`[suppression] downvoted ${voted.size} distinct rugs in the search grid`);
  check('two votes were recorded', voted.size === 2, [...voted].join(','));
  await settleGrid();
  const searchAfter = await grid.evaluateAll((nodes) =>
    nodes.map((node) => (node.querySelector('h3')?.textContent ?? '').trim())
  );
  const rugsLeft = searchAfter.filter((name) => RUG.test(name));
  check(
    'search drops every rug after two downvotes',
    rugsLeft.length === 0,
    `${searchRugs.length} → ${rugsLeft.length} rugs (${searchBefore.length} → ${searchAfter.length} cards)`
  );

  const shot = '/tmp/suppression-row.png';
  await section.screenshot({ path: shot }).catch(() => {});
  console.log(`[suppression] screenshot: ${shot}`);
} catch (error) {
  check('scenario ran to completion', false, String(error).slice(0, 300));
} finally {
  await browser.close();
  console.log(failures === 0 ? '\n[suppression] ALL CHECKS PASSED' : `\n[suppression] ${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}
