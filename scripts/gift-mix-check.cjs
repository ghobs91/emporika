/**
 * Reproduces the "votes collapse the mix" complaint on the gift page.
 *
 * Loads a recipient profile, records the kind mix of the grid, upvotes one card
 * each of three kinds (knife / blanket / coffee machine), and records the mix
 * again. Run against a dev server with live retailers:
 *
 *   PORT=3000 node scripts/gift-mix-check.cjs
 */

const { chromium } = require('playwright');

const PORT = process.env.PORT || 3000;
const EXECUTABLE =
  '/Users/andrewg/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell';

const RECIPIENT = {
  id: 'recipient_mix_probe',
  name: 'Mom',
  gender: 'woman',
  relation: 'parent',
  age: 65,
  interests: ['cooking', 'home_decor'],
  budget: 200,
  createdAt: 1,
  updatedAt: 1,
};

/**
 * The state the shopper described: a few upvotes on three kinds. Seeded into
 * the ledger rather than clicked, because the point being measured is what the
 * ranker does *after* those votes — clicking is the input, not the question.
 */
const UPVOTED_KINDS = ['cookware', 'bedding', 'coffee-makers'];
const UPVOTES_PER_KIND = 2;

async function mix(page) {
  return page.evaluate(() => {
    const grid = document.querySelector('[data-testid="gift-ideas-grid"]');
    const cards = Array.from(grid?.children ?? []);
    const counts = {};
    for (const card of cards) {
      const kind = card.getAttribute('data-kind') ?? 'unknown';
      counts[kind] = (counts[kind] ?? 0) + 1;
    }
    const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    // What a screenful looks like: the worst window of 12 cards, by how much of
    // it a single kind owns. This is the metric the complaint is really about.
    const kinds = cards.map((card) => card.getAttribute('data-kind') ?? 'unknown');
    let worstWindow = { at: 0, kind: null, share: 0 };
    for (let start = 0; start + 12 <= kinds.length; start += 1) {
      const window = kinds.slice(start, start + 12);
      const tally = {};
      for (const kind of window) tally[kind] = (tally[kind] ?? 0) + 1;
      const [kind, share] = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
      if (share > worstWindow.share) worstWindow = { at: start, kind, share };
    }
    return {
      total: cards.length,
      kinds: sorted.length,
      top: sorted.slice(0, 8),
      head12: cards.slice(0, 12).map((card) => card.getAttribute('data-kind')),
      worstWindow,
      ideasLine: document.body.innerText.match(/\d+ ideas from \d+ searches[^\n]*/)?.[0] ?? null,
    };
  });
}

async function main() {
  const browser = await chromium.launch({ executablePath: EXECUTABLE });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.addInitScript(
    ([key, recipient, kinds, votes, now]) => {
      localStorage.setItem(key, JSON.stringify([recipient]));
      const rows = kinds.map((kind) => ({
        recipientId: recipient.id,
        dimension: 'productKind',
        key: kind,
        counts: { clicked: 0, saved: votes, dismissed: 0 },
        lastAt: now,
      }));
      localStorage.setItem('emporika-gift-ledger:v1', JSON.stringify({ version: 1, rows }));
    },
    ['emporika-gift-recipients:v1', RECIPIENT, UPVOTED_KINDS, UPVOTES_PER_KIND, Date.now()]
  );

  await page.goto(`http://localhost:${PORT}/gift`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /get gift ideas/i }).click();
  const grid = page.getByTestId('gift-ideas-grid');
  await grid.waitFor({ timeout: 90_000 });
  await page.waitForTimeout(1500);

  const after = await mix(page);
  const ledger = await page.evaluate(() => {
    const raw = localStorage.getItem('emporika-gift-ledger:v1');
    const parsed = raw ? JSON.parse(raw) : null;
    const rows = parsed?.rows ?? [];
    return {
      rows: rows.length,
      upvotedKinds: rows
        .filter((row) => row.dimension === 'productKind' && row.counts.saved > 0)
        .map((row) => `${row.key}:${row.counts.saved}`),
    };
  });

  console.log('LEDGER:', JSON.stringify(ledger));
  console.log(
    `SEEDED upvotes on ${UPVOTED_KINDS.join(', ')} (${UPVOTES_PER_KIND} each) → mix: ${JSON.stringify(after)}`
  );
  console.log('ERRORS:', JSON.stringify(errors));
  await page.screenshot({ path: `/tmp/mix-${process.env.SHOT || 'after'}.png` });
  await browser.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
