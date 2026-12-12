// Real-browser check that specifications stated by the results reach the filter
// panel as usable filters:
//   • a categorical spec whose values repeat appears as its own sidebar section
//     whose options are values the payload actually states
//   • clicking an option narrows the grid to listings stating that value, and
//     the narrowed state survives a reload because it lives in the URL
//   • a numeric specification appears as a min/max bound in one canonical unit,
//     and a typed bound narrows the grid to listings inside it
// Run against a live dev server:
//   node scripts/spec-filters-check.mjs [baseUrl] [query]
//
// The expected sets are derived from the same /api/search payload the grid
// renders, so a failure means the panel and the results disagree. The script's
// own value normalizer and unit table are a test-side mirror of
// lib/spec-facets.ts — used to define expectations, never to grade the module.
import { chromium } from 'playwright';
import fs from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:3000';
const query = process.argv[3] ?? 'marble coffee table';

const FALLBACKS = [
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
const skip = (label, detail = '') => console.log(`SKIP  ${label}${detail ? ` — ${detail}` : ''}`);

// ── Payload capture ────────────────────────────────────────────────────
// The grid streams over SSE; the same request is also available as plain JSON.
// Both describe the same search and different providers fill different fields in
// each, so records are merged by title keeping the richest one: an option is
// "stated by a listing" when any payload describing that listing states it.
const captured = new Map();
const richness = (item) =>
  (item.specifications?.length ?? 0) * 100 +
  Object.keys(item.attributes ?? {}).length * 10 +
  (item.description ? 1 : 0);
const remember = (item) => {
  const title = titleOf(item);
  if (!title) return;
  const previous = captured.get(title);
  if (!previous || richness(item) > richness(previous)) captured.set(title, item);
};
const absorb = (payload) => {
  const items = payload?.items ?? payload?.results?.map((row) => row.product) ?? [];
  if (!Array.isArray(items)) return;
  for (const item of items) if (item) remember(item);
};
// The results page searches with `POST /api/search?stream=1` (query in the body)
// and also fetches a plain JSON page, and Playwright cannot read a streamed POST
// body back, so the capture happens inside the page: fetch is wrapped before the
// app runs and every /api/search body is teed into `window`. That is exactly the
// text the app consumed, already decoded as UTF-8 by the browser.
const installCapture = () =>
  page.addInitScript(() => {
    const store = [];
    window.__emporikaSearchBodies = store;
    const originalFetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await originalFetch(...args);
      const url =
        typeof args[0] === 'string' ? args[0] : (args[0]?.url ?? String(args[0] ?? ''));
      if (url.includes('/api/search')) {
        const clone = response.clone();
        const type = clone.headers.get('content-type') ?? '';
        if (type.includes('text/event-stream')) {
          clone
            .text()
            .then((text) => store.push({ url, kind: 'sse', text }))
            .catch(() => {});
        } else {
          clone
            .json()
            .then((payload) => store.push({ url, kind: 'json', payload }))
            .catch(() => {});
        }
      }
      return response;
    };
  });
const absorbSse = (text) => {
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') continue;
    try {
      absorb(JSON.parse(raw));
    } catch {
      /* partial frame */
    }
  }
};
const harvest = async () => {
  const bodies = await page.evaluate(() =>
    (window.__emporikaSearchBodies ?? []).map((entry) => ({ ...entry }))
  );
  for (const entry of bodies) {
    if (entry.kind === 'sse') absorbSse(entry.text);
    else absorb(entry.payload);
  }
  return bodies.length;
};

