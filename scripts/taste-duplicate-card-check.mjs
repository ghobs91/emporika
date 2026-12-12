// Real-browser + real-data check: upvoting a product must never make the grid
// paint that product twice.
//
// The defect it guards (fixed 2026-12-11): `spreadByType` in
// `lib/taste/rerank.ts` pushed the pinned (upvoted) card into the head, then
// walked its bucket with a cursor that assumed the pinned cards occupy the
// bucket's first slots. A card deep in a single-type list is not lifted that
// far by its affinity, so the cursor landed on it a second time — one product
// rendered as two cards, and React logged "Encountered two children with the
// same key, `bestbuy-…`".
//
// Usage: node scripts/taste-duplicate-card-check.mjs [baseUrl] [query] [cardIndexes]
//   defaults: http://localhost:3000, "wireless headphones", "13,7,9,17,21"
// Requires a running dev server and (for that query) live retailer keys. Any
// Playwright Chromium works — set PW_CHROMIUM if the cached path differs.

import { chromium } from 'playwright';

const BASE = process.argv[2] ?? process.env.BASE_URL ?? 'http://localhost:3000';
const QUERY = process.argv[3] ?? 'wireless headphones';
const INDEXES = (process.argv[4] ?? '13,7,9,17,21')
  .split(',')
  .map((value) => Number.parseInt(value.trim(), 10))
  .filter((value) => Number.isFinite(value));

const URL = `${BASE}/search/results?q=${encodeURIComponent(QUERY)}`;
const chromiumPath =
  process.env.PW_CHROMIUM ??
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1259/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;

const browser = await chromium.launch({ executablePath: chromiumPath });

let failures = 0;

for (const index of INDEXES) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  const warnings = [];
  page.on('console', (message) => {
    if (/same key/i.test(message.text())) warnings.push(message.text().slice(0, 160));
  });

  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-product-id]', { timeout: 60_000 });
  await page.waitForTimeout(2500);

  const cards = await page.$$('[data-product-id]');
  if (index >= cards.length) {
    console.log(`card #${index}: skipped (only ${cards.length} cards)`);
    await context.close();
    continue;
  }

  const targetId = await cards[index].getAttribute('data-product-id');
  // A real user gesture on the real thumbs-up button.
  await (await cards[index].$('[data-taste-thumb="up"]')).click();

  // The grid animates and clones nodes while it moves, so keep sampling until
  // the animation is over and look for duplicates inside one container: that is
  // where a repeated React key shows up.
  const hits = [];
  const started = Date.now();
  while (Date.now() - started < 8000) {
    const snapshot = await page.evaluate(() => {
      const lists = new Map();
      for (const node of document.querySelectorAll('[data-product-id]')) {
        const parent = node.parentElement;
        if (!parent) continue;
        const ids = lists.get(parent) ?? [];
        ids.push(node.getAttribute('data-product-id'));
        lists.set(parent, ids);
      }
      const offenders = [];
      for (const ids of lists.values()) {
        const dup = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
        if (dup.length) offenders.push({ children: ids.length, dup });
      }
      return offenders;
    });
    if (snapshot.length) hits.push(snapshot);
    if (warnings.length || hits.length) break;
    await page.waitForTimeout(120);
  }

  const ok = hits.length === 0 && warnings.length === 0;
  if (!ok) failures += 1;
  console.log(
    `card #${index} (${targetId}): ${ok ? 'OK — no repeated card, no duplicate-key warning' : `FAIL — ${JSON.stringify({ hits, warnings })}`}`
  );
  await context.close();
}

await browser.close();
console.log(
  failures === 0
    ? '\nPASS: every upvoted card stayed a single card.'
    : `\nFAIL: ${failures} upvote(s) repeated a card.`
);
process.exit(failures === 0 ? 0 : 1);
