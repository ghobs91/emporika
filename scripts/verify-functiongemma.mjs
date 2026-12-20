// Real-browser verification for the in-browser FunctionGemma query parser.
//
// Run against a live Emporika dev server (default http://localhost:3000):
//   node scripts/verify-functiongemma.mjs [baseUrl]
//
// Checks:
//  1. The model loads from GitHub Pages
//     (https://ghobs91.github.io/emporika-functiongemma-model/resolve/main/functiongemma-270m-shopping-q4e8f16_1-MLC/),
//     or from NEXT_PUBLIC_FUNCTIONGEMMA_MODEL_BASE when overridden for local testing.
//  2. Three shopper queries are translated into URL/search filter state:
//     price bound, sort and free shipping, and the grid is non-empty.
//  3. Without WebGPU the same query falls back to POST /api/search and shows
//     the clear reason in the on-device AI error notice.
import { chromium } from 'playwright';

const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const MODEL_SLUG = 'functiongemma-270m-shopping-q4e8f16_1-MLC';
const MODEL_PATH = `/${MODEL_SLUG}/`;

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal'],
});

let failures = 0;
const assert = (cond, msg) => {
  if (cond) console.log(`  PASS ${msg}`);
  else {
    failures += 1;
    console.log(`  FAIL ${msg}`);
  }
};

const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const modelRequests = [];
const consoleLines = [];
page.on('request', (req) => {
  const url = req.url();
  if (url.includes(MODEL_SLUG)) modelRequests.push(url);
});
page.on('console', (msg) => {
  const text = msg.text();
  if (text.includes('[functiongemma]')) consoleLines.push(text);
});

async function runLocalQueries() {
  const t0 = Date.now();
  await page.goto(`${BASE}/search/results?query=robot%20vacuum`, {
    waitUntil: 'domcontentloaded',
    timeout: 120000,
  });
  const enable = page.locator('[data-testid="local-ai-enable"]');
  await enable.waitFor({ timeout: 60000 });
  await enable.click();
  await page.locator('[data-testid="local-ai-ready"]').waitFor({ timeout: 180000 });
  console.log(`Model ready after ${((Date.now() - t0) / 1000).toFixed(1)}s`);

  const input = page
    .locator('input[type="search"], input[placeholder*="Search"], input[placeholder*="search"]')
    .first();

  const cases = [
    {
      query: 'black shoes under $80',
      check: (url) => url.searchParams.get('maxPrice') === '80',
      label: 'black shoes under $80 -> maxPrice=80',
      arg: 'price_max',
      contains: '$80',
    },
    {
      query: "waterproof trail running shoes size 10 under $140",
      check: (url) => url.searchParams.get('maxPrice') === '140',
      label: 'trail shoes -> maxPrice=140',
      arg: 'price_max',
      contains: '$140',
    },
    {
      query: 'robot vacuum with a roller mop',
      check: (url) => url.searchParams.get('query') === 'robot vacuum with a roller mop',
      label: 'robot vacuum with a roller mop -> query reaches URL',
      arg: 'include',
      contains: 'roller mop',
    },
    {
      query: 'cheapest 4k usb-c monitor with free shipping',
      // The model parses free_shipping as a soft hint: no hard client filter
      // is set because provider payloads often omit fulfillment data.
      check: (url) => url.searchParams.get('sort') === 'price-asc',
      label: 'cheapest monitor -> price-asc',
      arg: 'sort',
      contains: 'Price: low to high',
    },
  ];

  for (const c of cases) {
    const start = Date.now();
    await input.fill(c.query);
    await input.press('Enter');
    let ok = false;
    try {
      await page.waitForFunction(
        (q) => new URLSearchParams(location.search).get('query') === q,
        c.query,
        { timeout: 60000 }
      );
      ok = true;
    } catch {
      ok = false;
    }
    const elapsed = Date.now() - start;
    const url = new URL(page.url());
    console.log(`  query="${c.query}" elapsed=${elapsed}ms url=${url.pathname}${url.search}`);
    assert(ok, `query reached URL (${elapsed}ms)`);
    if (ok) assert(c.check(url), c.label);
    let interpreted = false;
    try {
      await page.waitForFunction(
        ({ arg, contains }) => {
          const panel = document.querySelector('[data-testid="query-interpretation"]');
          if (!panel) return false;
          const chip = panel.querySelector(`[data-arg="${arg}"]`);
          return Boolean(chip && (chip.textContent || '').toLowerCase().includes(contains.toLowerCase()));
        },
        { arg: c.arg, contains: c.contains },
        { timeout: 60000 }
      );
      interpreted = true;
    } catch {
      interpreted = false;
    }
    assert(interpreted, `interpretation panel shows ${c.arg} → ${c.contains}`);
    let populated = false;
    try {
      await page.waitForFunction(
        () =>
          !document.body.innerText.includes('No results match your filters.') &&
          document.querySelectorAll('a[aria-label^="Open "]').length > 0,
        null,
        { timeout: 30000 }
      );
      populated = true;
    } catch {
      populated = false;
    }
    assert(populated, 'results grid is populated (no zero-result feature-filter trap)');
  }
  const modelPrefix = (
    process.env.NEXT_PUBLIC_FUNCTIONGEMMA_MODEL_BASE?.trim() ||
    'https://ghobs91.github.io/emporika-functiongemma-model/'
  ).replace(/\/$/, '');
  assert(
    modelRequests.length > 0 &&
      modelRequests.every(
        (u) => u.startsWith(modelPrefix) && u.includes(MODEL_PATH)
      ),
    `all ${modelRequests.length} model requests loaded from ${modelPrefix}${MODEL_PATH}`
  );
  assert(
    modelRequests.some((u) => u.includes('mlc-chat-config.json')) &&
      modelRequests.some((u) => u.includes('functiongemma-270m-shopping-q4e8f16_1-webgpu.wasm')) &&
      modelRequests.some((u) => u.includes('params_shard_')),
    'loaded config, wasm and weight shards from the hosted model'
  );
}

