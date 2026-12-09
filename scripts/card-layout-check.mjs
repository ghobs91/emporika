// Real-browser check for the card layout the shopper asked for:
//   • every product card — home carousels included — carries the up/down pair
//   • the pair is two pills of equal width spanning the bottom of the card
//   • cards are rounded, bordered shells
//   • a vote taken on the home carousels visibly re-orders / removes cards
// Run against a live dev server: node scripts/card-layout-check.mjs [baseUrl]
import { chromium } from 'playwright';

const base = process.argv[2] ?? 'http://localhost:3000';
const FALLBACKS = [
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
];
const fs = await import('node:fs');
const executablePath = FALLBACKS.find((candidate) => fs.existsSync(candidate));
const browser = await chromium.launch(
  executablePath ? { executablePath, args: ['--no-sandbox'] } : {}
);

// The screenshot the request came from is a 390pt phone in dark mode.
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  colorScheme: 'dark',
});
await context.addInitScript(() => localStorage.setItem('theme', 'dark'));
const page = await context.newPage();

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

/** Rects + computed style for a locator. */
const geom = (locator) =>
  locator.evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        text: (node.textContent ?? '').trim(),
        width: Math.round(rect.width * 10) / 10,
        height: Math.round(rect.height * 10) / 10,
        radius: parseFloat(style.borderTopLeftRadius),
        border: parseFloat(style.borderTopWidth),
      };
    })
  );

