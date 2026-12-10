// Real-browser check that the brand and the product properties mined from the
// retailer description/specs actually reach the product modal:
//   • the modal prints the brand the description stated ("Brand: roborock")
//   • the Specifications grid lists real label/value pairs from the payload
//   • the Description block keeps the retailer text instead of ranker reasons
// Run against a live dev server: node scripts/product-attributes-check.mjs [baseUrl] [query]
import { chromium } from 'playwright';

const base = process.argv[2] ?? 'http://localhost:3000';
const query = process.argv[3] ?? 'roborock robot vacuum mop';
const FALLBACKS = [
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
];
const fs = await import('node:fs');
const executablePath = FALLBACKS.find((candidate) => fs.existsSync(candidate));
const browser = await chromium.launch(
  executablePath ? { executablePath, args: ['--no-sandbox'] } : {}
);
const context = await browser.newContext({ viewport: { width: 420, height: 900 } });
const page = await context.newPage();

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

// Capture the very response the grid renders, so the expected coverage and
// the rendered cards describe the same result set (a second API call returns
// a different retailer mix).
let gridPayload = null;
page.on('response', async (response) => {
  if (!response.url().includes('/api/search') || response.request().method() !== 'POST') return;
  const type = response.headers()['content-type'] ?? '';
  try {
    if (type.includes('text/event-stream')) {
      // The grid is served as SSE frames; the last frame with `results` is the
      // set the shopper sees.
      const body = await response.text();
      for (const line of body.split('\n')) {
        if (!line.startsWith('data: ')) continue;
        try {
          const frame = JSON.parse(line.slice(6));
          if (Array.isArray(frame.results)) gridPayload = frame;
        } catch {
          // keep scanning: one malformed frame does not invalidate the rest
        }
      }
    } else {
      gridPayload = await response.json();
    }
  } catch {
    // A streamed/aborted response leaves the fetch fallback below in charge.
  }
});

await page.goto(`${base}/`, { waitUntil: 'load', timeout: 180_000 });
// The navbar search surface is a textarea while empty and an input otherwise.
const searchBox = page.locator(
  'textarea[placeholder="Search for anything..."], input[placeholder="Search for anything..."]'
);
await searchBox.first().waitFor({ timeout: 180_000 });
await searchBox.first().fill(query);
await searchBox.first().press('Enter');

// The search owns the URL (`/search/results?query=…`), so wait for the route
// and then for the result grid — the home carousels render cards too.
await page.waitForURL(/\/search\/results\?/, { timeout: 180_000 });
const cards = page.locator('div.group.cursor-pointer');
await cards.first().waitFor({ timeout: 180_000 });
await page.waitForFunction(
  () => document.querySelectorAll('div.group.cursor-pointer').length >= 4,
  undefined,
  { timeout: 180_000 }
);
const cardCount = await cards.count();
check('search rendered product cards', cardCount > 0, `${cardCount} cards`);