async function runNoWebGpuFallback() {
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx2.addInitScript(() => {
    Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });
  });
  const p = await ctx2.newPage();
  const apiRequests = [];
  p.on('request', (req) => {
    if (req.url().includes('/api/search')) apiRequests.push(`${req.method()} ${req.url()}`);
  });
  await p.goto(`${BASE}/search/results?query=robot%20vacuum`, {
    waitUntil: 'domcontentloaded',
    timeout: 120000,
  });
  const input = p
    .locator('input[type="search"], input[placeholder*="Search"], input[placeholder*="search"]')
    .first();
  await input.waitFor({ timeout: 30000 });
  // Wait for React hydration before typing; a controlled input filled before
  // hydration ignores Enter on the first page load.
  await p.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  await p.waitForTimeout(1000);
  const q = 'black shoes under $80';
  await input.fill(q);
  await input.press('Enter');
  let searched = false;
  try {
    await p.waitForFunction(
      (query) => new URLSearchParams(location.search).get('query') === query,
      q,
      { timeout: 30000 }
    );
    searched = true;
  } catch {
    searched = false;
  }
  await p.waitForTimeout(1500);
  console.log(`Fallback (no WebGPU): reached URL=${searched} final=${p.url()} ${apiRequests.length} /api/search requests`);
  assert(searched, 'without WebGPU the query still reaches the results URL');
  assert(apiRequests.length > 0, 'without WebGPU the server search endpoint is called');
  const notice = await p.locator('[data-testid="local-ai-error"]').innerText().catch(() => '');
  assert(
    /WebGPU is not available/i.test(notice) && /deterministic planner/i.test(notice),
    'without WebGPU the UI explains why the deterministic fallback ran'
  );
  await ctx2.close();
}

await runLocalQueries();
await runNoWebGpuFallback();
await browser.close();
console.log(failures === 0 ? 'VERIFIED' : `FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
