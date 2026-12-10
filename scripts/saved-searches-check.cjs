// Real-browser check: the dock heart opens the saved-searches shelf, and a
// search tracked from the results grid actually shows up there.
//
// Run against a live dev server:  node scripts/saved-searches-check.cjs [baseUrl]
const { chromium } = require('playwright');

const base = process.argv[2] || 'http://localhost:3000';

function log(...args) {
  console.log(...args);
}

(async () => {
  // The repo's Playwright wants a browser build older than the one installed;
  // drive the real Chrome app instead of a pinned download.
  const browser = await chromium.launch({ channel: 'chrome' });
  const results = [];
  const check = (name, pass, extra = '') => {
    results.push({ name, pass });
    log(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
  };

  // ── Desktop rail ────────────────────────────────────────────────────
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await desktop.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  await page.goto(base, { waitUntil: 'domcontentloaded' });

  const railHeart = page.locator('aside a[aria-label="Saved searches"]');
  check('desktop rail has a Saved searches heart link', (await railHeart.count()) === 1);
  check(
    'desktop heart points at /saved',
    (await railHeart.getAttribute('href')) === '/saved',
    String(await railHeart.getAttribute('href'))
  );

  await railHeart.click();
  await page.waitForURL('**/saved');
  check('clicking the heart navigates to /saved', page.url().endsWith('/saved'), page.url());

  await page.waitForSelector('text=Saved searches', { timeout: 15000 });
  const emptyVisible = await page.locator('text=Nothing tracked yet').isVisible().catch(() => false);
  check('untracked visitor sees the empty state', emptyVisible);

  check(
    'heart is marked as the current page',
    (await page.locator('aside a[aria-label="Saved searches"][aria-current="page"]').count()) === 1
  );

  // ── Track a real search, then open the shelf ────────────────────────
  await page.goto(`${base}/search/results?query=robot+vacuum`, { waitUntil: 'domcontentloaded' });
  const trackButton = page.locator('button[title*="Show the latest matches for"]').first();
  await trackButton.waitFor({ timeout: 60000 });
  // A click on the server-rendered markup before hydration is silently lost, so
  // wait for the results page to settle and for real matches to be on screen
  // before snapshotting — otherwise the tracked row is legitimately empty.
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.locator('img[src^="https"]').first().waitFor({ timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await trackButton.click();
  // Poll instead of sleeping: the write is synchronous but the click is only
  // meaningful once React has attached its handler.
  let parsed = [];
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await page.waitForTimeout(500);
    parsed = await page.evaluate(() =>
      JSON.parse(window.localStorage.getItem('emporika-tracked-searches:v1') || '[]')
    );
    if (parsed.length > 0) break;
    await trackButton.click();
  }
  check('tracking stored one saved search', parsed.length === 1, `entries=${parsed.length}`);
  check('snapshot has matches', (parsed[0]?.items?.length ?? 0) > 0, `items=${parsed[0]?.items?.length ?? 0}`);

  await page.click('aside a[aria-label="Saved searches"]');
  await page.waitForURL('**/saved');
  await page.waitForTimeout(1500);
  const rowCount = await page.locator('[data-tracked-search]').count();
  check('saved page renders the tracked row', rowCount === 1, `rows=${rowCount}`);
  const cards = await page.locator('[data-tracked-search] img').count();
  check('tracked row renders match cards', cards > 0, `images=${cards}`);
  const emptyGone = await page.locator('text=Nothing tracked yet').count();
  check('empty state replaced by the tracked row', emptyGone === 0);

  // Un-tracking from the shelf removes it everywhere (same store).
  await page.click('button[aria-label^="Stop tracking"]');
  await page.waitForTimeout(500);
  const afterUntrack = await page.evaluate(() =>
    JSON.parse(window.localStorage.getItem('emporika-tracked-searches:v1') || '[]')
  );
  check('untrack from the shelf clears storage', afterUntrack.length === 0);
  check(
    'empty state returns after untracking',
    await page.locator('text=Nothing tracked yet').isVisible().catch(() => false)
  );

  await desktop.close();

  // ── Mobile dock ─────────────────────────────────────────────────────
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    isMobile: true,
    hasTouch: true,
  });
  const mpage = await mobile.newPage();
  await mpage.goto(base, { waitUntil: 'domcontentloaded' });
  const dockHeart = mpage.locator('nav a[aria-label="Saved searches"]');
  check('mobile dock has a Saved searches heart', (await dockHeart.count()) === 1);
  check('mobile dock heart href', (await dockHeart.getAttribute('href')) === '/saved');
  await dockHeart.tap();
  await mpage.waitForURL('**/saved');
  check('mobile dock heart navigates', mpage.url().endsWith('/saved'), mpage.url());
  await mpage.screenshot({ path: '/tmp/saved-searches-mobile.png' });
  await mobile.close();

  check('no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));

  await browser.close();
  const failed = results.filter((r) => !r.pass);
  log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch((error) => {
  console.error('CHECK CRASHED:', error);
  process.exit(2);
});
