// Real-browser + real-provider check that the Shopify storefronts in the Stores
// row are treated and rendered exactly like the retailers we federated:
//   • with no merchant narrowing, every storefront pill reads as on (pressed),
//     because its products are in the grid — not outlined as if switched off
//   • a storefront pill carries no count and paints exactly like a retailer pill
//   • a plain click isolates that storefront, a modifier click removes one, and
//     both are client-side filters: no /api/search request is issued
//   • covering every storefront again clears the narrowing, and "All stores"
//     returns to pressed
//   • the narrowed state survives a reload (the URL is the source of truth)
// Run against a live dev server:
//   node scripts/store-pills-check.mjs [baseUrl] [query]
import { chromium } from 'playwright';
import fs from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:3000';
const query = process.argv[3] ?? 'coffee table';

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
const step = (label) => console.log(`\n── ${label}`);

// Every request the app makes to its own search endpoint: a store click must
// not add one (it is a filter over the results already on screen).
let searchRequests = 0;
page.on('request', (request) => {
  if (request.url().includes('/api/search')) searchRequests += 1;
});

const storePills = async () => {
  const section = page
    .getByRole('heading', { name: 'Stores', exact: true })
    .locator('xpath=ancestor::section[1]');
  return section.locator('button[aria-pressed]');
};

/** Every pill in the Stores row, with its label, channel and pressed state. */
const readPills = async () => {
  const pills = await storePills();
  const count = await pills.count();
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const pill = pills.nth(i);
    const ariaLabel = (await pill.getAttribute('aria-label')) ?? '';
    const text = (await pill.innerText()).trim();
    out.push({
      index: i,
      text,
      ariaLabel,
      merchant: /\(Shopify store\)$/.test(ariaLabel),
      pressed: (await pill.getAttribute('aria-pressed')) === 'true',
    });
  }
  return out;
};

const pressedState = (pills) =>
  pills
    .filter((pill) => !pill.text.startsWith('All stores'))
    .map((pill) => `${pill.text}:${pill.pressed ? 'on' : 'off'}`)
    .join(' · ');

const search = async (term) => {
  await page.goto(`${base}/`, { waitUntil: 'load', timeout: 180_000 });
  const searchBox = page.locator(
    'textarea[placeholder="Search for anything..."], input[placeholder="Search for anything..."]'
  );
  await searchBox.first().waitFor({ timeout: 180_000 });
  await searchBox.first().fill(term);
  await searchBox.first().press('Enter');
  await page.waitForURL(/\/search\/results\?/, { timeout: 180_000 });
  await page.waitForFunction(
    () => document.querySelectorAll('div.group.cursor-pointer').length >= 4,
    undefined,
    { timeout: 180_000 }
  );
  // Supplemental per-store shelves arrive after the base answer streams, and
  // the storefront pills exist only once a recognised merchant shelf lands.
  await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll('button[aria-label]')].some((button) =>
          /\(Shopify store\)$/.test(button.getAttribute('aria-label') ?? '')
        ),
      undefined,
      { timeout: 120_000 }
    )
    .catch(() => {});
};

step(`search "${query}" against ${base}`);
await search(query);

let pills = await readPills();
const merchants = pills.filter((pill) => pill.merchant);
const retailers = pills.filter(
  (pill) => !pill.merchant && !pill.text.startsWith('All stores')
);

if (merchants.length === 0) {
  skip('storefront pills present', 'this query returned no recognised Shopify merchant');
  await browser.close();
  process.exit(0);
}

console.log(`     stores row: ${pressedState(pills)}`);

step('default state');
const allStores = pills.find((pill) => pill.text.startsWith('All stores'));
check('All stores pill reads as on', allStores?.pressed === true);
const merchantsOff = merchants.filter((pill) => !pill.pressed).map((pill) => pill.text);
check(
  'every storefront pill reads as on while all of them are selling',
  merchantsOff.length === 0,
  merchantsOff.length ? `off: ${merchantsOff.join(', ')}` : `${merchants.length} storefronts`
);
const retailersOff = retailers.filter((pill) => !pill.pressed).map((pill) => pill.text);
check(
  'every retailer pill reads as on',
  retailersOff.length === 0,
  retailersOff.length ? `off: ${retailersOff.join(', ')}` : `${retailers.length} retailers`
);

step('rendering parity');
const merchantPill = merchants[0];
const retailerPill = retailers[0];
const styleOf = (index) =>
  storePills().then((pills) =>
    pills.nth(index).evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        background: style.backgroundColor,
        color: style.color,
        border: style.borderColor,
        font: `${style.fontSize}/${style.fontWeight}`,
        padding: style.padding,
      };
    })
  );
