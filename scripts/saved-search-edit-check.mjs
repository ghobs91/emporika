// Real-browser check: a saved search can be *edited* — renamed, or re-asked
// with a new query and filters — without becoming a second row and without
// keeping matches that answered the old question.
//
// Runs against a live dev server (default http://localhost:3000) with real
// localStorage, the real React app and the real /api/search pipeline:
//
//   node scripts/saved-search-edit-check.mjs [baseUrl]
//
// Phases:
//   A  rename only → same canonical id, new label in storage, the row keeps its
//      snapshot and no provider request is made
//   B  blank min/max inversion → Save is refused (the dialog cannot store a
//      search the filters contradict)
//   C  new query + price + on-sale → the id moves, the stored filters change,
//      the old cards are dropped, the row re-asks /api/search for the new
//      query, and the collection still holds exactly one row
//   D  the refilled row holds real Walmart matches for the new question
//   E  /saved renders the same edit control
//   F  the brands the search has actually returned are offered as filter
//      chips, picking one stores it in `filters.brands`, the row refills with
//      only that brand, and the brands it has seen before survive the
//      narrowing (a brand filter must not become a one-way door)

import { chromium } from 'playwright';

const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
// Same browser the other repo probes use (playwright's bundled download for
// this checkout does not always match the installed automation package).
const CHROME =
  '/Users/andrewg/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const KEY = 'emporika-tracked-searches:v1';

