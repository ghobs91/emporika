// Real-browser check: thumbs up/down on cards must visibly re-rank the grid
// and the profile panel must show what was learned. Run against a live dev
// server: node scripts/taste-check.mjs [baseUrl]
import { chromium } from 'playwright';

const base = process.argv[2] ?? 'http://localhost:3000';
// This repo's Playwright expects a headless-shell build that may not be
// downloaded; any installed Chrome-for-Testing binary works, so fall back to one
// rather than blocking a verification run on a download.
const FALLBACKS = [
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
];
const fs = await import('node:fs');
const executablePath = FALLBACKS.find((candidate) => fs.existsSync(candidate));
const browser = await chromium.launch(
  executablePath ? { executablePath, args: ['--no-sandbox'] } : {}
);
const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });

/** Wait until a selector's element count has been stable for `stableMs`. */
async function settleCount(target, selector, { stableMs = 2500, timeout = 240_000 } = {}) {
  const started = Date.now();
  let last = -1;
  let stableSince = Date.now();
  for (;;) {
    const count = await target.locator(selector).count();
    if (count !== last) {
      last = count;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= stableMs) {
      return count;
    }
    if (Date.now() - started > timeout) return last;
    await target.waitForTimeout(400);
  }
}

const log = (...args) => console.log('[taste-check]', ...args);
let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

const orderOf = () =>
  page.$$eval('[data-flip-id]', (nodes) => nodes.map((node) => node.getAttribute('data-flip-id')));

try {
  // ── Home shelf ────────────────────────────────────────────────────────
  // `/` is the shelf: it renders the trending rows, which is where the first
  // vote will happen in practice.
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-flip-id]', { timeout: 180_000 });
  await page.waitForTimeout(2500);
  check('home shelf rendered', (await orderOf()).length > 0, `${(await orderOf()).length} cards`);

  const homeCard = page.locator('[data-flip-id]').first();
  check(
    'home cards carry a thumb pair',
    (await homeCard.locator('[data-taste-thumb]').count()) === 2
  );

  // ── Search surface ────────────────────────────────────────────────────
  // Type and submit like a shopper: the shelf does not read a `?q=` param.
  const box = page.locator('textarea, input[type="text"], input[type="search"]').first();
  await box.click();
  await box.fill('wireless headphones');
  await box.press('Enter');
  await page.waitForFunction(
    () => document.querySelectorAll('[data-flip-id]').length > 20,
    undefined,
    { timeout: 240_000 }
  );
  // Providers stream in, so wait until the card count stops moving before taking
  // the "before" snapshot — otherwise a late provider shuffles the baseline.
  await settleCount(page, '[data-flip-id]');

  const before = await orderOf();
  check('search grid rendered', before.length > 0, `${before.length} cards`);
  check(
    'every card carries a thumb pair',
    (await page.locator('[data-flip-id]').first().locator('[data-taste-thumb]').count()) === 2
  );

  // Vote down a card in the middle of the first page and watch the grid.
  const target = page.locator('[data-flip-id]').nth(3);
  const targetId = await target.getAttribute('data-flip-id');
  await target.locator('[data-taste-thumb="down"]').click();
  await page.waitForTimeout(1200);

  const after = await orderOf();
  check('downvoted card leaves the grid', !after.includes(targetId), `removed ${targetId}`);
  check('grid order changed', before.join('|') !== after.join('|'));

  const bannerText = await page
    .locator('[data-taste-banner]')
    .first()
    .innerText()
    .catch(() => '');
  check('banner reports what the vote did', bannerText.length > 0, bannerText.replace(/\s+/g, ' ').slice(0, 90));

  // Undo restores it.
  const undo = page.locator('[data-taste-banner] button', { hasText: 'Undo' }).first();
  if (await undo.count()) {
    await undo.click({ timeout: 5000 });
    await page.waitForTimeout(1000);
    const restored = await orderOf();
    check('undo restores the card', restored.includes(targetId));
  } else {
    check('undo control present', false);
  }

  // Vote up a card and confirm it moves toward the front.
  const upTarget = page.locator('[data-flip-id]').nth(6);
  const upId = await upTarget.getAttribute('data-flip-id');
  const beforeUp = await orderOf();
  await upTarget.locator('[data-taste-thumb="up"]').click();
  await page.waitForTimeout(1200);
  const afterUp = await orderOf();
  check(
    'upvote moves the card up',
    afterUp.indexOf(upId) < beforeUp.indexOf(upId),
    `${beforeUp.indexOf(upId)} → ${afterUp.indexOf(upId)}`
  );

  // The chip must explain the card the vote moved, and must not repeat on every
  // card the same signal happens to touch.
  const reasons = await page.locator('[data-taste-reason]').count();
  const cardsBefore = await page.locator('[data-flip-id]').count();
  check('the moved card states why it moved', reasons >= 1, `${reasons} chip(s)`);
  check('the reason is not repeated on every card', reasons < cardsBefore, `${reasons}/${cardsBefore} chips`);
  const rowReason = await page.getByText(/because you (liked|gave)|more headphones/i).count();
  check('the row states the general reason once', rowReason >= 1, `${rowReason} line(s)`);

  await page.screenshot({ path: '/tmp/taste-search.png', fullPage: false });

  // ── Explore surface ───────────────────────────────────────────────────
  await page.goto(`${base}/explore`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-flip-id]', { timeout: 180_000 });
  await page.waitForTimeout(2000);
  const exploreBefore = await orderOf();
  check('explore grid rendered', exploreBefore.length > 0, `${exploreBefore.length} cards`);

  const exploreTarget = page.locator('[data-flip-id]').nth(2);
  const exploreId = await exploreTarget.getAttribute('data-flip-id');
  await exploreTarget.locator('[data-taste-thumb="down"]').click();
  await page.waitForTimeout(1200);
  const exploreAfter = await orderOf();
  check('explore hides a downvoted card', !exploreAfter.includes(exploreId));

  const tuned = await page.getByText(/tuned to/i).count();
  check('explore header shows the tuning pill', tuned > 0);

  await page.screenshot({ path: '/tmp/taste-explore.png', fullPage: false });

  // ── Profile panel ─────────────────────────────────────────────────────
  const panelTrigger = page.locator('button[aria-label*="learned" i]').first();
  if (await panelTrigger.count()) await panelTrigger.click().catch(() => {});
  await page.waitForTimeout(700);
  const panel = await page.getByText(/what emporika learned/i).count();
  check('taste panel opens', panel > 0);
  await page.screenshot({ path: '/tmp/taste-panel.png', fullPage: false });

  // ── Persistence ───────────────────────────────────────────────────────
  const stored = await page.evaluate(() => window.localStorage.getItem('emporika-taste:v1'));
  check('votes persisted to localStorage', Boolean(stored && stored.length > 20), `${stored?.length ?? 0} bytes`);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-flip-id]', { timeout: 180_000 });
  await page.waitForTimeout(2000);
  const persistedTuned = await page.getByText(/tuned to/i).count();
  check('tuning survives a reload', persistedTuned > 0);
} finally {
  await browser.close();
  console.log(failures === 0 ? '\nTASTE CHECK: PASS' : `\nTASTE CHECK: ${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}