const merchantStyle = await styleOf(merchantPill.index);
const retailerStyle = await styleOf(retailerPill.index);
check(
  'an on storefront pill paints exactly like an on retailer pill',
  JSON.stringify(merchantStyle) === JSON.stringify(retailerStyle),
  `${merchantPill.ariaLabel} ${JSON.stringify(merchantStyle)} vs ${retailerPill.ariaLabel} ${JSON.stringify(retailerStyle)}`
);
check(
  'a storefront pill states its name only, no count',
  /^\D+$/.test(merchantPill.text),
  `"${merchantPill.text}"`
);

step('plain click isolates one storefront');
const before = searchRequests;
await (await storePills()).nth(merchantPill.index).click();
await page.waitForTimeout(1200);
pills = await readPills();
const target = pills.find((pill) => pill.index === merchantPill.index);
const othersOn = pills.filter(
  (pill) => pill.merchant && pill.index !== merchantPill.index && pill.pressed
);
check('the clicked storefront reads as on', target?.pressed === true);
check(
  'the other storefronts read as off',
  othersOn.length === 0,
  othersOn.length ? `still on: ${othersOn.map((pill) => pill.text).join(', ')}` : 'none'
);
check('All stores reads as off while narrowed', pills[0].pressed === false);
check(
  'the narrowing is in the URL',
  page.url().includes('merchants='),
  decodeURIComponent(page.url()).split('?')[1].slice(0, 120)
);
check(
  'isolating a storefront issues no provider search',
  searchRequests === before,
  `${searchRequests - before} /api/search requests`
);
await page.screenshot({ path: '/tmp/store-pills-narrowed.png', fullPage: false });

step('clicking it again returns to all stores');
await (await storePills()).nth(merchantPill.index).click();
await page.waitForTimeout(1200);
pills = await readPills();
check(
  'every storefront reads as on again',
  pills.filter((pill) => pill.merchant && !pill.pressed).length === 0,
  pressedState(pills)
);
check('All stores reads as on again', pills[0].pressed === true);
check(
  'the merchant narrowing left the URL',
  !page.url().includes('merchants='),
  decodeURIComponent(page.url()).split('?')[1]?.slice(0, 120) ?? 'no query string'
);
check(
  'clearing the narrowing issues no provider search',
  searchRequests === before,
  `${searchRequests - before} /api/search requests`
);

step('shift-click removes one storefront from an all-on row');
if (merchants.length < 2) {
  skip('modifier click', 'only one storefront in this result set');
} else {
  const removed = merchants[0];
  await (await storePills()).nth(removed.index).click({ modifiers: ['Shift'] });
  await page.waitForTimeout(1200);
  pills = await readPills();
  const afterToggle = pills.find((pill) => pill.index === removed.index);
  const survivors = pills.filter(
    (pill) => pill.merchant && pill.index !== removed.index && pill.pressed
  );
  check('the shift-clicked storefront reads as off', afterToggle?.pressed === false);
  check(
    'the other storefronts stay on',
    survivors.length === merchants.length - 1,
    `${survivors.length}/${merchants.length - 1}`
  );
  check('All stores reads as off for the subset', pills[0].pressed === false);
  check('the subset is in the URL', page.url().includes('merchants='));

  step('reload keeps the subset');
  await page.reload({ waitUntil: 'load', timeout: 180_000 });
  await page.waitForFunction(
    () => document.querySelectorAll('div.group.cursor-pointer').length >= 1,
    undefined,
    { timeout: 180_000 }
  );
  await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll('button[aria-label]')].some((button) =>
          /\(Shopify store\)$/.test(button.getAttribute('aria-label') ?? '')
        ),
      undefined,
      { timeout: 120_000 }
    )
    .catch(() => {});
  pills = await readPills();
  const reloaded = pills.filter((pill) => pill.merchant && !pill.pressed);
  check(
    'the removed storefront is still off after a reload',
    reloaded.length === 1 && reloaded[0].text === removed.text,
    pressedState(pills)
  );

  step('shift-click restores it');
  await (await storePills()).nth(removed.index).click({ modifiers: ['Shift'] });
  await page.waitForTimeout(1200);
  pills = await readPills();
  check(
    'all storefronts read as on again',
    pills.filter((pill) => pill.merchant && !pill.pressed).length === 0,
    pressedState(pills)
  );
  check(
    'the restored selection is no narrowing, so the URL drops it',
    !page.url().includes('merchants='),
    decodeURIComponent(page.url()).split('?')[1]?.slice(0, 120) ?? 'no query string'
  );
}

await page.screenshot({ path: '/tmp/store-pills-default.png', fullPage: false });
console.log(`\nscreenshots: /tmp/store-pills-default.png, /tmp/store-pills-narrowed.png`);
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`);
await browser.close();
process.exit(failures === 0 ? 0 : 1);
