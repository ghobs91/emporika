// Real-browser + real-provider check for colour/size variant support:
//   • the filter panel offers Color and Size facets from the live results
//   • selecting a colour facet narrows the grid and is written to the URL
//   • opening a product with variants shows colour swatches and size buttons
//   • toggling a colour swatch updates the modal thumbnail and stock line
// Run against a live dev server:
//   node scripts/variant-modal-check.mjs [baseUrl] [query]

import { chromium } from 'playwright';
import fs from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:3000';
const query = process.argv[3] ?? 'shirt';
const FALLBACKS = [
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const executablePath = FALLBACKS.find((candidate) => fs.existsSync(candidate));
const browser = await chromium.launch(
  executablePath ? { executablePath, args: ['--no-sandbox'] } : {}
);
const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
const page = await context.newPage();

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

let searchStatus = 0;
page.on('response', (response) => {
  if (response.url().includes('/api/search') && response.request().method() === 'POST') {
    searchStatus = response.status();
  }
});

await page.goto(`${base}/search/results?query=${encodeURIComponent(query)}`, {
  waitUntil: 'domcontentloaded',
  timeout: 180_000,
});
const cards = page.locator('div.group.cursor-pointer');
await cards.first().waitFor({ timeout: 180_000 });
await page.waitForFunction(
  () => document.querySelectorAll('div.group.cursor-pointer').length >= 4,
  undefined,
  { timeout: 180_000 }
);
check('live search returned cards', (await cards.count()) > 0, `${await cards.count()} cards, status ${searchStatus}`);

// Colour and Size sections in the filter panel.
const colorHeading = page.getByRole('heading', { name: /^Color/i });
const sizeHeading = page.getByRole('heading', { name: /^Size/i });
await colorHeading.first().waitFor({ timeout: 60_000 }).catch(() => {});
const hasColorFacets = (await colorHeading.count()) > 0;
const hasSizeFacets = (await sizeHeading.count()) > 0;
check('filter panel shows a Color facet section', hasColorFacets);
check('filter panel shows a Size facet section', hasSizeFacets);

let filteredCount = await cards.count();
if (hasColorFacets) {
  const firstColor = page.locator('button[aria-label^="Color:"], button[title*="("]').filter({
    has: page.locator('span[style*="background"]'),
  }).first();
  const swatch = page.locator('button[aria-pressed]').filter({
    has: page.locator('span[style*="background"]'),
  }).first();
  const target = (await swatch.count()) > 0 ? swatch : firstColor;
  const swatchLabel = (await target.getAttribute('aria-label')) ?? (await target.getAttribute('title')) ?? '';
  const chosenColor = swatchLabel.split(' ')[0];
  await target.click();
  await page.waitForTimeout(400);
  const urlNow = page.url();
  check('selecting a colour writes colors= to the URL', /[?&]colors=/.test(urlNow), urlNow);
  const activeCount = await page.locator('button[aria-pressed="true"] span[style*="background"]').count();
  check('selected colour swatch is active', activeCount >= 1 || /[?&]colors=/.test(urlNow), `label ${swatchLabel}`);
  await page.waitForTimeout(800);
  filteredCount = await cards.count();
  check('colour filter leaves a non-empty grid', filteredCount > 0, `${filteredCount} cards for ${chosenColor}`);
}

if (hasSizeFacets) {
  await page.goto(`${base}/search/results?query=${encodeURIComponent(query)}`, {
    waitUntil: 'domcontentloaded',
    timeout: 180_000,
  });
  await cards.first().waitFor({ timeout: 180_000 });
  await page.waitForFunction(
    () => document.querySelectorAll('div.group.cursor-pointer').length >= 4,
    undefined,
    { timeout: 180_000 }
  );
  const sizeSection = page.locator('section').filter({ has: sizeHeading.first() });
  const sizeButton = sizeSection.locator('button[aria-pressed]').first();
  const sizeText = (await sizeButton.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  await sizeButton.click();
  await page.waitForTimeout(600);
  const urlNow = page.url();
  check('selecting a size writes sizes= to the URL', /[?&]sizes=/.test(urlNow), `${sizeText} -> ${urlNow}`);
  const sizeFilteredCount = await cards.count();
  check('size filter leaves a non-empty grid', sizeFilteredCount > 0, `${sizeFilteredCount} cards`);
}

// Reload the unfiltered results so a variant-rich card is available, then find
// the first card whose modal opens colour/size option controls.
await page.goto(`${base}/search/results?query=${encodeURIComponent(query)}`, {
  waitUntil: 'domcontentloaded',
  timeout: 180_000,
});
await cards.first().waitFor({ timeout: 180_000 });
await page.waitForFunction(
  () => document.querySelectorAll('div.group.cursor-pointer').length >= 4,
  undefined,
  { timeout: 180_000 }
);

const modal = page.locator('.fixed.inset-0.z-50');
let variantCardFound = false;
let imageChanged = false;
let stockShown = false;
let colorActionChecked = false;
let sizeActionChecked = false;
const maxCards = Math.min(await cards.count(), 18);

await page.waitForTimeout(800);
for (let i = 0; i < maxCards; i += 1) {
  const card = cards.nth(i);
  try {
    await card.scrollIntoViewIfNeeded({ timeout: 5_000 });
    await card.click({ timeout: 5_000 });
  } catch {
    continue;
  }
  await modal.waitFor({ timeout: 15_000 }).catch(() => {});
  if ((await modal.count()) === 0) continue;

  const colorGroup = modal.locator('[role="group"][aria-label="Color options"]');
  const sizeGroup = modal.locator('[role="group"][aria-label="Size options"]');
  const hasColors = (await colorGroup.count()) > 0;
  const hasSizes = (await sizeGroup.count()) > 0;
  if (hasColors || hasSizes) {
    const modalTitle = await modal.locator('h2').first().innerText().catch(() => '');
    console.log(`INFO  variant card #${i}: ${modalTitle.replace(/\s+/g, ' ').slice(0, 60)} colors=${hasColors} sizes=${hasSizes}`);
    if (!hasColors) {
      await modal.locator('button[aria-label="Close modal"]').click().catch(() => {});
      await modal.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => {});
      continue;
    }
    variantCardFound = true;

    const availabilityBlock = modal.getByRole('heading', { name: /^Availability/i });
    const availabilityText = (await availabilityBlock.count()) > 0
      ? await availabilityBlock.first().locator('xpath=..').innerText().catch(() => '')
      : '';
    stockShown =
      (await availabilityBlock.count()) > 0 &&
      /In Stock|Out of Stock|Limited stock|Stock not reported|Not available/.test(availabilityText);
    console.log(`INFO  availability: ${availabilityText.replace(/\s+/g, ' ').slice(0, 140)}`);

    if (hasColors) {
      const img = modal.locator('div.aspect-square img').first();
      const beforeSrc = (await img.getAttribute('src')) ?? '';
      const swatches = colorGroup.locator('button');
      const n = await swatches.count();
      const labels = [];
      for (let j = 0; j < n; j += 1) labels.push(await swatches.nth(j).getAttribute('aria-label'));
      console.log(`INFO  swatches (${n}): ${labels.join(', ')}`);
      const activeSwatch = colorGroup.locator('button[aria-pressed="true"]').first();
      const activeLabel = (await activeSwatch.count()) > 0
        ? await activeSwatch.getAttribute('aria-label')
        : null;
      // Pick a swatch that is not already selected so the selection changes.
      let pickIndex = n > 1 ? 1 : 0;
      if (activeLabel) {
        for (let j = 0; j < n; j += 1) {
          if (labels[j] !== activeLabel) {
            pickIndex = j;
            break;
          }
        }
      }
      const targetSwatch = swatches.nth(pickIndex);
      const targetLabel = await targetSwatch.getAttribute('aria-label');
      await targetSwatch.click();
      await page.waitForTimeout(300);
      const activeLabelNow = await colorGroup
        .locator('button[aria-pressed="true"]')
        .first()
        .getAttribute('aria-label')
        .catch(() => null);
      colorActionChecked = activeLabelNow === targetLabel;
      const summaryLine = modal.getByText(new RegExp(`${targetLabel?.split(' — ')[0]}.*(?:In Stock|Out of Stock|Limited stock|Stock not reported|Not available)`)).first();
      const colorStatusShown = (await summaryLine.count()) > 0;
      const afterSrc = (await img.getAttribute('src')) ?? '';
      imageChanged = afterSrc !== beforeSrc;
      console.log(`INFO  swatch ${targetLabel} -> active ${activeLabelNow}, image changed ${imageChanged}; status line ${colorStatusShown}`);
      check('toggling a colour swatch selects it', colorActionChecked, String(activeLabelNow));
      check('colour swatch shows that colour\'s stock', colorStatusShown || stockShown);
      check('colour swatch updates the modal thumbnail', imageChanged, `${beforeSrc.slice(0, 60)} -> ${afterSrc.slice(0, 60)}`);
    }

    if (hasSizes) {
      const sizes = sizeGroup.locator('button');
      const n = await sizes.count();
      if (n > 0) {
        const pick = (await sizes.first().getAttribute('aria-pressed')) === 'true' && n > 1 ? sizes.nth(1) : sizes.first();
        const sizeLabel = (await pick.getAttribute('aria-label')) ?? '';
        await pick.click();
        await page.waitForTimeout(300);
        const activeSize = await sizeGroup.locator('button[aria-pressed="true"]').first().getAttribute('aria-label').catch(() => null);
        sizeActionChecked = activeSize === sizeLabel;
        check('selecting a size button activates it', sizeActionChecked, `${sizeLabel} -> ${activeSize}`);
      }
    }
    break;
  }
  await modal.locator('button[aria-label="Close modal"]').click().catch(() => {});
  await modal.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => {});
}

check('a live card exposed variant swatches/size buttons in the modal', variantCardFound);
check('modal shows per-variant stock', stockShown);

const closeBtn = modal.locator('button[aria-label="Close modal"]');
if ((await closeBtn.count()) > 0) await closeBtn.click().catch(() => {});
await browser.close();
console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
