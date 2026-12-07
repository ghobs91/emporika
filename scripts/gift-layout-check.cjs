// Real-browser check of the /gift layout: no diagnostic panel, leaner cards,
// action rows that stay inside their card, wider cards, and a pinned recipient rail.

const { chromium } = require('playwright');
const CHROME =
  '/Users/andrewg/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell';

const NOW = Date.now();
const recipients = [
  { id: 'r-ada', name: 'Ada', gender: 'woman', age: 34, interests: ['coffee', 'home_decor'], budget: 400, createdAt: NOW, updatedAt: NOW },
  { id: 'r-ben', name: 'Ben', gender: 'man', age: 41, interests: ['cooking'], budget: 400, createdAt: NOW, updatedAt: NOW },
];

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

  await page.goto('http://localhost:3000/gift', { waitUntil: 'networkidle' });
  await page.evaluate((rows) => {
    localStorage.setItem('emporika-gift-recipients:v1', JSON.stringify(rows));
    localStorage.removeItem('emporika-gift-ledger:v1');
  }, recipients);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);

  await page.getByRole('button', { name: /Get gift ideas/i }).click();
  await page.waitForFunction(() => document.body.innerText.includes('ideas from'), null, { timeout: 240000 });
  await page.waitForTimeout(800);

  const report = await page.evaluate(() => {
    const text = document.body.innerText;
    const cards = Array.from(document.querySelectorAll('main [aria-label="Gift ideas"] > div > div'))
      .filter((el) => el.querySelector('img') || el.querySelector('a[href]'));
    const grid = cards[0]?.parentElement;
    const firstRowCards = grid ? Array.from(grid.children).slice(0, 6) : [];

    // Widest overflow: does any action control stick out of its card, or into
    // the next card's column?
    const rows = firstRowCards.map((card) => {
      const cardRect = card.getBoundingClientRect();
      const buttons = Array.from(card.querySelectorAll('button')).filter((b) =>
        /List|More like this|Loved|Not for them/.test(b.textContent || '')
      );
      const actionBox = buttons[0]?.parentElement?.getBoundingClientRect();
      return {
        cardWidth: Math.round(cardRect.width),
        cardLeft: Math.round(cardRect.left),
        cardRight: Math.round(cardRect.right),
        actionRight: actionBox ? Math.round(actionBox.right) : null,
        overflowPx: actionBox ? Math.round(actionBox.right - cardRect.right) : null,
        labels: buttons.map((b) => b.textContent.trim()),
      };
    });

    const rail = document.querySelector('[aria-label="Gift recipients"]');
    const railBefore = rail?.getBoundingClientRect();

    return {
      hasSearchedForPanel: /Searched for/.test(text),
      hasRankedLocally: /Ranked locally/.test(text),
      hasTrendDataLine: /Trend data: Walmart/.test(text),
      gridColumns: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
      rows,
      railTop: railBefore ? Math.round(railBefore.top) : null,
      railHeight: railBefore ? Math.round(railBefore.height) : null,
      scrollHeight: document.documentElement.scrollHeight,
    };
  });

  await page.screenshot({ path: '/tmp/gift-layout-top.png' });

  // Scroll deep into the ideas list and confirm the rail stayed put.
  await page.evaluate(() => window.scrollTo(0, 2200));
  await page.waitForTimeout(600);
  const afterScroll = await page.evaluate(() => {
    const rail = document.querySelector('[aria-label="Gift recipients"]');
    const rect = rail?.getBoundingClientRect();
    return {
      railTop: rect ? Math.round(rect.top) : null,
      railBottom: rect ? Math.round(rect.bottom) : null,
      scrollY: Math.round(window.scrollY),
      railHasRecipients: /Ada/.test(rail?.textContent ?? ''),
    };
  });
  await page.screenshot({ path: '/tmp/gift-layout-scrolled.png' });

  console.log(JSON.stringify({ ...report, afterScroll, errors }, null, 1));
  await browser.close();
})();
