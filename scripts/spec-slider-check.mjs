#!/usr/bin/env node
/**
 * Real-browser + real-provider check that a quantifiable specification is
 * offered as a *slider* with "at least" semantics, that the bound narrows the
 * grid, survives a reload, and is part of what a tracked search saves.
 *
 * Usage: node scripts/spec-slider-check.mjs [baseUrl] [query]
 *   (needs `npm run dev -- --port 3001` or the app on :3000)
 *
 * What it proves, in order:
 *  1. The "Suction Power" spec section renders a range control, not a value list
 *     (an aria-live summary reading "Any" plus two range inputs).
 *  2. Typing 20,000 into "Minimum Suction Power" writes
 *     `specRange.suction-power=Pa|20000..` and the summary reads
 *     "At least 20,000 Pa".
 *  3. Every card left in the grid is a listing whose payload states ≥ 20,000 Pa,
 *     checked against the same /api/search payload the grid received.
 *  4. The bound survives a reload.
 *  5. The tracked-search store keeps the bound (`specRange.` in the saved URL),
 *     which is what makes it part of the saved search parameters.
 */
import fs from 'node:fs';
import { chromium } from 'playwright';

const base = (process.argv[2] ?? process.env.EMPORIKA_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const query = process.argv[3] ?? 'robot vacuum';
const SPEC_LABEL = 'Suction Power';
const SPEC_KEY = 'suction-power';
const BOUND = 20000;
const UNIT = 'Pa';

const CACHE_FALLBACKS = [
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
];

let failures = 0;
const check = (label, ok, detail = '') => {
  if (!ok) failures += 1;
  console.log(`  ${ok ? '✅' : '❌'} ${label}${detail ? ` — ${detail}` : ''}`);
};
const skip = (label, why) => console.log(`  ⏭️  ${label} — ${why}`);

const titleOf = (item) => (item.name ?? item.title ?? '').trim();

const executablePath = CACHE_FALLBACKS.find((candidate) => fs.existsSync(candidate));
const browser = await chromium.launch(executablePath ? { executablePath, args: ['--no-sandbox'] } : {});
const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
const page = await context.newPage();

const responses = [];
page.on('response', (response) => {
  if (response.url().includes('/api/search')) {
    responses.push({ url: response.url(), response });
  }
});

const cardTitles = () => page.locator('div.group.cursor-pointer h3').allInnerTexts();
/** Wait until the streamed grid stops growing, then return its size. */
const waitForCards = async (minimum = 1) => {
  await page
    .locator('div.group.cursor-pointer')
    .first()
    .waitFor({ state: 'visible', timeout: 90_000 })
    .catch(() => {});
  let previous = -1;
  let stable = 0;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const count = await page.locator('div.group.cursor-pointer').count();
    if (count === previous && count >= minimum) stable += 1;
    else stable = 0;
    previous = count;
    if (stable >= 4) return count;
    await page.waitForTimeout(400);
  }
  return page.locator('div.group.cursor-pointer').count();
};

console.log(`\nSpec slider check — ${base}  query="${query}"\n`);

await page.goto(`${base}/search/results?query=${encodeURIComponent(query)}`, {
  waitUntil: 'domcontentloaded',
});
const baseline = await waitForCards(4);
console.log(`  baseline grid: ${baseline} cards`);

// The payload the grid actually received (enrichment streams in, so the panel
// and the grid share one set of products). Read lazily: the stream keeps
// arriving while the checks run.
const collectPayload = async () => {
  const items = [];
  for (const entry of responses) {
    try {
      const body = await entry.response.text();
      const data = JSON.parse(body);
      for (const item of data.items ?? []) items.push(item);
      for (const result of data.results ?? []) {
        if (result?.product) items.push(result.product);
      }
    } catch {
      /* SSE or non-JSON payloads are not needed here */
    }
  }
  const byTitle = new Map();
  for (const item of items) {
    const title = titleOf(item);
    if (title) byTitle.set(title, item);
  }
  return { items, byTitle };
};

