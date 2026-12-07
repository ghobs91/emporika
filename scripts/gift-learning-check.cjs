// Real-browser check of per-recipient learning on /gift.
// Seeds two recipients, fetches real gift ideas through the live API, then
// votes and reads back what the UI actually shows + what the ledger stored.

const { chromium } = require('playwright');

const NOW = Date.now();
const recipients = [
  {
    id: 'r-ada',
    name: 'Ada',
    gender: 'woman',
    age: 34,
    interests: ['coffee', 'tech_gadgets'],
    budget: 120,
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: 'r-ben',
    name: 'Ben',
    gender: 'man',
    age: 41,
    interests: ['coffee'],
    budget: 120,
    createdAt: NOW,
    updatedAt: NOW,
  },
];

(async () => {
  const browser = await chromium.launch({
    executablePath:
      '/Users/andrewg/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell',
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1400 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });

  await page.goto('http://localhost:3001/gift', { waitUntil: 'domcontentloaded' });
  await page.evaluate((rows) => {
    localStorage.setItem('emporika-gift-recipients:v1', JSON.stringify(rows));
    localStorage.removeItem('emporika-gift-ledger:v1');
    localStorage.removeItem('emporika-gift-lists:v1');
  }, recipients);
  await page.reload({ waitUntil: 'domcontentloaded' });

  // 1. Real search for the first recipient.
  await page.getByRole('button', { name: /Get gift ideas/i }).click();
  await page.waitForFunction(
    () => document.body.innerText.includes('Ranked locally'),
    null,
    { timeout: 180000 }
  );

  const readGrid = async () => {
    return page.evaluate(() => {
      const text = document.body.innerText;
      // Card titles come from ProductCard headings/links.
      // Each idea card renders its "why" line as a titled paragraph, in grid order.
      const cards = Array.from(document.querySelectorAll('p[title]'))
        .map((node) => (node.getAttribute('title') ?? '').slice(0, 60))
        .filter(Boolean);
      const ranked = text.match(/Ranked locally[^\n]*/)?.[0] ?? '';
      return {
        ranked,
        cards: cards.slice(0, 40),
        hasMoreLike: text.includes('More like this'),
        hasNewKind: text.includes('Something new'),
        learned: (text.match(/(Upvoted|Downvoted) [^\n·]{2,40}/g) ?? []).slice(0, 8),
        hidden: text.match(/(\d+) hidden[^\n]*/)?.[0] ?? '',
      };
    });
  };

  const before = await readGrid();

  // 2. Three dismissals on the top cards (real clicks).
  let dismissed = 0;
  for (let i = 0; i < 3; i += 1) {
    const btn = page.getByRole('button', { name: /Not for them/i }).first();
    if (!(await btn.count())) break;
    await btn.click();
    dismissed += 1;
    await page.waitForTimeout(400);
  }
  await page.waitForTimeout(600);
  const after = await readGrid();

  // 3. One upvote, then re-read (proves the positive path too).
  const up = page.getByRole('button', { name: /More like this/i }).first();
  const upClicked = (await up.count()) > 0;
  if (upClicked) {
    await up.click();
    await page.waitForTimeout(600);
  }
  const afterUp = await readGrid();

  const ledger = await page.evaluate(() => JSON.parse(localStorage.getItem('emporika-gift-ledger:v1') ?? '{}'));
  const dimensions = Array.from(new Set((ledger.rows ?? []).map((r) => r.dimension))).sort();
  const sample = (ledger.rows ?? []).slice(0, 6);

  // 4. Durability: a reload + fresh search must reuse the same learned votes.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /Get gift ideas/i }).click();
  await page.waitForFunction(() => document.body.innerText.includes('Ranked locally'), null, {
    timeout: 180000,
  });
  const afterReload = await readGrid();

  // 5. Other recipient must have its own (cold) view.
  await page.getByRole('button', { name: /^Ben/i }).first().click().catch(() => {});
  await page.waitForTimeout(300);
  const benView = await readGrid();

  console.log(
    JSON.stringify(
      {
        dismissed,
        upClicked,
        before: { ranked: before.ranked, cards: before.cards.slice(0, 6), learned: before.learned, newKind: before.hasNewKind },
        after: { ranked: after.ranked, cards: after.cards.slice(0, 6), learned: after.learned, newKind: after.hasNewKind, hidden: after.hidden },
        afterUp: { learned: afterUp.learned, newKind: afterUp.hasNewKind },
        afterReload: {
          learned: afterReload.learned.slice(0, 4),
          newKind: afterReload.hasNewKind,
          hidden: afterReload.hidden,
          firstCard: afterReload.cards[0],
        },
        afterUp_firstCard: afterUp.cards[0],
        ledger: { rows: (ledger.rows ?? []).length, dimensions, sample },
        onlineLabels: { hasMoreLike: before.hasMoreLike },
        benLearned: benView.learned,
        errors: errors.slice(0, 5),
      },
      null,
      2
    )
  );

  await browser.close();
})();
