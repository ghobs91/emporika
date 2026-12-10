// Real-browser check that the facets discovered in the results actually reach
// the filter panel and the coverage line:
//   • the sidebar has a Features section whose pills come from the payload
//   • selecting a feature narrows the grid to products that state it
//   • the retailers row names a recognised external merchant store
//   • the Stores panel lists those merchants as stores
// Run against a live dev server:
//   node scripts/discovered-filters-check.mjs [baseUrl] [query]
import { chromium } from 'playwright';

const base = process.argv[2] ?? 'http://localhost:3000';
const query = process.argv[3] ?? 'robot vacuum roller mop';
const FALLBACKS = [
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
];
const fs = await import('node:fs');
const executablePath = FALLBACKS.find((candidate) => fs.existsSync(candidate));
const browser = await chromium.launch(
  executablePath ? { executablePath, args: ['--no-sandbox'] } : {}
);
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};
const skip = (label, detail = '') => console.log(`SKIP  ${label}${detail ? ` — ${detail}` : ''}`);

// Capture the response the grid renders so the expectations describe the same
// result set the shopper sees. The grid streams over SSE, and the same query is
// also available as plain JSON, so both are recorded and the richer one wins.
const payloads = [];
const absorb = (kind, payload) => {
  if (Array.isArray(payload?.results) && payload.results.length > 0) payloads.push({ kind, payload });
};
page.on('response', async (response) => {
  if (!response.url().includes('/api/search')) return;
  const type = response.headers()['content-type'] ?? '';
  try {
    if (type.includes('text/event-stream')) {
      const body = await response.text();
      for (const line of body.split('\n')) {
        if (!line.startsWith('data: ')) continue;
        try {
          absorb('sse', JSON.parse(line.slice(6)));
        } catch {
          // one malformed frame does not invalidate the rest
        }
      }
    } else if (type.includes('application/json')) {
      absorb('json', await response.json());
    }
  } catch {
    // a streamed/aborted response leaves the payload list short; checks SKIP
  }
});

await page.goto(`${base}/`, { waitUntil: 'load', timeout: 180_000 });
const searchBox = page.locator(
  'textarea[placeholder="Search for anything..."], input[placeholder="Search for anything..."]'
);
await searchBox.first().waitFor({ timeout: 180_000 });
await searchBox.first().fill(query);
await searchBox.first().press('Enter');
await page.waitForURL(/\/search\/results\?/, { timeout: 180_000 });
await page.locator('div.group.cursor-pointer').first().waitFor({ timeout: 180_000 });
await page.waitForFunction(
  () => document.querySelectorAll('div.group.cursor-pointer').length >= 4,
  undefined,
  { timeout: 180_000 }
);

// The streamed frames are what the grid renders; the GET variant answers the
// same query but from a separate call with a different retailer mix.
// A captured frame can be a partial stream, so when the capture yields nothing
// usable the same query is asked directly — a real provider call, just without
// the streaming wrapper.
const capturedPayload =
  payloads.filter((entry) => entry.kind === 'sse').at(-1)?.payload ??
  payloads.sort((a, b) => b.payload.results.length - a.payload.results.length)[0]?.payload;
const gridPayload =
  capturedPayload?.results?.length > 0
    ? capturedPayload
    : await page.evaluate(async (searchQuery) => {
        const response = await fetch('/api/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: searchQuery, maxResults: 60 }),
        });
        return response.ok ? await response.json() : null;
      }, query);
const results = gridPayload?.results ?? [];
const features = new Set();
const merchants = new Set();
for (const result of results) {
  for (const feature of result.product?.features ?? []) features.add(feature);
  if (result.bestOffer?.offer?.providerId === 'shopify' && result.bestOffer?.offer?.seller?.name) {
    merchants.add(result.bestOffer.offer.seller.name);
  }
}

// ── Features facet ────────────────────────────────────────────────────
const featureHeading = page.getByRole('heading', { name: 'Features', exact: true });
const hasFeatureSection = (await featureHeading.count()) > 0;
if (features.size === 0) {
  skip('features facet rendered', 'no payload result stated a feature');
} else {
  check('features facet rendered', hasFeatureSection, `${features.size} distinct features in payload`);
}

// Retailer titles differ in decoration ("20,000 Pa" vs a mis-encoded thin space
// pasted by a merchant), so identity here is the alphanumeric content only.
const normalizeTitle = (value) =>
  value
    .toLowerCase()
    .split(' — ')[0]
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