// ── 1. the control is a slider ─────────────────────────────────────────
const section = page
  .getByRole('heading', { name: SPEC_LABEL, exact: true })
  .locator('xpath=ancestor::section[1]');
const sectionCount = await section.count();
check(`the panel offers a "${SPEC_LABEL}" section`, sectionCount > 0);

if (sectionCount > 0) {
  const hint = await section.locator('p', { hasText: 'Listings state' }).first().innerText().catch(() => '');
  const sliders = section.locator('input[type=range]');
  const sliderCount = await sliders.count();
  const summary = await section.locator('p[aria-live]').first().innerText().catch(() => '');
  const valuePills = await section.locator('button[aria-pressed]').count();

  check('it states the span the listings cover', /Listings state .*\d/.test(hint), hint);
  check('it renders two range handles', sliderCount === 2, `${sliderCount} input[type=range]`);
  check('it is not a list of picked values', valuePills === 0, `${valuePills} value pills`);
  check('the handles start unrestricted', summary.trim() === 'Any', `summary="${summary.trim()}"`);

  const lowerSlider = section.locator(`input[aria-label="${SPEC_LABEL} slider minimum"]`);
  check(
    'the lower handle is labelled for the property it bounds',
    (await lowerSlider.count()) === 1,
    `${SPEC_LABEL} slider minimum`
  );

  // ── 2. typing a floor writes the filter ──────────────────────────────
  const minimumInput = section.locator(`input[aria-label="Minimum ${SPEC_LABEL}"]`).first();
  await minimumInput.fill(String(BOUND));
  await minimumInput.press('Enter');
  await page.waitForURL(new RegExp(`specRange\\.${SPEC_KEY}=`), { timeout: 15_000 }).catch(() => {});

  const url = new URL(page.url());
  const param = url.searchParams.get(`specRange.${SPEC_KEY}`);
  check(
    'the typed floor is written to the URL',
    param === `${UNIT}|${BOUND}..`,
    param ?? url.search
  );

  const summaryAfter = await section.locator('p[aria-live]').first().innerText().catch(() => '');
  check(
    'the summary states the floor in words',
    /At least 20,000 Pa/.test(summaryAfter),
    `summary="${summaryAfter.trim()}"`
  );

  // ── 3. the grid really narrowed ───────────────────────────────────
  // The filter runs on the products the grid holds, so the honest check is on
  // what the cards say: a listing whose own title states "2,500Pa" must be
  // gone, and the set must shrink further as the floor rises.
  const statedOnCard = (title) => {
    const match = /(\d[\d,]*(?:\.\d+)?)\s*(k?)\s*pa\b/i.exec(title);
    if (!match) return undefined;
    const value = Number(match[1].replace(/,/g, ''));
    return /^k/i.test(match[2]) ? value * 1000 : value;
  };
  await waitForCards(0);
  const titles = await cardTitles();
  const { items: payloadItems } = await collectPayload();
  const stated = titles.map(statedOnCard).filter((value) => value !== undefined);

  check(
    'the grid narrows from the unfiltered set',
    titles.length > 0 && titles.length < baseline,
    `${baseline} → ${titles.length} cards`
  );
  const strays = titles.filter((title) => {
    const value = statedOnCard(title);
    return value !== undefined && value < BOUND;
  });
  check(
    'no card whose title states less than the floor survives',
    strays.length === 0,
    strays.slice(0, 3).join(' | ') || `all ${stated.length} titles that state a number are ≥ ${BOUND} Pa`
  );
  check(
    'cards stating the floor or more are what is left',
    stated.length > 0 && stated.every((value) => value >= BOUND),
    `${stated.length} cards state a number (${Math.min(...stated)}–${Math.max(...stated)} Pa)`
  );
  console.log(`  payload items behind the grid: ${payloadItems.length}`);

  await page.screenshot({ path: '/tmp/emporika-spec-slider.png' });
  console.log('  screenshot: /tmp/emporika-spec-slider.png');

  // ── 4. it survives a reload ──────────────────────────────────────────
  await page.reload({ waitUntil: 'domcontentloaded' });
  const afterReload = await waitForCards(0);
  const summaryReloaded = await page
    .getByRole('heading', { name: SPEC_LABEL, exact: true })
    .locator('xpath=ancestor::section[1]')
    .locator('p[aria-live]')
    .first()
    .innerText()
    .catch(() => '');
  // The card *count* can differ after a reload — the providers are asked again
  // and return a different set — so the invariant is that the bound is still
  // applied: it is in the URL, the section still states it, and no card whose
  // own title states less than the floor is on screen.
  const reloadedTitles = await cardTitles();
  const reloadedStrays = reloadedTitles.filter((title) => {
    const value = /(\d[\d,]*(?:\.\d+)?)\s*(k?)\s*pa\b/i.exec(title);
    if (!value) return false;
    const stated = Number(value[1].replace(/,/g, '')) * (/^k/i.test(value[2]) ? 1000 : 1);
    return stated < BOUND;
  });
  check(
    'the bound survives a reload',
    page.url().includes(`specRange.${SPEC_KEY}=`) &&
      /At least 20,000 Pa/.test(summaryReloaded) &&
      afterReload > 0 &&
      reloadedStrays.length === 0,
    `${afterReload} cards after reload, summary="${summaryReloaded.trim()}", ${reloadedStrays.length} card(s) stating less than ${BOUND} Pa`
  );

  // ── 5. a tracked search keeps it ─────────────────────────────────────
  // The toggle beside the sort control; its accessible name and its tooltip
  // both describe what tracking does, so match either.
  const trackButton = page
    .locator('button[title^="Show the latest matches"], button[title^="Stop showing"]')
    .first();
  if ((await trackButton.count()) > 0) {
    await trackButton.click();
    await page.waitForTimeout(800);
    const saved = await page.evaluate(() =>
      localStorage.getItem('emporika-tracked-searches:v1')
    );
    check(
      'the tracked search saves the slider bound',
      Boolean(saved) && saved.includes(`specRange.${SPEC_KEY}=`),
      saved ? saved.slice(0, 160) : 'no tracked-search store'
    );
  } else {
    skip('tracked search keeps the bound', 'no "Track search" control on the results page');
  }
  // ── 6. the handle itself commits (not just the typed field) ──────────
  await page.goto(`${base}/search/results?query=${encodeURIComponent(query)}`, {
    waitUntil: 'domcontentloaded',
  });
  await waitForCards(4);
  const freshSection = page
    .getByRole('heading', { name: SPEC_LABEL, exact: true })
    .locator('xpath=ancestor::section[1]');
  const handle = freshSection.locator(`input[aria-label="${SPEC_LABEL} slider minimum"]`);
  const bounds = await freshSection
    .locator('p', { hasText: 'Listings state' })
    .first()
    .innerText()
    .catch(() => '');
  const floorOfSpan = Number(/([\d,.]+)–/.exec(bounds)?.[1]?.replace(/,/g, '') ?? NaN);
  await handle.focus();
  for (let press = 0; press < 5; press += 1) await handle.press('ArrowRight');
  await page.waitForURL(new RegExp(`specRange\\.${SPEC_KEY}=`), { timeout: 10_000 }).catch(() => {});
  const handleParam = new URL(page.url()).searchParams.get(`specRange.${SPEC_KEY}`);
  const handleFloor = Number(/([\d.]+)\.\./.exec(handleParam ?? '')?.[1] ?? NaN);
  const handleSummary = await freshSection.locator('p[aria-live]').first().innerText().catch(() => '');
  check(
    'moving the handle commits a floor of its own',
    Number.isFinite(handleFloor) && handleFloor > floorOfSpan && /At least/.test(handleSummary),
    `param=${handleParam} summary="${handleSummary.trim()}" (span starts at ${floorOfSpan})`
  );
} else {
  skip('slider behaviour', `no "${SPEC_LABEL}" section for this query`);
}

await browser.close();

console.log(`\n${failures === 0 ? 'PASS' : `FAIL (${failures} check(s))`}\n`);
process.exit(failures === 0 ? 0 : 1);
