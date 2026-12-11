// Real-browser check that Stores is ONE section (the retailers we federate and
// the Shopify merchants selling here in the same pill list) and that a store
// pill answers "show me only this store" in a single click:
//
//   • a plain click narrows to that store, a second click restores every store
//   • a plain click on another store switches the narrow view (no loop)
//   • a modifier click removes just that store from the set
//   • a merchant pill obeys the same gesture, and "All stores" clears it
//
// Run against a live dev server:
//   node scripts/store-picker-check.mjs [baseUrl] [query]
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:3000';
const query = process.argv[3] ?? 'robot vacuum roller mop';
const FALLBACKS = [
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
];
const executablePath = FALLBACKS.find((candidate) => existsSync(candidate));
const browser = await chromium.launch(
  executablePath ? { executablePath, args: ['--no-sandbox'] } : {}
);
const context = await browser.newContext({ viewport: { width: 1280, height: 1100 } });
const page = await context.newPage();

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};
const skip = (label, detail = '') => console.log(`SKIP  ${label}${detail ? ` — ${detail}` : ''}`);

// Start on the results route: editing a filter from `/` navigates to
// `/search/results`, which remounts the app and re-runs the search, so the
// facets would briefly be empty in the middle of the checks.
const url = `${base}/search/results?query=${encodeURIComponent(query)}`;
console.log(`→ ${url}`);
await page.goto(url, { waitUntil: 'domcontentloaded' });

const stores = page
  .locator('aside section')
  .filter({ has: page.getByRole('heading', { name: 'Stores', exact: true }) })
  .first();
await stores.waitFor({ timeout: 90_000 });

const pill = (name) => stores.getByRole('button', { name, exact: true });
// A merchant pill is announced with its channel, so a Shopify storefront and
// the retailer of the same name stay distinguishable.
const merchantPill = (name) =>
  stores.getByRole('button', { name: `${name} (Shopify store)`, exact: true });

const pressed = async (name) => {
  const button = pill(name);
  if ((await button.count()) === 0) return null;
  return (await button.first().getAttribute('aria-pressed')) === 'true';
};

const pressedStores = async () => {
  const out = [];
  for (const button of await stores.getByRole('button').all()) {
    const isPressed = (await button.getAttribute('aria-pressed')) === 'true';
    const label = ((await button.innerText()) || '').split('\n')[0].trim();
    if (isPressed) out.push(label);
  }
  return out;
};

const sourcesParam = () => new URL(page.url()).searchParams.get('sources');
const merchantsParam = () => new URL(page.url()).searchParams.get('merchants');
const sameSet = (param, expected) =>
  (param ?? '').split(',').sort().join(',') === [...expected].sort().join(',');

/** Merchant pills come from a live Shopify fetch; wait for them to arrive. */
const waitForMerchantPills = async (timeoutMs = 25_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = [];
    for (const button of await stores.getByRole('button').all()) {
      const label = await button.getAttribute('aria-label');
      if (label?.endsWith('(Shopify store)')) found.push(label.replace(' (Shopify store)', ''));
    }
    if (found.length > 0 || Date.now() > deadline) return found;
    await page.waitForTimeout(500);
  }
};

// Wait for the facets to fill in (the grid streams/loads async).
await page.waitForTimeout(4000);

// ── 1. One combined section ────────────────────────────────────────────
check(
  'no separate "Merchants selling here" block',
  (await page.getByText('Merchants selling here').count()) === 0
);
check('Stores section has the "All stores" pill', (await pill('All stores').count()) === 1);

const initialPressed = await pressedStores();
const retailerLabels = initialPressed.filter((label) => label !== 'All stores');
check(
  'initial state: "All stores" active, every retailer active',
  (await pressed('All stores')) === true && initialPressed.length >= 7,
  `pressed=${JSON.stringify(initialPressed)}`
);

// Merchant pills: any pill in the same section that is not a retailer. They
// come from Shopify's catalog, which can be slow or empty, so wait for one.
const merchantLabels = await waitForMerchantPills();
console.log(`merchant pills in the section: ${JSON.stringify(merchantLabels)}`);

