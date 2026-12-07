/**
 * Verifies the gift grid layout in a real browser:
 *  - how wide each idea card is and how many columns fit
 *  - that the action row (list / more like this / not for them) never overlaps
 *  - that the recipients rail stays pinned while the ideas column scrolls
 *
 *   PORT=3000 node scripts/gift-grid-probe.cjs
 */

const { chromium } = require('playwright');

const PORT = process.env.PORT || 3000;
const EXECUTABLE =
  '/Users/andrewg/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell';

const RECIPIENT = {
  id: 'recipient_probe_grid',
  name: 'Joanna',
  gender: 'woman',
  relation: 'partner',
  age: 32,
  interests: ['jewelry', 'cooking', 'beauty_skincare'],
  budget: 300,
  createdAt: 1,
  updatedAt: 1,
};

const VIEWPORTS = [
  { width: 1680, height: 950, label: 'wide' },
  { width: 1440, height: 900, label: 'desktop' },
  { width: 1024, height: 800, label: 'laptop' },
  { width: 390, height: 844, label: 'mobile' },
];

/** Rect overlap with a tolerance, because a 1px touch is not a collision. */
function overlaps(a, b) {
  const gap = 1;
  return !(
    a.right <= b.left + gap ||
    b.right <= a.left + gap ||
    a.bottom <= b.top + gap ||
    b.bottom <= a.top + gap
  );
}

async function main() {
  const browser = await chromium.launch({ executablePath: EXECUTABLE });
  let failures = 0;

  for (const viewport of VIEWPORTS) {
    const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      const text = message.text();
      if (message.type() === 'error' && !text.includes('Failed to load resource')) {
        errors.push(`console.error: ${text.slice(0, 200)}`);
      }
      if (text.includes('same key')) errors.push(`duplicate key: ${text.slice(0, 200)}`);
    });

    await page.addInitScript(
      ([key, recipient]) => localStorage.setItem(key, JSON.stringify([recipient])),
      ['emporika-gift-recipients:v1', RECIPIENT]
    );

    await page.goto(`http://localhost:${PORT}/gift`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /get gift ideas/i }).click();
    const grid = page.getByTestId('gift-ideas-grid');
    await grid.waitFor({ timeout: 90_000 });
    const cards = grid.locator('> div');
    await cards.first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1200);

    const metrics = await page.evaluate(() => {
      const ideas = document.querySelector('[aria-label="Gift ideas"]');
      const grid = ideas?.querySelector('[data-testid="gift-ideas-grid"]');
      const cards = Array.from(grid?.children ?? []);
      const rects = cards.map((card) => card.getBoundingClientRect());
      const columns = new Set(rects.map((r) => Math.round(r.left))).size;

      // Action rows: "List" / "More like this" / "Not for them" inside each card.
      let collisions = 0;
      let overflowing = 0;
      const voteHeights = [];
      for (const card of cards) {
        const buttons = Array.from(card.querySelectorAll('button, a')).filter((el) =>
          /list|more like this|loved|not for them/i.test(el.textContent ?? '')
        );
        for (const el of buttons) {
          if (/more like this|loved|not for them/i.test(el.textContent ?? '')) {
            voteHeights.push(Math.round(el.getBoundingClientRect().height));
          }
        }
        const boxes = buttons.map((el) => el.getBoundingClientRect());
        for (let i = 0; i < boxes.length; i += 1) {
          for (let j = i + 1; j < boxes.length; j += 1) {
            const a = boxes[i];
            const b = boxes[j];
            const touching = !(
              a.right <= b.left + 1 ||
              b.right <= a.left + 1 ||
              a.bottom <= b.top + 1 ||
              b.bottom <= a.top + 1
            );
            if (touching) collisions += 1;
          }
        }
        if (card.scrollWidth > card.clientWidth + 1) overflowing += 1;
      }

      return {
        gridWidth: grid ? Math.round(grid.getBoundingClientRect().width) : 0,
        cards: cards.length,
        columns,
        cardWidth: rects.length ? Math.round(rects[0].width) : 0,
        actionCollisions: collisions,
        voteButtonMinHeight: voteHeights.length ? Math.min(...voteHeights) : 0,
        cardsOverflowing: overflowing,
        horizontalPageScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });

    const legacyControls = await page.evaluate(() => {
      const text = document.body.innerText;
      return ['Enable semantic search', 'Ask trends', 'Show replacement parts', 'Anything else about them', 'Searched for']
        .filter((needle) => text.includes(needle));
    });

    // Sticky rail: scroll far enough that the rail's natural position is off-screen.
    const rail = page.locator('[aria-label="Gift recipients"]');
    const before = await rail.boundingBox();
    await page.mouse.wheel(0, 1600);
    await page.waitForTimeout(600);
    const after = await rail.boundingBox();
    const scrolled = await page.evaluate(() => Math.round(window.scrollY));

    const result = {
      ...metrics,
      railTopBefore: before ? Math.round(before.y) : null,
      railTopAfter: after ? Math.round(after.y) : null,
      scrollY: scrolled,
      legacyControls,
      pageErrors: errors,
    };

    const problems = [];
    if (legacyControls.length > 0) problems.push(`removed panel still visible: ${legacyControls.join(', ')}`);
    if (metrics.actionCollisions > 0) problems.push(`${metrics.actionCollisions} action-row collisions`);
    if (metrics.voteButtonMinHeight < 38) problems.push(`vote buttons only ${metrics.voteButtonMinHeight}px tall`);
    if (metrics.cardsOverflowing > 0) problems.push(`${metrics.cardsOverflowing} cards overflowing`);
    if (metrics.horizontalPageScroll) problems.push('page scrolls horizontally');
    if (errors.length > 0) problems.push(`${errors.length} console/page errors`);
    if (viewport.width >= 1024) {
      if (scrolled < 500) problems.push('page did not scroll (nothing to verify)');
      else if (!after || after.y < -1) problems.push('rail scrolled away instead of sticking');
    }

    console.log(
      `[${viewport.label} ${viewport.width}px] ${JSON.stringify(result)}${problems.length ? ` ❌ ${problems.join('; ')}` : ' ✅'}`
    );
    if (problems.length) failures += problems.length;

    await page.screenshot({ path: `/tmp/grid-${viewport.label}.png` });
    await page.close();
  }

  await browser.close();
  if (failures > 0) {
    console.error(`\n${failures} layout problem(s) found`);
    process.exit(1);
  }
  console.log('\nall layout checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
