const { chromium } = require('playwright');
const CHROME='/Users/andrewg/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell';
(async () => {
  const browser = await chromium.launch({ executablePath: CHROME });
  const errors = [];
  for (const [label, viewport] of [['desktop', {width:1280,height:1000}], ['mobile', {width:390,height:844}]]) {
    const page = await browser.newPage({ viewport });
    page.on('pageerror', e => errors.push(label+' pageerror: '+String(e)));
    page.on('console', m => { if (m.type()==='error') errors.push(label+' console: '+m.text()); });
    await page.goto('http://localhost:3001/gift', { waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    await page.evaluate(() => { localStorage.removeItem('emporika-gift-recipients:v1'); });
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: /Add person/i }).click();
    await page.waitForSelector('[role="dialog"]');

    // Step 1: name + relation
    await page.keyboard.type('Joanna');
    await page.getByRole('button', { name: 'Partner' }).click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `/tmp/wiz-${label}-1.png` });

    // Step 2: age
    await page.getByRole('button', { name: /^Next$/ }).click();
    await page.getByRole('button', { name: /Adult/ }).first().click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `/tmp/wiz-${label}-2.png` });

    // Step 3: category
    await page.getByRole('button', { name: /^Next$/ }).click();
    await page.getByRole('button', { name: /^Women/ }).first().click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `/tmp/wiz-${label}-3.png` });

    // Step 4: interests
    await page.getByRole('button', { name: /^Next$/ }).click();
    const chips = await page.locator('[role="dialog"] button[aria-pressed]').allTextContents();
    for (const want of ['Jewelry','Cooking','Beauty & skincare']) {
      const b = page.getByRole('button', { name: want });
      if (await b.count()) await b.first().click();
    }
    await page.waitForTimeout(400);
    await page.screenshot({ path: `/tmp/wiz-${label}-4.png` });

    // Step 5: extras
    await page.getByRole('button', { name: /^Next$/ }).click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `/tmp/wiz-${label}-5.png` });

    // Keyboard: Escape walks back one question at a time, then closes.
    const escapeTrail = [];
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(220);
      escapeTrail.push(
        await page.locator('[role="dialog"] h2').innerText().then((t) => t.replace(/\n/g, ' ')).catch(() => 'closed')
      );
    }
    console.log(JSON.stringify({ label, escapeTrail }));

    // Reopen and walk to the end again for the final CTA + submit check.
    await page.getByRole('button', { name: /Add person/i }).click();
    await page.waitForSelector('[role="dialog"]');
    await page.waitForTimeout(400);
    const focusIsInput = await page.evaluate(() => document.activeElement?.tagName === 'INPUT');
    await page.keyboard.type('Joanna');
    await page.getByRole('button', { name: 'Partner' }).click();
    for (let i = 0; i < 4; i++) await page.getByRole('button', { name: /^Next$/ }).click();
    await page.waitForTimeout(300);

    const cta = await page.locator('[role="dialog"] button[type="submit"]').innerText();
    const overflow = await page.evaluate(() => ({
      bodyLocked: document.body.style.overflow,
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth,
    }));
    const sheet = await page.locator('[role="dialog"]').boundingBox();
    console.log(JSON.stringify({ label, cta, overflow, sheet, chipCount: chips.length, focusIsInput }));

    // submit and confirm the profile lands
    await page.locator('[role="dialog"] button[type="submit"]').click();
    await page.waitForSelector('[role="dialog"]', { state: 'detached' });
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('emporika-gift-recipients:v1')||'[]'));
    console.log(JSON.stringify({ label, bodyAfterClose: await page.evaluate(() => document.body.style.overflow || 'restored'), stored: stored.map(r => ({name:r.name, relation:r.relation, age:r.age, gender:r.gender, interests:r.interests})) }));
    await page.close();
  }
  console.log(JSON.stringify({ errors }));
  await browser.close();
})();