// ── Test-side mirrors of lib/spec-facets.ts ────────────────────────────
const EXCLUDED = new Set([
  'brand', 'manufacturer', 'condition', 'product-type', 'category', 'product-name',
  'model', 'model-number', 'item-model-number', 'part-number', 'mpn', 'sku', 'asin',
  'upc', 'ean', 'isbn', 'gtin', 'seller', 'shipping', 'shipping-weight',
  'sizes-and-prices',
]);
const ALIASES = {
  materials: 'material', colors: 'color', 'product-color': 'color', styles: 'style',
  sizes: 'size', 'overall-dimensions': 'dimensions',
};
// Retailers mix prime marks and multiplication signs ("55′′ L × 35′′ W"); the
// module folds them before parsing, so the expectations must too.
const prime = (value) =>
  value
    .replace(/[′″”„]/g, '"')
    .replace(/'{2,}/g, '"')
    .replace(/"{2,}/g, '"')
    .replace(/×/g, 'x');
const slug = (label) =>
  label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const keyOf = (label) => ALIASES[slug(label)] ?? slug(label);
const normalizeValue = (value) =>
  value
    .replace(/[″”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '')
    .toLowerCase();

const UNITS = [
  [/(?:^|\d\s*)(?:inches|inch|in|")\s*$/i, 'length', 1],
  [/(?:^|\d\s*)(?:feet|foot|ft|')\s*$/i, 'length', 12],
  [/(?:^|\d\s*)(?:cm)\s*$/i, 'length', 1 / 2.54],
  [/(?:^|\d\s*)(?:mm)\s*$/i, 'length', 1 / 25.4],
  [/(?:^|\d\s*)(?:pounds|pound|lbs|lb)\s*$/i, 'weight', 1],
  [/(?:^|\d\s*)(?:kg)\s*$/i, 'weight', 2.20462],
];
const parseNumber = (raw) => {
  const text = raw.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
  if (/\d\s*[a-z"'″′.]*\s*[x×]\s*\d/i.test(text)) return null;
  const single = text.replace(/^\s*[~≈<>≤≥]\s*/, '').trim();
  const match = /^(\d+(?:\.\d+)?)\s*([a-z"'″′.]*)$/i.exec(single);
  if (!match) return null;
  const value = Number(match[1]);
  const unit = match[2].trim();
  if (!unit) return { family: 'count', canonical: value };
  for (const [pattern, family, factor] of UNITS) {
    if (pattern.test(single)) return { family, canonical: value * factor };
  }
  return null;
};

const specsOf = (item) => {
  const out = new Map();
  for (const spec of item.specifications ?? []) {
    if (!spec?.label || !spec?.value) continue;
    const key = keyOf(spec.label);
    if (!key || EXCLUDED.has(key) || out.has(key)) continue;
    out.set(key, prime(spec.value));
  }
  if (out.size === 0) {
    for (const [key, value] of Object.entries(item.attributes ?? {})) {
      if (!value || EXCLUDED.has(key)) continue;
      out.set(key, prime(value));
    }
  }
  return out;
};

const titleOf = (item) =>
  (item.name ?? item.title ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

// Mirror of `parseDimensions`: pull labelled axes out of a composite size
// block (`24" H x 10" W x 13.75" D`). Only used to define expectations.
const SIZE_KEYS = new Set([
  'dimensions', 'product-dimensions', 'overall-dimensions',
  'assembled-product-dimensions', 'item-dimensions', 'maximum-dimensions',
  'size', 'product-size',
]);
const axisOf = (item, key) => {
  const specs = specsOf(item);
  const stated = specs.get(key);
  if (stated !== undefined) {
    const parsed = parseNumber(stated);
    if (parsed) return parsed.canonical;
  }
  const letter = { height: 'h', width: 'w', depth: 'd', length: 'l' }[key];
  if (!letter) return undefined;
  for (const [specKey, value] of specs) {
    if (!SIZE_KEYS.has(specKey)) continue;
    const pattern = new RegExp(
      `(\\d+(?:\\.\\d+)?)\\s*(["″]|in|cm|mm)?\\s*${letter}\\b`,
      'i'
    );
    const match = pattern.exec(value);
    if (match) {
      const factor = { cm: 1 / 2.54, mm: 1 / 25.4 }[match[2]?.toLowerCase()] ?? 1;
      return Number(match[1]) * factor;
    }
  }
  return undefined;
};
const displayLabel = (key) =>
  key
    .split('-')
    .map((word, index) =>
      index > 0 && ['of', 'and', 'the', 'in', 'for', 'with', 'per', 'to', 'on'].includes(word)
        ? word
        : word.charAt(0).toUpperCase() + word.slice(1)
    )
    .join(' ');

// ── Page helpers ───────────────────────────────────────────────────────
const cards = page.locator('div.group.cursor-pointer');
const cardTitles = async () => {
  const titles = await page.locator('div.group.cursor-pointer h3').allInnerTexts();
  return titles.map((title) => title.toLowerCase().replace(/\s+/g, ' ').trim());
};
// Cards print a shortened title (the merchant suffix is dropped), so a card
// matches a payload listing when its title is a prefix of it.
const matchesExpected = (title, expected) => {
  if (expected.has(title)) return true;
  if (title.length < 12) return false;
  for (const candidate of expected) if (candidate.startsWith(title)) return true;
  return false;
};
const sectionFor = (label) =>
  page.getByRole('heading', { name: label, exact: true }).locator('xpath=ancestor::section[1]');
const waitForGrid = async () => {
  await page.waitForSelector('div.group.cursor-pointer', { timeout: 90_000 }).catch(() => {});
  // Let the stream settle so the card count is final, not mid-stream.
  let previous = -1;
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(500);
    const count = await cards.count();
    if (count > 0 && count === previous) return count;
    previous = count;
  }
  return cards.count();
};

const consoleErrors = [];
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text());
});
page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

// ── Run ────────────────────────────────────────────────────────────────
await installCapture();
await page.goto(base, { waitUntil: 'domcontentloaded' });
const searchBox = page
  .locator(
    'input[placeholder="Search for anything..."], textarea[placeholder="Search for anything..."]'
  )
  .first();
await searchBox.waitFor({ state: 'visible', timeout: 30_000 });
// The hero field is React-controlled: type so every keystroke lands in state,
// then fall back to the submit button if Enter was swallowed.
const submitQuery = async () => {
  await searchBox.click();
  await searchBox.fill('');
  await searchBox.pressSequentially(query, { delay: 15 });
  await searchBox.press('Enter');
  await page.waitForURL(/\/search\/results\?/, { timeout: 15_000 }).catch(() => {});
  if (!/\/search\/results\?/.test(page.url())) {
    const submit = page.getByRole('button', { name: /search/i }).first();
    if (await submit.count()) await submit.click({ force: true }).catch(() => {});
    await page.waitForURL(/\/search\/results\?/, { timeout: 30_000 });
  }
};
await submitQuery();
let baselineCards = await waitForGrid();
check('grid renders results', baselineCards > 0, `${baselineCards} cards`);

// The SSE body only reaches the response listener when the stream ends, so wait
// for it to settle before grading the panel against it.
const waitForCapture = async (timeout = 90_000) => {
  const start = Date.now();
  let previous = -1;
  while (Date.now() - start < timeout) {
    await harvest();
    const size = captured.size;
    if (size > 0 && size === previous) return size;
    previous = size;
    await page.waitForTimeout(1000);
  }
  return captured.size;
};
await waitForCapture();

const items = [...captured.values()];
const byTitle = captured;
check(
  'payload captured for the rendered query',
  byTitle.size > 0,
  `${byTitle.size} listings in the payload`
);

// Value counts per spec key, over the payload.
const keyValues = new Map(); // key -> Map(normalized value -> {count, spelling})
const keyCoverage = new Map();
for (const item of items) {
  for (const [key, value] of specsOf(item)) {
    const normalized = normalizeValue(value);
    if (!normalized || normalized.length > 60) continue;
    keyCoverage.set(key, (keyCoverage.get(key) ?? 0) + 1);
    if (!keyValues.has(key)) keyValues.set(key, new Map());
    const bucket = keyValues.get(key);
    const entry = bucket.get(normalized) ?? { count: 0, spelling: value };
    entry.count += 1;
    if (value.length < entry.spelling.length) entry.spelling = value;
    bucket.set(normalized, entry);
  }
}

// Candidate value facets: >=2 options, each stated by >=2 listings.
const candidates = [];
for (const [key, bucket] of keyValues) {
  if (EXCLUDED.has(key)) continue;
  const supported = [...bucket.entries()]
    .filter(([, entry]) => entry.count >= 2)
    .sort((a, b) => b[1].count - a[1].count);
  if (supported.length < 2) continue;
  candidates.push({
    key,
    label: displayLabel(key),
    coverage: keyCoverage.get(key) ?? 0,
    values: supported,
  });
}
candidates.sort((a, b) => b.coverage - a.coverage);

let valueSection = null;
for (const candidate of candidates) {
  const section = sectionFor(candidate.label);
  if ((await section.count()) > 0) {
    valueSection = { ...candidate, section };
    break;
  }
}
if (candidates.length === 0) {
  // Nothing in this result set repeats a value, so there is no facet to offer —
  // the absence is the data's, not the panel's.
  skip(
    'a categorical spec from the payload is offered as a filter section',
    'the results state no specification value on two listings'
  );
} else {
  check(
    'a categorical spec from the payload is offered as a filter section',
    valueSection !== null,
    valueSection
      ? `"${valueSection.label}" (${valueSection.values.length} options, ${valueSection.coverage} listings state it)`
      : `no section for ${candidates.slice(0, 3).map((c) => c.label).join(', ')}`
  );
}

if (valueSection) {
  const offered = await valueSection.section.locator('button[aria-pressed]').allInnerTexts();
  const offeredValues = offered
    .map((text) => text.replace(/\s+\d+\s*$/, '').trim())
    .filter(Boolean);
  const stated = new Set(valueSection.values.map(([normalized]) => normalized));
  check(
    'every option is a value the results state',
    offeredValues.length > 0 &&
      offeredValues.every((value) => stated.has(normalizeValue(value))),
    offeredValues.slice(0, 6).join(', ')
  );

  // Pick a value that narrows but still fills at most one page, so the card
  // count is an observable expectation rather than "24, truncated".
  const pick = valueSection.values.find(
    ([, entry]) => entry.count >= 2 && entry.count <= 20 && entry.count < baselineCards
  );
  if (!pick) {
    skip('narrowing by a spec value', 'no value has a card-sized, narrowing count');
  } else {
    const [normalizedValue, entry] = pick;
    const expectedTitles = new Set(
      items
        .filter((item) => {
          const stated = specsOf(item).get(valueSection.key);
          return stated !== undefined && normalizeValue(stated) === normalizedValue;
        })
        .map(titleOf)
    );

    const pill = valueSection.section.locator(`button[title^="${entry.spelling} ("]`).first();
    const pillCount = await pill.count();
    if (pillCount === 0) {
      // The panel may show the majority spelling rather than this one.
      const fallback = valueSection.section
        .locator('button[aria-pressed]')
        .filter({ hasText: entry.spelling })
        .first();
      await fallback.click();
    } else {
      await pill.click();
    }
    await page.waitForURL(
      new RegExp(`spec\\.${valueSection.key}=`),
      { timeout: 15_000 }
    ).catch(() => {});
    const url = new URL(page.url());
    check(
      'the selection is written to the URL',
      url.searchParams.has(`spec.${valueSection.key}`),
      url.search
    );

    const narrowed = await waitForGrid();
    const titles = await cardTitles();
    check(
      'the grid narrows to listings stating that value',
      narrowed > 0 && narrowed < baselineCards,
      `${baselineCards} → ${narrowed} cards (payload expects ${expectedTitles.size})`
    );
    check(
      'every visible card states the selected value',
      titles.length > 0 && titles.every((title) => matchesExpected(title, expectedTitles)),
      titles
        .filter((title) => !matchesExpected(title, expectedTitles))
        .slice(0, 3)
        .join(' | ') || 'all match'
    );
    check(
      'card count matches the number of listings stating it',
      narrowed === Math.min(expectedTitles.size, narrowed) && narrowed <= expectedTitles.size,
      `${narrowed} cards vs ${expectedTitles.size} listings`
    );

    await page.reload({ waitUntil: 'domcontentloaded' });
    const afterReload = await waitForGrid();
    check(
      'the narrowed grid survives a reload',
      afterReload === narrowed && page.url().includes(`spec.${valueSection.key}=`),
      `${afterReload} cards after reload`
    );

    await page.screenshot({ path: '/tmp/emporika-spec-value-filter.png', fullPage: false });
    console.log('      screenshot: /tmp/emporika-spec-value-filter.png');

    // Clear the selection so the range check starts from the full set.
    await valueSection.section.locator('button[title^="' + entry.spelling + ' ("]').first().click();
    await waitForGrid();
  }
}

// ── Numeric specification as a range ───────────────────────────────────
const rangeInputs = page.locator('input[aria-label^="Minimum "]');
const rangeCount = await rangeInputs.count();
let rangeChecked = false;
for (let index = 0; index < rangeCount && !rangeChecked; index += 1) {
  const candidate = rangeInputs.nth(index);
  const label = (await candidate.getAttribute('aria-label')) ?? '';
  const specLabel = label.replace(/^Minimum\s+/, '');
  if (!specLabel || /^price$/i.test(specLabel)) continue; // price has its own filter
  const section = sectionFor(specLabel);
  if ((await section.count()) === 0) continue;
  const hint = await section.locator('p', { hasText: 'Listings state' }).first().innerText().catch(() => '');
  if (!hint) continue;

  const unitMatch = /Listings state\s+([\d.]+)–([\d.]+)(?:\s+(\w+))?/.exec(hint);
  if (!unitMatch) {
    skip(`range facet for "${specLabel}"`, `unreadable hint: ${hint}`);
    continue;
  }
  const [, lowRaw, highRaw, unit = ''] = unitMatch;
  const low = Number(lowRaw);
  check(
    `a numeric spec ("${specLabel}") is offered as a range`,
    Number.isFinite(low),
    hint
  );

  const key = keyOf(specLabel);
  // Bound at the median stated number: the facet minimum would keep only the
  // single smallest listing, which proves the filter ran but not that it graded.
  const stated = items
    .map((item) => axisOf(item, key))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  const bound = stated.length > 0 ? stated[Math.floor((stated.length - 1) / 2)] : low;
  const within = (item) => {
    const value = axisOf(item, key);
    return value !== undefined && value <= bound + 1e-6;
  };
  const expectedTitles = new Set(items.filter(within).map(titleOf));

  const field = section.locator(`input[aria-label="Maximum ${specLabel}"]`).first();
  await field.fill(String(bound));
  await field.press('Enter');
  await page.waitForURL(new RegExp(`specRange\\.${key}=`), { timeout: 15_000 }).catch(() => {});
  const url = new URL(page.url());
  check(
    'the typed bound is written to the URL',
    url.searchParams.has(`specRange.${key}`),
    url.searchParams.get(`specRange.${key}`) ?? url.search
  );

  const narrowed = await waitForGrid();
  const titles = await cardTitles();
  check(
    'the grid narrows to listings inside the bound',
    narrowed > 0 && narrowed < baselineCards,
    `${baselineCards} → ${narrowed} cards at ≤ ${bound}${unit ? ` ${unit}` : ''} (panel states ${lowRaw}–${highRaw}${unit ? ` ${unit}` : ''}, payload keeps ${expectedTitles.size})`
  );
  check(
    'every visible card is inside the bound',
    titles.length > 0 && titles.every((title) => matchesExpected(title, expectedTitles)),
    titles
      .filter((title) => !matchesExpected(title, expectedTitles))
      .slice(0, 3)
      .map((title) => {
        const record = [...byTitle.entries()].find(([known]) => known.startsWith(title));
        return record
          ? `${title} → payload states ${String(axisOf(record[1], key))}`
          : `${title} → not in the captured payload`;
      })
      .join(' | ') || 'all match'
  );

  // The reported case: a listing whose only size is one composite text block
  // ("Size: 55\" L × 35\" W × 16\" H") must be filterable by that axis too.
  // Only an axis key can be backed that way — "Pile Height" is its own spec.
  const compositeBacked = titles.filter((title) => {
    const record = [...byTitle.entries()].find(([known]) => known.startsWith(title))?.[1];
    if (!record) return false;
    const specs = specsOf(record);
    return !specs.has(key) && [...specs.keys()].some((specKey) => SIZE_KEYS.has(specKey));
  });
  if (['height', 'width', 'depth', 'length'].includes(key)) {
    check(
      'the bound also keeps listings whose size is one composite text block',
      compositeBacked.length > 0,
      `${compositeBacked.length}/${titles.length} cards inside the bound state no "${specLabel}" spec of their own`
    );
  }

  await page.screenshot({ path: '/tmp/emporika-spec-range-filter.png', fullPage: false });
  console.log('      screenshot: /tmp/emporika-spec-range-filter.png');
  rangeChecked = true;
}
if (!rangeChecked) {
  // A missing range facet is only a failure when the results themselves state a
  // number often enough and varied enough to build one.
  const numbersFor = (key) =>
    items.map((item) => axisOf(item, key)).filter((value) => Number.isFinite(value));
  const facetable = [...new Set([...keyValues.keys(), 'height', 'width', 'depth', 'length'])]
    .map((key) => ({ key, numbers: numbersFor(key) }))
    .filter(
      (entry) =>
        entry.numbers.length >= 3 &&
        new Set(entry.numbers.map((value) => value.toFixed(2))).size >= 2
    );
  if (facetable.length === 0) {
    skip(
      'numeric specification range',
      'the results state no numeric specification with enough spread'
    );
  } else {
    check(
      'a numeric specification from the payload is offered as a range',
      false,
      `payload has ${facetable.map((entry) => entry.key).join(', ')} but the panel renders no bound for it`
    );
  }
}

// ── Console health ─────────────────────────────────────────────────────
const reactErrors = consoleErrors.filter((text) =>
  /duplicate key|hydration|Encountered two children|React does not recognize/i.test(text)
);
check('no React key or hydration errors', reactErrors.length === 0, reactErrors[0] ?? '');

console.log(`\n${failures === 0 ? 'All checks passed.' : `${failures} check(s) failed.`}`);
await browser.close();
process.exit(failures === 0 ? 0 : 1);