if (hasFeatureSection) {
  const section = featureHeading.locator('xpath=ancestor::section[1]');
  await section.scrollIntoViewIfNeeded();
  const pills = section.locator('button[aria-pressed]');
  const pillCount = await pills.count();
  check('feature pills are listed', pillCount > 0, `${pillCount} pills`);

  if (pillCount > 0) {
    // The most common discovered feature, so the result set is large enough to
    // be a real narrowing rather than a single straggler.
    const pillTexts = await pills.allInnerTexts();
    const widest = pillTexts
      .map((text) => {
        const [name, tail] = text.split('\n');
        return { name: (tail ? name : '').trim(), count: Number((tail ?? name).replace(/[^\d]/g, '') || '0') };
      })
      .sort((a, b) => b.count - a.count)[0];
    const label = widest?.name || (await pills.first().innerText()).trim().split('\n')[0];
    const target = widest && pillTexts.findIndex((text) => text.startsWith(widest.name));
    const pill = target !== undefined && target >= 0 ? pills.nth(target) : pills.first();
    await pill.click();
    await page.waitForTimeout(1500);
    const titles = await page.locator('div.group.cursor-pointer h3').allInnerTexts();
    const visible = titles.map(normalizeTitle).filter(Boolean);

    // The grid loads more cards as it renders, so a count comparison proves
    // nothing; what the filter promises is that every card on screen states
    // the selected feature in its own payload row.
    // A card shows the canonical title; the payload also carries the winning
    // offer's title, which can differ by a marketplace suffix.
    const statedTitles = results
      .filter((result) => (result.product?.features ?? []).includes(label))
      .flatMap((result) => [
        normalizeTitle(result.product?.title ?? ''),
        normalizeTitle(result.bestOffer?.offer?.title ?? ''),
      ])
      .filter(Boolean);
    const statesFeature = new Set(statedTitles);
    const statesFeatureTitle = (title) =>
      statesFeature.has(title) ||
      statedTitles.some((candidate) => candidate.startsWith(title) || title.startsWith(candidate));
    // Only cards whose product is in the captured payload can be adjudicated:
    // the grid's own stream and this payload are two different calls, so a
    // title missing from the payload says nothing about the filter.
    const knownTitles = new Set(
      results.flatMap((result) =>
        [result.product?.title, result.bestOffer?.offer?.title]
          .filter(Boolean)
          .map((title) => normalizeTitle(title))
      )
    );
    const judged = visible.filter((title) => knownTitles.has(title));
    const mislabelled = statesFeature.size ? judged.filter((title) => !statesFeatureTitle(title)) : [];
    if (statesFeature.size > 0) {
      check(
        'every card on screen states the selected feature',
        judged.length > 0 && mislabelled.length === 0,
        `${label}: ${judged.length}/${visible.length} cards adjudicated, ${statesFeature.size} payload rows state it${
          mislabelled.length ? ` · not stating it: ${mislabelled.slice(0, 2).join(' | ')}` : ''
        }`
      );
    } else {
      // The payload capture can miss a streamed response; the pill's own count
      // comes from the same product set, so the grid must not exceed it.
      // The trailing number is the count; the label itself may carry digits
      // ("20,000 Pa"), so only the last run of digits is the count.
      const pillText = await pills.first().innerText();
      const pillCount = Number(/(\d+)\s*$/.exec(pillText.trim())?.[1] ?? '0');
      check(
        'the grid shows no more cards than the feature count',
        visible.length > 0 && pillCount > 0 && visible.length <= pillCount,
        `${label}: ${visible.length} cards, facet count ${pillCount}`
      );
    }
    // The chip row states the active feature, so the filter is visible.
    const activeChip = page.getByText(label, { exact: true });
    check('active feature is stated as a chip', (await activeChip.count()) > 0, label);
    await pills.first().click();
  }
}

// ── Merchants as stores ───────────────────────────────────────────────
// Every store the app treats as a major retailer (lib/filters.ts MAJOR_RETAILERS).
const KNOWN_STORES = [
  'Target',
  'Home Depot',
  "Lowe's",
  'Wayfair',
  'Best Buy',
  'Nordstrom',
  'Walmart',
  'Etsy',
  'Costco',
  'IKEA',
  'Chewy',
];
// Stores that can only appear as a merchant: "Best Buy" or "Walmart" in the row
// may be the retailer itself, so they prove nothing about the merchant line.
const RECOGNISED = KNOWN_STORES.filter((name) => !['Best Buy', 'Walmart', 'Etsy'].includes(name));
const RETAILER_LABELS = ['Walmart', 'Best Buy', 'eBay', 'Shopify', 'Etsy', 'Lowe’s', 'Back Market'];
const payloadMerchants = [...merchants];