if (merchantLabels.length >= 2) {
  const [first, second] = merchantLabels;
  check(
    'merchant pills sit in the same pill list as the retailers',
    (await stores.locator('button').count()) >= retailerLabels.length + merchantLabels.length,
    `${retailerLabels.length} retailers + ${merchantLabels.length} merchants`
  );

  await merchantPill(first).click();
  await page.waitForTimeout(600);
  const onlyMerchant = (await pressedStores()).filter((label) => label === first);
  check(
    `plain click on merchant ${first} shows only that merchant`,
    merchantsParam() === first && onlyMerchant.length === 1,
    `merchants=${merchantsParam()}`
  );
  check('"All stores" inactive while a merchant narrows the set', (await pressed('All stores')) === false);

  await merchantPill(first).click();
  await page.waitForTimeout(300);
  check(
    `clicking merchant ${first} again clears the merchant filter`,
    merchantsParam() === null && (await pressed('All stores')) === true,
    `merchants=${merchantsParam()}`
  );

  await merchantPill(first).click();
  await page.waitForTimeout(200);
  await page.keyboard.down('Shift');
  await merchantPill(second).click();
  await page.keyboard.up('Shift');
  await page.waitForTimeout(300);
  check(
    `Shift-click adds ${second} to merchant ${first}`,
    sameSet((merchantsParam() ?? '').replace(/\|/g, ','), [first, second]),
    `merchants=${merchantsParam()}`
  );

  await pill('All stores').click();
  await page.waitForTimeout(400);
  check(
    '"All stores" clears the merchant filter and restores every retailer',
    merchantsParam() === null && (await pressedStores()).length === initialPressed.length,
    `merchants=${merchantsParam()} pressed=${JSON.stringify(await pressedStores())}`
  );
} else {
  skip('merchant pill gestures', 'no external merchant in this result set');

  // Shopify's catalog is the only source of merchant facets, so without it the
  // pill cannot be exercised. The combined section's "All stores" semantics can
  // still be verified for real: a merchant restriction from the URL turns it
  // off, and clicking it drops both the merchant and the retailer narrowing.
  await page.goto(`${url}&merchants=Target&sources=walmart`, { waitUntil: 'domcontentloaded' });
  await stores.waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2000);
  check(
    '"All stores" is inactive while a merchant filter is set',
    (await pressed('All stores')) === false,
    `merchants=${merchantsParam()} sources=${sourcesParam()}`
  );
  await pill('All stores').click();
  await page.waitForTimeout(300);
  check(
    '"All stores" clears the merchant filter and the retailer narrowing',
    merchantsParam() === null && (await pressedStores()).length === initialPressed.length,
    `merchants=${merchantsParam()} pressed=${JSON.stringify(await pressedStores())}`
  );
}

await stores.screenshot({ path: '/tmp/emporika-stores-section.png' });

// ── 2. Plain click isolates, second click restores ─────────────────────
await pill('Walmart').click();
await page.waitForTimeout(300);
const afterWalmart = await pressedStores();
check(
  'plain click on Walmart shows only Walmart',
  sourcesParam() === 'walmart' && afterWalmart.length === 1 && (await pressed('Walmart')),
  `sources=${sourcesParam()} pressed=${JSON.stringify(afterWalmart)}`
);
check('"All stores" is inactive while narrowed', (await pressed('All stores')) === false);

await pill('Walmart').click();
await page.waitForTimeout(300);
const restored = await pressedStores();
check(
  'clicking the only store again restores every store',
  restored.length === initialPressed.length && (await pressed('All stores')) === true,
  `sources=${sourcesParam()} pressed=${JSON.stringify(restored)}`
);

// ── 3. Switching the narrow view is one click ──────────────────────────
await pill('Best Buy').click();
await page.waitForTimeout(300);
check('plain click on Best Buy narrows to Best Buy', sourcesParam() === 'bestbuy', `sources=${sourcesParam()}`);
await pill('eBay').click();
await page.waitForTimeout(300);
const afterSwitch = await pressedStores();
check(
  'plain click on eBay replaces the narrow view in one click',
  sourcesParam() === 'ebay' && afterSwitch.length === 1 && (await pressed('eBay')),
  `sources=${sourcesParam()} pressed=${JSON.stringify(afterSwitch)}`
);

// ── 4. Modifier click builds a set, and removes only that store ────────
await page.keyboard.down('Shift');
await pill('Walmart').click();
await page.keyboard.up('Shift');
await page.waitForTimeout(300);
check(
  'Shift-click adds Walmart to the eBay selection',
  sameSet(sourcesParam(), ['ebay', 'walmart']),
  `sources=${sourcesParam()}`
);
await page.keyboard.down('Shift');
await pill('eBay').click();
await page.keyboard.up('Shift');
await page.waitForTimeout(300);
const afterRemove = await pressedStores();
check(
  'Shift-click removes only eBay from the set',
  sourcesParam() === 'walmart' && afterRemove.length === 1 && (await pressed('Walmart')),
  `sources=${sourcesParam()} pressed=${JSON.stringify(afterRemove)}`
);

console.log('screenshot → /tmp/emporika-stores-section.png');
await browser.close();
console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
