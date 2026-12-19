import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import chromium from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
import './mobile-build.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .replace(/<script type="importmap">[\s\S]*?<\/script>/, '')
  .replace(/<script type="module" src="\.\/src\/js\/app\.js\?[^"]*"><\/script>/, '<script type="module" src="/tests/browser/mobile-driver.js"></script>')
  .replace(/\.\/src\//g, '/src/')
  .replace('</head>', '<link rel="stylesheet" href="/tests/browser/out/tailwind.css"></head>');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(html);
  const file = path.resolve(root, `.${decodeURIComponent(url.pathname)}`);
  if (!file.startsWith(root + path.sep)) return res.writeHead(403).end();
  fs.readFile(file, (err, data) => err ? res.writeHead(404).end() : res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream' }).end(data));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await puppeteer.launch({ args: [...chromium.args, '--no-sandbox'], executablePath: await chromium.executablePath(), headless: true });
  for (const [width, height] of [[375, 667], [1024, 768]]) {
    const page = await browser.newPage();
    await page.setViewport({ width, height, isMobile: width < 768, hasTouch: width < 768 });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => window.__mobile?.ready);
    await page.evaluate(async () => {
      const { __write } = await import('/tests/smoke/stubs/firebase-firestore.mjs');
      __write('trips/t1/itineraryItems/i1', { travelToNextMinutes: 45 }, { merge: true });
      return window.__mobile.goto('#/trip/t1/itinerary?action=add');
    });
    await page.waitForSelector('#itinerary-form');
    const inspect = async () => {
      assert.equal(await page.$('#it-travel'), null, 'travel field removed');
      assert.equal(await page.$('#it-duration') !== null, true, 'duration retained');
      for (const fraction of [0, 0.5, 1, 0]) {
        const r = await page.evaluate(f => {
          const scroller = document.querySelector('#itinerary-form').closest('.bottom-sheet-content');
          scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * f;
          const button = document.querySelector('#it-submit').getBoundingClientRect();
          const viewport = scroller.getBoundingClientRect();
          return { top: button.top, bottom: button.bottom, viewportTop: viewport.top, viewportBottom: viewport.bottom, scrollable: scroller.scrollHeight > scroller.clientHeight };
        }, fraction);
        assert(r.scrollable && r.top >= r.viewportTop && r.bottom <= r.viewportBottom + 1, `${width}: save button outside sheet at ${fraction}: ${JSON.stringify(r)}`);
      }
    };
    await inspect();
    await page.$eval('#it-title', el => { el.value = 'Floating save test'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.click('#it-submit');
    await page.waitForFunction(async () => {
      const { __store } = await import('/tests/smoke/stubs/firebase-firestore.mjs');
      return [...__store.values()].some(v => v.title === 'Floating save test');
    });
    const created = await page.evaluate(async () => {
      const { __store } = await import('/tests/smoke/stubs/firebase-firestore.mjs');
      return [...__store.values()].find(v => v.title === 'Floating save test');
    });
    assert(!('travelToNextMinutes' in created), 'new items do not store travel time');
    await page.evaluate(() => window.__mobile.goto('#/trip/t1/itinerary'));
    await page.waitForSelector('#view-all-btn');
    await page.click('#view-all-btn');
    await page.waitForSelector('.itin-card[data-id="i1"] [data-act="edit"]');
    await page.$eval('.itin-card[data-id="i1"] [data-act="edit"]', el => el.click());
    await page.waitForSelector('#itinerary-form');
    await inspect();
    await page.$eval('#it-notes', el => { el.value = 'Edited via floating save'; });
    await page.click('#it-submit');
    await page.waitForFunction(async () => {
      const { __store } = await import('/tests/smoke/stubs/firebase-firestore.mjs');
      return [...__store.values()].some(v => v.notes === 'Edited via floating save');
    });
    const legacy = await page.evaluate(async () => (await import('/tests/smoke/stubs/firebase-firestore.mjs')).__dump('trips/t1/itineraryItems/i1'));
    assert.equal(legacy.travelToNextMinutes, 45, 'legacy data is not erased on edit');
    console.log(`✓ ${width}x${height}: add/edit, floating save, persistence`);
    await page.close();
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
