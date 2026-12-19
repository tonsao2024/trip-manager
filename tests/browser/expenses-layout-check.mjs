// Exercise the actual expenses page and filters at phone, tablet and desktop widths.
import './mobile-build.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
const root = path.resolve(import.meta.dirname, '../..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .replace(/<script type="importmap">[\s\S]*?<\/script>/, '')
  .replace(/<script type="module" src="\.\/src\/js\/app\.js\?[^"]*"><\/script>/, '<script type="module" src="/tests/browser/mobile-driver.js"></script>')
  .replace(/\.\/src\//g, '/src/')
  .replace('</head>', '<link rel="stylesheet" href="/tests/browser/out/tailwind.css"></head>');
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(html);
  const file = path.resolve(root, `.${decodeURIComponent(u.pathname)}`);
  if (!file.startsWith(root + path.sep)) return res.writeHead(403).end();
  fs.readFile(file, (err, data) => err ? res.writeHead(404).end() : res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream' }).end(data));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await puppeteer.launch({ args: [...chromium.args, '--no-sandbox'], executablePath: await chromium.executablePath(), headless: true });
  for (const theme of ['light', 'dark']) for (const width of [375, 640, 768, 1024, 1440]) {
    const page = await browser.newPage();
    await page.setViewport({ width, height: 820, isMobile: width < 768, hasTouch: width < 768 });
    await page.evaluateOnNewDocument(t => localStorage.setItem('fuji_theme', t), theme);
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => window.__mobile?.ready);
    await page.evaluate(() => window.__mobile.goto('#/trip/t1/expenses'));
    await page.waitForSelector('.expense-card[data-expense="e1"]');
    if (process.env.EXPENSE_SHOTS && theme === 'light' && [375, 1440].includes(width)) await page.screenshot({ path: `tests/browser/out/expenses-${width}.png`, fullPage: true });
    const visible = async selector => page.$eval(selector, el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    });
    for (const selector of ['#expense-filters', '#cat-filters', '#method-filters', '#expense-group-toggle', '#exp-density-btn', '#activity-btn', '#manage-cats-btn']) {
      assert(await visible(selector), `${theme} ${width}: ${selector} must be visible`);
    }
    const geometry = await page.evaluate(() => {
      const bar = document.querySelector('#expense-filter-bar').getBoundingClientRect();
      const chips = [...document.querySelectorAll('#expense-filters .chip, #cat-filters .chip, #method-filters .chip')];
      const outside = chips.filter(el => { const r = el.getBoundingClientRect(); return r.left < bar.left - 1 || r.right > bar.right + 1 || r.height < 30; }).map(el => el.textContent.trim());
      return { outside, documentWidth: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth };
    });
    assert.deepEqual(geometry.outside, [], `${theme} ${width}: ${JSON.stringify(geometry)}`);
    assert.equal(geometry.documentWidth, geometry.viewport, `${theme} ${width}: horizontal overflow`);
    await page.$eval('#method-filters [data-method="card"]', el => el.click());
    assert(await visible('#card-filters-group'), `${theme} ${width}: card filter visible`);
    assert.equal(await page.$eval('#method-filters [data-method="card"]', el => el.getAttribute('aria-pressed')), 'true');
    assert(await page.$('.expense-card[data-expense="e1"]'));
    assert.equal(await page.$('.expense-card[data-expense="e2"]'), null, 'cash item excluded');
    await page.$eval('#method-filters [data-method=""]', el => el.click());
    await page.$eval('#cat-filters [data-cat="food"]', el => el.click());
    assert.equal(await page.$eval('#cat-filters [data-cat="food"]', el => el.getAttribute('aria-pressed')), 'true');
    assert.equal(await page.$('.expense-card[data-expense="e1"]'), null, 'category filter excludes hotel');
    assert((await page.$eval('[data-expense-filter-summary]', el => el.textContent.trim())).length > 0);
    await page.$eval('#cat-filters [data-cat=""]', el => el.click());
    await page.$eval('#expense-group-toggle [data-group="day"]', el => el.click());
    assert(await page.$('.expense-day-head'), 'day grouping works');
    await page.$eval('#expense-group-toggle [data-group="table"]', el => el.click());
    assert(await page.$('#expense-list table'), 'table view works');
    await page.$eval('#expense-group-toggle [data-group="list"]', el => el.click());
    const normalHeight = await page.$eval('.expense-card[data-expense="e1"]', el => el.getBoundingClientRect().height);
    await page.$eval('#exp-density-btn', el => el.click());
    assert(await page.$eval('#expenses-view', el => el.classList.contains('expenses-compact')), 'compact mode works');
    const compactHeight = await page.$eval('.expense-card[data-expense="e1"]', el => el.getBoundingClientRect().height);
    assert(compactHeight < normalHeight, `${width}: compact ${compactHeight} must be shorter than normal ${normalHeight}`);
    await page.$eval('#exp-density-btn', el => el.click());
    await page.$eval('.expense-card:last-child .expense-actions button:last-child', el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const lastAction = await page.$eval('.expense-card:last-child .expense-actions button:last-child', el => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { visible: r.top >= 0 && r.bottom <= innerHeight, hit: hit === el || el.contains(hit) };
    });
    assert(lastAction.visible && lastAction.hit, `${theme} ${width}: last item action is obscured ${JSON.stringify(lastAction)}`);
    console.log(`✓ ${theme} ${width}px: layout, filters and views`);
    await page.close();
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