const results = [];
function record(phase, ok, detail) {
  results.push({ phase, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${phase}  ${detail}`);
}

function seedEntry() {
  const now = Date.now();
  const item = {
    id: 'seed-1',
    name: 'Seeded Robot Vacuum',
    price: 249.99,
    image: 'https://example.com/seed.jpg',
    productUrl: 'https://example.com/seed',
    source: 'walmart',
    freeShipping: true,
  };
  return [
    {
      id: '/search/results?query=robot%20vacuum&maxPrice=350&sources=walmart',
      query: 'robot vacuum',
      filters: { maxPrice: 350 },
      sources: ['walmart'],
      sort: 'relevance',
      createdAt: now,
      refreshedAt: now - 60_000,
      seenIds: [item.id],
      items: [item],
    },
  ];
}

async function stored(page) {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, KEY);
}

async function main() {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1200 } });
  const page = await context.newPage();

  const searchRequests = [];
  page.on('request', (request) => {
    const url = request.url();
    if (url.includes('/api/search')) searchRequests.push(url);
  });

  await page.addInitScript(
    ([key, entries]) => {
      // `addInitScript` runs on every navigation in this context; seed once so
      // the later /saved visit sees the entry the edit produced.
      if (window.sessionStorage.getItem('emporika-seeded') === '1') return;
      window.sessionStorage.setItem('emporika-seeded', '1');
      window.localStorage.setItem(key, JSON.stringify(entries));
    },
    [KEY, seedEntry()]
  );

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  const row = page.locator('[data-tracked-search]');
  await row.first().waitFor({ state: 'visible', timeout: 30_000 });

  const seededId = await row.first().getAttribute('data-tracked-search');

  // ── A. rename only ────────────────────────────────────────────────────
  await page.getByRole('button', { name: /^Edit / }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Edit saved search' });
  await dialog.waitFor({ state: 'visible' });

  const nameField = dialog.getByPlaceholder('robot vacuum · under $350');
  await nameField.fill('Mop robots');
  const requestsBeforeRename = searchRequests.length;
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.waitForTimeout(800);

  const afterRename = await stored(page);
  record(
    'A.rename',
    afterRename?.length === 1 && afterRename[0].id === seededId && afterRename[0].label === 'Mop robots',
    `rows=${afterRename?.length} idUnchanged=${afterRename?.[0]?.id === seededId} label=${afterRename?.[0]?.label}`
  );
  record(
    'A.snapshot-kept',
    (afterRename?.[0]?.items?.length ?? 0) === 1 &&
      afterRename?.[0]?.items?.[0]?.id === 'seed-1' &&
      searchRequests.length === requestsBeforeRename,
    `items=${afterRename?.[0]?.items?.length} newSearchRequests=${searchRequests.length - requestsBeforeRename}`
  );
  record(
    'A.header',
    (await page.locator('[data-tracked-search]').first().innerText()).includes('Mop robots'),
    'row header shows the new name'
  );

  // ── B. contradictory price bounds are refused ─────────────────────────
  await page.getByRole('button', { name: /^Edit / }).first().click();
  await page.getByRole('dialog', { name: 'Edit saved search' }).waitFor({ state: 'visible' });
  await dialog.getByPlaceholder('Any').first().fill('500');
  await dialog.getByPlaceholder('Any').nth(1).fill('100');
  const saveButton = dialog.getByRole('button', { name: 'Save changes' });
  record(
    'B.invalid-range',
    await saveButton.isDisabled(),
    `saveDisabled=${await saveButton.isDisabled()}`
  );

  // ── C. re-ask with a new query and filters ────────────────────────────
  await page.getByRole('dialog', { name: 'Edit saved search' })
    .getByPlaceholder('Any')
    .first()
    .fill('');
  await page.getByRole('dialog', { name: 'Edit saved search' })
    .getByPlaceholder('Any')
    .nth(1)
    .fill('199');
  await dialog.getByRole('textbox', { name: 'Query' }).fill('cordless stick vacuum');
  // Clear the custom name so the row falls back to the derived label.
  await dialog.getByPlaceholder('cordless stick vacuum · under $199').fill('');
  await dialog.getByRole('button', { name: 'On sale' }).click();

  const requestsBeforeEdit = searchRequests.length;
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await dialog.waitFor({ state: 'detached' });

  // The edited row has no cards, so the rail must re-ask the providers itself.
  await page.waitForTimeout(1_000);
  const afterEdit = await stored(page);
  const entry = afterEdit?.[0];

  record(
    'C.one-row',
    afterEdit?.length === 1,
    `rows=${afterEdit?.length}`
  );
  record(
    'C.new-state',
    entry?.query === 'cordless stick vacuum' &&
      entry?.filters?.maxPrice === 199 &&
      entry?.filters?.onSale === true &&
      entry?.filters?.minPrice === undefined &&
      entry?.label === undefined,
    `query=${JSON.stringify(entry?.query)} filters=${JSON.stringify(entry?.filters)} label=${JSON.stringify(entry?.label)}`
  );
  record(
    'C.id-moved',
    Boolean(entry?.id) &&
      entry.id !== seededId &&
      decodeURIComponent(entry.id).includes('query=cordless stick vacuum') &&
      entry.id.includes('maxPrice=199'),
    `id=${entry?.id}`
  );
  record(
    'C.old-cards-dropped',
    !entry?.items?.some((product) => product.id === 'seed-1') &&
      !(entry?.seenIds ?? []).includes('seed-1'),
    `items=${entry?.items?.length} seenIds=${entry?.seenIds?.length}`
  );

  // ── D. the edited row actually refills with the new question ──────────
  // A dropped snapshot is not a feature by itself: the row must come back with
  // real matches for the new query, still limited to the row's retailers.
  let refilled = null;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const current = (await stored(page))?.[0];
    if (current?.items?.length > 0) {
      refilled = current;
      break;
    }
    await page.waitForTimeout(1_000);
  }
  record(
    'D.refilled',
    Boolean(refilled) &&
      !refilled.items.some((product) => product.id === 'seed-1') &&
      refilled.items.every((product) => product.source === 'walmart'),
    refilled
      ? `items=${refilled.items.length} sources=${JSON.stringify([...new Set(refilled.items.map((p) => p.source))])} refreshedAt=${refilled.refreshedAt}`
      : 'no matches arrived from the real /api/search within 60s'
  );
  record(
    'D.not-labeled-new',
    Boolean(refilled) && refilled.seenIds.length === refilled.items.length,
    refilled
      ? `seenIds=${refilled.seenIds.length} items=${refilled.items.length} (a first snapshot flags nothing as new)`
      : 'no snapshot'
  );

  const newRequests = searchRequests.slice(requestsBeforeEdit);
  record(
    'C.reask',
    newRequests.some(
      (url) =>
        decodeURIComponent(url).includes('query=cordless stick vacuum') ||
        url.includes('query=cordless+stick+vacuum')
    ),
    `newSearchRequests=${JSON.stringify(newRequests.map((url) => url.replace(BASE, '')))}`
  );

  const headerText = await page.locator('[data-tracked-search]').first().innerText();
  record(
    'C.header',
    headerText.includes('cordless stick vacuum') && headerText.includes('under $199'),
    `header=${JSON.stringify(headerText.split('\n')[0])}`
  );

  // ── E. the /saved shelf exposes the same control ──────────────────────
  await page.goto(`${BASE}/saved`, { waitUntil: 'domcontentloaded' });
  const savedRow = page.locator('[data-tracked-search]');
  await savedRow.first().waitFor({ state: 'visible', timeout: 30_000 });
  await page.getByRole('button', { name: /^Edit / }).first().click();
  const savedDialog = page.getByRole('dialog', { name: 'Edit saved search' });
  const opened = await savedDialog
    .waitFor({ state: 'visible', timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  const queryValue = opened
    ? await savedDialog.getByRole('textbox', { name: 'Query' }).inputValue()
    : '';
  record(
    'E.saved-page',
    opened && queryValue === 'cordless stick vacuum',
    `dialogOpened=${opened} query=${JSON.stringify(queryValue)}`
  );

  // ── F. brands seen by this search become pickable filters ─────────────
  // Chips come from the row's own brand memory, i.e. the brands the previous
  // searches actually returned — not a fixed vocabulary.
  const beforeBrands = (await stored(page))?.[0] ?? {};
  const observedBefore = beforeBrands.observedBrands ?? [];
  const chips = savedDialog.locator('[data-brand-choices] button[data-brand]');
  const chipCount = opened ? await chips.count() : 0;
  record(
    'F.brand-choices',
    chipCount >= 2 &&
      observedBefore.length >= 2 &&
      (beforeBrands.items ?? []).every((product) =>
        observedBefore.some((brand) => brand.toLowerCase() === (product.brand ?? '').toLowerCase())
      ),
    `chips=${chipCount} observed=${JSON.stringify(observedBefore.slice(0, 8))}`
  );

  // The most frequent brand in the current cards is the safest filter to pick:
  // those exact products came from this query, so the filter must keep them.
  const brandChip = chips.first();
  const pickedBrand = opened ? await brandChip.getAttribute('data-brand') : null;
  if (opened && pickedBrand) await brandChip.click();
  const requestsBeforeBrand = searchRequests.length;
  await savedDialog.getByRole('button', { name: 'Save changes' }).click();
  await savedDialog.waitFor({ state: 'detached' });
  await page.waitForTimeout(1_000);

  const afterBrand = await stored(page);
  const brandEntry = afterBrand?.[0] ?? {};
  record(
    'F.filter-stored',
    afterBrand?.length === 1 &&
      brandEntry.filters?.brands?.length === 1 &&
      brandEntry.filters.brands[0] === pickedBrand,
    `picked=${JSON.stringify(pickedBrand)} brands=${JSON.stringify(brandEntry.filters?.brands)} rows=${afterBrand?.length}`
  );
  record(
    'F.memory-kept',
    (brandEntry.observedBrands ?? []).length >= observedBefore.length &&
      observedBefore.every((brand) =>
        (brandEntry.observedBrands ?? []).includes(brand)
      ),
    `before=${observedBefore.length} after=${(brandEntry.observedBrands ?? []).length}`
  );

  let brandFiltered = null;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const current = (await stored(page))?.[0];
    if (current?.items?.length > 0) {
      brandFiltered = current;
      break;
    }
    await page.waitForTimeout(1_000);
  }
  const wanted = (pickedBrand ?? '').toLowerCase();
  record(
    'F.filter-applied',
    Boolean(brandFiltered) &&
      brandFiltered.items.every(
        (product) => (product.brand ?? '').toLowerCase() === wanted
      ),
    brandFiltered
      ? `items=${brandFiltered.items.length} brands=${JSON.stringify([
          ...new Set(brandFiltered.items.map((product) => product.brand)),
        ])}`
      : `no matches for brand ${pickedBrand} arrived within 60s`
  );
  const brandHeader = await page.locator('[data-tracked-search]').first().innerText();
  record(
    'F.header',
    (pickedBrand ?? '').length > 0 && brandHeader.includes(pickedBrand),
    `header=${JSON.stringify(brandHeader.split('\n')[0])}`
  );
  record(
    'F.reask',
    searchRequests.length > requestsBeforeBrand,
    `newSearchRequests=${JSON.stringify(
      searchRequests.slice(requestsBeforeBrand).map((url) => url.replace(BASE, ''))
    )}`
  );

  // ── G. the narrowing is reversible, and the memory is still full ───────
  // A brand filter that hides every other brand would be a one-way door: the
  // shopper could never switch to a brand they no longer see.
  await page.goto(`${BASE}/saved`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-tracked-search]').first().waitFor({ state: 'visible' });
  await page.getByRole('button', { name: /^Edit / }).first().click();
  const againDialog = page.getByRole('dialog', { name: 'Edit saved search' });
  await againDialog.waitFor({ state: 'visible', timeout: 5_000 });

  const chipsAgain = againDialog.locator('[data-brand-choices] button[data-brand]');
  const countAgain = await chipsAgain.count();
  const selectedChip = againDialog.locator(
    `[data-brand-choices] button[data-brand=${JSON.stringify(pickedBrand)}]`
  );
  const selectedPressed = (await selectedChip.getAttribute('aria-pressed')) === 'true';
  record(
    'G.choices-survived',
    countAgain >= (observedBefore.length ?? 0) && selectedPressed,
    `chips=${countAgain} selectedChipPressed=${selectedPressed}`
  );

  await selectedChip.click();
  await againDialog.getByRole('button', { name: 'Save changes' }).click();
  await againDialog.waitFor({ state: 'detached' });
  await page.waitForTimeout(1_000);
  const afterClear = (await stored(page))?.[0] ?? {};
  record(
    'G.filter-cleared',
    afterClear.filters?.brands === undefined &&
      (afterClear.observedBrands ?? []).length >= observedBefore.length,
    `brands=${JSON.stringify(afterClear.filters?.brands)} memory=${(afterClear.observedBrands ?? []).length}`
  );

  await browser.close();

  const failed = results.filter((r) => !r.ok);
  console.log(
    `\n${results.length - failed.length}/${results.length} checks passed against ${BASE}`
  );
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('check crashed:', error);
  process.exit(1);
});