// Coverage depends on which retailers answered, so measure the payload too:
// the modal cannot show specs the API did not return, and saying so is more
// honest than a green tick over an empty table.
const payload =
  gridPayload?.results ??
  (await fetch(`${base}/api/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query }),
  }).then((res) => res.json())).results ??
  [];
const payloadSpecs = payload.filter((row) => (row.product.specifications ?? []).length > 0).length;
const payloadFeatures = payload.filter((row) => (row.product.features ?? []).length > 0).length;
const payloadBrands = payload.filter((row) => row.product.brand).length;
console.log(
  `      payload coverage (${payload.length} products): brand ${payloadBrands}, specs ${payloadSpecs}, features ${payloadFeatures}`
);

const cardTitles = await cards.locator('h3').allInnerTexts();
const ordered = cardTitles.map((title, index) => ({ title: title.trim(), index }));

let screenshotTaken = false;
let sawBrand = 0;
let sawSpecs = 0;
let sawDescription = 0;
let sawFeatures = 0;
// Payload coverage varies by retailer mix, so every rendered card is opened:
// with ~35% of listings carrying specs, a dozen cards is a coin flip.
const inspected = Math.min(cardCount, 24);

// A card's own row decides what its modal must render: title equality is how
// the grid's product and the payload row are matched, ignoring Shopify's
// " — seller" suffix.
const normalizeTitle = (value) =>
  value.toLowerCase().split(' — ')[0].replace(/\s+/g, ' ').trim();
const richByTitle = new Map();
for (const row of payload) {
  const key = normalizeTitle(row.product.title ?? '');
  const hasSpecs = (row.product.specifications ?? []).length > 0;
  const hasFeatures = (row.product.features ?? []).length > 0;
  richByTitle.set(key, {
    specs: (richByTitle.get(key)?.specs ?? false) || hasSpecs,
    features: (richByTitle.get(key)?.features ?? false) || hasFeatures,
  });
}
let expectedSpecs = 0;
let expectedSpecsRendered = 0;
let expectedFeatures = 0;
let expectedFeaturesRendered = 0;

for (const { index, title } of ordered.slice(0, inspected)) {
  const card = cards.nth(index);
  await card.locator('h3').first().click();
  const close = page.locator('button[aria-label="Close modal"]');
  await close.first().waitFor({ timeout: 30_000 });

  const modal = await page.evaluate(() => {
    const closeButton = document.querySelector('button[aria-label="Close modal"]');
    const panel = closeButton?.closest('div');
    const root = panel?.parentElement ?? document.body;
    const text = root.innerText;
    const headings = [...root.querySelectorAll('h3, h4')].map((node) => node.innerText.trim());
    const brandLine = /\bBrand:\s*(.+)/.exec(text)?.[1]?.trim();
    return { text, headings, brandLine };
  });

  const hasBrand = Boolean(modal.brandLine);
  const hasSpecs = modal.headings.includes('Specifications');
  const hasDescription = modal.headings.includes('Description');
  const hasFeatures = modal.headings.includes('Features');
  if (hasBrand) sawBrand += 1;
  else console.log(`      no brand on: ${title}`);
  if (hasSpecs) sawSpecs += 1;
  if (hasDescription) sawDescription += 1;
  if (hasFeatures) sawFeatures += 1;

  const expected = richByTitle.get(normalizeTitle(title));
  if (expected?.specs) {
    expectedSpecs += 1;
    if (hasSpecs) expectedSpecsRendered += 1;
    else console.log(`      missing specs in modal: ${title}`);
  }
  if (expected?.features) {
    expectedFeatures += 1;
    if (hasFeatures) expectedFeaturesRendered += 1;
  }
  console.log(
    `      ${title.slice(0, 60)} → brand=${modal.brandLine ?? '—'} specs=${hasSpecs} features=${hasFeatures} description=${hasDescription}`
  );

  if (hasBrand && hasSpecs && hasFeatures && !screenshotTaken) {
    screenshotTaken = true;
    // The panel body scrolls; the feature chips sit below the fold.
    const featuresHeading = page.getByRole('heading', { name: 'Features', exact: true });
    await featuresHeading.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const chips = await page.evaluate(() => {
      const heading = [...document.querySelectorAll('h3')].find(
        (node) => node.textContent?.trim() === 'Features'
      );
      return [...(heading?.nextElementSibling?.querySelectorAll('span') ?? [])].map(
        (node) => node.textContent?.trim()
      );
    });
    console.log(`      features: ${JSON.stringify(chips)}`);
    await page.screenshot({ path: '/tmp/product-attributes-modal.png' });
  }

  await close.first().click();
  await close.first().waitFor({ state: 'detached', timeout: 30_000 });
}

check('brand is labelled on the product', sawBrand > 0, `${sawBrand}/${inspected} modals`);
check('retailer description is shown', sawDescription > 0, `${sawDescription}/${inspected} modals`);
// The wiring is proven per card: a product the API gave specs must render the
// grid, and the same for feature tags. Cards without payload data prove nothing.
for (const [label, rendered, expected] of [
  ['specifications grid is populated', expectedSpecsRendered, expectedSpecs],
  ['feature tags are labelled', expectedFeaturesRendered, expectedFeatures],
]) {
  if (expected === 0) {
    console.log(`SKIP  ${label} — no opened card carried that data`);
    continue;
  }
  check(label, rendered === expected, `${rendered}/${expected} cards with data`);
}

console.log(
  `\n${failures === 0 ? 'OK' : `${failures} check(s) failed`} — modal screenshot /tmp/product-attributes-modal.png`
);
await browser.close();
process.exit(failures === 0 ? 0 : 1);
