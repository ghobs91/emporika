// Real-browser + real-provider check of wishlist boards:
//   • bookmarking a product card opens the board picker without opening the modal
//   • creating a board from the picker saves the product immediately, persists in
//     localStorage, and a second board can hold the same product
//   • the product modal's own bookmark pill shows the saved state
//   • /boards lists the boards, a ?board= URL opens the board, notes persist,
//     moving an item between boards keeps one copy, rename and delete stick
//   • the sidebar links to /boards and marks it active
// Run against a live dev server:
//   node scripts/boards-check.mjs [baseUrl] [query]
import { chromium } from 'playwright';
import fs from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:3000';
const query = process.argv[3] ?? 'coffee table';

const cacheDir = `${process.env.HOME}/Library/Caches/ms-playwright`;
const cachedBrowsers = fs.existsSync(cacheDir)
  ? fs
      .readdirSync(cacheDir)
      .flatMap((entry) => {
        if (entry.startsWith('chromium_headless_shell-')) {
          return [`${cacheDir}/${entry}/chrome-headless-shell-mac-arm64/chrome-headless-shell`];
        }
        if (entry.startsWith('chromium-')) {
          return [
            `${cacheDir}/${entry}/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
          ];
        }
        return [];
      })
      .filter((candidate) => fs.existsSync(candidate))
  : [];
const executablePath = cachedBrowsers.find((candidate) => fs.existsSync(candidate));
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
const step = (label) => console.log(`\n── ${label}`);

const pageErrors = [];
const consoleErrors = [];
page.on('pageerror', (error) => pageErrors.push(error.message));
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text());
});

const readBoards = () =>
  page.evaluate(() => {
    const raw = window.localStorage.getItem('emporika-boards:v1');
    return raw ? JSON.parse(raw) : [];
  });

const waitForFlash = async (needle) => {
  await page.waitForFunction(
    (text) => {
      const flash = document.querySelector('[data-bookmark-flash], [data-boards-flash]');
      return !!flash && (flash.textContent ?? '').includes(text);
    },
    needle,
    { timeout: 10_000 }
  );
};

step('empty boards page');
await page.goto(`${base}/boards`, { waitUntil: 'load', timeout: 120_000 });
await page.waitForSelector('[data-boards-page]');
await page.waitForFunction(
  () => !document.body.innerText.includes('Loading boards'),
  undefined,
  { timeout: 30_000 }
);
check('boards page renders heading', await page.getByRole('heading', { name: 'Wishlist boards' }).isVisible());
check('empty state shows "No boards yet"', await page.getByText('No boards yet').isVisible());
const navLink = page.locator('a[href="/boards"][data-nav-boards]').first();
check('sidebar links to /boards', (await navLink.count()) > 0);
check('sidebar marks /boards active', (await navLink.getAttribute('aria-current')) === 'page');
check('fresh browser starts with no stored boards', (await readBoards()).length === 0);

step(`search "${query}" and bookmark a real product card`);
await page.goto(`${base}/`, { waitUntil: 'load', timeout: 180_000 });
const searchBox = page.locator(
  'textarea[placeholder="Search for anything..."], input[placeholder="Search for anything..."]'
);
await searchBox.first().waitFor({ timeout: 180_000 });
await searchBox.first().fill(query);
await searchBox.first().press('Enter');
await page.waitForURL(/\/search\/results\?/, { timeout: 180_000 });
await page.waitForSelector('div[data-product-id] [data-bookmark-button]', { timeout: 180_000 });

const card = page.locator('div[data-product-id]:has([data-bookmark-button])').first();
const productId = await card.getAttribute('data-product-id');
const productTitle = ((await card.locator('h3').first().innerText()) ?? '')
  .trim()
  .replace(/\s+/g, ' ');
console.log(`     product: ${productTitle} (${productId})`);

let bookmark = card.locator('[data-bookmark-button]').first();
check('product card bookmark starts unsaved', (await bookmark.getAttribute('data-saved')) === 'false');
await bookmark.click();
let menu = page.locator('[data-bookmark-menu]').first();
await menu.waitFor({ state: 'visible' });
check(
  'bookmark tap does not open the product modal',
  (await page.locator('button[aria-label="Close modal"]').count()) === 0
);

await menu.locator('[data-bookmark-new-board]').fill('Living room');
await menu.locator('[data-bookmark-create]').click();
await waitForFlash('Living room');
check(
  'bookmark turns saved after creating a board',
  (await bookmark.getAttribute('data-saved')) === 'true'
);
let stored = await readBoards();
check('one board stored', stored.length === 1 && stored[0].name === 'Living room', JSON.stringify(stored.map((b) => b.name)));
check('product stored on Living room', stored[0]?.items?.length === 1 && stored[0].items[0].productId === productId);

await menu.locator('[data-bookmark-new-board]').fill('Gift ideas');
await menu.locator('[data-bookmark-create]').click();
await waitForFlash('Gift ideas');
stored = await readBoards();
check(
  'second board also holds the same product',
  stored.length === 2 &&
    stored.every((board) => board.items.some((item) => item.productId === productId)),
  stored.map((b) => `${b.name}:${b.items.length}`).join(' · ')
);
check(
  'bookmark title names both boards',
  ((await bookmark.getAttribute('title')) ?? '').includes('Living room') &&
    ((await bookmark.getAttribute('title')) ?? '').includes('Gift ideas')
);

await page.keyboard.press('Escape');
await menu.waitFor({ state: 'hidden' });

step('boards index, direct ?board= URL and persistence after reload');
stored = await readBoards();
const livingId = stored.find((board) => board.name === 'Living room').id;
const giftId = stored.find((board) => board.name === 'Gift ideas').id;

await page.goto(`${base}/boards`, { waitUntil: 'load', timeout: 120_000 });
await page.waitForSelector('[data-board-card]');
check('index lists two boards', (await page.locator('[data-board-card]').count()) === 2);
check(
  'both board cards show 1 item',
  (await page.locator('[data-board-card]').allInnerTexts()).every((text) => text.includes('1 item')),
  (await page.locator('[data-board-card]').allInnerTexts()).join(' | ').replace(/\n/g, ' ')
);

await page.goto(`${base}/boards?board=${livingId}`, { waitUntil: 'load', timeout: 120_000 });
await page.waitForSelector(`[data-board-detail="${livingId}"]`);
check('?board= URL opens the board directly', (await page.getByRole('heading', { name: 'Living room' }).count()) > 0);
const boardItem = page.locator(`[data-board-item="${productId}"]`);
await boardItem.waitFor({ state: 'visible', timeout: 15_000 });
check('board detail renders the saved product', (await boardItem.count()) === 1);
check(
  'saved card shows the same product title',
  ((await boardItem.locator('h3').first().innerText()) ?? '').replace(/\s+/g, ' ').trim() === productTitle
);
await page.waitForFunction(
  (id) =>
    document
      .querySelector(`[data-board-item="${id}"] [data-bookmark-button]`)
      ?.getAttribute('data-saved') === 'true',
  productId,
  { timeout: 15_000 }
);
check('saved state survives a reload on the board page', (await boardItem.locator('[data-bookmark-button]').getAttribute('data-saved')) === 'true');

step('toggle membership from the board card bookmark');
const boardBookmark = boardItem.locator('[data-bookmark-button]').first();
await boardBookmark.click();
menu = page.locator('[data-bookmark-menu]').first();
await menu.waitFor({ state: 'visible' });
check(
  'both options in the picker read checked',
  (await menu.locator('[data-board-option][data-checked="true"]').count()) === 2,
  `checked=${await menu.locator('[data-board-option][data-checked="true"]').count()}`
);
const giftOption = menu.locator('[data-board-option]').filter({ hasText: 'Gift ideas' }).first();
await giftOption.click();
await waitForFlash('Removed from');
stored = await readBoards();
check(
  'toggling a board removes the product from only that board',
  stored.find((board) => board.name === 'Living room')?.items.length === 1 &&
    stored.find((board) => board.name === 'Gift ideas')?.items.length === 0
);
check('option now reads unchecked', (await giftOption.getAttribute('aria-checked')) === 'false');
await giftOption.click();
await waitForFlash('Saved to');
stored = await readBoards();
check(
  're-adding puts the product back on both boards',
  stored.find((board) => board.name === 'Living room')?.items.length === 1 &&
    stored.find((board) => board.name === 'Gift ideas')?.items.length === 1
);
await page.keyboard.press('Escape');
await menu.waitFor({ state: 'hidden' });

step('product modal bookmark pill');
await boardItem.locator('h3 button').first().click();
const closeModal = page.locator('button[aria-label="Close modal"]');
await closeModal.waitFor({ state: 'visible', timeout: 15_000 });
const modalBookmark = page.locator('.fixed.inset-0 [data-bookmark-button]').first();
check('modal shows a saved bookmark pill', (await modalBookmark.getAttribute('data-saved')) === 'true');
await modalBookmark.click();
const modalMenu = page.locator('.fixed.inset-0 [data-bookmark-menu]').first();
await modalMenu.waitFor({ state: 'visible' });
check(
  'modal picker shows both boards checked',
  (await modalMenu.locator('[data-board-option][data-checked="true"]').count()) === 2,
  `checked=${await modalMenu.locator('[data-board-option][data-checked="true"]').count()}`
);
await modalBookmark.click();
await modalMenu.waitFor({ state: 'hidden' });
await closeModal.click();
await closeModal.waitFor({ state: 'hidden' });

step('leave Gift ideas empty so the move below carries the note');
await boardItem.locator('[data-bookmark-button]').first().click();
menu = page.locator('[data-bookmark-menu]').first();
await menu.waitFor({ state: 'visible' });
const trimGift = menu.locator('[data-board-option]').filter({ hasText: 'Gift ideas' }).first();
await trimGift.click();
await waitForFlash('Removed from');
stored = await readBoards();
check(
  'product is now only on Living room',
  stored.find((board) => board.name === 'Living room')?.items.length === 1 &&
    stored.find((board) => board.name === 'Gift ideas')?.items.length === 0
);
await page.keyboard.press('Escape');
await menu.waitFor({ state: 'hidden' });

step('notes persist');
const noteInput = boardItem.locator('[data-board-note]');
await noteInput.fill('check payday');
await noteInput.press('Tab');
await waitForFlash('Note saved');
stored = await readBoards();
check(
  'note stored on the item',
  stored.find((board) => board.id === livingId)?.items[0]?.note === 'check payday'
);
await page.reload({ waitUntil: 'load', timeout: 120_000 });
await page.waitForSelector(`[data-board-detail="${livingId}"]`);
check(
  'note survives a reload',
  (await page.locator(`[data-board-item="${productId}"] [data-board-note]`).inputValue()) === 'check payday'
);

step('move between boards');
await page.locator('[data-board-move]').selectOption(giftId);
await waitForFlash('Moved to');
stored = await readBoards();
check(
  'move leaves source empty and target with the noted copy',
  stored.find((board) => board.id === livingId)?.items.length === 0 &&
    stored.find((board) => board.id === giftId)?.items.length === 1 &&
    stored.find((board) => board.id === giftId)?.items[0]?.note === 'check payday',
  stored.map((b) => `${b.name}:${b.items.length}`).join(' · ')
);
check(
  'source board detail now shows its empty state',
  await page.getByText('Nothing on this board yet').isVisible()
);
await page.locator('[data-all-boards]').click();
await page.waitForSelector('[data-board-card]');
const counts = (await page.locator('[data-board-card]').allInnerTexts())
  .map((text) => text.replace(/\s+/g, ' ').trim())
  .join(' | ');
check('index counts reflect the move', counts.includes('Living room 0 items') && counts.includes('Gift ideas 1 item'), counts);

step('rename and delete');
await page.locator(`[data-board-card="${giftId}"] button`).first().click();
await page.waitForSelector(`[data-board-detail="${giftId}"]`);
check('moved item is on Gift ideas', (await page.locator(`[data-board-item="${productId}"]`).count()) === 1);
await page.locator('[data-board-rename]').click();
const renameInput = page.locator('input[aria-label="Board name"]');
await renameInput.fill('Gift ideas for Sam');
await page.getByRole('button', { name: 'Save', exact: true }).click();
await waitForFlash('Renamed');
check(
  'renamed board is stored',
  (await readBoards()).some((board) => board.id === giftId && board.name === 'Gift ideas for Sam')
);
await page.reload({ waitUntil: 'load', timeout: 120_000 });
await page.waitForSelector(`[data-board-detail="${giftId}"]`);
check(
  'rename survives a reload and detail URL still works',
  (await page.getByRole('heading', { name: 'Gift ideas for Sam' }).count()) > 0
);

await page.locator('[data-board-delete]').click();
await page.locator('[data-confirm-delete-board]').click();
await waitForFlash('Deleted');
await page.waitForSelector('[data-board-card]');
stored = await readBoards();
check(
  'delete removes the board and returns to the index',
  stored.length === 1 && stored[0].id === livingId && page.url().endsWith('/boards'),
  `url=${page.url()}`
);

const livingCard = page.locator(`[data-board-card="${livingId}"]`);
await livingCard.hover();
await livingCard.locator('[data-board-card-delete]').click();
await page.locator('[data-confirm-delete-board]').click();
await waitForFlash('Deleted');
check('index delete removes the last board', (await readBoards()).length === 0);
check('empty state returns after deleting all boards', await page.getByText('No boards yet').isVisible());

step('console and page errors');
const relevantConsoleErrors = consoleErrors.filter((text) =>
  /hydrat|Maximum update depth|Encountered two children|Warning: Each child|Warning: Cannot update|Warning: A component/i.test(
    text
  )
);
check('no uncaught page errors', pageErrors.length === 0, pageErrors.join(' | '));
check('no hydration/React warnings', relevantConsoleErrors.length === 0, relevantConsoleErrors.join(' | '));
if (consoleErrors.length > 0) {
  console.log(`     other console errors (network/resources): ${consoleErrors.length}`);
  for (const text of consoleErrors.slice(0, 5)) console.log(`       ${text}`);
}

await browser.close();
console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
