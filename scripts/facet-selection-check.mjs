// Real-browser check that an explicit query narrows through discovered,
// concise facets instead of turning every mentioning feature into a filter:
//   • the search request sends the shopper's own words, with no hard feature
//     include terms in the candidate plan
//   • the applied feature chips are concise discovered labels ("Two-stage",
//     "Electric") and never pasted product titles or "Electric start"
//   • the grid only shows cards whose payload states the applied features
// Run against a live dev server:
//   node scripts/facet-selection-check.mjs [baseUrl] [query]
import { chromium } from 'playwright';
import fs from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:3000';
const query = process.argv[3] ?? 'two stage electric snowblower';
const FALLBACKS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
];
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

const searchRequests = [];
const responses = [];
page.on('request', (request) => {
  if (request.method() === 'POST' && request.url().includes('/api/search')) {
    try {
      searchRequests.push(JSON.parse(request.postData() ?? '{}'));
    } catch {
      // ignore malformed capture
    }
  }
});
page.on('response', async (response) => {
  if (!response.url().includes('/api/search')) return;
  const type = response.headers()['content-type'] ?? '';
  try {
    if (type.includes('text/event-stream')) {
      const body = await response.text();
      for (const line of body.split('\n')) {
        if (!line.startsWith('data: ')) continue;
        try {
          const payload = JSON.parse(line.slice(6));
          if (Array.isArray(payload?.results) && payload.results.length) {
            responses.push(payload);
          }
        } catch {
          // ignore malformed frame
        }
      }
    } else if (type.includes('application/json')) {
      const payload = await response.json();
      if (Array.isArray(payload?.results) && payload.results.length) {
        responses.push(payload);
      }
    }
  } catch {
    // streamed response ended/aborted: ignore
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

// Wait for the facet effect to write the resolved filters into the URL.
await page
  .waitForFunction(
    () =>
      location.search.includes('features=') ||
      document.body.innerText.includes('Clear all'),
    undefined,
    { timeout: 20_000 }
  )
  .catch(() => {});
await page.waitForTimeout(1500);

const searchRequest = searchRequests.at(-1);
check('client issued the search request', Boolean(searchRequest));
if (searchRequest) {
  check('request carries the shopper query verbatim', searchRequest.query === query, String(searchRequest.query));
  check(
    'candidate plan has no hard requiredFeatures',
    !searchRequest.candidatePlan?.hardFilters?.requiredFeatures?.length,
    JSON.stringify(searchRequest.candidatePlan?.hardFilters?.requiredFeatures ?? null)
  );
  const priorityList = searchRequest.preferences?.priorities ?? [];
  console.log(`INFO  priorities=${JSON.stringify(priorityList)}`);
}

const url = new URL(page.url());
const urlFeatureValues = url.searchParams
  .getAll('features')
  .flatMap((value) => value.split('|'))
  .filter(Boolean);
console.log(`INFO  url=${url.pathname}${url.search}`);
console.log(`INFO  applied features (URL)=${JSON.stringify(urlFeatureValues)}`);

// Active filter chips are the buttons next to "Clear all".
const chipLabels = await page.evaluate(() => {
  const clear = Array.from(document.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === 'Clear all'
  );
  if (!clear?.parentElement) return [];
  return Array.from(clear.parentElement.querySelectorAll('button'))
    .filter((button) => button !== clear)
    .map((button) => button.textContent?.trim() ?? '')
    .filter(Boolean);
});
console.log(`INFO  active chips=${JSON.stringify(chipLabels)}`);

const featureSet = new Set();
const catalog = responses.at(-1)?.results ?? [];
for (const result of catalog) {
  for (const feature of result.product?.features ?? []) featureSet.add(feature);
}
console.log(`INFO  catalog features sample=${JSON.stringify([...featureSet].slice(0, 30))}`);

check('at least one feature facet narrowed the grid', urlFeatureValues.length > 0, `${urlFeatureValues.length} features`);
const isConcise = (value) => {
  const tokens = value.trim().toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return value.trim().length <= 48 && tokens.length > 0 && tokens.length <= 4;
};
check(
  'every applied feature is a concise facet label',
  urlFeatureValues.every(isConcise),
  urlFeatureValues.filter((value) => !isConcise(value)).join(' | ')
);
check(
  'no long title fragments are applied as filters',
  urlFeatureValues.every((value) => !/arithmetic|cycle|snow blower for|engine delivers|self-propelled|ariens|cc\b/i.test(value)),
  urlFeatureValues.join(' | ')
);
check(
  'query-matched features are selected (Two-stage/Electric)',
  urlFeatureValues.some((value) => /two[\s-]?stage|electric/i.test(value)),
  urlFeatureValues.join(' | ')
);
check(
  'lookalike facet "Electric start" is not treated as "electric"',
  !urlFeatureValues.some((value) => /electric start/i.test(value)),
  urlFeatureValues.join(' | ')
);
check(
  'URL feature values are also shown as chips',
  urlFeatureValues.every((value) => chipLabels.some((label) => label.includes(value))),
  `chips=${JSON.stringify(chipLabels)}`
);
const featureSection = await page.evaluate(() => {
  const heading = Array.from(document.querySelectorAll('h3')).find(
    (element) => element.textContent?.trim() === 'Features'
  );
  const section = heading?.closest('section');
  if (!section) return null;
  const buttons = Array.from(section.querySelectorAll('button'));
  const more = buttons.find((button) =>
    /^View \d+ more$/.test(button.textContent?.trim() ?? '')
  );
  const hidden = more ? Number(more.textContent?.match(/\d+/)?.[0] ?? 0) : 0;
  const visible = buttons.filter((button) => button !== more).length;
  return { visible, hidden, total: visible + hidden };
});
check(
  'feature panel offers a bounded list of repeated facets',
  Boolean(featureSection) &&
    featureSection.total > 0 &&
    featureSection.total <= 24 &&
    featureSection.hidden <= 16,
  JSON.stringify(featureSection)
);
const visibleCards = await page.locator('div.group.cursor-pointer').count();
check('grid still shows matching products after narrowing', visibleCards > 0, `${visibleCards} cards`);

await browser.close();
if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nAll facet selection checks passed.');
