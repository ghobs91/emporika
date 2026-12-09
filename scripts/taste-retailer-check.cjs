// Real-browser check: a shopper's thumbs-down must never become a retailer
// preference, and only the shopper's own filter may remove a retailer.
//
// Runs against a live dev server (default http://localhost:3000) with the real
// retailer providers, the real taste client and the real /api/search pipeline.
//
//   node scripts/taste-retailer-check.cjs [baseUrl]
//
// Phases:
//   A  real thumbs-down clicks on Walmart cards → what the ledger stores and
//      what the wire vector carries (no `retailer` dimension anywhere)
//   B  a ledger of three downvotes on rug products bought at Walmart → a
//      headphones search restricted to Walmart must still return cards (the
//      bug: retailer suppression used to hide every Walmart offer, and with
//      Walmart as the only source that meant a blank grid)
//   C  a legacy taste payload with `retailers: { walmart: -1 }` → the server
//      must still rank Walmart offers
//   D  an explicit `sources=` filter → the excluded retailer must be gone,
//      while an included one is still searched

const { chromium } = require('playwright');

const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
// Same browser the other repo probes use (playwright's bundled download for
// this checkout does not match the installed automation package).
const CHROME =
  '/Users/andrewg/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const QUERY_RUG = 'washable area rug';
const QUERY_HP = 'wireless headphones';