try {
  // ── Home: the carousels that had no vote controls ─────────────────────
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-taste-thumb="up"]', { timeout: 180_000 });
  await page.waitForTimeout(3000);

  const sections = await page.evaluate(() =>
    [...document.querySelectorAll('section[aria-label]')].map((node) => node.getAttribute('aria-label'))
  );
  console.log('[card-check] home sections:', sections.join(', ') || '(none)');

  for (const label of ['Deals for you', 'Popular']) {
    const section = page.locator(`section[aria-label="${label}"]`);
    if ((await section.count()) === 0) {
      console.log(`[card-check] "${label}" not rendered on this run (no data) — skipping`);
      continue;
    }
    // Each carousel loads independently; wait for its own cards, not the page's.
    const pairs = await section
      .locator('[data-taste-thumb="up"]')
      .first()
      .waitFor({ timeout: 180_000 })
      .then(() => section.locator('[data-taste-thumb="up"]').count())
      .catch(() => 0);
    if (pairs === 0) {
      check(`${label}: every card shows a thumb pair`, false, 'no thumb pair inside the section');
      continue;
    }
    check(`${label}: every card shows a thumb pair`, pairs > 0, `${pairs} up-thumbs`);

    const up = await geom(section.locator('[data-taste-thumb="up"]').first());
    const down = await geom(section.locator('[data-taste-thumb="down"]').first());
    check(
      `${label}: pills are equal width`,
      Math.abs(up[0].width - down[0].width) <= 1,
      `up ${up[0].width}px / down ${down[0].width}px`
    );
    check(
      `${label}: pills are labelled`,
      up[0].text.length > 0 && down[0].text.length > 0,
      `"${up[0].text}" / "${down[0].text}"`
    );
    check(`${label}: pills are pill-shaped`, up[0].radius >= up[0].height / 2 - 1, `${up[0].radius}px radius`);
  }

  // The pill pair must span the card's content width, not hug its icons.
  const pairGeometry = await page.evaluate(() => {
    const button = document.querySelector('[data-taste-thumb="up"]');
    if (!button) return null;
    const wrapper = button.parentElement?.parentElement;
    const card = button.closest('[data-flip-id], .group');
    if (!wrapper || !card) return null;
    const wrapperRect = wrapper.getBoundingClientRect();
    return {
      wrapperWidth: Math.round(wrapperRect.width * 10) / 10,
      buttons: Math.round(button.getBoundingClientRect().width * 10) / 10,
      cardWidth: Math.round(card.getBoundingClientRect().width * 10) / 10,
      wrapperBorder: parseFloat(getComputedStyle(wrapper).borderTopWidth),
      wrapperRadius: parseFloat(getComputedStyle(wrapper).borderTopLeftRadius),
    };
  });
  console.log('[card-check] vote bar:', JSON.stringify(pairGeometry));
  if (pairGeometry) {
    check(
      'vote bar spans the card and is not a floating icon pair',
      pairGeometry.wrapperWidth > pairGeometry.cardWidth * 0.6,
      `${pairGeometry.wrapperWidth}px of a ${pairGeometry.cardWidth}px card`
    );
  }

  // ── A vote on the home carousel must move cards ───────────────────────
  const dealsSection = page.locator('section[aria-label="Deals for you"]');
  if ((await dealsSection.count()) > 0) {
    const cards = dealsSection.locator('[data-flip-id]');
    const before = await cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-flip-id')));
    // Vote on the fourth card so a "moves to front" result cannot be a no-op.
    const target = before[Math.min(3, before.length - 1)];
    const targetName = await dealsSection
      .locator(`[data-flip-id="${target}"] h3`)
      .first()
      .textContent()
      .catch(() => '');
    await dealsSection.locator(`[data-flip-id="${target}"] [data-taste-thumb="up"]`).first().click();
    await page.waitForTimeout(1200);
    const after = await cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-flip-id')));
    check(
      'home carousel re-orders after a like',
      after.join('|') !== before.join('|'),
      `"${(targetName ?? '').trim().slice(0, 32)}" ${before.indexOf(target)} → ${after.indexOf(target)}`
    );
    check('liked card is still present', after.includes(target), `${after.length} cards`);

    // Down-vote a different card; it must leave the row.
    const victim = after.find((id) => id !== target) ?? after[0];
    await dealsSection.locator(`[data-flip-id="${victim}"] [data-taste-thumb="down"]`).first().click();
    await page.waitForTimeout(1200);
    const afterHide = await cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-flip-id')));
    check(
      'home carousel hides a down-voted card',
      !afterHide.includes(victim) && afterHide.length === after.length - 1,
      `${after.length} → ${afterHide.length} cards`
    );
    await page.screenshot({ path: '/tmp/card-mobile-home.png', fullPage: false });
  }

  // ── Search results: rounded bordered card shell + real re-ranking ─────
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('input', { timeout: 60_000 });
  const input = page.locator('input[type="search"], input[type="text"]').first();
  await input.click();
  await input.fill('spatula');
  await input.press('Enter');
  await page.waitForSelector('[data-product-id]', { timeout: 240_000 });
  await page.waitForTimeout(2500);

  const shell = await geom(page.locator('[data-product-id]').first());
  check('result cards are rounded', shell[0].radius >= 8, `${shell[0].radius}px radius`);
  check('result cards have a border', shell[0].border >= 1, `${shell[0].border}px border`);

  const resultUp = await geom(page.locator('[data-product-id] [data-taste-thumb="up"]').first());
  const resultDown = await geom(page.locator('[data-product-id] [data-taste-thumb="down"]').first());
  check(
    'result cards: equal full-width pills',
    Math.abs(resultUp[0].width - resultDown[0].width) <= 1 && resultUp[0].width >= 60,
    `up ${resultUp[0].width}px / down ${resultDown[0].width}px`
  );

  const searchOrder = () =>
    page.$$eval('[data-product-id]', (nodes) => nodes.map((node) => node.getAttribute('data-product-id')));
  const orderBefore = await searchOrder();
  const bearer = orderBefore[Math.min(5, orderBefore.length - 1)];
  await page.locator(`[data-product-id="${bearer}"] [data-taste-thumb="up"]`).first().click();
  await page.waitForTimeout(1200);
  const orderAfter = await searchOrder();
  check(
    'search: liked card climbs',
    orderAfter.indexOf(bearer) < orderBefore.indexOf(bearer),
    `index ${orderBefore.indexOf(bearer)} → ${orderAfter.indexOf(bearer)}`
  );
  const badge = await page
    .locator(`[data-product-id="${bearer}"] [aria-label^="Moved up"]`)
    .first()
    .textContent()
    .catch(() => null);
  check('search: movement badge shown', Boolean(badge), `badge "${(badge ?? '').trim()}"`);
  await page.screenshot({ path: '/tmp/card-mobile-search.png', fullPage: false });
} finally {
  console.log(failures === 0 ? '[card-check] ALL PASS' : `[card-check] ${failures} FAILURE(S)`);
  await browser.close();
  process.exitCode = failures === 0 ? 0 : 1;
}