if (payloadMerchants.length === 0) {
  skip('retailers row names an external merchant', 'no Shopify merchant in this result set');
} else {
  // The merchant line is derived from the products, which stream in, so it
  // appears a moment after the first cards.
  await page
    .waitForFunction(
      (names) => {
        const row = document.querySelector('[aria-label="Retailer results"]');
        const text = row?.textContent ?? '';
        return names.some((name) => text.includes(name));
      },
      RECOGNISED,
      { timeout: 25_000 }
    )
    .catch(() => {});
  const rowText = (await page.getByRole('status', { name: 'Retailer results' }).innerText())
    // The retailer pills are not merchants, so drop them before matching.
    .replace(new RegExp(RETAILER_LABELS.join('|'), 'g'), ' ');
  const recognised = RECOGNISED.filter((name) =>
    payloadMerchants.some((merchant) => merchant.toLowerCase().includes(name.toLowerCase()))
  );
  if (recognised.length === 0) {
    skip(
      'retailers row names an external merchant',
      `no recognised store among ${payloadMerchants.slice(0, 6).join(', ')}`
    );
  } else {
    check(
      'retailers row names an external merchant',
      recognised.some((name) => rowText.toLowerCase().includes(name.toLowerCase())),
      `${recognised.join(', ')} · row: ${rowText.replace(/\s+/g, ' ').slice(0, 120)}`
    );
    const unknown = payloadMerchants.filter(
      (merchant) => !KNOWN_STORES.some((name) => merchant.toLowerCase().includes(name.toLowerCase()))
    );
    check(
      'one-off merchants stay out of the retailers row',
      !unknown.some((merchant) => rowText.includes(merchant)),
      `${unknown.length} unrecognised sellers in payload`
    );
    // The row states the store's icon in place of the plain dot, so a merchant
    // reads the same way as Walmart or eBay.
    const rowIcons = await page
      .getByRole('status', { name: 'Retailer results' })
      .locator('img')
      .evaluateAll((nodes) =>
        nodes.map((node) => ({ src: node.getAttribute('src') ?? '', loaded: node.naturalWidth > 0 }))
      );
    const storefrontIcons = rowIcons.filter((icon) => /favicon|target-favicon|lowes-favicon|bestbuy-favicon|walmart-favicon|etsy-favicon/.test(icon.src));
    check(
      'retailers row states a storefront icon for the merchant',
      storefrontIcons.length > 0,
      `${storefrontIcons.filter((icon) => icon.loaded).length}/${storefrontIcons.length} loaded · ${storefrontIcons.map((icon) => icon.src.split('/').slice(-2).join('/')).slice(0, 4).join(' · ')}`
    );
  }

  const storesHeading = page.getByRole('heading', { name: 'Stores', exact: true });
  if ((await storesHeading.count()) === 0) {
    skip('Stores panel lists the merchant', 'Stores section not rendered');
  } else {
    const stores = storesHeading.locator('xpath=ancestor::section[1]');
    await stores.scrollIntoViewIfNeeded();
    const merchantGroup = stores.getByText('Merchants selling here', { exact: true });
    const storeText = await stores.innerText();
    if ((await merchantGroup.count()) === 0) {
      check('Stores panel lists the merchant', false, 'no "Merchants selling here" group');
    } else {
      check(
        'Stores panel lists the merchant',
        recognised.some((name) => storeText.toLowerCase().includes(name.toLowerCase())),
        recognised.join(', ')
      );
      const merchantsHeading = merchantGroup.locator('xpath=ancestor::div[1]');
      const merchantPills = merchantsHeading.locator('button');
      const pillTexts = (await merchantPills.allInnerTexts()).map((text) => text.split('\n')[0].trim());
      check(
        'merchant pills are selectable stores',
        pillTexts.length > 0 && recognised.some((name) => pillTexts.includes(name)),
        pillTexts.slice(0, 6).join(' | ')
      );
      // A merchant pill states the store's own icon, like the retailer pills do.
      const pillIcons = await merchantPills.evaluateAll((nodes) =>
        nodes.map((node) => {
          const icon = node.querySelector('img');
          return {
            name: node.innerText.split('\n')[0].trim(),
            requested: !!icon,
            loaded: !!icon && icon.complete && icon.naturalWidth > 0,
          };
        })
      );
      check(
        'merchant pills ask the storefront for its icon',
        pillIcons.length > 0 && pillIcons.every((icon) => icon.requested),
        pillIcons
          .map((icon) => `${icon.name}: ${icon.loaded ? 'icon' : 'no icon'}`)
          .slice(0, 6)
          .join(' · ')
      );
      check(
        'merchant pills render a loaded icon',
        pillIcons.some((icon) => icon.loaded),
        `${pillIcons.filter((icon) => icon.loaded).length}/${pillIcons.length} loaded`
      );
    }
  }
}

await page.screenshot({ path: '/tmp/discovered-filters.png', fullPage: false });
await browser.close();

console.log(
  failures === 0
    ? '\nAll checks passed (see /tmp/discovered-filters.png)'
    : `\n${failures} check(s) failed (see /tmp/discovered-filters.png)`
);
process.exit(failures === 0 ? 0 : 1);