const results = [];
function record(phase, ok, detail) {
  results.push({ phase, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${phase}  ${detail}`);
}

/** The `event: final` payload from the real SSE search stream. */
function finalPayload(sseText) {
  const lines = String(sseText || '').split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith('data:')) continue;
    try {
      const parsed = JSON.parse(lines[i].slice(5).trim());
      if (parsed && Array.isArray(parsed.results)) return parsed;
    } catch {
      /* keep looking: partial events are not always JSON-parseable here */
    }
  }
  return null;
}

/** Retailer counts from a real /api/search response. */
function providerCounts(payload) {
  const counts = {};
  for (const ranked of payload?.results ?? []) {
    const ids = new Set(
      [ranked?.bestOffer?.offer?.providerId, ...(ranked?.product?.sourceProviders ?? [])].filter(
        Boolean
      )
    );
    for (const id of ids) counts[id] = (counts[id] ?? 0) + 1;
  }
  return counts;
}

const offerProviders = (payload) =>
  (payload?.results ?? []).map((r) => r?.bestOffer?.offer?.providerId).filter(Boolean);

/**
 * Every retailer with an offer on the page, best offer included. Which offer
 * wins is supply, not conviction: a shopper's filter is satisfied when the
 * retailer was searched and its offers are on the cards.
 */
const allProviderCounts = (payload) =>
  providerCounts(payload);

async function newPage(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1200 } });
  const page = await context.newPage();
  const searches = [];
  page.on('response', async (response) => {
    const url = response.url();
    if (!url.includes('/api/search')) return;
    const streaming = url.includes('stream=1');
    let body = null;
    try {
      body = JSON.parse(response.request().postData() || 'null');
    } catch {
      body = null;
    }
    let json = null;
    try {
      json = streaming ? finalPayload(await response.text()) : await response.json();
    } catch {
      json = null;
    }
    searches.push({ body, json, status: response.status(), streaming });
  });
  page.on('pageerror', (error) => console.log('  [pageerror]', error.message));
  return { page, context, searches };
}

/** Navigate to a search URL and wait for the first rendered results. */
async function runSearch(page, params) {
  const url = `${BASE}/search/results?${new URLSearchParams(params).toString()}`;
  const before = Date.now();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.waitForSelector('[data-product-id]', { timeout: 120_000 }).catch(() => {});
  // Wait until the grid stops changing (results arrive in one batch).
  await page.waitForTimeout(1500);
  const cards = await page.locator('[data-product-id]').count();
  return { cards, ms: Date.now() - before, url };
}

/** Retailer slug rendered on each card, read from its Explore link. */
async function cardRetailers(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-product-id]')).map((card) => {
      const link = card.querySelector('a[href*="/explore?source="]');
      const href = link ? link.getAttribute('href') : '';
      const match = href ? /source=([^&]+)/.exec(href) : null;
      return {
        id: card.getAttribute('data-product-id'),
        retailer: match ? decodeURIComponent(match[1]) : null,
      };
    })
  );
}

function lastSearch(searches) {
  for (let i = searches.length - 1; i >= 0; i -= 1) {
    if (searches[i].json && (searches[i].json.results ?? []).length > 0) return searches[i];
  }
  return null;
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    // ── Phase A: what a real thumbs-down records ──────────────────────
    {
      const { page, context, searches } = await newPage(browser);
      // Scoped to Walmart so every card's offer — and its vote facets — come
      // from that retailer.
      await runSearch(page, { query: QUERY_RUG, sources: 'walmart' });
      const search = lastSearch(searches);
      const providers = search ? offerProviders(search.json) : [];
      const walmartRanked = (search?.json?.results ?? []).filter(
        (r) => r?.bestOffer?.offer?.providerId === 'walmart'
      );

      if (walmartRanked.length === 0) {
        record('A', false, `no Walmart offer in the "${QUERY_RUG}" results; cannot vote at Walmart`);
      } else {
        // Vote down on up to three Walmart cards through the real control.
        let clicked = 0;
        for (const ranked of walmartRanked.slice(0, 3)) {
          const id = ranked.product.canonicalId;
          const thumb = page.locator(`[data-product-id="${id}"] [data-taste-thumb="down"]`).first();
          if ((await thumb.count()) === 0) continue;
          await thumb.click({ timeout: 5000 }).catch(() => {});
          clicked += 1;
          await page.waitForTimeout(250);
        }

        const ledger = await page.evaluate(() => {
          const raw = localStorage.getItem('emporika-taste:v1');
          return raw ? JSON.parse(raw) : null;
        });
        const dimensions = [...new Set((ledger?.rows ?? []).map((row) => row.dimension))];
        const hasRetailerRow = dimensions.includes('retailer');

        // The wire vector the real client sends for the next search.
        const before = searches.length;
        await runSearch(page, { query: QUERY_RUG, sources: 'walmart' });
        const after = searches.slice(before).find((entry) => entry.body);
        const wireTaste = after?.body?.preferences?.taste ?? null;

        record(
          'A',
          clicked > 0 && !hasRetailerRow && !!wireTaste && !('retailers' in wireTaste),
          `${clicked} thumbs-down at Walmart → ledger dimensions ${JSON.stringify(dimensions)}, ` +
            `wire taste keys ${JSON.stringify(Object.keys(wireTaste ?? {}))}`
        );
        console.log(
          '      priceBand/type rows:',
          JSON.stringify((ledger?.rows ?? []).map((r) => `${r.dimension}:${r.key}=${r.up}/${r.down}`))
        );
        console.log('      providers in that search:', JSON.stringify(countBy(providers)));
      }
      await context.close();
    }

    // ── Phase B: three downvotes at one retailer, then a different query ──
    {
      const { page, context, searches } = await newPage(browser);
      const now = Date.now();
      // Exactly the rows `recordVote` writes for three Walmart rug downvotes.
      const seeded = {
        version: 1,
        rows: [
          { dimension: 'type', key: 'rugs', up: 0, down: 3, at: now },
          { dimension: 'brand', key: 'nuloom', up: 0, down: 1, at: now },
          { dimension: 'brand', key: 'safavieh', up: 0, down: 1, at: now },
          { dimension: 'priceBand', key: '50-100', up: 0, down: 2, at: now },
        ],
        products: {},
        updatedAt: now,
      };
      await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
      await page.evaluate((ledger) => {
        localStorage.setItem('emporika-taste:v1', JSON.stringify(ledger));
      }, seeded);

      await runSearch(page, { query: QUERY_HP, sources: 'walmart' });
      const search = lastSearch(searches);
      const providers = search ? offerProviders(search.json) : [];
      const counts = countBy(providers);
      const renderedCards = await page.locator('[data-product-id]').count();
      const taste = search?.body?.preferences?.taste ?? null;
      const suppressed = await page.evaluate(() => {
        const nodes = Array.from(document.querySelectorAll('body *')).filter((el) =>
          /Hidden from your lists/i.test(el.textContent || '')
        );
        return nodes.length;
      });
      record(
        'B',
        (counts.walmart ?? 0) > 0 && renderedCards > 0,
        `three Walmart rug downvotes → "${QUERY_HP}" at Walmart still renders ${renderedCards} cards ` +
          `(${counts.walmart ?? 0} Walmart offers); taste keys ${JSON.stringify(Object.keys(taste ?? {}))}; ` +
          `hidden-list panels on page: ${suppressed}`
      );
      await context.close();
    }

    // ── Phase C: a legacy vector from the old build ───────────────────
    {
      const { page, context } = await newPage(browser);
      await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
      const legacy = await page.evaluate(async (query) => {
        const response = await fetch('/api/search', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            query,
            preferences: {
              maxResults: 20,
              // Scoped to Walmart so a hidden retailer is visible as an empty
              // result set rather than as "ebay happened to win the ranking".
              includedProviders: ['walmart'],
              taste: {
                version: 1,
                types: { rugs: -0.68 },
                brands: {},
                retailers: { walmart: -1 },
                priceBands: {},
                products: { 'legacy-rug-1': -1, 'legacy-rug-2': -1, 'legacy-rug-3': -1 },
                labels: { rugs: 'rugs' },
                votes: 3,
                updatedAt: Date.now(),
              },
            },
          }),
        });
        const json = await response.json();
        return {
          status: response.status,
          providers: (json?.results ?? []).map((r) => r?.bestOffer?.offer?.providerId).filter(Boolean),
          error: json?.error ?? null,
        };
      }, QUERY_HP);
      const counts = countBy(legacy.providers);
      record(
        'C',
        legacy.status === 200 && (counts.walmart ?? 0) > 0,
        `legacy taste with retailers:{walmart:-1} → HTTP ${legacy.status}, ${counts.walmart ?? 0} ` +
          `Walmart offers (all: ${JSON.stringify(counts)})${legacy.error ? ` error=${legacy.error}` : ''}`
      );
      await context.close();
    }

    // ── Phase D: the shopper's own filter still decides ───────────────
    {
      const { page, context, searches } = await newPage(browser);
      await runSearch(page, { query: QUERY_HP, sources: 'ebay,shopify' });
      const excluded = lastSearch(searches);
      const excludedCounts = countBy(excluded ? offerProviders(excluded.json) : []);
      const carded = await cardRetailers(page);
      const rendered = countBy(carded.map((c) => c.retailer).filter(Boolean));

      const before = searches.length;
      await runSearch(page, { query: QUERY_HP, sources: 'walmart,ebay' });
      const included = searches.slice(before).find((entry) => entry.json);
      const includedCounts = allProviderCounts(included?.json ?? null);
      const includedBest = countBy(included ? offerProviders(included.json) : []);

      record(
        'D',
        (excludedCounts.walmart ?? 0) === 0 &&
          (rendered.walmart ?? 0) === 0 &&
          (includedCounts.walmart ?? 0) > 0,
        `sources=ebay,shopify → walmart offers ${excludedCounts.walmart ?? 0}, cards ${rendered.walmart ?? 0}; ` +
          `sources=walmart,ebay → ${includedCounts.walmart ?? 0} walmart offers ` +
          `(${includedBest.walmart ?? 0} as best offer, all retailers ${JSON.stringify(includedCounts)})`
      );
      await context.close();
    }
  } finally {
    await browser.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} phases pass`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch((error) => {
  console.error('check crashed:', error);
  process.exit(2);
});

function countBy(values) {
  const counts = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}
