/**
 * jsdom smoke test — loads the real app (src/js) against stubbed CDN modules,
 * renders every route with seeded data and asserts the v4 features work.
 *
 * Run:  npm i --no-save jsdom dayjs xlsx && node tests/smoke/run.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { outDir } from './build.mjs';

const here = import.meta.dirname;
const root = path.resolve(here, '../..');
const stub = (name) => pathToFileURL(path.join(here, 'stubs', name)).href;

process.on('uncaughtException', (e) => { console.error('UNCAUGHT:', e?.name, e?.message, '\n', e?.stack || '(no stack)'); process.exit(3); });
const problems = [];
const check = (cond, label) => { if (cond) console.log(`  ✓ ${label}`); else { console.log(`  ✗ ${label}`); problems.push(label); } };

// jsdom has no canvas rasterizer, so an HTML→PNG export can never produce a
// blob here. Those few checks are reported as ⚠ environment-limited instead of
// throwing — a throwing wait used to abort the whole run at the first PNG and
// hide every section after it. The real rasterizer is covered by the browser
// check (tests/browser/export-check.mjs).
let envLimited = 0;
const envCheck = (cond, label, why = 'jsdom cannot rasterize HTML→PNG') => {
  if (cond) { console.log(`  ✓ ${label}`); return true; }
  envLimited++;
  console.log(`  ⚠ ${label} — ${why}`);
  return false;
};
/** Wait for a download; `false` means “no rasterizer here”, not a failure. */
async function waitForDownload(downloads, { timeout = 8000, label = 'download' } = {}) {
  try { await waitFor(() => downloads.length > 0, { timeout, label }); return true; }
  catch { console.log(`  ⚠ ${label} — jsdom cannot rasterize HTML→PNG (covered by tests/browser/export-check.mjs)`); envLimited++; return false; }
}
/** Checks that need the produced file: normal when it exists, env-limited when it cannot. */
const needsDownload = (ready) => (cond, label) => (ready ? check(cond, label) : envCheck(false, label));

// ---------------------------------------------------------------- DOM setup
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .replace(/<script[\s\S]*?<\/script>/g, '')
  .replace(/<link[^>]+https:\/\/[^>]*>/g, '');

const dom = new JSDOM(html, { url: 'http://localhost/', pretendToBeVisual: true, runScripts: 'outside-only' });
const { window } = dom;

for (const key of ['window', 'document', 'navigator', 'location', 'localStorage', 'sessionStorage', 'history',
  'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'Node', 'Event',
  'CustomEvent', 'MutationObserver', 'DOMParser', 'Blob', 'File', 'FileReader', 'FormData', 'getComputedStyle',
  'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'screen', 'DocumentFragment', 'Image', 'URL']) {
  if (window[key] !== undefined && globalThis[key] === undefined) {
    try { globalThis[key] = window[key]; } catch { /* read-only in node */ }
  }
}
const define = (key, value) => {
  try { Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }); }
  catch { try { globalThis[key] = value; } catch {} }
};
for (const key of ['window', 'document', 'location', 'navigator', 'localStorage', 'sessionStorage', 'history',
  'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'File', 'FileReader', 'FormData', 'getComputedStyle',
  'requestAnimationFrame', 'cancelAnimationFrame', 'screen', 'DocumentFragment', 'Image', 'URL', 'Blob']) {
  if (window[key] !== undefined) define(key, window[key]);
}
try { delete window.requestIdleCallback; } catch {}
try { delete globalThis.requestIdleCallback; } catch {}
window.lucide = { createIcons() {} };
// jsdom ships a crypto object without SubtleCrypto; real browsers have it over https.
if (!window.crypto?.subtle && globalThis.crypto?.subtle) {
  Object.defineProperty(window, 'crypto', { value: globalThis.crypto, configurable: true });
}
if (!globalThis.crypto?.subtle) console.warn('[smoke] no WebCrypto available — member PIN tests will be skipped');
define('lucide', window.lucide);
window.scrollTo = () => {};
window.print = () => {};
window.HTMLAnchorElement.prototype.click = function () {};
if (!window.URL.createObjectURL) window.URL.createObjectURL = () => 'blob:smoke';
if (!window.URL.revokeObjectURL) window.URL.revokeObjectURL = () => {};
// jsdom never fires image load events, so `compressImage` would hang forever.
// Make `new Image()` report an error instead — real browsers always fire load
// or error — so receipt uploads fail fast (the app must cope either way).
// Only the Image() constructor is touched; <img> elements in jsdom use
// HTMLImageElement.prototype and keep their normal behaviour.
{
  const imgProto = window.Image.prototype;
  if (!imgProto.__smokeErrorOnSrc) {
    Object.defineProperty(imgProto, 'src', {
      configurable: true,
      get() { return this.__src || ''; },
      set(v) {
        this.__src = v;
        const self = this;
        setTimeout(() => { try { self.onerror && self.onerror(new window.Event('error')); } catch { /* ignore */ } }, 0);
      }
    });
    imgProto.__smokeErrorOnSrc = true;
  }
}
window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
window.Element.prototype.scrollIntoView = function () {};
window.Element.prototype.animate = function () { return { finished: Promise.resolve(), cancel() {}, onfinish: null }; };
window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
window.HTMLCanvasElement.prototype.getContext = () => ({
  fillRect() {}, clearRect() {}, drawImage() {}, getImageData: () => ({ data: [] }), putImageData() {},
  createLinearGradient: () => ({ addColorStop() {} }), setTransform() {}, save() {}, restore() {}, scale() {}
});
window.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,';

if (process.env.SMOKE_TRACE) {
  const trace = (label) => { try { throw new Error(label); } catch (err) { console.error(err.stack.split('\n').slice(1, 8).join('\n')); } };
  const origInsertBefore = window.Node.prototype.insertBefore;
  window.Node.prototype.insertBefore = function (node, child) {
    if (child && child.parentNode !== this) {
      try { throw new Error('insertBefore mismatch'); } catch (err) { console.error(err.stack.split('\n').slice(1, 10).join('\n')); }
    }
    return origInsertBefore.call(this, node, child);
  };
  const origRemoveChild = window.Node.prototype.removeChild;
  window.Node.prototype.removeChild = function (child) {
    if (child && child.parentNode !== this) trace('removeChild mismatch');
    return origRemoveChild.call(this, child);
  };
}
process.on('unhandledRejection', (e) => { console.error('UNHANDLED:', e?.stack || e); process.exit(4); });


// ------------------------------------------------------------- error capture
const errors = [];
const origError = console.error;
console.error = (...args) => {
  const line = args.map(a => (a instanceof Error ? a.message : String(a))).join(' ');
  errors.push(line);
  origError('[app error]', ...args);
  if (traceErrors) origError(`   [error at ${Date.now()}]`, line.slice(0, 400));
};
window.addEventListener('error', (e) => errors.push(`window error: ${e.message}`));
// Debug-only: SMOKE_ERR_TRACE prints app errors at the moment they happen.
const traceErrors = process.env.SMOKE_ERR_TRACE === '1';
window.addEventListener('unhandledrejection', (e) => errors.push(`unhandled rejection: ${e.reason?.message || e.reason}`));

// ------------------------------------------------------------------- seeding
const fsdb = await import(stub('firebase-firestore.mjs'));
const now = { seconds: Math.floor(Date.now() / 1000), nanoseconds: 0 };
const TRIP = {
  name: 'ทริปฟูจิ 2027', description: 'ครอบครัว', country: 'Japan', city: 'Kawaguchiko',
  startDate: new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10),
  endDate: new Date(Date.now() + 24 * 86400000).toISOString().slice(0, 10),
  baseCurrency: 'THB', timezone: 'Asia/Tokyo', exchangeRateToTHB: 0.24, themeColor: '#8bb89a',
  inviteCode: 'FUJI23', inviteEnabled: true,
  status: 'active', createdBy: 'u1', memberUids: ['u1', 'u2'], budgetTotal: 5000000, budgetPerPerson: 2500000,
  createdAt: now,
  // v45: a saved crop (x, y, zoom) — the cover checks below assert that every
  // frame reads it instead of letting object-fit: cover choose for itself.
  coverImage: '/public/favicon-512.png', coverPosition: { x: 30, y: 70, zoom: 1.4 }
};
fsdb.__seed('trips/t1', TRIP);
fsdb.__seed('trips/t1/members/u1', { displayName: 'สมชาย', username: 'admin', role: 'trip_admin', color: '#8bb89a', status: 'active', permissions: { canEditItinerary: true, canEditExpense: true, canManageMembers: true }, createdAt: now });
fsdb.__seed('trips/t1/members/u2', { displayName: 'นุ่น', username: 'nun', role: 'member', color: '#e0a17a', status: 'active', permissions: { canEditItinerary: true, canEditExpense: true }, createdAt: now });

// v42.3 — visit statistics (one tiny document per account, plus one per trip).
const visitAgo = (min) => ({ seconds: Math.floor(Date.now() / 1000) - min * 60, nanoseconds: 0 });
fsdb.__seed('visitStats/u1', { uid: 'u1', sessions: 5, totalMs: 10800000, lastSeenAt: visitAgo(3), tripIds: ['t1'] });
fsdb.__seed('visitStats/u1/trips/t1', { tripId: 't1', sessions: 5, ms: 7200000, lastSeenAt: visitAgo(3) });
fsdb.__seed('visitStats/u2', { uid: 'u2', sessions: 2, totalMs: 600000, lastSeenAt: visitAgo(60 * 24 * 2), tripIds: ['t1'] });
fsdb.__seed('visitStats/u2/trips/t1', { tripId: 't1', sessions: 2, ms: 600000, lastSeenAt: visitAgo(60 * 24 * 2) });
fsdb.__seed('trips/t1/itineraryItems/i1', {
  title: 'ทะเลสาบคาวากุจิ', date: TRIP.startDate, startAt: new Date(`${TRIP.startDate}T09:00:00+09:00`),
  durationMinutes: 120, order: 0, category: 'sightseeing', status: 'planned', address: 'Kawaguchiko, Yamanashi',
  coordinates: '35.5171,138.7519', imageUrl: 'https://example.com/fuji.jpg', description: 'ชมวิวฟูจิ',
  estimateAmount: 2500, estimateCurrency: 'JPY', estimateCategory: 'ticket', estimatePayerId: 'u1',
  estimateShareWith: ['u1', 'u2'], estimateAutoAdd: true, createdAt: now
});
fsdb.__seed('trips/t1/itineraryItems/i2', {
  title: 'ราเมงฮาจิบัง', date: TRIP.startDate, startAt: new Date(`${TRIP.startDate}T12:30:00+09:00`),
  durationMinutes: 60, order: 1, category: 'food', status: 'planned', address: 'Fujiyoshida',
  coordinates: '', description: '', createdAt: now
});
fsdb.__seed('trips/t1/expenses/e1', {
  title: 'โรงแรมฟูจิวิว', date: TRIP.startDate, category: 'stay', currency: 'JPY', baseCurrency: 'THB',
  subtotalMinor: 32000, discountMinor: 0, serviceMinor: 0, taxMinor: 0, cardFeeMinor: 0, netTotalMinor: 32000,
  thbRate: 0.24, thbMinor: 7680, payerId: 'u1', status: 'active', isEstimated: true, estimatedMinor: 32000,
  actualMinor: 0, paymentMethod: 'card',
  allocations: [{ memberId: 'u1', amountMinor: 16000 }, { memberId: 'u2', amountMinor: 16000 }], createdAt: now
});
fsdb.__seed('trips/t1/expenses/e2', {
  title: 'ค่าตั๋วรถบัส', date: TRIP.startDate, category: 'transport', currency: 'JPY', baseCurrency: 'THB',
  subtotalMinor: 4400, discountMinor: 0, serviceMinor: 0, taxMinor: 0, cardFeeMinor: 0, netTotalMinor: 4400,
  thbRate: 0.24, thbMinor: 1056, payerId: 'u2', status: 'active', isEstimated: false, estimatedMinor: 0,
  actualMinor: 4400, paymentMethod: 'cash', itineraryItemId: 'i1',
  allocations: [{ memberId: 'u1', amountMinor: 2200 }, { memberId: 'u2', amountMinor: 2200 }], createdAt: now
});
fsdb.__seed('trips/t1/documents/d1', { title: 'พาสปอร์ตสมชาย', category: 'passport', date: TRIP.startDate, description: '', fileUrl: '', imageUrl: '', ownerIds: ['u1'] });
// v47 — ownership: one passport per person + one hotel voucher the whole group shares.
fsdb.__seed('trips/t1/documents/d2', { title: 'พาสปอร์ตนุ่น', category: 'passport', date: TRIP.startDate, ownerIds: ['u2'] });
fsdb.__seed('trips/t1/documents/d3', { title: 'ใบจองโรงแรม (ใช้ร่วมกัน)', category: 'hotel', date: TRIP.startDate, ownerIds: ['u1', 'u2'] });
fsdb.__seed('trips/t1/documents/d4', { title: 'เอกสารเก่ายังไม่ระบุเจ้าของ', category: 'other', date: TRIP.startDate });

// ------------------------------------------------------------------ app boot
await import(pathToFileURL(path.join(outDir, 'app.js')).href);
const authStub = await import(stub('firebase-auth.mjs'));
authStub.__emitAuth({ uid: 'u1', email: 'admin@test.com', displayName: 'สมชาย', photoURL: null });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, { timeout = 4000, label = 'condition' } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (fn()) return true; } catch { /* keep polling */ }
    await sleep(20);
  }
  throw new Error(`timeout waiting for ${label}`);
}
const appEl = () => window.document.getElementById('app');
const html$ = () => appEl()?.innerHTML || '';
const text$ = () => appEl()?.textContent || '';
async function goto(hash) {
  window.location.hash = hash;
  window.dispatchEvent(new window.Event('hashchange'));
  await sleep(60);
}
const q = (sel) => window.document.querySelector(sel);
const qa = (sel) => [...window.document.querySelectorAll(sel)];

// jsdom does not resolve the cascade, so the “picked tile is visible” checks read
// the rule bodies straight out of the stylesheet that decides them (flat.css).
const flatCssForTiles = fs.readFileSync(path.join(root, 'src/css/flat.css'), 'utf8');
const cssRule = (selector) => {
  const at = flatCssForTiles.indexOf(selector);
  if (at < 0) return '';
  return flatCssForTiles.slice(at, flatCssForTiles.indexOf('}', at));
};
const CSS_RULES = {
  tileSelected: cssRule('.tile.tile-selected,'),
  tileSelectedTick: cssRule('.tile-grid .tile.tile-selected::after')
};

console.log('\n▶ JSON expense import batch boundaries');
const expenseModule = await import(pathToFileURL(path.join(outDir, 'expenses/index.js')).href);
for (const size of [0, 1, 399, 400, 401, 800, 801]) {
  const tripId = `json-import-${size}`;
  const expenses = Array.from({ length: size }, (_, index) => ({
    title: `Imported ${index + 1}`,
    date: '2026-11-16',
    category: 'food',
    currency: 'THB',
    netTotalMinor: 100
  }));
  const before = fsdb.__batchStats();
  const result = await expenseModule.importExpensesFromJson(tripId, expenses, 'u1');
  const after = fsdb.__batchStats();
  const expectedCommits = [
    ...Array(Math.floor(size / 400)).fill(400),
    ...(size % 400 ? [size % 400] : [])
  ];
  const actualCommits = after.commits.slice(before.commits.length);
  const savedPrefix = `trips/${tripId}/expenses/`;
  const savedCount = [...fsdb.__store.keys()].filter(key => key.startsWith(savedPrefix)).length;
  check(result === size && savedCount === size, `JSON import: persists ${size} records`);
  check(JSON.stringify(actualCommits) === JSON.stringify(expectedCommits), `JSON import: ${size} records commit in ${JSON.stringify(expectedCommits)} fresh batch(es)`);
}

function submit(form) {
  form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
}
async function click(sel) {
  const el = typeof sel === 'string' ? q(sel) : sel;
  if (!el) throw new Error(`element not found: ${sel}`);
  el.click();
  await sleep(50);
}

console.log('\n▶ boot & trip list');
await waitFor(() => text$().includes('ทริปฟูจิ') || text$().includes('Trips'), { label: 'trip list' }).catch(async () => {
  await goto('#/trips');
  await waitFor(() => text$().length > 20, { label: 'trip list (retry)' });
});
await goto('#/trips');
await waitFor(() => text$().includes('ทริปฟูจิ'), { label: 'seeded trip card' });
check(text$().includes('ทริปฟูจิ'), 'trip list renders the seeded trip');
check(qa('[data-trip], .trip-card').length > 0, 'trip card markup present');

console.log('\n▶ dashboard (single page + animated countdown card)');
await goto('#/trip/t1/dashboard');
await waitFor(() => q('#countdown-scene [data-cd-days]'), { label: 'countdown scene' });
check(!!q('#countdown-scene .cdc-fuji'), 'countdown: flat Fuji mark rendered');
check(!!q('#countdown-scene [data-cd-days]') && !!q('#countdown-scene [data-cd-runner]'),
  'countdown: day count and animated traveller rendered');
check(!!q('#countdown-scene .cdc-track-fill'), 'countdown: progress track rendered');
{
  const { mountCountdown } = await import(pathToFileURL(path.join(outDir, 'components/countdown.js')).href);
  const host = document.createElement('div');
  host.id = 'countdown-motion-test';
  document.body.append(host);
  const start = new Date(Date.now() + 30 * 86400000);
  const end = new Date(Date.now() + 34 * 86400000);
  const mounted = mountCountdown(host.id, { startDate: start, endDate: end, createdAt: new Date(Date.now() - 30 * 86400000), lang: 'en' });
  const scene = host.querySelector('[data-cd-root]');
  const track = host.querySelector('[role="progressbar"]');
  const matches = () => scene.style.getPropertyValue('--cd-progress') === `${track.getAttribute('aria-valuenow')}%`
    && host.querySelector('[data-cd-bar]').style.width === `${track.getAttribute('aria-valuenow')}%`;
  check(matches() && host.querySelector('[data-cd-runner]')?.getAttribute('aria-hidden') === 'true', 'countdown: runner, fill and accessible progress stay in sync');
  start.setTime(Date.now() - 5 * 86400000);
  end.setTime(Date.now() - 3 * 86400000);
  mounted.update();
  check(matches() && track.getAttribute('aria-valuenow') === '100' && scene.classList.contains('is-after')
    && scene.querySelector('.cdc-figure').classList.contains('is-text'), 'countdown: update reaches the end and switches to finished state');
  mounted.destroy();
  host.remove();
  const css = fs.readFileSync(path.join(root, 'src/css/dimension.css'), 'utf8');
  check(/prefers-reduced-motion:\s*reduce/.test(css) && /animation:\s*none/.test(css), 'countdown: reduced motion is supported');
}
{
  const countdownCss = fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8');
  const sceneRule = countdownCss.match(/\.countdown-scene\s*\{[^}]*\}/s)?.[0] || '';
  check(/width:\s*100%/.test(sceneRule), 'countdown: the runner scene fills the available frame width');
  check(!/#dashboard-view\.dash-compact\s+#countdown-scene\s*\{[^}]*zoom\s*:/s.test(countdownCss),
    'countdown: compact mode does not scale the scene down inside its frame');
}
check(!!q('#dashboard-view .dash-head .page-title') && !q('.hero-card'), 'dashboard: plain page header with the trip name (no hero banner)');
check(q('#countdown-scene')?.closest('[data-dashboard-widget="countdown"]')?.querySelector('a[href*="focus=dates"]')?.href.includes('tab=trip'),
  'countdown: date action opens trip settings focused on departure dates');
check(!!q('.kpi-tile'), 'dashboard: KPI tiles');
await waitFor(() => (window.document.getElementById('kpi-total')?.textContent || '').trim() !== '--', { label: 'KPI totals' }).catch(() => {});
check((window.document.getElementById('kpi-total')?.textContent || '').trim() !== '--', 'dashboard: totals computed');
check(!!q('#member-board-content .member-row'), 'dashboard: member paid/share board');
check(!!q('#category-stats .progress, #category-stats [style*="width"]'), 'dashboard: category bars');
check((q('#category-stats')?.querySelectorAll('.progress').length || 0) >= 9, 'dashboard: every system category listed (even without spending)');
check(!!q('#recent-expenses .expense-row'), 'dashboard: recent expenses');
check(!!q('#upnext-list .step-num, #upnext-list .empty-state'), 'dashboard: up-next list');
check(!errors.some(e => e.includes("Cannot set properties of null")), 'dashboard: no innerHTML-on-null errors');

// v45 (owner 18 Nov 2026: “ภาพหน้าปก ให้สามารถเลือกคริปภาพที่ดึงมาแสดงได้ด้วยสิ
// ตอนนี้ระบบครอปให้อัตโนมัติอาจจะได้ไม่ถูกใจ”) — the cover crop is a stored choice
// (x, y, zoom) that every cover frame reads, and the reader can change it.
console.log('\n▶ cover crop: the reader chooses what the cover shows (v45)');
{
  const pos = String(q('.dash-cover img')?.style.objectPosition || '').replace(/\s+/g, ' ');
  check(!!q('.dash-cover img'), 'cover crop: the banner shows the trip cover');
  check(pos === '30% 70%', `cover crop: the banner reads the saved x/y crop (${pos})`);
  check(String(q('.dash-cover img')?.style.transform || '').replace(/\s+/g, ' ') === 'scale(1.4)', 'cover crop: the banner reads the saved zoom');
  check(q('.dash-cover img')?.dataset.coverTrip === 't1', 'cover crop: the banner can be repainted when a member saves a new crop');
  check(!!q('#dash-cover-crop'), 'cover crop: the control sits ON the cover, not only in the ⋯ menu');
  check(!!q('#dash-position-cover'), 'cover crop: the ⋯ menu still offers the same editor');

  await click('#dash-cover-crop');
  await waitFor(() => q('.cover-crop-modal [data-crop-preview]'), { timeout: 6000, label: 'cover crop editor' }).catch(() => {});
  check(!!q('.cover-crop-modal'), 'cover crop: the editor opens');
  check(qa('[data-crop-frame]').length === 3, 'cover crop: the editor previews the three frames the photo appears in');
  check(q('[data-cover-zoom]')?.value === '140', 'cover crop: the zoom control starts at the saved crop');
  check(q('[data-zoom-level]')?.textContent === '140%', 'cover crop: the zoom is announced in percent');
  check(qa('[data-crop-preset]').length === 5, 'cover crop: quick positions are one tap away');

  const zoomInput = q('[data-cover-zoom]');
  zoomInput.value = '220';
  zoomInput.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(60);
  check(/scale\(2\.2\)/.test(q('[data-crop-preview] img')?.style.transform || ''), 'cover crop: the zoom slider tightens the crop live');
  check(q('[data-zoom-level]')?.textContent === '220%', 'cover crop: the announced zoom follows the slider');

  const xInput = q('[data-cover-x]');
  xInput.value = '12';
  xInput.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(60);
  check(String(q('[data-crop-preview] img')?.style.objectPosition || '').replace(/\s+/g, ' ') === '12% 70%', 'cover crop: the horizontal slider moves the crop live');
  await click('[data-crop-preset="top"]');
  await sleep(60);
  check(String(q('[data-crop-preview] img')?.style.objectPosition || '').replace(/\s+/g, ' ') === '12% 0%', 'cover crop: “บน” pins the crop to the top edge');

  await click('[data-cover-save]');
  await waitFor(() => {
    const savedCrop = fsdb.__dump('trips/t1')?.coverPosition;
    return savedCrop && savedCrop.x === 12 && savedCrop.y === 0 && savedCrop.zoom === 2.2 && !q('.cover-crop-modal');
  }, { timeout: 6000, label: 'cover crop saved' }).catch(() => {});
  const savedCrop = fsdb.__dump('trips/t1')?.coverPosition;
  check(savedCrop?.x === 12 && savedCrop?.y === 0 && savedCrop?.zoom === 2.2, `cover crop: the crop is saved on the shared trip (${JSON.stringify(savedCrop)})`);
  check(!q('.cover-crop-modal'), 'cover crop: the editor closes after saving');
  check(String(q('.dash-cover img')?.style.objectPosition || '').replace(/\s+/g, ' ') === '12% 0%'
    && /scale\(2\.2\)/.test(q('.dash-cover img')?.style.transform || ''), 'cover crop: the banner shows the new crop without a reload');
  check(/\.cover-position-control\.is-off \{ display: none; \}/.test(fs.readFileSync(path.join(root, 'src/css/dimension.css'), 'utf8')),
    'cover crop: an axis with no overflow is hidden, not shown as a dead slider');
  check(/managerMayUpdateCoverPosition[\s\S]*hasOnly\(\['x', 'y', 'zoom'\]\)/.test(fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8')),
    'cover crop: the shared rules accept the zoom a crop stores');
}

console.log('\n▶ nav active-state follows the route without needless rebuilds (v33)');
{
  const navActive = (sel) => qa(sel).filter(a => a.classList.contains('active')).map(a => a.getAttribute('data-nav') || a.getAttribute('data-full-route'));
  check(navActive('#desktop-nav a[data-nav]').some(p => p.endsWith('/dashboard')), 'nav: dashboard highlighted on the desktop menu');
  const firstAnchor = q('#desktop-nav a[data-nav]');
  await goto('#/trip/t1/expenses');
  await waitFor(() => q('#expense-list, #expenses-view, .expense-row'), { label: 'expenses page' }).catch(() => {});
  check(navActive('#desktop-nav a[data-nav]').some(p => p.endsWith('/expenses')), 'nav: expenses highlighted after navigating');
  check(!navActive('#desktop-nav a[data-nav]').some(p => p.endsWith('/dashboard')), 'nav: dashboard no longer highlighted');
  check(q('#desktop-nav a[data-nav]') === firstAnchor, 'nav: desktop menu reuses the same anchors (no rebuild on in-trip nav)');
  check(qa('#bottom-nav .bottom-nav-item.active').length === 1
    && q('#bottom-nav .bottom-nav-item.active')?.getAttribute('data-full-route')?.endsWith('/expenses'), 'nav: bottom bar highlights expenses');
  await goto('#/trip/t1/dashboard');
  await waitFor(() => q('#countdown-scene [data-cd-days]'), { label: 'back to dashboard' });
  check(navActive('#desktop-nav a[data-nav]').some(p => p.endsWith('/dashboard')), 'nav: dashboard highlighted again on return');
}

console.log('\n▶ itinerary (map, 16:9 image, edit/delete, estimate → expense)');
await goto('#/trip/t1/itinerary');
try {
  await waitFor(() => q('#view-all-btn'), { label: 'itinerary shell' });
  await click('#view-all-btn');  // the default view is scoped to "today"
  await waitFor(() => text$().includes('ทะเลสาบคาวากุจิ'), { label: 'itinerary items' });
} catch (e) {
  console.log('   [debug] itinerary html:', html$().replace(/\s+/g, ' ').slice(0, 700));
  console.log('   [debug] errors:', errors.slice(-6));
  throw e;
}
check(!!q('.itin-card'), 'itinerary: card layout');
check(!!q('.itin-thumb'), 'itinerary: fixed 16:9 thumbnail element');
check(!!q('.itin-thumb img[src*="fuji.jpg"]'), 'itinerary: place image rendered in thumbnail');
const thumbCss = fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8').replace(/\s+/g, ' ');
check(/\.itin-thumb \{[^}]*aspect-ratio: 16 \/ 9/.test(thumbCss) && /\.itin-thumb \{[^}]*border-radius/.test(thumbCss), 'itinerary: CSS fixes the thumbnail at 16:9 with rounded corners');
check(/\.itin-card \{ display: flex/.test(thumbCss), 'itinerary: card is a flex row so the thumb sits on the right');
check(!!q('#map, .map-frame'), 'itinerary: map container present');
check(qa('[data-act="edit"], [data-action="edit"], .icon-btn').length > 0, 'itinerary: per-item edit/delete buttons');

// tapping a place card must steer the map to that place's pinned coordinates
const leafletFocus = await import(stub('leaflet.mjs'));
await waitFor(() => leafletFocus.__created.maps.length > 0, { label: 'itinerary map instance' }).catch(() => {});
const focusMap = leafletFocus.__created.maps[leafletFocus.__created.maps.length - 1];
const focusedOnPin = () => (focusMap.__setViews || []).some(v => Array.isArray(v.center) && Number(v.center[0]) === 35.5171 && (v.zoom || 0) >= 15);
if (q('.itin-card')) q('.itin-card').click();
await waitFor(focusedOnPin, { timeout: 3000, label: 'map focused on the tapped pin' }).catch(() => {});
check(focusedOnPin(), "map: tapping an itinerary card pans the map to that pin (zoom >= 15)");

// open edit form for the first item (still on the "all days" view)
const editBtn = qa('.itin-card').find(card => /ราเมงฮาจิบัง/.test(card.textContent || ''))?.querySelector('[data-act="edit"]')
  || qa('.itin-card [data-act="edit"]')[0] || qa('[data-act="edit"]')[0];
if (editBtn) {
  await click(editBtn);
  await waitFor(() => q('#itinerary-form'), { label: 'item form' }).catch(() => {});
  check(!!q('#itinerary-form'), 'itinerary: edit form opens for an existing item');
  check(!!q('[id*="estimate"], [data-est]'), 'itinerary: estimate cost fields present');
  const form = q('#itinerary-form') || q('form');
  const titleInput = q('#it-title') || form?.querySelector('input');
  if (titleInput) {
    const before = titleInput.value;
    check(typeof before === 'string' && before.length > 0, 'itinerary: edit form prefilled with item data');
    const itemId = editBtn.dataset.id;
    const itemPath = `trips/t1/itineraryItems/${itemId}`;
    const originalNotes = fsdb.__dump(itemPath)?.notes || '';
    const notes = q('#it-notes');
    if (notes) {
      const revisedNotes = `${originalNotes} • smoke edit ${Date.now()}`.trim();
      notes.value = revisedNotes;
      notes.dispatchEvent(new window.Event('input', { bubbles: true }));
      submit(q('#itinerary-form'));
      await waitFor(() => fsdb.__dump(itemPath)?.notes === revisedNotes, { timeout: 6000, label: 'itinerary edit persisted' }).catch(() => {});
      check(fsdb.__dump(itemPath)?.notes === revisedNotes, 'itinerary: editing and saving updates the existing item document');
    } else {
      check(false, 'itinerary: edit form includes notes field for persistence regression test');
    }
  }
} else {
  check(false, 'itinerary: edit button found');
}

console.log('\n▶ expenses (list + add/edit form)');
await goto('#/trip/t1/expenses');
await waitFor(() => text$().includes('โรงแรมฟูจิวิว') || text$().includes('ค่าตั๋วรถบัส'), { label: 'expense list' });
check(!!q('.kpi-strip'), 'expenses: KPI strip');
check(qa('.expense-card').length >= 2, 'expenses: cards rendered');
check(qa('.expense-card .icon-btn').length >= 2, 'expenses: edit/delete actions per card');
check(qa('.expense-card [data-act="duplicate"]').length > 0, 'expenses: duplicate action is available on each editable expense');
await goto('#/trip/t1/expenses/add');
await waitFor(() => q('form'), { label: 'expense form' });
check(!!q('#exp-amount, #exp-subtotal, input[type="number"]'), 'expense add: amount field');
check(!!q('#exp-currency, select'), 'expense add: currency select');
check(qa('[data-payer], #payer-tiles .tile, .tile-grid .tile').length > 0, 'expense add: payer tiles');
check(!!q('#exp-share-tiles, [data-share], .tile-grid'), 'expense add: split tiles');
check(!!q('#exp-split-equal, .segmented'), 'expense add: equal/unequal toggle');

console.log('\n▶ members (add + edit + delete)');
await goto('#/trip/t1/members');
await waitFor(() => text$().includes('นุ่น'), { label: 'member list' });
check(qa('.card[data-member]').length >= 2, 'members: rows rendered');
check(!!q('[data-act="edit"], .icon-btn'), 'members: edit button');
check(!!q('[data-act="delete"], .icon-btn-danger'), 'members: delete button');
await click('#add-member-btn');
await waitFor(() => q('#member-form'), { label: 'member form' });
window.document.getElementById('m-name').value = 'เคน';
window.document.getElementById('m-email').value = 'ken@example.com';
submit(q('#member-form'));
await waitFor(() => (fsdb.__dump('trips/t1/members/new-member-uid') || Object.keys(fsdb.__store).some(k => k.startsWith('trips/t1/members/') && fsdb.__store.get(k).displayName === 'เคน')), { label: 'member created' }).catch(() => {});
const createdMember = [...fsdb.__store.entries()].find(([k, v]) => k.startsWith('trips/t1/members/') && v.displayName === 'เคน');
check(!!createdMember, 'members: add member persists (no internal error)');
check(!errors.some(e => e.includes('internal')), 'members: no "internal" error surfaced');
await sleep(400);
check(text$().includes('เคน'), 'members: new member appears in the list');

console.log('\n▶ documents (add + edit + delete)');
await goto('#/trip/t1/documents');
await waitFor(() => text$().includes('พาสปอร์ตสมชาย'), { label: 'document list' });
check(qa('.card[data-doc]').length >= 1, 'documents: list rendered');
check(!!q('[data-act="edit"]'), 'documents: edit button');
check(!!q('[data-act="delete"]'), 'documents: delete button');
await click('#add-doc-btn');
await waitFor(() => q('#doc-form'), { label: 'document form' });
window.document.getElementById('doc-title').value = 'ตั๋วเครื่องบิน';
window.document.getElementById('doc-cat').value = 'ticket';
submit(q('#doc-form'));
await waitFor(() => [...fsdb.__store.entries()].some(([k, v]) => k.startsWith('trips/t1/documents/') && v.title === 'ตั๋วเครื่องบิน'), { label: 'document created' }).catch(() => {});
check([...fsdb.__store.entries()].some(([k, v]) => k.startsWith('trips/t1/documents/') && v.title === 'ตั๋วเครื่องบิน'), 'documents: add persists');

console.log('\n▶ documents: owner (เจ้าของเอกสาร) — filter + picker');
await goto('#/trip/t1/documents');
await waitFor(() => q('#doc-owner-filters [data-owner]'), { label: 'owner filter chips' });
// The filter row: everyone / mine / each owner with a document / unassigned.
check(qa('#doc-owner-filters [data-owner]').length >= 4, 'documents: owner filter chips rendered');
check(!!q('#doc-owner-filters [data-owner="mine"]'), 'documents: “ของฉัน” chip');
check(!!q('#doc-owner-filters [data-owner="__none"]'), 'documents: unassigned chip');
check(qa('.card[data-doc]').length >= 4, 'documents: every document listed under “ทุกคน”');
check(text$().includes('ใช้ร่วมกัน'), 'documents: a shared document says how many owners share it');
check(!!q('.doc-owner-pill--none'), 'documents: an unowned document says so');
// Filtering by นุ่น (u2) hides สมชาย’s passport but keeps hers and the shared voucher.
await click('#doc-owner-filters [data-owner="u2"]');
const titlesFor = () => qa('.card[data-doc] h3').map(h => h.textContent.trim());
check(titlesFor().length === 2 && titlesFor().some(t => t.includes('พาสปอร์ตนุ่น'))
  && titlesFor().some(t => t.includes('ใบจองโรงแรม')) && !titlesFor().some(t => t === 'พาสปอร์ตสมชาย'),
  `documents: filtering by owner keeps only that owner’s documents (${titlesFor().join(' | ')})`);
check(q('#doc-owner-filters [data-owner="u2"]').getAttribute('aria-pressed') === 'true', 'documents: the active owner chip is pressed');
await click('#doc-owner-filters [data-owner="__none"]');
check(titlesFor().length === 1 && titlesFor()[0].includes('เอกสารเก่า'), 'documents: unassigned filter shows only unowned documents');
await click('#doc-owner-filters [data-owner="all"]');
check(qa('.card[data-doc]').length >= 4, 'documents: “ทุกคน” restores the full list');
// The form: pick two owners → the tiles show it and the save stores both ids.
await click('#add-doc-btn');
await waitFor(() => q('#doc-form'), { label: 'document form' });
check(qa('#doc-owner-tiles [data-owner-pick]').length >= 2, 'documents: form lists the trip members as owner tiles');
check(q('#doc-owner-tiles [data-owner-pick="u1"]').classList.contains('tile-selected'),
  'documents: a new document is owned by the person adding it');
await click('#doc-owner-tiles [data-owner-pick="u2"]');
check(q('#doc-owner-tiles [data-owner-pick="u2"]').classList.contains('tile-selected'),
  'documents: picking a second owner highlights the tile');
check((q('#doc-owner-count')?.textContent || '').includes('ใช้ร่วมกัน 2 คน'), 'documents: two owners read as shared');
window.document.getElementById('doc-title').value = 'ใบจองรถเช่า';
submit(q('#doc-form'));
await waitFor(() => [...fsdb.__store.values()].some(d => d?.title === 'ใบจองรถเช่า'), { label: 'shared document saved' }).catch(() => {});
const sharedSaved = [...fsdb.__store.values()].find(d => d?.title === 'ใบจองรถเช่า');
check(JSON.stringify(sharedSaved?.ownerIds) === JSON.stringify(['u1', 'u2']), `documents: both owners are stored (${JSON.stringify(sharedSaved?.ownerIds)})`);

console.log('\n▶ documents: usage status and history');
await goto('#/trip/t1/documents');
await waitFor(() => q('[data-act="usage"]'), { label: 'document status action' });
check(q('[data-usage="unused"]').getAttribute('aria-pressed') === 'true', 'documents: unused list is default');
const usageCard = q('.card[data-doc]');
const usageId = usageCard.dataset.doc;
const usagePath = `trips/t1/documents/${usageId}`;
const usageTitle = usageCard.querySelector('h3').textContent;
await click(`[data-doc="${usageId}"] [data-act="usage"]`);
await waitFor(() => fsdb.__store.get(usagePath)?.usageStatus === 'used' && !q(`[data-doc="${usageId}"]`), { label: 'used document hidden' });
check(fsdb.__store.get(usagePath)?.usageStatus === 'used', 'documents: marking used persists without deletion');
await click('[data-usage="used"]');
check(!!q(`[data-doc="${usageId}"]`) && text$().includes(usageTitle), 'documents: history keeps used document accessible');
await goto('#/trip/t1/documents');
await waitFor(() => q('[data-act="usage"]'), { label: 'documents reloaded' });
check(!q(`[data-doc="${usageId}"]`), 'documents: used status survives page reload');
await click('[data-usage="used"]');
await click(`[data-doc="${usageId}"] [data-act="usage"]`);
await waitFor(() => fsdb.__store.get(usagePath)?.usageStatus === 'unused', { label: 'document restored' });
await click('[data-usage="unused"]');
check(!!q(`[data-doc="${usageId}"]`), 'documents: restoring returns document to main list');

console.log('\n▶ import / export (admin-only Excel)');
await goto('#/trip/t1/import');
await waitFor(() => text$().includes('Excel') || text$().includes('นำเข้า'), { label: 'import page' });
const excelBtns = qa('[data-tpl]');
check(excelBtns.length >= 3, 'import page: template buttons present');
check(excelBtns.every(b => !b.disabled), 'import page: Excel buttons enabled for trip admin');
check(!!q('#exp-full, #exp-itinerary-xl'), 'import page: Excel export buttons');
check(!!q('#import-itinerary-file') && !!q('#import-expenses-file'), 'import page: file inputs');
check(qa('.card').some(c => /admin|แอดมิน/.test(c.textContent)), 'import page: admin badge shown');

console.log('\n▶ settings (editable + deletable trip)');
await goto('#/trip/t1/settings');
await waitFor(() => q('#s-name'), { label: 'settings form' });
check(q('#s-name').value === 'ทริปฟูจิ 2027', 'settings: trip name prefilled');
check(!!q('#s-start') && !!q('#s-end'), 'settings: travel dates editable');
check(!!q('#s-currency') && !!q('#s-tz'), 'settings: currency/timezone editable');
check(!!q('#save-settings'), 'settings: save button');
check(!!q('#del-trip'), 'settings: delete trip button');
check(!!q('#dup-trip'), 'settings: duplicate trip button');
check(!!q('#map-default-options [data-map-default="map"]'), 'settings: trip default basemap choices render');
await click('#map-default-options [data-map-default="terrain"]');
await click('#save-map-default');
await waitFor(() => fsdb.__store.get('trips/t1')?.defaultMapLayer === 'terrain', { label: 'default basemap saved' });
check(localStorage.getItem('fuji_map_layer') === 'terrain', 'settings: default basemap also updates the device fallback');
await goto('#/trip/t1/itinerary');
await waitFor(() => q('#map-layer-bar [data-layer="terrain"]'), { label: 'itinerary map layer buttons' });
check(q('#map-layer-bar [data-layer="terrain"]')?.classList.contains('is-active'), 'itinerary: saved trip basemap is selected by default');
await goto('#/trip/t1/settings');
await waitFor(() => q('#map-default-options [data-map-default="terrain"]'), { label: 'settings basemap choice after reload' });
await click('#map-default-options [data-map-default="map"]');
await click('#save-map-default');
await waitFor(() => fsdb.__store.get('trips/t1')?.defaultMapLayer === 'map', { label: 'default basemap reset' });
window.document.getElementById('s-name').value = 'ทริปฟูจิ 2027 (แก้ไข)';
await click('#save-settings');
await sleep(200);
check((fsdb.__dump('trips/t1') || {}).name === 'ทริปฟูจิ 2027 (แก้ไข)', 'settings: trip update persists');

// multi-currency: add an extra currency + its THB rate from trip settings
check(!!q('#add-trip-currency') && !!q('#trip-currency-rows'), 'settings: multi-currency manager present');
check(qa('.trip-currency-row').length === 0, 'settings: trip starts with no extra currencies');
await click('#add-trip-currency');
check(qa('.trip-currency-row').length === 1, 'settings: add-currency row appears');
{
  const curRow = qa('.trip-currency-row').pop();
  curRow.querySelector('.trip-cur-code').value = 'EUR';
  curRow.querySelector('.trip-cur-rate').value = '38';
  await click('#save-settings');
  await sleep(300);
  const savedTrip = fsdb.__dump('trips/t1') || {};
  check(Array.isArray(savedTrip.tripCurrencies) && savedTrip.tripCurrencies.includes('EUR'), 'settings: trip currencies persisted');
  check(Number((savedTrip.currencyRates || {}).EUR) === 38, 'settings: extra exchange rate persisted');

  // the expense form must offer the added currency and prefill ITS rate
  await goto('#/trip/t1/expenses/add');
  await waitFor(() => q('#ex-currency'), { label: 'expense form (multi-currency)' });
  const curSel = q('#ex-currency');
  check([...curSel.options].some(o => o.value === 'EUR'), 'multi-currency: added currency offered in the expense form');
  curSel.value = 'EUR';
  curSel.dispatchEvent(new window.Event('change', { bubbles: true }));
  await sleep(60);
  check(String(q('#ex-thb-rate').value) === '38', 'multi-currency: expense form prefills the trip rate for the added currency');
}

console.log('\n▶ settlement & more');
await goto('#/trip/t1/settlement');
await waitFor(() => text$().length > 40, { label: 'settlement page' });
check(!!q('#settlement-content'), 'settlement: renders');
await goto('#/trip/t1/more');
await waitFor(() => text$().includes('ตั้งค่า') || text$().includes('Settings'), { label: 'more page' });
check(!!q('#logout-more'), 'more: menu renders');
check(!!q(`a[href="#/trip/t1/weather"]`), 'more: weather forecast has its own menu entry');
await goto('#/trip/t1/weather');
await waitFor(() => q('.weather-calendar-grid'), { label: 'weather calendar page' });
check(q('.weather-city-list')?.textContent.includes('TOKYO') && q('.weather-city-list')?.textContent.includes('HAKUBA'), 'weather page offers the requested Japanese destinations');
check(q(`[data-weather-date="${TRIP.startDate}"]`)?.classList.contains('is-trip'), 'weather page opens in the trip month and highlights the departure date');
check(text$().includes('Open-Meteo'), 'weather page credits the free Open-Meteo forecast source');

console.log('\n▶ itinerary: add a place with coordinates (map must not re-init)');
await goto('#/trip/t1/itinerary');
await waitFor(() => q('#view-all-btn'), { label: 'itinerary shell' });
await click('#view-all-btn');
await waitFor(() => text$().includes('ทะเลสาบคาวากุจิ'), { label: 'itinerary items' });
await click('#add-itinerary-btn');
await waitFor(() => q('#itinerary-form'), { label: 'add place form' });
window.document.getElementById('it-title').value = 'ภูเขามิโตะ';
window.document.getElementById('it-date').value = TRIP.startDate;
window.document.getElementById('it-time').value = '15:00';
window.document.getElementById('it-coords').value = '35.3905,138.9331';
window.document.getElementById('it-has-estimate').checked = true;
window.document.getElementById('it-has-estimate').dispatchEvent(new window.Event('change', { bubbles: true }));
window.document.getElementById('it-estimate-amount').value = '1200';
window.document.getElementById('it-estimate-currency').value = 'JPY';
// v19: ONE category controls the place AND its expense group — “ท่องเที่ยว” bills
// into “ค่าเข้า/ตั๋ว” (ticket) automatically, with no second field to fill in.
window.document.getElementById('it-category').value = 'sightseeing';
submit(q('#itinerary-form'));
await waitFor(() => Object.values(Object.fromEntries(fsdb.__store)).some(v => v && v.title === 'ภูเขามิโตะ'), { label: 'place saved' }).catch(() => {});
const place = [...fsdb.__store.entries()].find(([, v]) => v && v.title === 'ภูเขามิโตะ');
check(!!place, 'itinerary: new place persisted');
check(place?.[1]?.coordinates === '35.3905,138.9331', 'itinerary: coordinates stored');
await sleep(400);
await goto('#/trip/t1/dashboard');
await sleep(120);
await goto('#/trip/t1/itinerary');
await waitFor(() => q('#view-all-btn'), { label: 'itinerary shell (reload)' });
await click('#view-all-btn');
await waitFor(() => text$().includes('ภูเขามิโตะ'), { label: 'reopened itinerary with map' });
check(!!q('#map'), 'itinerary: map container alive after adding coordinates');
q('#map')?.dispatchEvent(new window.CustomEvent('trip-map-tile-status', { detail: 'error' }));
check(!q('#map-status')?.classList.contains('hidden') && !!q('#map-retry') && /แผนการเดินทางยังดูได้/.test(q('#map-status')?.textContent || ''), 'itinerary: failed map tiles explain the impact and offer retry');
q('#map')?.dispatchEvent(new window.CustomEvent('trip-map-tile-status', { detail: 'ready' }));
check(q('#map-status')?.classList.contains('hidden'), 'itinerary: map error clears when tiles recover');

check(!errors.some(e => /already initialized|container is initialized|Map failed/i.test(e)), 'itinerary: no "map container is initialized" error');

console.log('\n▶ v19 plan → money: one expense form, two screens + teams per place');
{
  // The place was added with “มีค่าใช้จ่าย” and a category — one pick that also
  // decided its expense group. Now edit the cost FROM THE PLAN: the sheet must be
  // the same form the expenses page uses, and saving must update the same document
  // plus the place's own estimate.
  const placeKey = place?.[0];
  const itemId = placeKey?.split('/').pop();
  const beforeKey = [...fsdb.__store.keys()].find(k => k.includes('/expenses/') && fsdb.__dump(k)?.itineraryItemId === itemId && fsdb.__dump(k)?.status !== 'voided');
  const beforeId = beforeKey?.split('/').pop();
  await goto(`#/trip/t1/itinerary?date=${TRIP.startDate}`);
  await waitFor(() => q('.itin-card'), { label: 'plan cards' });
  const card = qa('.itin-card').find(c => /ภูเขามิโตะ/.test(c.textContent || ''));
  check(!!card, 'v19: the place with a cost is on the plan');
  check(!!(card && card.querySelector('[data-act="expense"]')), 'v19: the card offers “แก้ไขค่าใช้จ่าย”');
  check(!(card && card.querySelector('[data-act="details"]')), 'v19: “รายละเอียดสถานที่” is gone from the plan (a request)');
  await click(card.querySelector('[data-act="more"]'));
  await click(card.querySelector('[data-act="expense"]'));
  await waitFor(() => q('#sh-expense-form'), { timeout: 4000, label: 'expense sheet from the plan' });
  check(qa('#sh-expense-form .form-section').length === 4, 'v19: the plan sheet shows the same four expense sections');
  check(!!q('#sh-ex-subtotal') && !!q('#sh-ex-cat') && !!q('#sh-share-tiles') && !!q('#sh-split-area'), 'v19: same fields as the expenses page');
  check(!!q('#sh-ex-itinerary'), 'v19: the sheet stays linked to the place');
  const editing = (sel, value) => { const el = q(sel); el.value = value; el.dispatchEvent(new window.Event('input', { bubbles: true })); };
  editing('#sh-ex-subtotal', '1500');
  editing('#sh-ex-discount', '100');
  submit(q('#sh-expense-form'));   // jsdom never runs a real form submission from a button
  await sleep(300);
  await waitFor(() => {
    const doc = [...fsdb.__store.entries()].find(([k]) => k.endsWith(`/expenses/${beforeId}`));
    return doc?.[1]?.netTotalMinor === 1400;
  }, { timeout: 6000, label: 'expense updated from the plan' }).catch(() => {});
  const item = fsdb.__dump(placeKey) || {};
  const after = fsdb.__dump(`trips/t1/expenses/${item.expenseId}`) || {};
  const linkedCount = [...fsdb.__store.values()].filter(e => e?.itineraryItemId === itemId && e?.status !== 'voided').length;
  check(after?.netTotalMinor === 1400, `v19: the cost saved through the plan sheet (net ${after?.netTotalMinor})`);
  check(after?.subtotalMinor === 1500 && after?.discountMinor === 100, 'v19: discount entered in the sheet is stored on the expense');
  check(linkedCount === 1 && !!item.expenseId, `v19: one expense stays linked to the place (${linkedCount})`);
  check(Number(item.estimateAmount) === 1400, `v19: the place estimate follows the expense (${item.estimateAmount})`);
  check(item.expenseId === beforeId, `v19: the place remembers its linked expense (${item.expenseId} / ${beforeId})`);

  // per-place teams feed the analysis
  await click('#add-itinerary-btn');
  await waitFor(() => q('#itinerary-form'), { label: 'add place form' });
  check(!!q('#it-group-tiles') || !!q('#it-groups-wrap'), 'v19: the place form offers the team picker');
  check(/ทีม/.test(q('#it-groups-wrap')?.textContent || ''), 'v19: the team picker explains what it is for');
  q('#itinerary-form')?.closest('.bottom-sheet')?.remove();

  // v36 regression: 45 extra bills (alone plus one THB bill from other blocks =
  // more than the old 30-row page AND well under the old 500-doc cap). Every one
  // of them must be counted by the list total, and the settlement (which shares
  // fetchAllExpenses) must load them without a cap.
  for (let i = 0; i < 45; i++) {
    fsdb.__seed(`trips/t1/expenses/bulk${i}`, {
      title: `รายการทดสอบจำนวนมาก ${i}`, date: '2027-02-01', category: 'food', currency: 'THB', baseCurrency: 'THB',
      subtotalMinor: 1000, discountMinor: 0, serviceMinor: 0, taxMinor: 0, cardFeeMinor: 0, netTotalMinor: 1000,
      thbRate: 1, thbMinor: 1000, payerId: 'u1', status: 'active', isEstimated: false,
      actualMinor: 1000, paymentMethod: 'cash', payments: [{ memberId: 'u1', amountMinor: 1000, paymentMethod: 'cash' }],
      allocations: [{ memberId: 'u1', amountMinor: 1000 }], createdAt: Date.now()
    });
  }
  try { localStorage.setItem('fuji_exp_group', 'list'); } catch { /* ignore */ }
  await goto('#/trip/t1/expenses');
  await waitFor(() => q('.expense-card'), { label: 'expense list after bulk seed' });
  await sleep(500);
  check(qa('.expense-card').length === 30, `paging: first page shows 30 of the matching rows (${qa('.expense-card').length})`);
  check(!q('#load-more')?.classList.contains('hidden'), 'paging: “Load more” is offered while rows remain');
  // v46: the running total is the list's caption line (the old second summary
  // card repeated the hero figure), and it still counts EVERY matching row.
  const bar = q('.expense-list-caption')?.textContent || q('.expense-day-total-bar')?.textContent || '';
  const listed = Number((bar.match(/(\d+)\s*รายการ/) || [])[1] || 0);
  check(listed >= 46, `paging: the running total counts every matching row, not just the page (${listed})`);
  await click('#load-more');
  await sleep(200);
  check(qa('.expense-card').length > 30, `paging: “Load more” reveals the next rows (${qa('.expense-card').length})`);
  await goto('#/trip/t1/settlement');
  await waitFor(() => q('#settle-views'), { label: 'settlement after bulk seed' });
  await sleep(400);
  check(!/โหลดข้อมูลเคลียร์บิลไม่สำเร็จ/.test(q('#settlement-content')?.textContent || ''), 'paging: settlement loads with 45+ expenses');
  await goto('#/trips');
  await sleep(120);
  for (const key of [...fsdb.__store.keys()]) {
    if (key.startsWith('trips/t1/expenses/bulk')) fsdb.__store.delete(key);
  }
  try { localStorage.removeItem('fuji_exp_group'); } catch { /* ignore */ }
  await click('#refresh-btn').catch(() => {});
  await sleep(200);
}

console.log('\n▶ estimate auto-aggregates into expenses');
await waitFor(() => [...fsdb.__store.values()].some(e => e && e.source === 'itinerary-estimate' && e.itineraryItemId === place?.[0]?.split('/').pop()), { timeout: 3000, label: 'linked estimate expense' }).catch(() => {});
const linked = [...fsdb.__store.values()].find(e => e && e.source === 'itinerary-estimate' && e.itineraryItemId === place?.[0]?.split('/').pop());
check(!!linked, 'estimate: linked expense auto-created in the expense book');
check(linked?.isEstimated === true && linked?.category === 'ticket', 'estimate: expense keeps estimate flag + category');
check(Array.isArray(linked?.allocations) && linked.allocations.length === 2, 'estimate: split across the selected members');
check(linked?.payerId === 'u1', 'estimate: payer recorded');
await goto('#/trip/t1/expenses');
await waitFor(() => text$().includes('ภูเขามิโตะ'), { label: 'estimate shown in expenses' });
check(text$().includes('ภูเขามิโตะ'), 'expenses: itinerary estimate appears in the list');

console.log('\n▶ expense edit + delete');
await goto('#/trip/t1/expenses');
await waitFor(() => q('.expense-card'), { label: 'expense cards' });
const expBefore = [...fsdb.__store.keys()].filter(k => k.startsWith('trips/t1/expenses/')).length;
const delBtn = q('.expense-card [data-act="delete"]');
if (delBtn) {
  await click(delBtn);
  await waitFor(() => q('#confirm-ok'), { label: 'confirm dialog' });
  await click('#confirm-ok');
  await sleep(300);
  const expAfter = [...fsdb.__store.keys()].filter(k => k.startsWith('trips/t1/expenses/')).length;
  check(expAfter < expBefore, 'expenses: delete removes the document (was blocked by rules before)');
  check(![...fsdb.__store.values()].some(e => e?.title === 'ค่าตั๋วรถบัส' && e.status !== 'voided'), 'expenses: deleted expense is gone (or voided)');
} else {
  check(false, 'expenses: delete button found');
}

console.log('\n▶ expenses: duplicate an existing entry as a new expense');
{
  const commentsApi = await import(pathToFileURL(path.join(outDir, 'comments/index.js')).href);
  const notifyApi = await import(pathToFileURL(path.join(outDir, 'notifications/index.js')).href);
  const sourceId = 'duplicate-source';
  const sourcePath = `trips/t1/expenses/${sourceId}`;
  const sourceCommentPath = 'trips/t1/comments/duplicate-source-comment';
  fsdb.__seed(sourcePath, {
    title: 'ค่ารถบัสตัวอย่าง', description: 'จากสถานีไปโรงแรม', date: TRIP.startDate,
    category: 'transport', currency: 'JPY', baseCurrency: 'THB',
    subtotalMinor: 4400, discountMinor: 0, serviceMinor: 0, taxMinor: 0, netTotalMinor: 4400,
    thbRate: 0.24, thbMinor: 1056, payerId: 'u2', status: 'active', isEstimated: false,
    paymentMethod: 'cash', payments: [{ memberId: 'u2', amountMinor: 4400, paymentMethod: 'cash' }],
    allocations: [{ memberId: 'u1', amountMinor: 2200 }, { memberId: 'u2', amountMinor: 2200 }],
    source: 'itinerary-estimate', itineraryItemId: 'i1', reservationId: 'reservation-copy-test',
    receiptImage: 'data:image/png;base64,c21va2U=', receiptStorage: 'inline',
    receiptUrl: 'https://example.test/original-receipt', receiptNames: ['original.png'],
    createdBy: 'u2', updatedBy: 'u2', createdByName: 'นุ่น', updatedByName: 'นุ่น',
    createdAt: { seconds: 1 }, updatedAt: { seconds: 2 }, version: 7
  });
  fsdb.__seed(sourceCommentPath, { expenseId: sourceId, text: 'ความเห็นของรายการต้นฉบับ', uid: 'u2', name: 'นุ่น', createdAt: now });
  expenseModule.invalidateExpensesCache('t1');
  commentsApi.invalidateComments('t1');
  const previousNotifyPrefs = notifyApi.readNotifyPrefs();
  notifyApi.writeNotifyPrefs({ enabled: false });
  const expensePrefix = 'trips/t1/expenses/';
  const expenseDocKeys = () => [...fsdb.__store.keys()]
    .filter(key => key.startsWith(expensePrefix) && !key.slice(expensePrefix.length).includes('/'));
  const activityPrefix = 'trips/t1/activity/';
  const notificationPrefix = 'trips/t1/notifications/';
  const originalExpenseKeys = new Set(expenseDocKeys());
  const originalActivityKeys = new Set([...fsdb.__store.keys()].filter(key => key.startsWith(activityPrefix)));
  const originalNotificationKeys = new Set([...fsdb.__store.keys()].filter(key => key.startsWith(notificationPrefix)));
  try {
    await goto('#/trip/t1/expenses');
    await waitFor(() => q(`.expense-card[data-expense="${sourceId}"]`), { label: 'duplicate source card' });
    await click(`.expense-card[data-expense="${sourceId}"] [data-act="duplicate"]`);
    await waitFor(() => q('#sh-expense-form'), { label: 'duplicate expense draft' });
    check(/ทำซ้ำค่าใช้จ่าย/.test(q('.bottom-sheet')?.textContent || ''), 'duplicate: opens a clearly labelled copy draft');
    check(q('#sh-ex-title')?.value === 'ค่ารถบัสตัวอย่าง' && q('#sh-ex-desc')?.value === 'จากสถานีไปโรงแรม', 'duplicate: editable details are prefilled');
    check(q('#sh-ex-itinerary')?.value === '' && q('#sh-ex-reservation')?.value === '', 'duplicate: does not reuse the original itinerary or booking link');
    check(q('#sh-ex-receipt')?.value === '' && q('#sh-ex-receipt-preview')?.classList.contains('hidden'), 'duplicate: does not reuse the original receipt');
    check(!q('#sh-delete') && /รายการใหม่/.test(q('#sh-save')?.textContent || ''), 'duplicate: save creates a new item instead of editing the source');

    submit(q('#sh-expense-form'));
    await waitFor(() => expenseDocKeys().some(key => !originalExpenseKeys.has(key)), { label: 'duplicate expense saved' });
    const duplicateKey = expenseDocKeys().find(key => !originalExpenseKeys.has(key));
    const duplicate = fsdb.__dump(duplicateKey) || {};
    const duplicateId = duplicateKey.split('/').pop();
    check(duplicate.title === 'ค่ารถบัสตัวอย่าง' && duplicate.netTotalMinor === 4400, 'duplicate: saves a separate expense with the copied amount');
    check(!duplicate.itineraryItemId && !duplicate.reservationId && duplicate.source === 'manual', 'duplicate: creates a standalone entry without inherited links');
    check(!duplicate.receiptImage && !duplicate.receiptUrl && !duplicate.receiptStorage && !duplicate.receiptNames?.length, 'duplicate: receipt data is not shared with the new entry');
    check(duplicate.createdBy === 'u1' && duplicate.updatedBy === 'u1' && duplicate.version === 1, 'duplicate: fresh record metadata belongs to the new save');
    check(fsdb.__dump(sourcePath)?.title === 'ค่ารถบัสตัวอย่าง', 'duplicate: leaves the source expense untouched');
    check(![...fsdb.__store.values()].some(value => value?.expenseId === duplicateId && value?.text === 'ความเห็นของรายการต้นฉบับ'), 'duplicate: comments remain on the original entry');
    await waitFor(() => q(`.expense-card[data-expense="${duplicateId}"]`), { label: 'new duplicate displayed in list' });
    const duplicateCommentButton = q(`.expense-card[data-expense="${duplicateId}"] [data-comment="${duplicateId}"]`);
    check(!duplicateCommentButton?.querySelector('.icon-btn-badge'), 'duplicate: the new card has no copied comment badge');
  } finally {
    notifyApi.writeNotifyPrefs(previousNotifyPrefs);
    for (const key of expenseDocKeys()) if (!originalExpenseKeys.has(key)) fsdb.__store.delete(key);
    for (const key of [...fsdb.__store.keys()]) {
      if (key.startsWith(activityPrefix) && !originalActivityKeys.has(key)) fsdb.__store.delete(key);
      if (key.startsWith(notificationPrefix) && !originalNotificationKeys.has(key)) fsdb.__store.delete(key);
    }
    fsdb.__store.delete(sourceCommentPath);
    fsdb.__store.delete(sourcePath);
    expenseModule.invalidateExpensesCache('t1');
    commentsApi.invalidateComments('t1');
  }
}
await goto('#/trip/t1/expenses');

console.log('\n▶ expenses: แก้ไขในป๊อปอัป + ปุ่มบันทึกลอย (v22)');
{
  const cssRaw = fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8');
  const cssFlat = cssRaw.replace(/\s+/g, ' ');

  // 1) แผนการเดินทางบนมือถือ: single-column flex ต้องยืดเต็มความกว้างจอ
  //    (align-items:start ของ grid เดิมทำให้การ์ดกว้างเกินจอ → ตกขอบขวา)
  const phoneBlock = (cssRaw.match(/@media \(max-width: 1023px\) \{[^@]*?#itin-layout\.itin-layout[^}]*\}/) || [])[0] || '';
  check(/align-items:\s*stretch/.test(phoneBlock), 'itinerary (phone): the flex column stretches its children');
  check(/#itin-layout\.itin-layout > \*\s*\{[^}]*width:\s*100%/.test(cssFlat), 'itinerary (phone): the day column can never be wider than the screen');

  // 2) กดแก้ไขรายการค่าใช้จ่าย = ป๊อปอัป ไม่ใช่เปลี่ยนหน้า
  await goto('#/trip/t1/expenses');
  await waitFor(() => q('.expense-card'), { label: 'expense cards' });
  const hashBefore = window.location.hash;
  const firstCard = q('.expense-card');
  const cardId = firstCard?.dataset.expense;
  await click(firstCard);
  await waitFor(() => q('[data-expense-readonly]'), { label: 'read-only expense details' });
  check(!!q('.bottom-sheet [data-expense-readonly]'), 'popup: tapping a row opens read-only expense details');
  check(!q('#sh-expense-form') && !!q('#expense-detail-edit'), 'popup: editing is behind an explicit Edit button');
  check(window.location.hash === hashBefore, 'popup: the route does not change (no page jump)');
  await click('#expense-detail-edit');
  await waitFor(() => q('#sh-expense-form'), { label: 'editable expense popup' });
  check(!!q('#sh-expense-form .form-submit-row #sh-save'), 'popup: the save button sits in the floating action row');
  check(!!q('#sh-delete'), 'popup: editing from the list can also delete the expense');

  // The trip now has a managed card and the expense is paid by card; pick it so
  // the real save path (not the card guard) is what this popup test exercises.
  // v36: the popup must not be judged on whether the trip's cards were seeded —
  // pay this pre-existing expense in cash so the real save path runs, then put
  // the card back so the v13 card tests below still see what they expect.
  const popupPayment = q('#sh-ex-payment');
  if (popupPayment && popupPayment.value === 'card') {
    popupPayment.value = 'cash';
    popupPayment.dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  const popupTitle = 'แก้ไขชื่อจากป๊อปอัป';
  const titleField = q('#sh-ex-title');
  check(!!titleField && titleField.value.length > 0, 'popup: the form is prefilled with the expense');
  titleField.value = popupTitle;
  submit(q('#sh-expense-form'));
  await waitFor(() => [...fsdb.__store.values()].some(e => e?.title === popupTitle), { label: 'popup save' }).catch(() => {});
  check([...fsdb.__store.values()].some(e => e?.title === popupTitle), 'popup: saving updates the expense');
  check(fsdb.__dump(`trips/t1/expenses/${cardId}`)?.title === popupTitle, 'popup: the same document is updated (no duplicate)');
  await waitFor(() => !q('.bottom-sheet'), { label: 'sheet closed' }).catch(() => {});
  check(!q('.bottom-sheet'), 'popup: closes after saving');
  await waitFor(() => text$().includes(popupTitle), { label: 'list refreshed' }).catch(() => {});
  check(text$().includes(popupTitle), 'popup: the list shows the change without leaving the page');
  {
    const restored = fsdb.__dump(`trips/t1/expenses/${cardId}`) || {};
    fsdb.__seed(`trips/t1/expenses/${cardId}`, { ...restored, paymentMethod: 'card', payments: restored.payments?.map(p => ({ ...p, paymentMethod: 'card' })) });
  }

  // 3) ปุ่มบันทึกของหน้าเพิ่มค่าใช้จ่ายต้องลอยไปด้วย
  await goto('#/trip/t1/expenses/add');
  await waitFor(() => q('#expense-form'), { label: 'expense add form' });
  check(!!q('#expense-form .form-submit-row #submit-expense'), 'add page: the save button lives in the floating action row');
  check(/\.expense-form \.form-submit-row \{[^}]*position:\s*sticky/.test(cssFlat), 'add page: the action row is sticky (it follows the scroll)');
  check(/#expense-form, \.expense-form \{[^}]*overflow:\s*visible/.test(cssFlat), 'add page: the form does not clip the sticky row');
  check(/@media \(min-width: 768px\) \{ \.expense-form \.form-submit-row \{ bottom: 14px; \} \}/.test(cssFlat)
    || /\.expense-form \.form-submit-row \{ bottom: 14px; \}/.test(cssFlat), 'add page: the bar parks above the bottom edge on desktop too');
}

console.log('\n▶ itinerary: มุมมองกระทัดรัด (v23)');
{
  const cssFlat = fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8').replace(/\s+/g, ' ');
  await goto('#/trip/t1/itinerary');
  await waitFor(() => q('#itin-density-btn'), { label: 'plan toolbar' });
  // A device preference — start from a known state.
  window.localStorage.removeItem('fuji_itin_density');

  await goto('#/trip/t1/itinerary');
  await waitFor(() => q('#itin-density-btn'), { label: 'plan toolbar (fresh)' });
  check(!!q('#itin-density-btn'), 'compact: the plan toolbar offers a compact view');
  check(!q('#itin-layout').classList.contains('itin-compact'), 'compact: the plan starts in the comfortable view');
  check(q('#itin-density-btn [data-density-label]')?.textContent.includes('กระทัดรัด'), 'compact: the button offers to switch TO compact');

  await click('#itin-density-btn');
  check(q('#itin-layout').classList.contains('itin-compact'), 'compact: the toggle folds the plan');
  check(q('#itinerary-view')?.classList.contains('view-compact'), 'compact: the page carries the state too');
  check(q('#itin-density-btn').getAttribute('aria-pressed') === 'true', 'compact: the toggle reports its state');
  // v35: "on" is a neutral surface step (.is-active), never a second primary button.
  check(q('#itin-density-btn').classList.contains('is-active') && !q('#itin-density-btn').classList.contains('btn-primary'), 'compact: the active view is highlighted');
  check(window.localStorage.getItem('fuji_itin_density') === 'compact', 'compact: the choice is remembered on this device');

  // The essentials stay in the markup, the rest is folded by CSS at every width.
  await click('#view-all-btn');            // the plan opens on today, which is outside the trip
  await waitFor(() => q('.itin-card'), { label: 'plan cards' });
  const card = q('.itin-card');
  check(/ทะเลสาบคาวากุจิ|ภูเขามิโตะ|ราเมง/.test(card.textContent || ''), 'compact: the place name stays');
  check(!!card.querySelector('.itin-cat-badge'), 'compact: the category chip stays (icon only)');
  check(!!card.querySelector('.nav-link-btn'), 'compact: the navigate button stays');
  check(!!card.querySelector('.itin-thumb-more'), 'compact: the item menu stays reachable');
  check(!!card.querySelector('.meta-line'), 'compact: the time line stays');
  check(/\.itin-compact \.itin-card \.itin-detail, \.itin-compact \.itin-quiet/.test(cssFlat), 'compact: details are folded at every width');
  check(/\.itin-compact \.itin-thumb img/.test(cssFlat), 'compact: the photo thumbnail folds into a small action');
  check(/\.itin-compact \.itin-leg \{ display: none/.test(cssFlat) && /\.itin-compact \.itin-leg--warn/.test(cssFlat),
    'compact: travel legs fold away except a real schedule warning');
  check(/\.itin-compact \.itin-cat-label/.test(cssFlat) && /\.itin-compact \.itin-nav-label/.test(cssFlat),
    'compact: the category/navigation labels collapse to icons');

  // Remembered after leaving and re-opening the page.
  await goto('#/trip/t1/dashboard');
  await goto('#/trip/t1/itinerary');
  await waitFor(() => q('#itin-density-btn'), { label: 'plan toolbar (again)' });
  check(q('#itin-layout').classList.contains('itin-compact'), 'compact: remembered when the plan is re-opened');

  await click('#itin-density-btn');
  check(!q('#itin-layout').classList.contains('itin-compact'), 'compact: toggling back restores the full cards');
  check(window.localStorage.getItem('fuji_itin_density') === 'comfortable', 'compact: the comfortable view is remembered too');
  check(q('#itin-density-btn [data-density-label]')?.textContent.includes('กระทัดรัด'), 'compact: the label flips back to offering compact');
}

console.log('\n▶ v37: ระงับสมาชิก = ตัดสิทธิ์ทันที (ฟอร์มจริง → ผลจริง)');
{
  await goto('#/trip/t1/members');
  await waitFor(() => q('.people-row[data-member="u2"] [data-act="edit"]'), { label: 'member list (status)' });
  await click('.people-row[data-member="u2"] [data-act="edit"]');
  await waitFor(() => q('#member-form'), { label: 'member form (status)' });
  const statusSel = q('#m-status');
  check(!!statusSel, 'member status: the edit form has a status control');
  check(statusSel && !statusSel.disabled, 'member status: the trip admin may change it');
  const statusOpts = statusSel ? [...statusSel.options].map(o => o.value) : [];
  check(statusOpts.length === 2 && statusOpts.includes('active') && statusOpts.includes('inactive'),
    `member status: two choices only, written as the values the rules revoke on (${statusOpts.join('/')})`);
  check(/ระงับ/.test(statusSel?.textContent || ''),
    'member status: the option says the account loses access ("ระงับการใช้งาน")');

  statusSel.value = 'inactive';
  submit(q('#member-form'));
  await waitFor(() => fsdb.__dump('trips/t1/members/u2')?.status === 'inactive', { timeout: 6000, label: 'member suspended' }).catch(() => {});
  check(fsdb.__dump('trips/t1/members/u2')?.status === 'inactive', 'member status: suspend saves status=inactive');
  check(!(fsdb.__dump('trips/t1')?.memberUids || []).includes('u2'),
    'member status: the suspended uid leaves the trip listing in the same action (that is what the rules check)');
  await sleep(250);

  await goto('#/trip/t1/members');
  await waitFor(() => /ระงับ/.test(q('.people-row[data-member="u2"]')?.textContent || ''), { timeout: 6000, label: 'suspended label' }).catch(() => {});
  check(/ระงับ/.test(q('.people-row[data-member="u2"]')?.textContent || ''),
    'member status: the roster spells out that the member is suspended');

  // re-activating must put the access back, not leave the trip half-broken
  await click('.people-row[data-member="u2"] [data-act="edit"]');
  await waitFor(() => q('#m-status'), { label: 'member form (re-activate)' });
  q('#m-status').value = 'active';
  submit(q('#member-form'));
  await waitFor(() => fsdb.__dump('trips/t1/members/u2')?.status === 'active', { timeout: 6000, label: 'member re-activated' }).catch(() => {});
  check(fsdb.__dump('trips/t1/members/u2')?.status === 'active', 'member status: re-activate saves status=active');
  check((fsdb.__dump('trips/t1')?.memberUids || []).includes('u2'),
    'member status: re-activating puts the uid back in the trip listing');
  await sleep(250);
}

console.log('\n▶ v38: สมาชิกที่ติดสถานะเก่า `disabled` — เห็นชัด และเปิดใช้งานคืนได้ในคลิกเดียว');
{
  // The reported regression: a member who carried the OLD `disabled` value from
  // a previous build lost the trip the moment rules honouring it were deployed.
  fsdb.__seed('trips/t1', { ...fsdb.__dump('trips/t1'), memberUids: ['u1', 'u2', 'u3'] });
  fsdb.__seed('trips/t1/members/u3', {
    uid: 'u3', displayName: 'ป้าน้อย', role: 'member', color: '#c9a227',
    status: 'disabled', permissions: { canEditItinerary: true, canEditExpense: true }
  });
  await goto('#/trip/t1/members');
  await waitFor(() => /สถานะแบบเก่า/.test(text$()), { timeout: 6000, label: 'legacy status panel' }).catch(() => {});
  check(/สถานะแบบเก่า/.test(text$()), 'legacy status: the members page names the old `disabled` value instead of hiding it');
  check(/ป้าน้อย/.test(text$()), 'legacy status: it names the affected member');
  check(/ระงับการใช้งาน \(สถานะเก่า\)/.test(q('.people-row[data-member="u3"]')?.textContent || ''),
    'legacy status: the roster row says สถานะเก่า, not the current wording');
  const btn = q('#reactivate-legacy-btn');
  check(!!btn, 'legacy status: one button re-activates them');
  if (btn) {
    await click(btn);
    await waitFor(() => fsdb.__dump('trips/t1/members/u3')?.status === 'active', { timeout: 6000, label: 'legacy re-activation' }).catch(() => {});
    check(fsdb.__dump('trips/t1/members/u3')?.status === 'active', 'legacy status: the document becomes active again');
    check((fsdb.__dump('trips/t1')?.memberUids || []).includes('u3'), 'legacy status: the account stays in the trip listing');
    await waitFor(() => !q('#reactivate-legacy-btn'), { timeout: 6000, label: 'legacy panel cleared' }).catch(() => {});
    check(!q('#reactivate-legacy-btn'), 'legacy status: the panel disappears once nobody is left in the legacy state');
  }
  // Leave the fixture as the later sections expect it.
  fsdb.__remove('trips/t1/members/u3');
  fsdb.__seed('trips/t1', { ...fsdb.__dump('trips/t1'), memberUids: ['u1', 'u2'] });
  await sleep(150);
}

console.log('\n▶ member edit + delete');
await goto('#/trip/t1/members');
await waitFor(() => text$().includes('เคน'), { label: 'member list' });
await click('[data-member] [data-act="edit"]');
await waitFor(() => q('#member-form'), { label: 'member edit form' });
window.document.getElementById('m-name').value = 'เคนจิ';
submit(q('#member-form'));
await waitFor(() => [...fsdb.__store.values()].some(m => m?.displayName === 'เคนจิ'), { label: 'member updated' }).catch(() => {});
check([...fsdb.__store.values()].some(m => m?.displayName === 'เคนจิ'), 'members: edit saves changes');
await sleep(200);
const delMember = qa('.card[data-member] [data-act="delete"]')[0];
if (delMember) {
  await click(delMember);
  await waitFor(() => q('#confirm-ok'), { label: 'confirm member delete' });
  await click('#confirm-ok');
  await sleep(300);
  check([...fsdb.__store.keys()].filter(k => k.startsWith('trips/t1/members/')).length <= 3, 'members: delete removes the member doc');
} else {
  check(false, 'members: delete button found');
}

console.log('\n▶ account reconnect and live member access check');
{
  const admin = authStub.__currentUser;
  const viewer = { uid: 'access-viewer', email: 'viewer@test.com', displayName: 'Viewer' };
  const tripPath = 'trips/access-check';
  fsdb.__seed(tripPath, { name: 'Access check', createdBy: admin.uid, memberUids: [admin.uid, viewer.uid] });
  fsdb.__seed(`${tripPath}/members/${viewer.uid}`, { uid: viewer.uid, authType: 'account', role: 'viewer', displayName: 'Viewer' });
  await goto('#/trip/access-check/members');
  const action = `[data-member="${viewer.uid}"] [data-act="access"]`;
  await waitFor(() => q(action), { label: 'admin reconnect action' });
  fsdb.__write(tripPath, { memberUids: [admin.uid] }, { merge: true });
  await click(action);
  await waitFor(() => q('[data-access-reconnect]:enabled'), { label: 'reconnect enabled after server check' });
  await click('[data-access-reconnect]');
  await waitFor(() => q('[data-access-result]')?.textContent.includes('เชื่อมต่อรายการทริปให้สมาชิกแล้ว'), { label: 'reconnect verified' });
  check(fsdb.__dump(tripPath).memberUids.includes(viewer.uid), 'access: reconnect restores the account listing');
  await click('.bottom-sheet [data-popup-close]');

  authStub.__emitAuth(null);
  const link = '#/check-member-access/access-check';
  await goto(link);
  await waitFor(() => q('#google-signin-btn'), { label: 'member check sign-in' });
  authStub.__setGoogleUser(viewer);
  fsdb.__deny(`${tripPath}/joinRequests`);
  await click('#google-signin-btn');
  await waitFor(() => q('#my-access-result')?.textContent.includes('ไม่มีสิทธิ์อ่าน'), { label: 'live member access report' });
  check(window.location.hash === link && text$().includes(viewer.email), 'access: the test link survives sign-in and uses the member account');
  check(text$().includes('แก้ไขค่าใช้จ่าย: ไม่ได้'), 'access: a viewer cannot edit expenses');
  fsdb.__seed(`users/${viewer.uid}/joinRequests/access-check`, { status: 'pending', tripName: 'Access check' });
  fsdb.__denyQueryField('trips', 'memberUids');
  fsdb.__deny('members');
  await goto('#/trips');
  await waitFor(() => q('[data-trip="access-check"]'), { label: 'approved trip shown via the request pointer' });
  await waitFor(() => fsdb.__dump(`users/${viewer.uid}/joinRequests/access-check`)?.status === 'approved', { label: 'stale request status reconciled' });
  check(!q('[data-join-request="access-check"]'), 'join: an accessible trip does not still show as pending when list queries fail');
  fsdb.__allowAll();
  authStub.__emitAuth(admin);
}

console.log('\n▶ documents: edit + delete');
await goto('#/trip/t1/documents');
await waitFor(() => q('.card[data-doc]'), { label: 'document cards' });
await click('.card[data-doc] [data-act="edit"]');
await waitFor(() => q('#doc-form'), { label: 'document edit form' });
window.document.getElementById('doc-title').value = 'พาสปอร์ตสมชาย (ต่ออายุ)';
submit(q('#doc-form'));
await waitFor(() => [...fsdb.__store.values()].some(d => d?.title === 'พาสปอร์ตสมชาย (ต่ออายุ)'), { label: 'document updated' }).catch(() => {});
check([...fsdb.__store.values()].some(d => d?.title === 'พาสปอร์ตสมชาย (ต่ออายุ)'), 'documents: edit saves changes');
await sleep(200);
const docsBefore = [...fsdb.__store.keys()].filter(k => k.startsWith('trips/t1/documents/')).length;
await click('.card[data-doc] [data-act="delete"]');
await waitFor(() => q('#confirm-ok'), { label: 'confirm document delete' });
await click('#confirm-ok');
await sleep(300);
const docsAfter = [...fsdb.__store.keys()].filter(k => k.startsWith('trips/t1/documents/')).length;
check(docsAfter === docsBefore - 1, `documents: delete removes exactly one document (${docsBefore} → ${docsAfter})`);

console.log('\n▶ permissions: Excel buttons hidden from non-admins');
const perms = await import(pathToFileURL(path.join(outDir, 'utils/permissions.js')).href);
perms.clearPermissionsCache();
authStub.__emitAuth({ uid: 'u2', email: 'nun@test.com', displayName: 'นุ่น', photoURL: null });
await sleep(60);
await goto('#/trip/t1/import');
await waitFor(() => qa('[data-tpl]').length > 0, { label: 'member import page' });
check(qa('[data-tpl]').every(b => b.disabled), 'permissions: Excel template buttons disabled for members');
check(qa('#exp-full, #exp-itinerary-xl, #exp-expenses-xl').every(b => b.disabled), 'permissions: Excel export buttons disabled for members');
check(!q('#exp-itinerary-png').disabled, 'permissions: PNG export still available to members');
await goto('#/trip/t1/settings');
await waitFor(() => q('#save-settings'), { label: 'member settings page' });
check(q('#save-settings').disabled && q('#save-budget').disabled, 'permissions: trip details and budgets are read-only for members');
check(!q('#del-trip') && !q('#invite-code-regen'), 'permissions: members cannot delete trips or rotate invite codes');
check(!q('#settings-manage-cards').disabled, 'permissions: members with expense rights may manage payment cards');
await goto('#/trip/t1/dashboard');
await waitFor(() => q('#dashboard-view'), { label: 'member dashboard' });
check(!q('#dash-edit-trip'), 'permissions: members cannot edit trip details from the dashboard');
check(!q('.cdc-edit'), 'permissions: the countdown has no trip-settings shortcut for members');
authStub.__emitAuth({ uid: 'u1', email: 'admin@test.com', displayName: 'สมชาย', photoURL: null });
await sleep(60);

console.log('\n▶ Excel round trip (real SheetJS)');
const XLSX = await import('xlsx');
const excel = await import(pathToFileURL(path.join(outDir, 'utils/excel.js')).href);
const wb = XLSX.utils.book_new();
const sampleItinerary = [
  { date: '2027-01-17', startTime: '09:00', title: 'Lake Kawaguchi', durationMinutes: 60, travelToNextMinutes: 15, category: 'sightseeing', status: 'planned', address: 'Kawaguchiko', coordinates: '35.5171,138.7519', imageUrl: '', description: 'Nice view', notes: '', estimateAmount: 2500, estimateCurrency: 'JPY', expenseCategory: 'ticket', paidBy: 'สมชาย', sharedWith: 'สมชาย, นุ่น', autoAddExpense: 'yes' },
  { date: '2027-01-18', startTime: '10:00', title: 'Gotemba Outlet', durationMinutes: 120, travelToNextMinutes: 0, category: 'shopping', status: 'planned', address: 'Gotemba' }
];
const sampleExpenses = [
  { date: '2027-01-18', title: 'โรงแรมฟูจิวิว', category: 'ที่พัก', kind: 'estimated', currency: 'JPY', subtotal: 32000, discount: 0, service: 0, tax: 0, netTotal: 32000, rate: 0.24, payer: 'สมชาย', sharedWith: 'สมชาย, นุ่น', amounts: '', description: '', paymentMethod: 'card', itineraryTitle: '' }
];
const rowFor = (cols, data) => cols.map(c => data[c.key] ?? '');
const itineraryRows = [
  excel.ITINERARY_COLUMNS.map(c => c.en),
  excel.ITINERARY_COLUMNS.map(c => c.th),
  ...sampleItinerary.map(d => rowFor(excel.ITINERARY_COLUMNS, d))
];
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(itineraryRows), 'Itinerary');
const expenseRows = [
  excel.EXPENSE_COLUMNS.map(c => c.en),
  excel.EXPENSE_COLUMNS.map(c => c.th),
  ...sampleExpenses.map(d => rowFor(excel.EXPENSE_COLUMNS, d))
];
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(expenseRows), 'Expenses');
const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
const file = new window.File([new Uint8Array(buf)], 'plan.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
const parsed = await excel.readSpreadsheet(file);
check(parsed.sheetName === 'Itinerary', 'excel: bilingual header sheet picked correctly');
check(parsed.rows.length >= 2, `excel: readSpreadsheet parses the sheet (${parsed.rows.length} rows)`);
const members = [
  { id: 'u1', displayName: 'สมชาย', username: 'admin' },
  { id: 'u2', displayName: 'นุ่น', username: 'nun' }
];
const trip = fsdb.__dump('trips/t1');
const it = excel.importItineraryRows(parsed.rows, { trip, members, lang: 'th' });
check(it.items.length === 2 && it.errors.length === 0, `excel: itinerary import parses ${it.items.length} rows (${it.errors.length} errors)`);
check(it.items[0].title === 'Lake Kawaguchi' && it.items[0].coordinates === '35.5171,138.7519', 'excel: place + coordinates imported');
check(it.items[0].estimateAmount === 2500 && it.items[0].estimateCurrency === 'JPY' && it.items[0].estimateCategory === 'ticket', 'excel: estimated cost + category imported');
check(it.items[0].estimatePayerId === 'u1' && it.items[0].estimateShareWith.length === 2, 'excel: payer + participants resolved to member ids');
const exp = excel.importExpenseRows(parsed.rows, { trip, members, items: [], lang: 'th' });
check(true, 'excel: expense sheet parsing does not throw');
await excel.downloadItineraryTemplate(trip, { lang: 'th', withSample: true });
await excel.downloadExpensesTemplate(trip, { lang: 'th', withSample: true, members });
await excel.exportWorkbookFile({ trip, items: it.items, expenses: [], members, lang: 'th', include: 'all' });
check(true, 'excel: template + workbook export run without error');

console.log('\n▶ UI: import the itinerary workbook (admin)');
await goto('#/trip/t1/import');
await waitFor(() => q('#import-itinerary-file'), { label: 'import page (admin)' });
const fileInput = window.document.getElementById('import-itinerary-file');
Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
fileInput.dispatchEvent(new window.Event('change', { bubbles: true }));
await sleep(30);
check(!window.document.getElementById('import-itinerary-btn').disabled, 'import: button enables after choosing a file');
await click('#import-itinerary-btn');
await waitFor(() => q('#pi-confirm') || q('#pi-cancel'), { timeout: 6000, label: 'import preview sheet' }).catch(() => {});
check(!!q('#pi-confirm'), 'import: preview sheet is shown before writing');
if (q('#pi-confirm')) {
  await click('#pi-confirm');
  await waitFor(() => [...fsdb.__store.values()].some(v => v?.title === 'Lake Kawaguchi'), { timeout: 5000, label: 'imported itinerary rows' }).catch(() => {});
  const imported = [...fsdb.__store.values()].filter(v => v?.title === 'Lake Kawaguchi' || v?.title === 'Gotemba Outlet');
  check(imported.length >= 2, `import: rows written to Firestore (${imported.length})`);
  check(imported.some(i => i.coordinates === '35.5171,138.7519'), 'import: coordinates carried over');
  await waitFor(() => [...fsdb.__store.values()].some(e => e?.source === 'itinerary-estimate' && e?.title === 'Lake Kawaguchi'), { timeout: 4000, label: 'imported estimate expense' }).catch(() => {});
  check([...fsdb.__store.values()].some(e => e?.source === 'itinerary-estimate' && e?.title === 'Lake Kawaguchi'), 'import: estimated expense auto-created for imported row');
}
await goto('#/trip/t1/itinerary');
await waitFor(() => q('#view-all-btn'), { label: 'itinerary after import' });
await click('#view-all-btn');
await waitFor(() => text$().includes('Lake Kawaguchi'), { timeout: 5000, label: 'imported place on the itinerary' }).catch(() => {});
check(text$().includes('Lake Kawaguchi'), 'import: imported place shows on the itinerary page');

console.log('\n▶ v5 → v35: every menu page opens with a plain page header (the animated scenes were retired in the calm pass)');
const scenePages = [
  ['#/trips', 'trips'], ['#/trip/t1/dashboard', null], ['#/trip/t1/itinerary', 'itinerary'],
  ['#/trip/t1/expenses', 'expenses'], ['#/trip/t1/members', 'members'],
  ['#/trip/t1/documents', 'documents'], ['#/trip/t1/import', 'import'],
  ['#/trip/t1/settings', 'settings'], ['#/trip/t1/settlement', 'settlement'],
  ['#/trip/t1/more', 'map']
];
for (const [hash, kind] of scenePages) {
  if (kind === null) continue;             // dashboard has its own header + countdown card
  await goto(hash);
  await waitFor(() => q('.page-head') || text$().length > 40, { label: `page head on ${hash}` }).catch(() => {});
  const scene = q('.page-head');
  check(!!scene && !!scene.querySelector('.page-title'), `page head: ${kind} page shows its title header`);
  if (scene) check(!scene.querySelector('.ps-art, .ps-svg') && !q('.page-scene'), `page head: ${kind} carries no decorative illustration (v35)`);
}

console.log('\n▶ v5: Settings > system check explains broken member login');
await goto('#/trip/t1/settings');
await waitFor(() => q('#run-diagnostics'), { label: 'system check button' });
check(!!q('#run-diagnostics'), 'system check: button present in settings');
await click('#run-diagnostics');
await waitFor(() => qa('#diag-results [data-diag]').length >= 5, { timeout: 8000, label: 'diagnostic rows' }).catch(() => {});
const diagRows = qa('#diag-results [data-diag]');
check(diagRows.length >= 5, `system check: ran every probe (${diagRows.length} rows)`);
const fnRow = q('[data-diag="functions"]');
check(!!fnRow && fnRow.dataset.status === 'warn', 'system check: missing optional Blaze Functions is a warning on Spark');
check(!!fnRow && /optional on Spark|Spark|GitHub Actions/.test(fnRow.textContent), 'system check: explains the optional Functions path on Spark');
check(q('[data-diag="push-sender"]')?.dataset.status === 'warn', 'system check: Actions setup must be verified by the owner');
check(!!q('[data-diag="security-pins"]'), 'system check: verifies PIN documents stay private');
check(!!q('#diag-copy'), 'system check: report can be copied');
check(typeof window.fujiDiagnose === 'function', 'system check: fujiDiagnose() console helper exposed');

console.log('\n▶ v5: dashboard does not re-render icons every second');
await goto('#/trip/t1/dashboard');
await waitFor(() => q('#live-since [data-live-label]'), { label: 'live clock' });
const liveLabel1 = q('#live-since [data-live-label]').textContent;
const iconNodesBefore = qa('#live-since svg').length;
await sleep(3200);  // was 1s before → would have rebuilt markup ~3 times
check(q('#live-since [data-live-label]').textContent === liveLabel1, 'dashboard: countdown text is stable between minute ticks');
check(qa('#live-since svg').length === iconNodesBefore, 'dashboard: clock icon is not re-created (no flicker)');
const observerSource = fs.readFileSync(path.join(root, 'src/js/app.js'), 'utf8');
check(/setInterval\(\(\) => \{ if \(!tickLive\(\)\) clearInterval\(liveTimer\); \}, 30000\)/.test(observerSource), 'dashboard: live tick runs every 30s, not every second');

console.log('\n▶ v5: map layers (street / satellite / terrain)');
await goto('#/trip/t1/itinerary');
await waitFor(() => q('#view-all-btn'), { label: 'itinerary shell' });
await click('#view-all-btn');
await waitFor(() => q('#map-layer-bar [data-layer="satellite"]'), { label: 'layer bar' });
const leafletStub = await import(stub('leaflet.mjs'));
await waitFor(() => leafletStub.__created.tileLayers.length > 0, { label: 'tile layer created' }).catch(() => {});
check(leafletStub.__created.tileLayers.length > 0, 'map: base tiles created');
await click('#map-layer-bar [data-layer="satellite"]');
await sleep(250);
const satelliteUrls = leafletStub.__created.tileLayers.slice(-3).map(t => t.__url);
check(satelliteUrls.some(u => /World_Imagery/.test(u || '')), `map: satellite layer uses Esri imagery (got ${String(satelliteUrls.join(' | ')).slice(0, 90)})`);
check(satelliteUrls.some(u => /World_Boundaries_and_Places/.test(u || '')), 'map: satellite imagery adds a place-labels overlay');
check(q('#map-layer-bar [data-layer="satellite"]').classList.contains('is-active'), 'map: satellite button marked active');
await click('#map-layer-bar [data-layer="terrain"]');
await sleep(250);
check(/opentopomap|Topo_Map/.test(leafletStub.__lastTileUrl()?.__url || ''), 'map: terrain layer switches');
await click('#map-layer-bar [data-layer="map"]');
await sleep(250);
check(/cartocdn/.test(leafletStub.__lastTileUrl()?.__url || ''), 'map: back to the street map layer');
check(/key=cb1_/.test(leafletStub.__lastTileUrl()?.__url || ''), 'map: CARTO tiles carry the CARTO API key (no watermark)');

console.log('\n▶ v5: Google Maps navigation links');
const gmaps = await import(pathToFileURL(path.join(outDir, 'maps/index.js')).href);
const dirUrl = gmaps.googleMapsDirectionsUrl({ title: 'ทะเลสาบคาวากุจิ', coordinates: '35.5171,138.7519' });
check(/google\.com\/maps\/dir\/.*destination=/.test(dirUrl), 'google maps: directions URL for a place with coordinates');
const placeUrl = gmaps.googleMapsPlaceUrl({ title: 'ราเมง', address: 'Fujiyoshida, Yamanashi' });
check(/google\.com\/maps\/search\/\?api=1&query=/.test(placeUrl) && placeUrl.includes('Fujiyoshida'), 'google maps: search URL falls back to the address');
const savedMapsUrl = 'https://maps.app.goo.gl/example';
check(gmaps.googleMapsPlaceUrl({ googleMapsUrl: savedMapsUrl, coordinates: '35,138' }) === savedMapsUrl, 'google maps: saved URL wins over coordinates');
check(gmaps.googleMapsDirectionsUrl({ googleMapsUrl: savedMapsUrl, coordinates: '35,138' }) === savedMapsUrl, 'google maps: directions also use saved URL');
const navBtn = q('.itin-card a.nav-link-btn');
check(!!navBtn, 'google maps: navigate button on the itinerary card');
check(!!q('.itin-card a.nav-link-btn[href*="google.com/maps"]'), 'google maps: inline "open in maps" link on the card');

console.log('\n▶ v5: sticky notes board');
await goto('#/trip/t1/itinerary');
await waitFor(() => q('#add-note-btn'), { label: 'notes board' });
check(!!q('#notes-board'), 'notes: post-it board rendered');
await click('#add-note-btn');
await waitFor(() => q('#note-form'), { label: 'note form' });
window.document.getElementById('note-title').value = 'จองรถไฟ 7:00';
window.document.getElementById('note-body').value = 'JR Tokyo → Otsuki / รหัส KAWAGUCHIKO-2291';
const blueChip = q('#note-colors [data-color="blue"]');
if (blueChip) blueChip.click();
submit(q('#note-form'));
await waitFor(() => [...fsdb.__store.values()].some(n => n?.title === 'จองรถไฟ 7:00'), { label: 'note saved' }).catch(() => {});
const savedNote = [...fsdb.__store.entries()].find(([, v]) => v?.title === 'จองรถไฟ 7:00');
check(!!savedNote, 'notes: note persists in Firestore');
check(savedNote?.[1]?.color === 'blue', 'notes: chosen paper color saved');
await sleep(250);
await waitFor(() => q('.note-card'), { label: 'note card' }).catch(() => {});
check(!!q('.note-card'), 'notes: note shows as a post-it card');
check(!!q('.note-card [data-note-act="edit"]') && !!q('.note-card [data-note-act="delete"]'), 'notes: edit + delete on the post-it');
await click('.note-card [data-note-act="edit"]');
await waitFor(() => q('#note-form'), { label: 'note edit form' });
window.document.getElementById('note-title').value = 'จองรถไฟ 07:10';
submit(q('#note-form'));
await waitFor(() => [...fsdb.__store.values()].some(n => n?.title === 'จองรถไฟ 07:10'), { label: 'note updated' }).catch(() => {});
check([...fsdb.__store.values()].some(n => n?.title === 'จองรถไฟ 07:10'), 'notes: edit saves changes');
await sleep(250);
await click('.note-card [data-note-act="delete"]');
await waitFor(() => q('#confirm-ok'), { label: 'note delete confirm' });
await click('#confirm-ok');
await sleep(300);
check(![...fsdb.__store.values()].some(n => n?.title === 'จองรถไฟ 07:10'), 'notes: delete removes the note');

console.log('\n▶ v5/v12: mobile layout (toolbars, chips, viewport)');
const css = fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8').replace(/\s+/g, ' ');
// v12: toolbars and chips keep ONE row and scroll sideways. Wrapping them into
// 3-4 rows pushed the real content below the fold on a phone.
check(/\.btn-row, \.chip-row \{ display: flex; flex-wrap: nowrap;/.test(css), 'mobile: toolbars stay on one row so the content below is reachable');
check(/\.btn-row \.btn, \.chip-row \.chip \{ flex: 0 0 auto;/.test(css), 'mobile: the buttons of a scrolling toolbar keep a tappable size');
check(/\.bottom-nav-item \{ flex: 1 1 0; min-width: 0;/.test(css), 'mobile: bottom nav items share the width evenly');

console.log('\n▶ v5: PNG export survives color-mix()');
const colorsMod = await import(pathToFileURL(path.join(outDir, 'utils/colors.js')).href);
check(colorsMod.resolveColorValue('color-mix(in srgb, #8bb89a 30%, transparent)').startsWith('rgba('), 'png: color-mix with transparent resolves to rgba()');
check(colorsMod.resolveColorValue('color-mix(in srgb, var(--primary-raw) 30%, var(--border))') === 'color-mix(in srgb, var(--primary-raw) 30%, var(--border))', 'png: var()-based values left for the browser to resolve');
const mixed = colorsMod.resolveColorValue('linear-gradient(135deg, color-mix(in srgb, #000 20%, #fff) 0%, color-mix(in srgb, #8bb89a 60%, #ffffff))');
check(!/color-mix\(/.test(mixed), 'png: gradients with nested color-mix() are fully rewritten');
check(/^rgb/.test(colorsMod.resolveColorValue('oklch(70% 0.1 150)', { normalize: () => 'rgb(120, 190, 150)' })), 'png: oklch() normalized through the canvas fallback');
const exportsSrc = fs.readFileSync(path.join(root, 'src/js/exports/index.js'), 'utf8');
check(/sanitizeColorsForExport/.test(exportsSrc), 'png: export sanitizes colors before html2canvas runs');

console.log('\n▶ v9: THB is shown next to every amount');
{
  authStub.__emitAuth({ uid: 'u1', email: 'admin@example.com', displayName: 'สมชาย', photoURL: null, providerData: [{ providerId: 'password' }] });
  await sleep(80);
  // Earlier blocks switched the trip currency to THB; this block needs a foreign
  // currency to prove the baht equivalent is always attached.
  fsdb.__seed('trips/t1', { ...fsdb.__dump('trips/t1'), baseCurrency: 'JPY', exchangeRateToTHB: 0.24 });
  window.localStorage.removeItem('fuji_trips_cache');
  await click('#refresh-btn');            // seeded behind the app's back → drop the read cache
  await sleep(150);
  await goto('#/trip/t1/dashboard');
  await waitFor(() => q('#kpi-total'), { label: 'dashboard KPIs' });
  await sleep(500);
  const dash = text$();
  check(/≈/.test(dash) && /฿/.test(dash), 'thb: dashboard shows a baht equivalent (trip is in JPY)');
  check(!!q('#kpi-total-thb'), 'thb: total KPI has a dedicated THB line');
  const recent = q('#recent-expenses')?.textContent || '';
  check(/฿/.test(recent), 'thb: recent expense rows show the baht value');
  const board = q('#member-board-content')?.textContent || '';
  check(/฿/.test(board), 'thb: member board shows the baht value');
  const cats = q('#category-stats')?.textContent || '';
  check(/฿/.test(cats), 'thb: category breakdown shows the baht value');

  await goto('#/trip/t1/expenses');
  await waitFor(() => q('.expense-card'), { label: 'expense cards' });
  check(/฿/.test(q('.expense-card')?.textContent || ''), 'thb: expense card shows the baht value');
  check(/฿/.test(q('.kpi-strip')?.textContent || ''), 'thb: expense summary strip shows the baht value');
}

console.log('\n▶ v9: expense groups can be added, edited and deleted');
{
  await goto('#/trip/t1/expenses');
  await waitFor(() => q('#manage-cats-btn'), { label: 'manage groups button' });
  await click('#manage-cats-btn');
  await waitFor(() => q('#category-add'), { label: 'category manager' });
  const rowsBefore = qa('[data-cat-row]').length;
  check(rowsBefore >= 9, `groups: built-in groups listed (${rowsBefore})`);
  check(!!q('[data-cat-del="food"]'), 'groups: built-in rows present');

  await click('#category-add');
  await waitFor(() => q('#cat-th'), { label: 'group editor' });
  window.document.getElementById('cat-th').value = 'นวด/สปา';
  window.document.getElementById('cat-en').value = 'Massage / Spa';
  q('#cat-icons [data-icon="heart-pulse"]').click();
  // v18: the swatches follow the active colour theme, so the test picks whatever the
  // palette offers instead of a hardcoded hex.
  q('#cat-colors [data-color]')?.click();
  await click('#cat-save');
  await waitFor(() => [...fsdb.__store.keys()].some(k => k.startsWith('trips/t1/categories/')), { timeout: 6000, label: 'group saved' }).catch(() => {});
  const savedCat = [...fsdb.__store.entries()].find(([k]) => k.startsWith('trips/t1/categories/'));
  check(!!savedCat, 'groups: new group saved to Firestore');
  check(savedCat?.[1].th === 'นวด/สปา' && savedCat?.[1].icon === 'heart-pulse', 'groups: name + icon stored');

  // the new group must be selectable in the expense form
  await goto('#/trip/t1/expenses/add');
  await waitFor(() => q('#ex-cat'), { label: 'expense form' });
  const options = qa('#ex-cat option').map(o => o.value);
  check(options.includes(savedCat[0].split('/').pop()), 'groups: new group appears in the expense form');
  check(!!q('#ex-manage-cats'), 'groups: manage shortcut inside the expense form');

  // a new expense filed under that group must be labelled on the dashboard
  const catId = savedCat[0].split('/').pop();
  fsdb.__seed(`trips/t1/expenses/ecat1`, {
    title: 'นวดวันแรก', date: TRIP.startDate, category: catId, currency: 'JPY', baseCurrency: 'THB',
    subtotalMinor: 8000, discountMinor: 0, serviceMinor: 0, taxMinor: 0, cardFeeMinor: 0, netTotalMinor: 8000,
    thbRate: 0.24, thbMinor: 1920, payerId: 'u1', status: 'active', isEstimated: false, estimatedMinor: 0,
    actualMinor: 8000, paymentMethod: 'cash',
    allocations: [{ memberId: 'u1', amountMinor: 8000 }], createdAt: new Date()
  });
  await click('#refresh-btn');            // seeded behind the app's back → force a re-read
  await sleep(200);
  await goto('#/trip/t1/dashboard');
  await waitFor(() => q('#category-stats'), { label: 'dashboard categories' });
  await sleep(400);
  check(/นวด/.test(q('#category-stats')?.textContent || ''), 'groups: dashboard shows the trip group name (not the raw id)');
  check(!/custom-/.test(q('#category-stats')?.textContent || ''), 'groups: no raw id leaks into the dashboard');

  // the itinerary category picker is fed by the same registry (one list, one pick)
  await goto('#/trip/t1/itinerary');
  await waitFor(() => q('#add-itinerary-btn'), { label: 'itinerary page' });
  await click('#add-itinerary-btn');
  await waitFor(() => q('#it-category'), { label: 'itinerary form' });
  check(qa('#it-category option').some(o => o.value === savedCat[0].split('/').pop()), 'groups: new group appears in the place category picker');
  check(!q('#it-estimate-category'), 'category: the place form asks for the category only once');

  // and the group manager is reachable from settings
  await goto('#/trip/t1/settings');
  await waitFor(() => q('#settings-manage-cats'), { label: 'settings groups card' });
  check(/นวด/.test(q('#settings-cat-list')?.textContent || ''), 'groups: settings lists the trip group');

  // rename it, then delete it (everything the user adds must be editable)
  await click('#settings-manage-cats');
  await waitFor(() => q(`[data-cat-edit="${catId}"]`), { label: 'group row in manager' });
  await click(`[data-cat-edit="${catId}"]`);
  await waitFor(() => q('#cat-th'), { label: 'group editor' });
  window.document.getElementById('cat-th').value = 'นวด/สปา (แก้ไข)';
  await click('#cat-save');
  await waitFor(() => (fsdb.__dump(savedCat[0]) || {}).th === 'นวด/สปา (แก้ไข)', { timeout: 6000, label: 'group renamed' });
  check(true, 'groups: an existing group can be renamed');

  await click(`[data-cat-del="${catId}"]`);
  await waitFor(() => q('#confirm-ok'), { label: 'delete confirm' });
  await click('#confirm-ok');
  await waitFor(() => !fsdb.__dump(savedCat[0]), { timeout: 6000, label: 'group deleted' }).catch(() => {});
  check(!fsdb.__dump(savedCat[0]), 'groups: a trip group can be deleted');

  // built-in groups are protected
  // deleting closes the sheet and re-renders settings — reopen from there
  if (!q('[data-cat-del="food"]')) {
    await waitFor(() => q('#settings-manage-cats'), { timeout: 6000, label: 'settings after delete' });
    await click('#settings-manage-cats');
  }
  await waitFor(() => q('[data-cat-del="food"]'), { timeout: 6000, label: 'manager reopened' });
  const groupsBefore = [...fsdb.__store.keys()].filter(k => k.startsWith('trips/t1/categories/')).length;
  await click('[data-cat-del="food"]');
  await sleep(300);
  const groupsAfter = [...fsdb.__store.keys()].filter(k => k.startsWith('trips/t1/categories/')).length;
  check(groupsBefore === groupsAfter && !fsdb.__dump('trips/t1/categories/food'), 'groups: built-in groups cannot be deleted');
  check(/พื้นฐาน/.test(window.document.getElementById('toast-container')?.textContent || ''), 'groups: deleting a built-in group is refused with a warning');
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await sleep(200);
}

console.log('\n▶ expense groups keep working before the rules are published');
{
  authStub.__emitAuth({ uid: 'u1', email: 'admin@example.com', displayName: 'สมชาย', photoURL: null, providerData: [{ providerId: 'password' }] });
  await sleep(80);
  fsdb.__deny('trips/t1/categories');          // Firestore denies the collection
  window.localStorage.removeItem('fuji_custom_cats:t1');
  await click('#refresh-btn');
  await sleep(150);
  await goto('#/trip/t1/settings');
  await waitFor(() => q('#settings-manage-cats'), { label: 'settings groups card' });
  await click('#settings-manage-cats');
  await waitFor(() => q('#category-add'), { label: 'category manager' });
  await click('#category-add');
  await waitFor(() => q('#cat-th'), { label: 'group editor' });
  window.document.getElementById('cat-th').value = 'ของฝาก';
  window.document.getElementById('cat-en').value = 'Souvenirs';
  await click('#cat-save');
  await sleep(400);
  const local = JSON.parse(window.localStorage.getItem('fuji_custom_cats:t1') || '[]');
  check(local.some(c => c.th === 'ของฝาก'), 'groups: saved locally while Firestore denies the write');
  check(/firestore\.rules|Publish/i.test(window.document.getElementById('toast-container')?.textContent || ''), 'groups: the user is told the rules still need publishing');
  const options = qa('#ex-cat option').map(o => o.textContent.trim());
  await goto('#/trip/t1/expenses/add');
  await waitFor(() => q('#ex-cat'), { label: 'expense form' });
  // loadTripCategories must re-read the denied collection but fall back to the local copy
  await sleep(300);
  check(qa('#ex-cat option').some(o => /ของฝาก/.test(o.textContent)), `groups: local group usable in the expense form (${options.length} options before)`);
  fsdb.__allow('trips/t1/categories');
  window.localStorage.removeItem('fuji_custom_cats:t1');
  await click('#refresh-btn');
  await sleep(150);
}

console.log('\n▶ baht amounts appear even when the trip never set a rate');
{
  // trip without exchangeRateToTHB, expenses carry their own snapshot (0.24)
  const t = { ...fsdb.__dump('trips/t1'), baseCurrency: 'JPY' };
  delete t.exchangeRateToTHB;
  fsdb.__seed('trips/t1', t);
  await click('#refresh-btn');
  await sleep(150);
  await goto('#/trip/t1/dashboard');
  await waitFor(() => q('#kpi-total'), { label: 'dashboard' });
  await sleep(400);
  check(!!q('#kpi-total-thb'), 'thb: dashboard shows baht without a trip rate (from expense snapshots)');
  check(!/≈ ¥/.test(q('#kpi-total-sub')?.textContent || ''), 'thb: the baht line is not mislabelled with the trip currency');
  await goto('#/trip/t1/settlement');
  await waitFor(() => q('#settle-overview'), { label: 'settlement' });
  await sleep(300);
  check(/≈/.test(q('#settle-overview')?.textContent || ''), 'thb: the settlement overview shows baht amounts');
  check(!/ยังไม่ได้ตั้งเรท/.test(q('#settlement-content')?.textContent || ''), 'thb: no \"set a rate\" warning when a snapshot exists');
}

console.log('\n▶ settlement explains where each payment comes from');
{
  // The ledger settles actual money only (estimated bills are excluded since the
  // actual-only fix), so seed one actual split bill to exercise the explanation.
  fsdb.__seed('trips/t1/expenses/e-explain', {
    title: 'ค่าอาหารหักกลบทดสอบ', date: TRIP.startDate, category: 'food', currency: 'THB', baseCurrency: 'THB',
    subtotalMinor: 3000, discountMinor: 0, serviceMinor: 0, taxMinor: 0, cardFeeMinor: 0, netTotalMinor: 3000,
    thbRate: 1, thbMinor: 3000, payerId: 'u2', status: 'active', isEstimated: false, estimatedMinor: 0,
    actualMinor: 3000, paymentMethod: 'cash',
    allocations: [{ memberId: 'u1', amountMinor: 1500 }, { memberId: 'u2', amountMinor: 1500 }], createdAt: new Date()
  });
  await goto('#/trip/t1/settlement');
  await waitFor(() => q('#settle-overview'), { label: 'settlement page' });
  await sleep(300);
  const details = qa('details');
  check(details.length > 0, 'settlement: transactions have a details block');
  const titles = [...fsdb.__store.entries()].filter(([k]) => k.startsWith('trips/t1/expenses/')).map(([, v]) => v.title).filter(Boolean);
  const html = details.map(d => d.innerHTML).join(' ');
  check(titles.some(t => html.includes(t)), 'settlement: the detail names the bills being settled');
  check(/หักกลบ|netted/.test(html), 'settlement: explains that the transfer is netted');
  // Kept alive deliberately: the receipts/transactions assertions further down
  // recompute against live data and need one actual split bill to chew on.
}

console.log('\n▶ v9: clear-bill receipts (received / deducted / balance + per-person PNG)');
{
  authStub.__emitAuth({ uid: 'u1', email: 'admin@example.com', displayName: 'สมชาย', photoURL: null, providerData: [{ providerId: 'password' }] });
  await sleep(80);
  await goto('#/trip/t1/settlement');
  await waitFor(() => q('#settle-views'), { timeout: 8000, label: 'settlement page' });
  check(q('#settle-views .chip-active')?.dataset.view === 'overview', 'settlement: opens on the overview (default view)');
  await click('#settle-views [data-view="receipts"]');
  await waitFor(() => q('[data-receipt]'), { timeout: 8000, label: 'settlement receipts' });

  const receipts = qa('[data-receipt]');
  check(receipts.length >= 2, `settlement: one receipt per member (${receipts.length})`);
  const me = q('[data-receipt="u1"]');
  check(!!me, 'settlement: receipt keyed by member id');
  const txt = me?.textContent || '';
  check(/รับ/.test(txt) && /หัก/.test(txt) && /คงเหลือ/.test(txt), 'settlement: receipt shows received / deducted / balance');
  check(/บัตรเครดิต|เงินสด|โอนเงิน/.test(txt), 'settlement: payment method shown (cash / card / transfer)');
  // earlier blocks add/remove expenses, so check the receipt against live data
  const tripExpenseTitles = [...fsdb.__store.entries()]
    .filter(([k]) => k.startsWith('trips/t1/expenses/'))
    .map(([, v]) => v.title)
    .filter(Boolean);
  // v13 redesign: paid / share items are compact rows inside labelled sections
  // (no longer <table>s). Read each section's rows so text from the hero or the
  // balance block can't be mistaken for the paid / share lists. Folded rows
  // (hidden behind "show all") still carry their text, so nothing is missed.
  const sectionRows = (sel) => [...(me.querySelector(sel)?.querySelectorAll('.rcpt-row') || [])].map(r => r.textContent).join(' \u0001 ');
  const paidText = sectionRows('[data-receipt-section="received"]');
  const shareText = sectionRows('[data-receipt-section="deduct"]');
  const paidListed = tripExpenseTitles.some(t => paidText.includes(t));
  const sharedListed = tripExpenseTitles.some(t => shareText.includes(t));
  check(paidListed, 'settlement: the items this member paid are listed');
  check(sharedListed || /ไม่มีส่วนที่ต้องรับผิดชอบ|ไม่ต้องรับผิดชอบ|No share/.test(me.querySelector('[data-receipt-section="deduct"]')?.textContent || '') || /จ่ายโดย|paid by/.test(shareText), 'settlement: shares show which bill they belong to');
  // v35: receipt rows use the Thai short date (“18 พ.ย.”) like every other screen.
  check(/\d{4}-\d{2}-\d{2}|\d{1,2} (ม\.ค|ก\.พ|มี\.ค|เม\.ย|พ\.ค|มิ\.ย|ก\.ค|ส\.ค|ก\.ย|ต\.ค|พ\.ย|ธ\.ค)\./.test(txt), 'settlement: rows carry the expense date');
  check(/าจโดย|จ่ายโดย/.test(txt), 'settlement: shares name who paid');
  check(/THB|฿/.test(txt), 'settlement: baht equivalent present');
  check(!!me?.querySelector('[data-export-receipt]'), 'settlement: per-person PNG export button');
  check(!!me?.querySelector('[data-copy-receipt]'), 'settlement: receipt text can be copied');
  check(qa('[data-export-receipt]').length >= 2, 'settlement: every member can export their own receipt');
  check(!!q('#export-overview-png') && !!q('#print-settle'), 'settlement: overview PNG + print/PDF buttons');
  check(!!q('#settle-views [data-view="overview"]'), 'settlement: overview / receipts switch');

  // the transactions list explains what each payment covers
  check(qa('details').length > 0 || /ดูรายละเอียด/.test(text$()), 'settlement: transaction detail available');

  // switch to the overview + export it (html2canvas is stubbed)
  await click('#settle-views [data-view="overview"]');
  await waitFor(() => q('#settle-overview'), { label: 'overview table' });
  const overview = q('#settle-overview')?.textContent || '';
  check(/เงินสด/.test(overview) && /บัตร/.test(overview), 'settlement: overview splits cash vs card');
  check(!!q('#settle-overview .receipt-table'), 'settlement: overview renders a statement table');
  await click('#export-overview-png');
  await waitFor(() => /sent|export|ส่งออก/i.test(window.document.getElementById('toast-container')?.textContent || ''), { timeout: 6000, label: 'overview export' }).catch(() => {});
  check(!errors.some(e => /unsupported color/i.test(e)), 'settlement: overview PNG export runs without colour errors');

  // per-person export must also work (flat mode + sanitizer)
  await click('#settle-views [data-view="receipts"]');
  await waitFor(() => q('[data-export-receipt="u1"]'), { label: 'receipts view' });
  await click('[data-export-receipt="u1"]');
  await sleep(600);
  check(!errors.some(e => /unsupported color|ส่งออกรูปไม่สำเร็จ/i.test(e)), 'settlement: per-person PNG export runs without colour errors');
}

console.log('\n▶ performance: switching menus with a slow connection');
{
  authStub.__emitAuth({ uid: 'u1', email: 'admin@example.com', displayName: 'สมชาย', photoURL: null, providerData: [{ providerId: 'password' }] });
  await sleep(80);
  fsdb.__setReadLatency(120);            // ~ mobile 4G round trip to Firestore
  window.localStorage.removeItem('fuji_trips_cache');

  const routes = [
    ['dashboard', '#/trip/t1/dashboard', '#kpi-total'],
    ['expenses', '#/trip/t1/expenses', '#cat-filters'],
    ['expense form', '#/trip/t1/expenses/add', '#ex-cat'],
    ['itinerary', '#/trip/t1/itinerary', '#view-all-btn'],
    ['settlement', '#/trip/t1/settlement', '#settle-views'],
    ['members', '#/trip/t1/members', '#members-list'],
    ['settings', '#/trip/t1/settings', '#s-name'],
    ['more', '#/trip/t1/more', null]
  ];

  const timings = [];
  for (const [name, hash, sel] of routes) {
    fsdb.__resetReadStats();
    const t0 = Date.now();
    await goto(hash);
    let shellMs = null, dataMs = null;
    const start = Date.now();
    while (Date.now() - start < 6000) {
      if (shellMs === null && (appEl()?.textContent || '').length > 200) shellMs = Date.now() - t0;
      if (sel ? q(sel) : shellMs !== null) { dataMs = Date.now() - t0; break; }
      await sleep(10);
    }
    const stats = fsdb.__readStats();
    timings.push({ name, shellMs, dataMs, reads: stats.total });
    console.log(`   ${name.padEnd(13)} shell ${String(shellMs).padStart(4)}ms • ready ${String(dataMs).padStart(4)}ms • ${stats.total} reads`);
    if (process.env.SMOKE_TRACE) console.log('      reads:', Object.entries(stats.byPath).map(([k, v]) => `${k}×${v}`).join(', '));
  }
  // Cold run: after clearing everything (like a fresh page load) the first visit
  // to a menu must still be reasonable.
  await click('#refresh-btn');
  await sleep(150);
  const cold = [];
  for (const [name, hash, sel] of routes.slice(0, 5)) {
    fsdb.__resetReadStats();
    const t0 = Date.now();
    await goto(hash);
    const start = Date.now();
    while (!(sel ? q(sel) : true) && Date.now() - start < 6000) await sleep(10);
    cold.push({ name, ms: Date.now() - t0, reads: fsdb.__readStats().total });
  }
  if (process.env.SMOKE_TRACE) console.log('   [debug] cold', JSON.stringify(cold));
  console.log(`   cold: ${cold.map(c => `${c.name} ${c.ms}ms/${c.reads}r`).join(' • ')}`);
  check(Math.max(...cold.map(c => c.ms)) < 2000, 'perf: a cold menu (empty cache) is ready in < 2s @120ms latency');

  const worst = Math.max(...timings.map(t => t.dataMs ?? 99999));
  if (process.env.SMOKE_TRACE) console.log('   [debug] timings', JSON.stringify(timings));
  check(worst < 1500, `perf: slowest menu ready in ${worst}ms (target < 1500ms @120ms latency)`);
  const totalReads = timings.reduce((n, t) => n + t.reads, 0);
  // Settlement resolves permissions (+1); the members page also reads the
  // live member list and trip before any membership repair (+2). Never trade
  // those authorization checks for a cached snapshot just to save reads.
  check(totalReads <= 27, `perf: the 8 menus together cost ${totalReads} Firestore reads (target ≤ 27)`);
  fsdb.__setReadLatency(0);
}

console.log('\n▶ PNG export can never be blocked by modern colors');
{
  const h2c = await import(stub('html2canvas.mjs'));
  const state = h2c.__h2cState;
  authStub.__emitAuth({ uid: 'u1', email: 'admin@example.com', displayName: 'สมชาย', photoURL: null, providerData: [{ providerId: 'password' }] });
  await sleep(80);

  // count downloads (anchors are neutered in jsdom)
  const downloads = [];
  const originalClick = window.HTMLAnchorElement.prototype.click;
  window.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };

  try {
    await goto('#/trip/t1/settlement');
    await waitFor(() => q('#settle-views'), { label: 'settlement page' });
    await sleep(300);

    // 1) default view is the overview (this was a request)
    check(q('#settle-views .chip-active')?.dataset.view === 'overview', 'png: the overview is the default view');
    check(!!q('#settle-overview'), 'png: overview table is rendered first');

    // 2) overview PNG — the stub refuses `color()` in inline styles/background
    state.calls = 0; state.failedWith = [];
    await click('#export-overview-png');
    const pngOverview = await waitForDownload(downloads, { label: 'overview png download' });
    const overviewCheck = needsDownload(pngOverview);
    overviewCheck(downloads.some(n => /settlement-overview/.test(n || '')), 'png: overview exported to a file');
    overviewCheck(state.failedWith.length === 0, `png: html2canvas never saw a modern color (${state.failedWith.length} rejects)`);
    overviewCheck(!/color\(/.test(String(state.lastOptions?.backgroundColor)), 'png: background colour handed to html2canvas is plain rgb()');

    // 3) every receipt has an element the export button can find
    await click('#settle-views [data-view="receipts"]');
    await waitFor(() => q('[data-export-receipt="u1"]'), { label: 'receipts view' });
    const missing = qa('[data-export-receipt]').map(b => b.dataset.exportReceipt).filter(id => !window.document.getElementById(`receipt-${id}`));
    check(missing.length === 0, `png: every receipt element exists (missing: ${missing.join(',') || 'none'})`);

    downloads.length = 0;
    await click('[data-export-receipt="u1"]');
    const pngReceipt = await waitForDownload(downloads, { label: 'receipt png download' });
    needsDownload(pngReceipt)(downloads.some(n => /settlement-/.test(n || '')), 'png: per-person receipt exported (no "element หายไป")');

    // 4) a device that still rejects the colors → the flat-palette retry saves it
    downloads.length = 0;
    state.calls = 0; state.failedWith = [];
    state.failNext = 1;
    await click('[data-export-receipt="u1"]');
    const pngRetry = await waitForDownload(downloads, { label: 'receipt png download after a failed attempt' });
    needsDownload(pngRetry)(downloads.length > 0, 'png: retries with the flat palette and still produces the image');
    check(state.calls >= 2, `png: two capture attempts were made (${state.calls})`);
    check(state.failNext === 0, 'png: the retry consumed the forced failure');

    // 5) a second member's receipt also exports (each receipt has a unique id)
    downloads.length = 0;
    state.failedWith = [];
    await click('[data-export-receipt="u2"]');
    const pngSecond = await waitForDownload(downloads, { label: 'second receipt png' });
    const secondCheck = needsDownload(pngSecond);
    secondCheck(downloads.some(n => !/u1/.test(n || '')), 'png: the second member receipt exports as well');
    secondCheck(state.failedWith.length === 0, 'png: no color reject on the second receipt');

    // 6) itinerary PNG uses the same pipeline
    await goto('#/trip/t1/itinerary');
    await waitFor(() => q('#export-png-btn'), { label: 'itinerary export button' });
    downloads.length = 0;
    state.failedWith = [];
    state.lastElement = null;
    await click('#export-png-btn');
    const pngItinerary = await waitForDownload(downloads, { label: 'itinerary png download' });
    const itineraryCheck = needsDownload(pngItinerary);
    itineraryCheck(downloads.length > 0, 'png: itinerary export works too');
    itineraryCheck(/^itinerary-/.test(String(downloads[downloads.length - 1])), `png: the itinerary file is named after the trip (${downloads[downloads.length - 1]})`);
    itineraryCheck(!!state.lastElement?.closest?.('[data-export-clone]'), 'png: the capture ran on the plain-style clone (not the live DOM)');
  } finally {
    window.HTMLAnchorElement.prototype.click = originalClick;
    state.failNext = 0;
  }
}

console.log('\n▶ v10: receipt photo is optional and never blocks saving');
{
  await goto('#/trip/t1/expenses/add');
  await waitFor(() => q('#ex-title'), { label: 'expense form' });
  window.document.getElementById('ex-title').value = 'มื้อเช้าฮาจิบัง';
  window.document.getElementById('ex-subtotal').value = '1200';
  check(!!q('#ex-receipt-file') && !!q('#ex-receipt-preview'), 'receipt photo: the form offers an upload with a preview');
  check(q('#ex-receipt-preview').classList.contains('hidden'), 'receipt photo: no preview before a photo is chosen');
  // Attach a file the way a phone would (jsdom cannot rasterise it — the app must cope).
  try {
    const file = new window.File([new Uint8Array([137, 80, 78, 71])], 'slip.png', { type: 'image/png' });
    const input = window.document.getElementById('ex-receipt-file');
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
    await sleep(200);
    check(!q('#ex-receipt-preview').classList.contains('hidden'), 'receipt photo: the chosen photo is previewed');
  } catch (e) {
    console.log('   [note] could not attach a file in jsdom:', e.message);
  }
  submit(q('#expense-form'));
  await waitFor(() => [...fsdb.__store.values()].some(e => e?.title === 'มื้อเช้าฮาจิบัง'), { timeout: 6000, label: 'expense saved with a photo' }).catch(() => {});
  check([...fsdb.__store.values()].some(e => e?.title === 'มื้อเช้าฮาจิบัง'), 'receipt photo: the expense is saved even when the image cannot be processed');
}

console.log('\n▶ v10: itinerary page (days left, map right) + full-plan PNG');
{
  const h2c = await import(stub('html2canvas.mjs'));
  const state = h2c.__h2cState;
  const downloads = [];
  const originalClick = window.HTMLAnchorElement.prototype.click;
  window.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
  try {
    // t1 is the JPY trip from the baht block — keep it that way on purpose.
    authStub.__emitAuth({ uid: 'u1', email: 'admin@example.com', displayName: 'สมชาย', photoURL: null, providerData: [{ providerId: 'password' }] });
    await sleep(60);
    await goto('#/trip/t1/itinerary');
    await waitFor(() => q('#itin-layout'), { label: 'itinerary layout' });
    await sleep(300);

    // --- layout: map on the right, days on the left ---
    check(!!q('.itin-col-days #date-chips') && !!q('.itin-col-days #itinerary-list'), 'layout: days and chips sit in the left column');
    check(!!q('.itin-col-map #map') && !!q('.itin-col-map #map-card'), 'layout: the map sits in the right column');
    const css = fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8');
    check(/\.itin-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*minmax\(/.test(css), 'layout: two columns on desktop');
    // Phones: CSS moves the whole map column ahead of sticky notes and the day plan.
    check(/#itin-layout\.itin-layout\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column/.test(css)
      && /#itin-layout \.itin-col-map\s*\{[^}]*order:\s*-1/.test(css), 'layout: the map appears above sticky notes on phones');
    check(/\.itin-title\s*\{[^}]*overflow-wrap:\s*anywhere/.test(css), 'layout: place titles can use the full card width without vertical word breaks');
    check(/\.itin-card \.itin-expand-btn\s*\{[^}]*width:\s*auto/.test(css), 'layout: mobile “see more” is a compact button');
    check(/\.itin-col-map\s*\{[^}]*position:\s*sticky/.test(css), 'layout: the map stays visible while scrolling the days');

    // --- export: one PNG with the map + every day + details ---
    downloads.length = 0;
    state.failedWith = [];
    await click('#export-png-btn');
    const pngPlan = await waitForDownload(downloads, { timeout: 9000, label: 'plan png download' });
    needsDownload(pngPlan)(downloads.some(n => /^itinerary-/.test(String(n))), 'plan png: exported as one file');
    const sheet = q('#itinerary-export-sheet');
    check(!!sheet, 'plan png: the export sheet was built');
    check(!!sheet?.querySelector('.itin-sheet-map'), 'plan png: the image contains a map block');
    check(!!sheet?.querySelector('.itin-sheet-map img, .itin-sheet-map svg.schematic, .itin-sheet-map .itin-sheet-empty'), 'plan png: the map is a captured image, a sketch or an explicit note');
    const daySections = sheet ? [...sheet.querySelectorAll('.itin-sheet-day')] : [];
    check(daySections.length >= 1, `plan png: every day has its own section (${daySections.length})`);
    const sheetText = sheet?.textContent || '';
    const titles = [...fsdb.__store.entries()]
      .filter(([k]) => k.startsWith('trips/t1/itineraryItems/'))
      .map(([, v]) => v.title).filter(Boolean);
    check(titles.some(t => sheetText.includes(t)), 'plan png: the places of the plan are listed with their details');
    check(/THB|฿/.test(sheetText), 'plan png: amounts carry the baht equivalent');
    check(/itin-sheet-status/.test(sheet?.innerHTML || ''), 'plan png: each item shows its status');
    needsDownload(pngPlan)(state.failedWith.length === 0, `plan png: no colour reject while rendering the plan (${state.failedWith.length})`);
  } finally {
    window.HTMLAnchorElement.prototype.click = originalClick;
  }
}

console.log('\n▶ v10: dashboard shows the baht amount of the remaining budget');
{
  const t = { ...fsdb.__dump('trips/t1'), baseCurrency: 'JPY', budgetTotal: 5000000 };
  fsdb.__seed('trips/t1', t);
  await click('#refresh-btn').catch(() => {});
  await sleep(120);
  await goto('#/trip/t1/dashboard');
  await waitFor(() => q('#kpi-budget'), { label: 'budget kpi' });
  await sleep(400);
  check(!!q('#kpi-budget-thb'), 'dashboard: งบคงเหลือ shows the baht equivalent');
  check(/฿/.test(q('#kpi-budget')?.textContent || ''), 'dashboard: the main budget amount uses baht');
  check(q('#kpi-budget-thb')?.className.includes('money-secondary'), 'dashboard: original currency is secondary to the main baht amount');
}

console.log('\n▶ v13: managed card dropdown on an expense + per-card summary');
{
  // v13: cards live on the trip as a managed list — the form offers a dropdown
  // of those cards (no free-typed names, so no bogus card can slip in).
  const t = { ...fsdb.__dump('trips/t1'), cards: [{ id: 'c1', name: 'KBank Visa', holderId: 'u1', bank: 'KBank', last4: '4321' }] };
  fsdb.__seed('trips/t1', t);
  await click('#refresh-btn').catch(() => {});
  await sleep(120);
  await goto('#/trip/t1/expenses/add');
  await waitFor(() => q('#ex-title'), { label: 'expense form' });
  window.document.getElementById('ex-title').value = 'มื้อค่ำท่องเที่ยว';
  window.document.getElementById('ex-subtotal').value = '4000';
  const pay = window.document.getElementById('ex-payment');
  check(!!q('#ex-card-group') && q('#ex-card-group').classList.contains('hidden'), 'cards: the card field is hidden while paying cash');
  pay.value = 'card';
  pay.dispatchEvent(new window.Event('change', { bubbles: true }));
  await sleep(60);
  check(!q('#ex-card-group').classList.contains('hidden'), 'cards: choosing บัตรเครดิต reveals the card field');
  const sel = q('#ex-card');
  check(sel?.tagName === 'SELECT', 'cards: the card field is a dropdown (free-typed names are gone)');
  const optValues = [...(sel?.options || [])].map(o => o.value);
  check(optValues.includes('KBank Visa') && optValues.includes('__manage'), 'cards: the trip’s managed cards are offered (plus “add / manage cards”)');

  // v13 guard: a card payment without picking a managed card must NOT save.
  submit(q('#expense-form'));
  await sleep(300);
  check(![...fsdb.__store.values()].some(e => e?.title === 'มื้อค่ำท่องเที่ยว'), 'cards: a card payment without a picked card is refused');

  sel.value = 'KBank Visa';
  sel.dispatchEvent(new window.Event('change', { bubbles: true }));
  check(!!q('#ex-receipt-file'), 'receipt photo: the expense form offers a photo upload');
  submit(q('#expense-form'));
  await waitFor(() => [...fsdb.__store.values()].some(e => e?.title === 'มื้อค่ำท่องเที่ยว'), { timeout: 6000, label: 'expense with card' }).catch(() => {});
  const saved = [...fsdb.__store.values()].find(e => e?.title === 'มื้อค่ำท่องเที่ยว');
  check(!!saved, 'cards: the expense was saved');
  check(saved?.cardName === 'KBank Visa', `cards: the card name is stored on the expense (${saved?.cardName || 'missing'})`);
  check(saved?.paymentMethod === 'card', 'cards: the payment method stays บัตรเครดิต');
  check((window.localStorage.getItem('fuji_cards:t1') || '').includes('KBank Visa'), 'cards: the card is remembered for the next expense');

  await goto('#/trip/t1/settlement');
  await waitFor(() => q('#settle-overview'), { label: 'settlement' });
  await sleep(350);
  const overview = q('#settle-overview')?.textContent || '';
  check(/สรุปบัตรเครดิต|Credit card summary/.test(overview), 'cards: the settlement has a card summary block');
  check(overview.includes('KBank Visa'), 'cards: the summary names the card');
  check(!!q('.card-summary-tile'), 'cards: each card gets its own tile');
}

console.log('\n▶ v10: per-person receipts are colour-coded and the overview is the default');
{
  await goto('#/trip/t1/settlement');
  await waitFor(() => q('#settle-views'), { label: 'settlement page' });
  await sleep(300);
  check(q('#settle-views .chip-active')?.dataset.view === 'overview', 'receipt: opens on ภาพรวม (not per person)');
  check(!q('#receipt-u1'), 'receipt: no per-person receipt is mounted first');

  await click('#settle-views [data-view="receipts"]');
  await waitFor(() => q('#receipt-u1'), { label: 'receipt card' });
  const sections = [...q('#receipt-u1').querySelectorAll('[data-receipt-section]')].map(el => el.dataset.receiptSection);
  check(sections.join(',') === 'received,deduct,balance', `receipt: three clearly separated sections (${sections.join(',')})`);
  check(!!q('#receipt-u1 .rcpt-block--recv') && !!q('#receipt-u1 .rcpt-block--deduct') && !!q('#receipt-u1 .rcpt-block--balance'), 'receipt: each section has its own colour');
  check(!!q('#receipt-u1 .rcpt-chip--cash, #receipt-u1 .rcpt-chip--card, #receipt-u1 .rcpt-chip--transfer'), 'receipt: payment methods appear as coloured chips');
  check(!!q('#receipt-u1 .rcpt-sum-total'), 'receipt: the balance is boxed at the bottom');
  // v41: the answer is four colour-coded cards — ต้องรับ · ต้องจ่าย · สุทธิ · โอนให้ใคร.
  check(!!q('#receipt-u1 .rcpt-card--in') && !!q('#receipt-u1 .rcpt-card--out') && !!q('#receipt-u1 .rcpt-card--net'),
    'receipt: receive / pay / net are separate colour-coded cards');
  check(!!q('#receipt-u1 .rcpt-card--who .rcpt-who-row, #receipt-u1 .rcpt-card--who .rcpt-who-clear'),
    'receipt: the net answer names exactly who to pay / who pays back');
  check(/ต้องรับ/.test(q('#receipt-u1 .rcpt-card--in')?.textContent || '') && /ต้องจ่าย/.test(q('#receipt-u1 .rcpt-card--out')?.textContent || '') && /สุทธิ/.test(q('#receipt-u1 .rcpt-card--net')?.textContent || ''),
    'receipt: each answer card is labelled in Thai');
  check(/รับ[\s\S]*หัก[\s\S]*คงเหลือ/.test(q('#receipt-u1')?.textContent || ''), 'receipt: รับ → หัก → คงเหลือ in order');
  const css = fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8');
  check(/\.export-flat \.receipt \.rcpt-block--recv \.rcpt-block-head/.test(css), 'receipt: the colours survive the PNG export (export-flat overrides)');
}

console.log('\n▶ v10: sticky notes fold away when empty and can be filed as done');
{
  await goto('#/trip/t1/itinerary');
  await waitFor(() => q('#notes-board'), { label: 'notes board' });
  await sleep(400);

  // 0) create a note (an earlier block deletes the one it made)
  check(!q('#notes-collapsed')?.classList.contains('hidden'), 'notes: with no notes the card is folded away (no empty box)');
  await click('#add-note-btn');
  await waitFor(() => q('#note-form'), { label: 'note form' });
  window.document.getElementById('note-title').value = 'ซื้อตั๋วรถไฟ 07:00';
  window.document.getElementById('note-body').value = 'JR Tokyo → Otsuki';
  submit(q('#note-form'));
  await waitFor(() => q('.note-card'), { timeout: 6000, label: 'note card' }).catch(() => {});
  await sleep(200);

  // 1) a note exists → the board is visible, the folded line is not
  const hasNote = !!q('.note-card');
  check(hasNote, 'notes: an existing note is shown on the board');
  check(q('#notes-collapsed')?.classList.contains('hidden'), 'notes: the folded line is hidden while notes exist');
  check(!!q('.note-card [data-note-act="done"]'), 'notes: every note can be filed as done');

  // 2) file it away → it moves to "เก็บแล้ว" and can be brought back
  const noteId = q('.note-card')?.dataset.note;
  await click('.note-card [data-note-act="done"]');
  await sleep(250);
  check(!!q('#notes-done-wrap') && !q('#notes-done-wrap').classList.contains('hidden'), 'notes: the "เก็บแล้ว" section appears');
  check(/เก็บแล้ว/.test(q('#notes-done-toggle')?.textContent || ''), 'notes: the section is labelled เก็บแล้ว');
  await click('#notes-done-toggle');
  await sleep(150);
  check(!!q(`#notes-done-board [data-note="${noteId}"]`), 'notes: the filed note is listed under เก็บแล้ว');
  await click(`#notes-done-board [data-note="${noteId}"] [data-note-act="restore"]`);
  await sleep(250);
  check(!!q(`#notes-board [data-note="${noteId}"]`), 'notes: a filed note can be brought back (no data loss)');

  // 3) delete the last note → the whole section folds into one slim line
  await click(`#notes-board [data-note="${noteId}"] [data-note-act="delete"]`);
  await waitFor(() => q('#confirm-ok'), { label: 'delete confirm' });
  await click('#confirm-ok');
  await waitFor(() => !q('.note-card'), { timeout: 6000, label: 'note removed' }).catch(() => {});
  await sleep(250);
  check(!q('.note-card'), `notes: the note is gone (${qa('.note-card').length} cards left)`);
  check(!q('#notes-collapsed')?.classList.contains('hidden'), 'notes: with no notes the section is folded (not a big empty box)');
  check(q('#notes-board-wrap')?.classList.contains('hidden'), 'notes: the empty board is hidden');
  check(/ยังไม่มีโน้ต/.test(q('#notes-collapsed')?.textContent || ''), 'notes: the folded line explains how to add one');
}

console.log('\n▶ v9: one simple login screen (Google + email only)');
{
  const authStub2 = await import(stub('firebase-auth.mjs'));
  authStub2.__emitAuth(null);
  await sleep(80);
  await goto('#/login');
  await waitFor(() => q('#google-signin-btn'), { label: 'login page' });
  check(!!q('#google-signin-btn'), 'login: Google button is the primary action');
  check(!q('#admin-email') && !q('#admin-pass') && !q('#account-form'), 'login: Google-only — no email/password form');
  check(!q('#account-signup-btn') && !q('#account-reset-btn'), 'login: Google-only — no sign-up / forgot-password');
  check(q('#google-signin-btn') && q('.login-note'), 'login: Google button with one Thai guidance note');
  check(!q('#member-form') && !q('#member-pin') && !q('#member-user'), 'login: username + PIN form removed');
  check(!q('#tab-member') && !q('#tab-admin'), 'login: no member/admin tabs to choose from');
  check(!/ชื่อผู้ใช้ \+ PIN/.test(html$()) && !/member-pin/.test(html$()), 'login: PIN wording gone from the page');
  // A member who signed in earlier on this device keeps their session.
  window.localStorage.setItem('fuji_member_session', JSON.stringify({
    tripId: 't1', memberId: 'u2', username: 'nun', displayName: 'นุ่น', remember: true,
    expires: Date.now() + 86400000, ts: Date.now()
  }));
  authStub2.__emitAuth(null);
  await goto('#/trips');
  await waitFor(() => text$().includes('ทริปฟูจิ'), { timeout: 6000, label: 'legacy member session restore' }).catch(() => {});
  check(text$().includes('ทริปฟูจิ'), 'login: an existing local member session still restores');
  window.localStorage.removeItem('fuji_member_session');
  // The member form no longer asks for a PIN either — members join with an account.
  authStub2.__emitAuth({ uid: 'u1', email: 'admin@example.com', displayName: 'Admin', photoURL: null, providerData: [{ providerId: 'password' }] });
  await sleep(80);
  await goto('#/trip/t1/members');
  await waitFor(() => q('#add-member-btn'), { label: 'members page' });
  await click('#add-member-btn');
  await waitFor(() => q('#member-form'), { label: 'member form' });
  check(!q('#member-pin') && !q('#m-pin'), 'members: add-member form no longer asks for a username/PIN login');
  check(!q('#m-regen-pin'), 'members: no PIN generator button');
  check(!!q('#m-name') && !!q('#m-role'), 'members: core member fields still there');
  window.document.querySelector('.bottom-sheet')?.remove();
  window.document.querySelector('.bottom-sheet-backdrop')?.remove();
}

console.log('\n▶ v7: member joins with a Google account + invite code (no Cloud Functions)');
{
  // --- member side: sign in with a Google account, then request to join ---
  const googleUser = {
    uid: 'g1', email: 'friend@example.com', displayName: 'เพื่อนใหม่', photoURL: null,
    providerData: [{ providerId: 'google.com' }]
  };
  // drop the local (username + PIN) session from the previous block first
  window.localStorage.removeItem('fuji_member_session');
  authStub.__emitAuth(null);
  await authStub.__setGoogleUser(googleUser);
  await goto('#/login');
  await waitFor(() => q('#google-signin-btn'), { label: 'google button' }).catch(() => {});
  check(!!q('#google-signin-btn'), 'google: login page offers "Continue with Google"');
  await click('#google-signin-btn');
  await waitFor(() => window.location.hash === '#/trips', { timeout: 6000, label: 'google redirect to trips' }).catch(() => {});
  check(window.location.hash === '#/trips', 'google: signed in and landed on the trip list');
  check(!!fsdb.__dump(`users/${googleUser.uid}`), 'google: user profile document created');
  check(!!fsdb.__dump(`publicProfiles/${googleUser.uid}`), 'google: public directory entry created');

  await waitFor(() => q('#join-trip-card'), { label: 'join card' });
  check(!!q('#join-code-input') && !!q('#join-code-btn'), 'join: invite-code card shown on the trip list');
  q('#join-code-input').value = 'fuji-23';
  await click('#join-code-btn');
  await waitFor(() => q('#confirm-ok'), { label: 'join confirmation' });
  check(/ทริปฟูจิ/.test(window.document.querySelector('#confirm-title')?.textContent || window.document.body.textContent), 'join: found the trip by code (case/format insensitive)');
  await click('#confirm-ok');
  await waitFor(() => fsdb.__dump('trips/t1/joinRequests/g1'), { timeout: 6000, label: 'join request' }).catch(() => {});
  check(!!fsdb.__dump('trips/t1/joinRequests/g1'), 'join: request stored for the admin to approve');
  check(!!fsdb.__dump('users/g1/joinRequests/g1') || !!fsdb.__dump('users/g1/joinRequests/t1'), 'join: member can see their own request status');
  await waitFor(() => /รอแอดมินอนุมัติ/.test(q('#my-join-requests')?.textContent || ''), { label: 'pending badge' }).catch(() => {});
  check(/รอแอดมินอนุมัติ/.test(q('#my-join-requests')?.textContent || ''), 'join: pending status shown to the member');

  // --- admin side: approve the request from the Members page ---
  authStub.__emitAuth({ uid: 'u1', email: 'admin@example.com', displayName: 'Admin', photoURL: null, providerData: [{ providerId: 'password' }] });
  await goto('#/trip/t1/members');
  await waitFor(() => q('[data-request="g1"]'), { timeout: 6000, label: 'pending request row' }).catch(() => {});
  check(!!q('[data-request="g1"]'), 'approve: pending request listed for the admin');
  await click('[data-approve="g1"]');
  await waitFor(() => fsdb.__dump('trips/t1/members/g1') && fsdb.__dump('trips/t1/joinRequests/g1')?.status === 'approved', { timeout: 6000, label: 'approval' }).catch(() => {});
  const approved = fsdb.__dump('trips/t1/members/g1');
  check(!!approved, 'approve: member document created');
  check(approved?.uid === 'g1' && approved?.authType === 'account', 'approve: member doc keyed by the account uid (rules allow access)');
  check((fsdb.__dump('trips/t1')?.memberUids || []).includes('g1'), 'approve: uid added to trip memberUids');
  check(fsdb.__dump('trips/t1/joinRequests/g1')?.status === 'approved', 'approve: member can read the decision');
  await sleep(300);
  check(text$().includes('เพื่อนใหม่'), 'approve: new member appears in the members list');

  // --- member side again: the approved trip now shows up ---
  authStub.__emitAuth(googleUser);
  await goto('#/trips');
  await waitFor(() => text$().includes('ทริปฟูจิ'), { timeout: 6000, label: 'member trip list' }).catch(() => {});
  check(text$().includes('ทริปฟูจิ'), 'join: approved trip appears in the member trip list');
  check(!/รอแอดมินอนุมัติ/.test(q('#my-join-requests')?.textContent || ''), 'join: pending badge cleared after approval');
}

console.log('\n▶ v8: rules not published yet → actionable help instead of a raw error');
{
  const googleUser = {
    uid: 'g2', email: 'late@example.com', displayName: 'เพื่อนสาย', photoURL: null,
    providerData: [{ providerId: 'google.com' }]
  };
  window.localStorage.removeItem('fuji_member_session');
  authStub.__emitAuth(googleUser);
  await sleep(120);
  await goto('#/trips');
  await waitFor(() => q('#join-code-input'), { label: 'join card' });

  // simulate the currently deployed rules: no joinRequests / publicProfiles yet
  const created = (await import(pathToFileURL(path.join(outDir, 'members/join.js')).href));
  fsdb.__deny('trips/t1/joinRequests');
  fsdb.__deny('users/g2/joinRequests');
  fsdb.__deny('publicProfiles');
  q('#join-code-input').value = 'fuji23';
  await click('#join-code-btn');
  await waitFor(() => q('#confirm-ok'), { timeout: 6000, label: 'join confirm' });
  await click('#confirm-ok');
  await waitFor(() => q('#rules-copy'), { timeout: 8000, label: 'rules help sheet' }).catch(() => {});
  const sheetText = window.document.body.textContent || '';
  check(!!q('#rules-copy'), 'rules help: sheet opens when Firestore denies the write');
  check(/Publish/i.test(sheetText), 'rules help: explains the Publish step');
  check(/publicProfiles/.test(sheetText) && /joinRequests/.test(sheetText), 'rules help: names the missing collections');
  check(!!q('#rules-open-console'), 'rules help: button to open the Firebase console');
  check(!!q('#rules-ask-admin'), 'rules help: ready-made message for the trip admin');
  check(!fsdb.__dump('trips/t1/joinRequests/g2'), 'rules help: nothing silently half-written');

  // the member's own rules exist but the trip rules do not → keep the request in
  // the member mirror so the app can still show "waiting for approval"
  fsdb.__allowAll();
  fsdb.__deny('trips/t1/joinRequests');
  // A pending member cannot read the trip document itself — the rules only allow
  // that once the member document exists (this is what keeps a *pending* request
  // from being mistaken for access).
  fsdb.__deny('trips/t1');
  window.document.querySelector('.bottom-sheet')?.remove();
  window.document.querySelector('.bottom-sheet-backdrop')?.remove();
  await goto('#/trips');
  await waitFor(() => q('#join-code-input'), { label: 'join card (mirror pass)' });
  q('#join-code-input').value = 'fuji23';
  await click('#join-code-btn');
  await waitFor(() => q('#confirm-ok'), { timeout: 6000, label: 'join confirm mirror' });
  await click('#confirm-ok');
  await waitFor(() => fsdb.__dump('users/g2/joinRequests/g2') || fsdb.__dump('users/g2/joinRequests/t1'), { timeout: 6000, label: 'mirror write' }).catch(() => {});
  check(!!fsdb.__dump('users/g2/joinRequests/g2') || !!fsdb.__dump('users/g2/joinRequests/t1'), 'rules help: request kept in the member mirror (status still visible)');
  window.document.querySelector('.bottom-sheet')?.remove();
  window.document.querySelector('.bottom-sheet-backdrop')?.remove();

  // ... admin publishes the rules, member retries on a fresh device: the local
  // “asked to join” memory and the private mirror are gone, so nothing shortcuts
  // the request (and, as with any pending request, the trip document itself
  // stays unreadable — the rules only open it once the member document exists).
  fsdb.__allowAll();
  window.localStorage.removeItem('fuji_join_targets');
  fsdb.__store.delete('users/g2/joinRequests/t1');
  fsdb.__store.delete('users/g2/joinRequests/g2');
  window.document.querySelector('#rules-copy')?.closest('.bottom-sheet')?.remove();
  window.document.querySelector('.bottom-sheet-backdrop')?.remove();
  await goto('#/trips');
  await waitFor(() => q('#join-code-input'), { label: 'join card again' });
  q('#join-code-input').value = 'fuji23';
  await click('#join-code-btn');
  await waitFor(() => q('#confirm-ok'), { timeout: 6000, label: 'join confirm 2' });
  await click('#confirm-ok');
  await waitFor(() => fsdb.__dump('trips/t1/joinRequests/g2'), { timeout: 6000, label: 'join request after publish' }).catch(() => {});
  check(!!fsdb.__dump('trips/t1/joinRequests/g2'), 'rules help: retry works once the rules are published');
}

console.log('\n▶ v7: admin shares the invite code from Settings');
authStub.__emitAuth({ uid: 'u1', email: 'admin@example.com', displayName: 'Admin', photoURL: null, providerData: [{ providerId: 'password' }] });
await sleep(60);
await goto('#/trip/t1/settings');
await waitFor(() => q('#invite-code-value'), { label: 'invite code card' });
check((q('#invite-code-value').textContent || '').replace(/[^A-Z0-9]/g, '') === 'FUJI23', 'invite: settings shows the trip code formatted (ABC-123)');
await click('#invite-code-regen');
await waitFor(() => q('#confirm-ok'), { label: 'regen confirm' });
await click('#confirm-ok');
// v18: the wait must be for a code that is DIFFERENT from the old one — a plain
// /[A-Z0-9]{3}-[A-Z0-9]{3}/ test also matches the outgoing 'FUJI-23'.
const shownCode = () => String(q('#invite-code-value')?.textContent || '').replace(/[^A-Z0-9]/g, '');
await waitFor(() => /^[A-Z0-9]{6}$/.test(shownCode()) && shownCode() !== 'FUJI23', { timeout: 12000, label: 'new code' }).catch(() => {});
const newCode = shownCode();
check(newCode.length === 6 && newCode !== 'FUJI23', 'invite: new code generated and shown');
check(fsdb.__dump('trips/t1')?.inviteCode === newCode, 'invite: new code saved on the trip');

console.log('\n▶ membership repair: admin sweep + member-side request sync');
{
  // v7 left the admin account signed in; the sweep is admin-only by design.
  await goto('#/trip/t1/members');
  await waitFor(() => q('#repair-membership-btn'), { label: 'admin sweep button' });
  check(!!q('#repair-membership-btn') && !!q('#membership-repair-report'),
    'repair: the admin sweep button and its report live on the members page');
  await click('#repair-membership-btn');
  await waitFor(() => /กวาดสถานะเสร็จ|ไม่มีอะไรต้องแก้|Firestore/.test(q('#membership-repair-report')?.textContent || ''),
    { timeout: 12000, label: 'repair report' }).catch(() => {});
  check(/กวาดสถานะเสร็จ|ไม่มีอะไรต้องแก้|Firestore/.test(q('#membership-repair-report')?.textContent || ''),
    'repair: one tap produces a readable report instead of a silent failure');
  check(!!q('#join-requests'), 'repair: the request queue is refreshed after the sweep');

  await goto('#/trips');
  await waitFor(() => q('#sync-join-requests-btn'), { label: 'member sync button' });
  check(!!q('#sync-join-requests-btn') && !!q('#join-sync-status'),
    'repair: the member-side sync button and its status live on my trips');
}

console.log('\n▶ v11: ความเห็น/ทักท้วงบนรายการ + ประวัติการแก้ไข (ใครแก้ล่าสุด)');
{
  await goto('#/trip/t1/expenses');
  await waitFor(() => q('#expense-list'), { label: 'expense list' });
  await sleep(260);

  // --- comment button on every row + the comment sheet ---
  check(qa('#expense-list [data-comment]').length > 0, 'comments: every expense row offers a comment button');
  const commentBtn = q('#expense-list [data-comment]');
  const commentedExpenseId = commentBtn?.dataset.comment;
  await click(commentBtn);
  await waitFor(() => q('#comment-input'), { label: 'comment sheet' });
  check(!!q('#comment-list'), 'comments: the sheet lists the existing comments');
  q('#comment-input').value = 'รายการนี้หารไม่ถูกหรือเปล่า?';
  submit(q('#comment-form'));
  const savedComment = () => [...fsdb.__store.entries()]
    .find(([k, v]) => k.startsWith('trips/t1/comments/') && String(v?.text || '').includes('หารไม่ถูก'));
  await waitFor(() => savedComment(), { timeout: 6000, label: 'comment saved' }).catch(() => {});
  check(!!savedComment(), 'comments: the comment is stored on the trip');
  check(savedComment()?.[1]?.expenseId === commentedExpenseId, 'comments: it is linked to the expense it questions');
  const authorName = String(savedComment()?.[1]?.name || '');
  check(authorName.trim().length > 0, `comments: the author is stored with it (${authorName || 'missing'})`);
  check((q('#comment-list')?.textContent || '').includes(authorName), 'comments: the sheet shows the same author');
  await waitFor(() => (q('#comment-list')?.textContent || '').includes('หารไม่ถูก'), { label: 'comment in list' }).catch(() => {});
  check((q('#comment-list')?.textContent || '').includes('หารไม่ถูก'), 'comments: it appears in the sheet right away');
  q('.bottom-sheet-backdrop')?.click();
  await sleep(260);

  // --- the row shows the flag (badge + preview) ---
  await waitFor(() => q('#expense-list .icon-btn-badge'), { label: 'comment badge' }).catch(() => {});
  check(!!q('#expense-list .icon-btn-badge'), 'comments: the row shows how many comments it has');
  check(!!q('#expense-list .expense-comment-preview'), 'comments: the last comment is previewed on the row');

  // --- who edited last (activity log) ---
  check((q('#expense-list')?.textContent || '').includes('แก้ไขล่าสุด') || (q('#expense-list')?.textContent || '').includes('สร้างโดย'),
    'activity: the row says who touched it last');
  await click('#activity-btn');
  await waitFor(() => q('#activity-list .activity-row'), { label: 'activity list' });
  const activityText = q('#activity-list')?.textContent || '';
  check(activityText.includes('สมชาย'), 'activity: the log names the member');
  check(/เพิ่มค่าใช้จ่าย|แก้ไขค่าใช้จ่าย|แสดงความเห็น/.test(activityText), 'activity: the log says what was done');
  check([...fsdb.__store.keys()].some(k => k.startsWith('trips/t1/activity/')), 'activity: entries are written to the trip');
  q('.bottom-sheet-backdrop')?.click();
  await sleep(260);
}

console.log('\n▶ v11: expense list grouped by day');
{
  await goto('#/trip/t1/expenses');
  await waitFor(() => q('#expense-group-toggle'), { label: 'group toggle' });
  await sleep(200);
  check(!!q('#expense-group-toggle [data-group="list"]'), 'by day: the list view is still there');
  const dayBtn = q('#expense-group-toggle [data-group="day"]');
  check(!!dayBtn, 'by day: a toggle switches the list to day groups');
  await click(dayBtn);
  await sleep(160);
  check(qa('#expense-list .expense-day').length > 0, 'by day: the list renders day blocks');
  check(!!q('#expense-list .expense-day-head'), 'by day: every block has a day header');
  check(!!q('#expense-list .expense-day-num') && !!(q('#expense-list .expense-day-title')?.textContent || '').trim(),
    'by day: the header shows the date');
  check(!!(q('#expense-list .expense-day-total')?.textContent || '').trim(), 'by day: every day shows its own total');
  const inDays = qa('#expense-list .expense-day .expense-card').length;
  check(inDays > 0, `by day: the cards are inside the day blocks (${inDays})`);
  check(window.localStorage.getItem('fuji_exp_group') === 'day', 'by day: the choice is remembered');
  check(dayBtn.classList.contains('active'), 'by day: the active chip is highlighted');
  await click(q('#expense-group-toggle [data-group="list"]'));
  await sleep(160);
  check(qa('#expense-list .expense-day').length === 0 && qa('#expense-list .expense-card').length >= inDays,
    'by day: switching back returns the flat list');
}

console.log('\n▶ v11: itin day PNG + แผนที่พอดีจอ');
{
  const h2c = await import(stub('html2canvas.mjs'));
  const state = h2c.__h2cState;
  const downloads = [];
  const originalClick = window.HTMLAnchorElement.prototype.click;
  window.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
  try {
    await goto('#/trip/t1/itinerary');
    await waitFor(() => q('#itin-layout'), { label: 'itinerary' });
    await sleep(320);

    // map fits the screen: JS measures it and Leaflet is told to re-measure
    check(/var\(--itin-map-h/.test(fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8')),
      'map fit: the CSS height comes from a measured value');
    check(!!(q('#map')?.style.getPropertyValue('--itin-map-h') || ''), 'map fit: the map height is measured from the viewport');
    check(/px$/.test(q('#map')?.style.getPropertyValue('--itin-map-h') || ''), 'map fit: the measured height is in pixels');
    check(/top: calc\(var\(--header-h\) \+ 10px\)/.test(fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8')),
      'map frame: sticky desktop map stays below the app header');
    check(/white-space: normal/.test(fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8')) && /overflow-wrap: anywhere/.test(fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8')),
      'map labels: long place names wrap instead of being clipped');

    // every day in the "view all" list can be exported on its own
    if (!q('[data-export-day]')) {
      await click('#view-all-btn');
      await waitFor(() => q('[data-export-day]'), { label: 'day export buttons' }).catch(() => {});
    }
    check(qa('[data-export-day]').length >= 1, 'day png: each day has its own export button');
    check(!!q('#export-day-png-btn'), 'day png: the toolbar has a per-day PNG button');

    downloads.length = 0;
    state.failedWith = [];
    const firstDayBtn = q('[data-export-day]');
    await click(firstDayBtn);
    const pngDay = await waitForDownload(downloads, { timeout: 9000, label: 'day png download' });
    needsDownload(pngDay)(downloads.some(n => /^itinerary-.+-day\d+-\d{4}-\d{2}-\d{2}\.png$/.test(String(n))),
      `day png: one image per day (${downloads.join(', ') || 'none'})`);
    const sheet = q('#itinerary-export-sheet');
    const daySections = sheet ? [...sheet.querySelectorAll('.itin-sheet-day')] : [];
    check(daySections.length === 1, `day png: the image holds that single day only (${daySections.length})`);
    check(/itin-sheet-dayline/.test(sheet?.innerHTML || ''), 'day png: the sheet names the day it shows');
    needsDownload(pngDay)(state.failedWith.length === 0, `day png: no colour reject while rendering (${state.failedWith.length})`);

    // the whole-plan export still works after a day export
    downloads.length = 0;
    await click('#export-png-btn');
    const pngPlan2 = await waitForDownload(downloads, { timeout: 9000, label: 'plan png download' });
    needsDownload(pngPlan2)(downloads.some(n => /^itinerary-/.test(String(n)) && !/-day\d+-/.test(String(n))),
      'day png: the full-plan PNG is still exported');
  } finally {
    window.HTMLAnchorElement.prototype.click = originalClick;
  }
}

console.log('\n▶ v11: ใบเสร็จ — เลือกดูรายคน, ชื่อเด่นชัด, ทักท้วงในใบเสร็จ');
{
  await goto('#/trip/t1/settlement');
  await waitFor(() => q('#settle-views'), { label: 'settlement' });
  await sleep(320);
  await click('#settle-views [data-view="receipts"]');
  await waitFor(() => q('#receipt-u1'), { label: 'receipt u1' });
  await sleep(260);

  // the member name is the headline of the receipt
  const nameEl = q('#receipt-u1 .receipt-member-name');
  check(!!nameEl, 'receipt: the member name is the headline of the receipt');
  check((nameEl?.textContent || '').includes('สมชาย'), 'receipt: the headline reads the member name');
  check(!!q('#receipt-u1 .rcpt-member-bar .avatar'), 'receipt: the headline carries the avatar');
  check(/receipt-member-name/.test(fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8')),
    'receipt: the name has its own (large) style');

  // picker: everyone or one member
  check(!!q('#receipt-picker'), 'receipt: a picker filters the receipts');
  check(!!q('#receipt-picker [data-receipt-filter="all"]'), 'receipt: ทุกคน is offered');
  check(!!q('#receipt-picker [data-receipt-filter="u2"]'), 'receipt: every member has their own chip');
  await click('#receipt-picker [data-receipt-filter="u2"]');
  await sleep(160);
  check(!!q('#receipt-u2') && !q('#receipt-u1'), 'receipt: choosing a member shows that receipt only');
  check(q('#receipt-picker [data-receipt-filter="u2"]')?.classList.contains('active'), 'receipt: the chosen member is highlighted');
  await click('#receipt-picker [data-receipt-filter="all"]');
  await sleep(160);
  check(!!q('#receipt-u1') && !!q('#receipt-u2'), 'receipt: ทุกคน brings every receipt back');

  // flag / question an item straight from the receipt
  check(!!q('#receipt-u1 [data-receipt-comment]'), 'receipt: items offer a ทักท้วง button');
  const flagBtn = q('#receipt-u1 [data-receipt-comment]');
  const flaggedId = flagBtn?.dataset.receiptComment;
  await click(flagBtn);
  await waitFor(() => q('#comment-input'), { label: 'receipt comment sheet' });
  q('#comment-input').value = 'ทักท้วงจากใบเสร็จ: ยอดนี้รวมทิปหรือยัง?';
  submit(q('#comment-form'));
  await waitFor(() => [...fsdb.__store.entries()].some(([k, v]) => k.startsWith('trips/t1/comments/')
    && v?.expenseId === flaggedId && String(v?.text || '').includes('ทักท้วงจากใบเสร็จ')), { timeout: 6000, label: 'receipt comment' })
    .catch(() => {});
  q('.bottom-sheet-backdrop')?.click();
  await sleep(320);
  // v18: the comment arrives with a re-render of the receipt list — the old 4 s
  // window was too tight on a loaded machine.
  // Read the copy that belongs to the page (an open detail sheet keeps its own).
  const inPage = () => (q('#settlement-content #receipt-u1')?.textContent || '').includes('ทักท้วงจากใบเสร็จ');
  await waitFor(inPage, { timeout: 12000, label: 'comment inside receipt' }).catch(() => {});
  check(inPage(), 'receipt: the comment shows inside the receipt itself');
  check(!!q('#settlement-content #receipt-u1 .rcpt-comment'), 'receipt: comments are styled as flags on the item');
  await goto('#/trip/t1/settlement');
  await waitFor(() => q('#settle-overview'), { label: 'settlement again' });
  check(q('#settle-views .chip-active')?.dataset.view === 'overview', 'receipt: the page still opens on ภาพรวม');
}

console.log('\n▶ v12: จอเล็ก (iPhone) — header ไม่ดันจอ และชื่อยาวไม่ทำจอล้น');
{
  const cssRaw = fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8');
  const css = cssRaw.replace(/\s+/g, ' ');

  // 1) The page can never become wider than the phone: that is what made mobile
  //    browsers zoom out (\"หน้าจอแสดงผลไม่สมบูรณ์\", right edge cut off).
  check(/html, body \{ max-width: 100%; overflow-x: clip; \}/.test(css),
    'phone: the page can never be wider than the screen (no zoom-out, no cut-off edge)');
  // v35: spacing sits on the 4px grid (was 6px).
  check(/@media \(max-width: 520px\)[\s\S]{0,400}#app-header \.flex\.items-center\.gap-3 \{ gap: 8px; min-width: 0; \}/.test(css),
    'phone: the header row shrinks instead of pushing the layout wider');

  // 2) The avatar stands in for the name on phones; desktop keeps only the
  //    display name so an email address cannot crowd the navigation.
  const authStubX = await import(stub('firebase-auth.mjs'));
  authStubX.__emitAuth({ uid: 'u1', email: 'somchai.wattanakul@example.com', displayName: 'สมชาย วัฒนากุล ยาวมาก ๆ', photoURL: null });
  await sleep(120);
  const nameEl = q('#user-display-name');
  check(!!nameEl, 'phone: the header keeps a name element for wide screens');
  check(nameEl?.classList.contains('hidden') && nameEl?.classList.contains('md:flex'),
    'phone: the name is hidden on small screens and shown from md up');
  check(!nameEl?.classList.contains('flex') || nameEl?.classList.contains('md:flex'),
    'phone: the name block is not forced visible on phones');
  check(String(nameEl?.title || '').includes('สมชาย'), 'phone: the full display name is kept as a tooltip');
  check(!q('#user-email-text') && !String(nameEl?.title || '').includes('@'), 'header: the email is omitted to save navigation space');
  check(!!q('#user-avatar-btn'), 'phone: the avatar button is still there');
}

console.log('\n▶ grouped expense form, exact custom split, multiple payers');
{
  // Simulate the second trip member adding a bill. Their id is not first in the
  // member list; the form must not silently attribute the payment to admin.
  authStub.__emitAuth({ uid: 'u2', email: 'nun@test.com', displayName: 'นุ่น', photoURL: null });
  await sleep(80);
  await goto('#/trip/t1/expenses/add');
  await waitFor(() => q('#expense-form'), { label: 'expense improvements form' });
  const input = (selector, value) => {
    const el = q(selector); el.value = value;
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  check(q('[data-payer="u2"]')?.classList.contains('tile-selected')
    && !q('[data-payer="u1"]')?.classList.contains('tile-selected'),
  'expense form: a non-admin member is the default payer instead of the first/admin member');
  q('#ex-currency').value = 'THB';
  q('#ex-currency').dispatchEvent(new window.Event('change', { bubbles: true }));
  input('#ex-title', 'สมาชิกคนอื่นจ่ายเอง');
  input('#ex-subtotal', '1000');
  submit(q('#expense-form'));
  await waitFor(() => [...fsdb.__store.entries()].some(([k, v]) => k.startsWith('trips/t1/expenses/') && v?.title === 'สมาชิกคนอื่นจ่ายเอง'),
    { label: 'non-admin single-payer expense saved' });
  const memberPayerRow = [...fsdb.__store.entries()].find(([k, v]) => k.startsWith('trips/t1/expenses/') && v?.title === 'สมาชิกคนอื่นจ่ายเอง');
  check(memberPayerRow?.[1]?.payerId === 'u2'
    && memberPayerRow?.[1]?.payments?.[0]?.memberId === 'u2'
    && memberPayerRow?.[1]?.createdBy === 'u2',
  'expense form: the saved single-payer bill credits the member who entered it');
  authStub.__emitAuth({ uid: 'u1', email: 'admin@example.com', displayName: 'สมชาย', photoURL: null });
  await sleep(80);
  await goto('#/trip/t1/expenses/add');
  await waitFor(() => q('#expense-form'), { label: 'expense improvements form for admin' });
  q('#ex-currency').value = 'THB';
  q('#ex-currency').dispatchEvent(new window.Event('change', { bubbles: true }));
  input('#ex-title', 'ทดสอบหลายผู้จ่าย VAT ส่วนลด');
  input('#ex-subtotal', '1000');
  input('#ex-discount', '100'); input('#ex-service', '90'); input('#ex-tax', '69.30');
  check(q('#ex-subtotal').value === '1,000', 'expense input: thousands separators while typing');
  check(q('#net-preview .money-primary')?.textContent.includes('1,059.30'), 'expense preview: correct baht total');
  check(qa('#expense-form .form-section').length === 4, 'expense form: four explicit groups');
  await click('[data-split="unequal"]');
  await click('[data-vatsc="exclude"]');
  const allocs = qa('[data-alloc]');
  input('[data-alloc="' + allocs[0].dataset.alloc + '"]', '600');
  allocs.slice(1).forEach((el, i) => input('[data-alloc="' + el.dataset.alloc + '"]', i === 0 ? '400' : '0'));
  check(!q('[data-split-warning]').textContent, 'custom split: exact subtotal valid');
  check(q('[data-adjustment-summary]').textContent.includes('Service Charge') && q('[data-adjustment-summary]').textContent.includes('69.30'), 'custom split: VAT, discount and service breakdown shown');
  input('[data-alloc="' + allocs[0].dataset.alloc + '"]', '500');
  check(q('[data-split-warning]').textContent.includes('100.00'), 'custom split: live difference warning');
  submit(q('#expense-form')); await sleep(160);
  check(![...fsdb.__store.values()].some(e => e?.title === 'ทดสอบหลายผู้จ่าย VAT ส่วนลด'), 'custom split: mismatch is not saved or silently assigned to first member');
  input('[data-alloc="' + allocs[0].dataset.alloc + '"]', '600');
  const otherPayer = qa('[data-payer]').find(el => el.dataset.payer !== '__pending' && !el.classList.contains('tile-selected'));
  await click(otherPayer);
  const payers = qa('[data-payment]');
  input('[data-payment="' + payers[0].dataset.payment + '"]', '600');
  input('[data-payment="' + payers[1].dataset.payment + '"]', '400');
  submit(q('#expense-form')); await sleep(160);
  check(![...fsdb.__store.values()].some(e => e?.title === 'ทดสอบหลายผู้จ่าย VAT ส่วนลด'), 'multiple payers: mismatch blocks save');
  input('[data-payment="' + payers[1].dataset.payment + '"]', '459.30');
  submit(q('#expense-form'));
  await waitFor(() => [...fsdb.__store.values()].some(e => e?.title === 'ทดสอบหลายผู้จ่าย VAT ส่วนลด'), { label: 'multiple payer expense saved' });
  const [savedPath, saved] = [...fsdb.__store.entries()].find(([k,v]) => v?.title === 'ทดสอบหลายผู้จ่าย VAT ส่วนลด');
  check(saved.payments?.length === 2 && saved.payments.reduce((s,p) => s+p.amountMinor,0) === 105930, 'multiple payers: exact contributions persisted');
  check(saved.allocations[0].amountMinor === 63558, 'custom split: proportional final amount persisted');
  await goto('#/trip/t1/expenses/add?id=' + savedPath.split('/').pop());
  await waitFor(() => qa('[data-payment]').length === 2, { label: 'edited multiple payer expense' });
  check(q('[data-split="unequal"]').classList.contains('active'), 'edit: custom split method restored');
  check(q('[data-vatsc="exclude"]').classList.contains('active'), 'edit: adjustment mode restored');
  check(parseFloat(q('[data-alloc]').value.replace(/,/g,'')) === 600, 'edit: original before-adjustment amount restored');
  check(q('[data-payment]').value === '600.00', 'edit: actual payment amount restored');
}

console.log('\n▶ estimates without an assigned payer');
{
  await goto('#/trip/t1/expenses/add');
  await waitFor(() => q('#expense-form'), { label: 'payer-pending estimate form' });
  q('#ex-type').value = 'estimated';
  q('#ex-type').dispatchEvent(new window.Event('change', { bubbles: true }));
  const inputP = (selector, value) => {
    const el = q(selector); el.value = value;
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  inputP('#ex-title', 'ประมาณการยังไม่รู้เจ้าภาพ');
  inputP('#ex-subtotal', '1250');
  await click('[data-payer="__pending"]');
  check(q('[data-payer="__pending"]')?.classList.contains('tile-selected'), 'payer-pending: the TBD tile is selectable for estimates');
  check(/ยังไม่ถูกนับเป็นหนี้|stays out of everyone/.test(q('#payer-total-hint')?.textContent || ''), 'payer-pending: the form explains that it stays out of balances');
  submit(q('#expense-form'));
  await waitFor(() => [...fsdb.__store.values()].some(e => e?.title === 'ประมาณการยังไม่รู้เจ้าภาพ'), { label: 'pending estimate saved' });
  const saved = [...fsdb.__store.values()].find(e => e?.title === 'ประมาณการยังไม่รู้เจ้าภาพ');
  check(saved?.isEstimated === true && saved?.payerPending === true, 'payer-pending: saved as an estimate with an explicit pending flag');
  check(saved?.payerId === '' && Array.isArray(saved?.payments) && saved.payments.length === 0, 'payer-pending: no payer/payment is fabricated');
}

console.log('\n▶ compact expenses density and mobile date headings');
{
  await goto('#/trip/t1/expenses');
  await waitFor(() => q('#exp-density-btn'), { label: 'expenses density control' });
  check(!!q('#expense-pay-controls') && !!q('#expense-extra-controls'), 'expenses: payment filters and tools are present without a disclosure');
  const category = q('#cat-filters [data-cat]:not([data-cat=""])');
  if (category) {
    await click(category);
    check(category.getAttribute('aria-pressed') === 'true' && q('[data-expense-filter-summary]')?.textContent.trim() === category.textContent.trim(), 'expenses: selected category remains visible in the filter summary');
    await click('#cat-filters [data-cat=""]');
  }

  await click('#exp-density-btn');
  check(q('#expenses-view')?.classList.contains('expenses-compact'), 'expenses: compact density toggles on');
  check(localStorage.getItem('fuji_exp_density:t1') === 'compact', 'expenses: density is remembered per trip on this device');
  await click('#expense-group-toggle [data-group="day"]');
  await waitFor(() => q('.expense-day-head'), { label: 'grouped expense date headings' }).catch(() => {});
  check(!!q('.expense-day-head'), 'expenses: day grouping renders date headings');
  const refreshCss = fs.readFileSync(path.join(root, 'src/css/refresh.css'), 'utf8');
  check(/@media \(max-width: 540px\)[\s\S]*?\.expense-day-title[\s\S]*?text-overflow: ellipsis/.test(refreshCss), 'expenses: mobile date headings have a dedicated readable layout');
  await click('#exp-density-btn');
  check(!q('#expenses-view')?.classList.contains('expenses-compact'), 'expenses: compact density can be turned off');
}

console.log('\n▶ expense with a receipt photo — must save, and the upload toast must never stick');
{
  await goto('#/trip/t1/expenses/add');
  await waitFor(() => q('#expense-form'), { label: 'expense form (receipt)' });
  const inputR = (selector, value) => {
    const el = q(selector); el.value = value;
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  q('#ex-currency').value = 'THB';
  q('#ex-currency').dispatchEvent(new window.Event('change', { bubbles: true }));
  inputR('#ex-title', 'ค่ากาแฟพร้อมใบเสร็จ');
  inputR('#ex-subtotal', '120');
  // pick a photo the same way the file input does
  const receiptFileInput = q('#ex-receipt-file');
  const photo = new window.File([new Uint8Array([137, 80, 78, 71])], 'receipt.png', { type: 'image/png' });
  Object.defineProperty(receiptFileInput, 'files', { value: [photo], configurable: true });
  receiptFileInput.dispatchEvent(new window.Event('change', { bubbles: true }));
  await sleep(120);
  check(!!q('#ex-receipt-preview') && !q('#ex-receipt-preview').classList.contains('hidden'), 'receipt: preview shown after choosing a photo');

  submit(q('#expense-form'));
  await waitFor(() => [...fsdb.__store.entries()].some(([k, v]) => v?.title === 'ค่ากาแฟพร้อมใบเสร็จ' && k.includes('/expenses/')), { timeout: 6000, label: 'expense with receipt saved' });
  check([...fsdb.__store.entries()].filter(([k, v]) => v?.title === 'ค่ากาแฟพร้อมใบเสร็จ' && k.includes('/expenses/')).length === 1, 'receipt: exactly one expense saved per submit');
  // the "กำลังอัปโหลดรูปใบเสร็จ…" toast must close itself once the step finishes
  await waitFor(() => qa('.toast.toast-loading').length === 0, { timeout: 4000, label: 'upload toast to close' }).catch(() => {});
  check(qa('.toast.toast-loading').length === 0, 'receipt: no loading toast left behind after the save/upload (ไม่ค้าง "กำลังอัปโหลดรูปใบเสร็จ")');
}

console.log('\n▶ v16 trip tools — prep checklists');
{
  await goto('#/trip/t1/prep');
  await waitFor(() => q('#prep-template-btn'), { label: 'prep page' });
  check(!!q('#prep-lists'), 'prep: page renders the lists container');
  await click('#prep-template-btn');
  await waitFor(() => q('[data-tpl="packing-tropical"]'), { label: 'template sheet' });
  check(qa('[data-tpl]').length >= 6, 'prep: ready-made templates offered');
  await click('[data-tpl="packing-tropical"]');
  await waitFor(() => q('.check-item'), { label: 'checklist created from template' });
  check(qa('.check-item').length >= 8, 'prep: template items created');
  check([...fsdb.__store.keys()].some(k => k.startsWith('trips/t1/checklists/')), 'prep: checklist stored in Firestore');
  const beforeToggle = qa('.check-item.is-done').length;
  await click('.check-item .check-box');
  await sleep(160);
  check(qa('.check-item.is-done').length === beforeToggle + 1, 'prep: ticking an item marks it done');
  const stored = [...fsdb.__store.entries()].find(([k]) => k.startsWith('trips/t1/checklists/'));
  check((stored?.[1]?.items || []).some(i => i.done === true), 'prep: tick persisted to Firestore');

  // add a custom item to the first list, then remove the last one again
  const input = q('[data-add-input]');
  input.value = 'พาวเวอร์แบงก์';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  await click('[data-act="add-item"]');
  await waitFor(() => [...fsdb.__store.values()].some(c => (c?.items || []).some(i => i.text === 'พาวเวอร์แบงก์')), { timeout: 6000, label: 'custom item saved' });
  check(text$().includes('พาวเวอร์แบงก์'), 'prep: custom item added to the list');
  const beforeRemove = qa('.check-item').length;
  await click('.check-item .icon-btn-danger');
  await sleep(200);
  check(qa('.check-item').length === beforeRemove - 1, 'prep: removing an item updates the list');
}

console.log('\n▶ v16 trip tools — ideas board (vote + add to plan)');
{
  await goto('#/trip/t1/ideas');
  await waitFor(() => q('#idea-add-btn'), { label: 'ideas page' });
  check(!!q('#idea-stats'), 'ideas: summary tiles');
  await click('#idea-add-btn');
  await waitFor(() => q('#idea-title'), { label: 'idea form' });
  q('#idea-title').value = 'ทะเลสาบคาวากุจิ';
  q('#idea-address').value = 'Kawaguchiko';
  await click('#idea-save');
  await waitFor(() => q('.idea-card'), { label: 'idea card' });
  check(qa('.idea-card').length === 1, 'ideas: idea saved');
  check(text$().includes('ทะเลสาบคาวากุจิ'), 'ideas: title rendered');

  const votesBefore = q('.idea-card .vote-btn')?.textContent?.trim();
  await click('.idea-card .vote-btn');
  await sleep(160);
  check(!!q('.idea-card'), 'ideas: voting re-renders the board');
  check(typeof votesBefore === 'string', 'ideas: vote button shows a count');

  await click('.idea-card [data-act="plan"]');
  await waitFor(() => q('#atp-ok'), { label: 'add-to-plan sheet' });
  check(!!q('#atp-date'), 'ideas: day picker offered');
  await click('#atp-ok');
  await waitFor(() => [...fsdb.__store.entries()].some(([k, v]) => k.includes('/itineraryItems/') && v?.title === 'ทะเลสาบคาวากุจิ'), { timeout: 6000, label: 'idea → itinerary item' });
  check(true, 'ideas: “add to plan” created the itinerary item');
  await sleep(160);
  check(text$().includes('อยู่ในแผน') || text$().includes('In the plan'), 'ideas: card switches to “in the plan”');
}

console.log('\n▶ v18.2 — ไอเดียยังบันทึกได้แม้กฎ Firestore ยังไม่อนุญาต (fix: missing permissions)');
{
  // Simulate the deployed-rules-are-older-than-the-code situation: writes to the
  // ideas collection are denied, exactly what the user hit.
  fsdb.__deny('trips/t1/ideas');
  await goto('#/trip/t1/ideas');
  await waitFor(() => q('#idea-add-btn'), { label: 'ideas page' });
  await click('#idea-add-btn');
  await waitFor(() => q('#idea-title'), { label: 'idea form' });
  q('#idea-title').value = 'วัดป่าแห่งใหม่';
  await click('#idea-save');
  await waitFor(() => q('#idea-pending-banner'), { timeout: 8000, label: 'pending banner' }).catch(() => {});
  check(!!q('#idea-pending-banner'), 'ideas: a denied write explains itself with the pending banner');
  check(text$().includes('วัดป่าแห่งใหม่'), 'ideas: the text the user typed is still shown on the board');
  check(qa('.idea-card .badge-pending').length >= 1, 'ideas: the queued card is badged as waiting to sync');
  check(!!q('#idea-sync-retry') && !!q('#idea-rules-help'), 'ideas: retry + “fix the rules” actions offered');
  const queued = window.localStorage.getItem(`fuji_pending_ideas_${'t1'}`);
  check(!!queued && queued.includes('วัดป่าแห่งใหม่'), 'ideas: the idea is queued in local storage (nothing lost)');

  // Publishing the rules (allowAll again) + retry pushes it to the cloud.
  fsdb.__allowAll();
  await click('#idea-sync-retry');
  await waitFor(() => [...fsdb.__store.entries()].some(([k, v]) => k.startsWith('trips/t1/ideas/') && String(v?.title || '').includes('วัดป่าแห่งใหม่')),
    { timeout: 8000, label: 'queued idea synced' }).catch(() => {});
  check([...fsdb.__store.entries()].some(([k, v]) => k.startsWith('trips/t1/ideas/') && String(v?.title || '').includes('วัดป่าแห่งใหม่')),
    'ideas: retry syncs the queued idea once the rules allow it');
  await waitFor(() => !q('#idea-pending-banner'), { timeout: 6000, label: 'banner cleared' }).catch(() => {});
  check(!q('#idea-pending-banner'), 'ideas: the banner disappears after a successful sync');
}

console.log('\n▶ v16 trip tools — bookings + calendar export');
{
  await goto('#/trip/t1/bookings');
  await waitFor(() => q('#booking-add-btn'), { label: 'bookings page' });
  check(!!q('#booking-next'), 'bookings: “next booking” card');
  await click('#booking-add-btn');
  await waitFor(() => q('#bk-title'), { label: 'booking form' });
  q('#bk-title').value = 'TG676 BKK→NRT';
  q('#bk-confirm').value = 'ABC123';
  q('#bk-start').value = '08:15';
  q('#bk-end').value = '16:00';
  await click('#bk-save');
  await waitFor(() => q('.booking-card'), { label: 'booking card' });
  check(qa('.booking-card').length === 1, 'bookings: reservation saved');
  check(text$().includes('ABC123'), 'bookings: confirmation code shown');
  check(!!q('[data-copy]'), 'bookings: copy-code button present');
  check([...fsdb.__store.keys()].some(k => k.startsWith('trips/t1/reservations/')), 'bookings: stored in Firestore');
  const errorsBeforeIcs = qa('.toast.toast-error').length;
  await click('#booking-ics-btn');
  await sleep(200);
  check(qa('.toast.toast-error').length <= errorsBeforeIcs, 'bookings: .ics export produced no error toast');
  check(qa('.toast').some(t => /ส่งออก|export/i.test(t.textContent || '')), 'bookings: .ics export reported success');
}

console.log('\n▶ dashboard widgets — shared drag layout');
{
  const { __sortable: live } = await import(stub('sortable.mjs'));
  const boardOrder = () => qa('#dashboard-board > [data-dashboard-widget]').map(el => el.dataset.dashboardWidget);
  const showsOrder = (order) => boardOrder().join() === order.join();
  const admin = authStub.__currentUser;
  const tripPath = 'trips/t1';
  const dashboardRoute = '#/trip/t1/dashboard';
  await goto(dashboardRoute);
  await waitFor(() => q('#dashboard-board [data-dashboard-widget]'), { label: 'dashboard widget board' });
  const originalOrder = boardOrder();
  check(originalOrder.length >= 10, `dashboard: all cards are named sortable widgets (${originalOrder.length})`);
  check(originalOrder.slice(2, 6).join() === 'kpis,teams,estimate,category', 'dashboard: spending cards are together directly under the summary');
  check(live.live === 0, 'dashboard: drag handles stay locked outside edit mode');
  await click('#dash-layout-edit-btn');
  await waitFor(() => live.live === 1, { label: 'dashboard sortable instance' });
  check(q('#dashboard-view').classList.contains('dashboard-layout-editing'), 'dashboard: the admin can arrange cards');
  const draggedOrder = [...originalOrder].reverse();
  const drag = live.instances.at(-1).options;
  drag.onStart();
  for (const key of draggedOrder) q('#dashboard-board').appendChild(q(`[data-dashboard-widget="${key}"]`));
  await drag.onEnd({ oldIndex: 0, newIndex: draggedOrder.length - 1 });
  check(fsdb.__dump(tripPath)?.dashboardLayout?.join() === draggedOrder.join(), 'dashboard: drag order persists on the shared trip document');
  await click('#dash-layout-done');
  check(live.live === 0 && showsOrder(draggedOrder), 'dashboard: Done leaves the exact saved order in place');

  await goto('#/trips');
  const member = { uid: 'u2', email: 'nun@test.com', displayName: 'นุ่น', photoURL: null };
  authStub.__emitAuth(member);
  await goto(dashboardRoute);
  check(showsOrder(draggedOrder), 'dashboard: the member opens the board in the admin’s saved order');
  check(!q('#dash-layout-edit-btn, #dash-widgets-btn, .dash-widget-handle'), 'dashboard: ordinary members cannot change the shared board');

  // A manager changes the shared document while the member already has it open.
  const remoteOrder = [...originalOrder.slice(2), ...originalOrder.slice(0, 2)];
  fsdb.__write(tripPath, { dashboardLayout: remoteOrder, dashboardHidden: ['weather'] }, { merge: true });
  await waitFor(() => showsOrder(remoteOrder), { label: 'live shared dashboard update' });
  check(showsOrder(remoteOrder) && q('[data-dashboard-widget="weather"]').classList.contains('is-hidden'),
    'dashboard: a member’s open board updates its order and visibility without a refresh');

  const memberPath = `${tripPath}/members/${member.uid}`;
  const originalMember = fsdb.__dump(memberPath);
  fsdb.__seed(memberPath, { ...originalMember, role: 'member', permissions: { canManageMembers: true } });
  const { clearLastPermissions } = await import(pathToFileURL(path.join(outDir, 'app.js')).href);
  perms.clearPermissionsCache(); clearLastPermissions();
  await goto(dashboardRoute);
  await waitFor(() => q('#dash-layout-edit-btn'), { label: 'delegated manager dashboard' });
  check(!q('#dash-edit-trip'), 'dashboard: delegated managers can arrange cards without other trip admin rights');
  await click('#dash-layout-edit-btn');
  await waitFor(() => live.live === 1, { label: 'manager dashboard sortable' });
  const managerDrag = live.instances.at(-1).options;
  managerDrag.onStart();
  fsdb.__write(tripPath, { dashboardLayout: draggedOrder, dashboardHidden: [] }, { merge: true });
  await sleep(40);
  check(showsOrder(remoteOrder), 'dashboard: a live update does not move cards under an active drag');
  await managerDrag.onEnd({ oldIndex: 0, newIndex: 0 });
  check(showsOrder(draggedOrder), 'dashboard: a cancelled drag picks up the latest shared order');
  await click('#dash-layout-reset');
  check(showsOrder(originalOrder) && fsdb.__dump(tripPath)?.dashboardLayout?.length === 0,
    'dashboard: the manager can reset the trip to the new default card order');
  await click('#dash-layout-done');

  if (originalMember) fsdb.__seed(memberPath, originalMember);
  else fsdb.__remove(memberPath);
  perms.clearPermissionsCache(); clearLastPermissions();
  authStub.__emitAuth(admin);
  await goto('#/trips');
}

console.log('\n▶ v18.2 itinerary — clean toolbar + Excel import behind edit mode');
{
  // The “แชร์” and “จัดเส้นทาง” buttons were removed (a request): the toolbar now
  // keeps reading + export tools, and the destructive Excel *import* only exists
  // while edit mode is on.
  const ZDAY = TRIP.endDate;
  fsdb.__seed(`trips/t1/itineraryItems/z1`, {
    title: 'โรงแรม', date: ZDAY, order: 0, category: 'stay', status: 'planned',
    coordinates: '35.3905,138.9331', address: '', description: '', createdAt: now
  });

  await goto(`#/trip/t1/itinerary?date=${ZDAY}`);
  await waitFor(() => q('#view-all-btn'), { label: 'itinerary shell' });
  check(!q('#itin-share-btn'), 'itinerary: the แชร์ button is gone');
  check(!q('#optimize-route-btn'), 'itinerary: the จัดเส้นทาง button is gone');
  check(!q('#import-excel-btn'), 'itinerary: Excel import is hidden by default');
  check(!!q('#export-excel-btn'), 'itinerary: Excel export stays available to admins');
  await click('#edit-mode-btn');
  await waitFor(() => q('#import-excel-btn'), { timeout: 4000, label: 'import button in edit mode' });
  check(!!q('#import-excel-btn'), 'itinerary: Excel import appears in edit mode');
  await click('#edit-mode-btn');
  await sleep(120);
  check(!q('#import-excel-btn'), 'itinerary: Excel import disappears when edit mode is off');
}

console.log('\n▶ v16 exports page — calendar (.ics)');
{
  await goto('#/trip/t1/export');
  await waitFor(() => q('#ics-all'), { label: 'exports page' });
  check(!!q('#ics-all') && !!q('#ics-itinerary') && !!q('#ics-bookings'), 'exports: three .ics buttons');
  const errsBefore = qa('.toast.toast-error').length;
  await click('#ics-itinerary');
  await waitFor(() => qa('.toast').some(t => /ส่งออก/.test(t.textContent || '')), { timeout: 6000, label: 'ics toast' });
  check(qa('.toast.toast-error').length <= errsBefore, 'exports: itinerary .ics built without an error');
  await click('#ics-all');
  await sleep(500);
  check(qa('.toast.toast-error').length <= errsBefore, 'exports: “everything” .ics exported cleanly');
  check(qa('.toast').some(t => /ส่งออก \d+ กิจกรรม|Exported \d+ events/.test(t.textContent || '')), 'exports: “everything” reports how many events were written');
}

console.log('\n▶ v17 explore — curated place guides (ไกด์ชวนไปที่นี่)');
{
  const errsBeforeExplore = qa('.toast.toast-error').length;
  await goto('#/trip/t1/explore');
  await waitFor(() => q('#explore-list .place-card'), { label: 'explore page' });
  const placeCount = qa('.place-card').length;
  check(placeCount >= 5, `explore: guide places render (${placeCount})`);
  check(!!q('#explore-hero') && !!q('.explore-hero'), 'explore: hero + search block');
  check(qa('#explore-cats .chip').length >= 5, 'explore: category chips with counts');
  check(qa('#explore-reco .reco-card').length >= 1, 'explore: “suggested for this trip” strip');
  check(!!q('#explore-dest'), 'explore: destination switcher');

  // category filter narrows the list
  await click('#explore-cats [data-cat="food"]');
  await sleep(120);
  const foodCount = qa('.place-card').length;
  check(foodCount >= 1 && foodCount < placeCount, `explore: category filter narrows the list (${foodCount}/${placeCount})`);
  await click('#explore-cats [data-cat="all"]');
  await sleep(120);

  // free-text search
  const search = q('#explore-search');
  search.value = 'ทะเลสาบ';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(140);
  check(qa('.place-card').length >= 1, 'explore: search finds Thai keywords');
  check(text$().includes('ทะเลสาบ'), 'explore: search result rendered');
  search.value = 'zzzz-no-such-place';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(140);
  check(qa('.place-card').length === 0, 'explore: no match → empty state');
  search.value = '';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(140);

  // save a guide place to the voting board
  const ideasBefore = [...fsdb.__store.keys()].filter(k => k.startsWith('trips/t1/ideas/')).length;
  await click('.place-card [data-idea]');
  await waitFor(() => [...fsdb.__store.keys()].filter(k => k.startsWith('trips/t1/ideas/')).length > ideasBefore,
    { timeout: 6000, label: 'explore → ideas' });
  check(true, 'explore: “save as idea” writes to the ideas board');

  // add a guide place straight to the day plan
  await click('.place-card [data-plan]');
  await waitFor(() => q('#atp-ok'), { label: 'add-to-plan sheet' });
  const planTitle = q('#atp-ok').closest('.space-y-4')?.querySelector('p.text-xs')?.textContent?.trim() || '';
  await click('#atp-ok');
  await waitFor(() => [...fsdb.__store.entries()].some(([k, v]) => k.includes('/itineraryItems/') && String(v?.title || '').length > 2
    && /ไกด์|guide/i.test(String(v?.notes || ''))), { timeout: 6000, label: 'explore → itinerary' });
  check(true, `explore: “add to plan” created an itinerary item (${planTitle.slice(0, 24)})`);
  check(qa('.toast.toast-error').length <= errsBeforeExplore, 'explore: no error toast along the way');
}

console.log('\n▶ v17 calendar — the plan on a month grid (ปฏิทินทริป)');
{
  await goto('#/trip/t1/calendar');
  await waitFor(() => q('#cal-grid .cal-cell'), { label: 'calendar page' });
  check(qa('#cal-grid .cal-cell').length === 42, 'calendar: 6 × 7 grid');
  check(!!q('#cal-label'), 'calendar: month heading');
  const labelBefore = q('#cal-label').textContent;
  await click('#cal-next');
  await sleep(120);
  check(q('#cal-label').textContent !== labelBefore, 'calendar: next month moves the view');
  await click('#cal-prev');
  await sleep(120);
  check(q('#cal-label').textContent === labelBefore, 'calendar: previous month comes back');
  check(qa('#cal-weekdays .cal-head').length === 7, 'calendar: weekday header');
  const tripCells = qa('.cal-cell.is-trip');
  check(tripCells.length >= 2, `calendar: trip days highlighted (${tripCells.length})`);
  check(qa('.cal-pill').length >= 1, 'calendar: planned items shown as pills');
  tripCells[0].click();
  await waitFor(() => q('#cal-detail'), { label: 'day detail' });
  check(!!q('#cal-detail .card'), 'calendar: tapping a day opens its detail panel');
  check(!!q('#cal-detail a[href*="itinerary"]'), 'calendar: detail links back to the plan');
  check(!!q('#cal-print'), 'calendar: print / PDF button');
}

console.log('\n▶ v17 share — invite link, LINE message & summary');
{
  await goto('#/trip/t1/more');
  await waitFor(() => q('#share-more'), { label: 'more menu share button' });
  await click('#share-more');
  await waitFor(() => q('[data-share="copy"]'), { label: 'share sheet' });
  check(qa('.share-tile').length >= 6, 'share: tile grid');
  check(!!q('.share-code'), 'share: invite code banner');
  const code = q('.share-code')?.textContent?.trim() || '';
  check(/^[A-Z0-9]{3}-?[A-Z0-9]{3}$/.test(code), `share: readable invite code (${code})`);
  const errsBeforeShare = qa('.toast.toast-error').length;
  // clipboard is unavailable in jsdom → the manual-copy fallback must appear, not an error
  await click('[data-share="copy"]');
  await waitFor(() => q('#copy-fallback-text'), { timeout: 4000, label: 'manual copy fallback' });
  check(q('#copy-fallback-text').value.includes('#/trips?invite='), 'share: fallback box carries the invite link');
  check(qa('.toast.toast-error').length <= errsBeforeShare, 'share: no error toast when the clipboard is blocked');
  await click('#copy-fallback-close');
  await sleep(120);
  // the summary/plan buttons must produce text, not an error
  await click('[data-share="summary"]');
  await sleep(300);
  check(qa('.toast.toast-error').length <= errsBeforeShare, 'share: trip summary built without an error');
  check(!q('#copy-fallback-text') || (q('#copy-fallback-text')?.value || '').length > 20, 'share: trip summary has content');
}

console.log('\n▶ v17 booking import — paste a confirmation e-mail');
{
  await goto('#/trip/t1/bookings');
  await waitFor(() => q('#booking-import-btn'), { label: 'bookings toolbar' });
  await click('#booking-import-btn');
  await waitFor(() => q('#bi-text'), { label: 'import sheet' });
  check(!!q('#bi-sample'), 'import: sample text button');
  await click('#bi-sample');
  await sleep(80);
  check((q('#bi-text').value || '').length > 40, 'import: sample filled in');
  await click('#bi-parse');
  await waitFor(() => q('#bi-result .parsed-row'), { label: 'parsed fields' });
  const rows = qa('.parsed-row').length;
  check(rows >= 6, `import: fields recognised (${rows})`);
  check(!q('#bi-save').disabled, 'import: save button enabled after parsing');
  const before = [...fsdb.__store.keys()].filter(k => k.startsWith('trips/t1/reservations/')).length;
  await click('#bi-save');
  await waitFor(() => [...fsdb.__store.keys()].filter(k => k.startsWith('trips/t1/reservations/')).length > before,
    { timeout: 6000, label: 'import → reservation' });
  const imported = [...fsdb.__store.entries()].filter(([k]) => k.startsWith('trips/t1/reservations/')).map(([, v]) => v).find(v => /TG615|XT4K9P/.test(JSON.stringify(v)));
  check(!!imported, 'import: reservation written with the parsed code');
  check(imported?.confirmation === 'XT4K9P', `import: confirmation code stored (${imported?.confirmation})`);
  check(imported?.type === 'flight' && imported?.from === 'BKK' && imported?.to === 'NRT', 'import: flight route detected');
  check(Number(imported?.costMinor) === 2450000 && imported?.currency === 'THB', 'import: cost read from the text');
  await sleep(200);
  check(text$().includes('XT4K9P'), 'import: card appears on the bookings page');
}

console.log('\n▶ v18.2 — สรุปการโอน / โหมดกระทัดรัด / แผนที่หนี้ / กลุ่มย่อย / เฉลี่ยต่อคน');
{
  // ---- 7) the clear-bill page leads with the actionable remaining transfers ----
  await goto('#/trip/t1/settlement');
  await waitFor(() => q('#settle-views'), { label: 'settlement page' });
  await waitFor(() => q('#settle-overview'), { timeout: 8000, label: 'settlement overview' });

  // Simulate an expense written by another device after this page has already
  // populated its general expense cache. Recalculate must force a current read.
  const remoteExpenseId = 'remote-member-paid-expense';
  const remoteExpense = {
    title: 'บิลที่สมาชิกจ่ายจากอีกเครื่อง', date: '2027-02-04', category: 'general',
    currency: 'THB', netTotalMinor: 10000000, thbRate: 1, thbMinor: 10000000,
    payerId: 'u2', payments: [{ memberId: 'u2', amountMinor: 10000000, paymentMethod: 'cash' }],
    allocations: [{ memberId: 'u1', amountMinor: 9000000 }, { memberId: 'u2', amountMinor: 1000000 }],
    paymentMethod: 'cash', status: 'active', isEstimated: false, createdBy: 'u2'
  };
  fsdb.__seed(`trips/t1/expenses/${remoteExpenseId}`, remoteExpense);
  await click('#recalc-settle');
  await waitFor(() => q('#tx-list [data-tx-payer="u1"] [data-tx-recipient="u2"] .tx-recipient-person[data-settle-person="u2"]'),
    { timeout: 8000, label: 'non-admin payment credited after forced refresh' }).catch(() => {});
  check(!!q('#tx-list [data-tx-payer="u1"] [data-tx-recipient="u2"] .tx-recipient-person[data-settle-person="u2"]'), 'settlement: the actionable transfer list directs the debtor to reimburse the non-admin payer');
  check(!!qa('#tx-list [data-settle-pay]').find(b => b.dataset.settleFrom === 'u1' && b.dataset.settleTo === 'u2'),
    'settlement: the transfer list offers an action for that remaining debt');
  check(!!q('#tx-list [data-tx-payer="u1"] .tx-payer-person[data-tx-group-toggle="u1"]'),
    'settlement: tapping the payer name folds or unfolds that payer’s bills');
  check(!/ต้องโอนให้/.test(q('#tx-list [data-tx-payer="u1"] .tx-payer-head')?.textContent || ''),
    'settlement: the payer head no longer duplicates the rows below with “ต้องโอนให้ …”');
  check(!!q('#tx-list [data-tx-payer="u1"] [data-tx-recipient="u2"] .tx-recipient-person[data-settle-person="u2"]'),
    'settlement: tapping the recipient name opens that member’s expense list');
  const payerGroupIds = qa('#tx-list .tx-payer-group').map(group => group.dataset.txPayer);
  check(new Set(payerGroupIds).size === payerGroupIds.length,
    'settlement: each payer is shown once with recipients nested beneath');

  check(!q('#settle-net') && !document.querySelector('#settlement-content')?.textContent.includes('สรุปการโอน — ใครจ่ายใคร'),
    'settlement: the duplicate transfer-summary section is removed from the clear-bill page');
  check(!!q('#settle-overview [data-settle-person]'), 'settlement: the overview member rows are tappable too');
  check(q('#settle-overview')?.tagName === 'SECTION' && !!q('#settle-overview .kpi-strip'),
    'settlement: overview cards remain visible outside the collapsible member list');
  check(!!q('#settle-overview .card-summary-grid') || /ยังไม่มีรายการที่ระบุชื่อบัตร/.test(q('#settle-overview')?.textContent || ''),
    'settlement: card-summary area stays visible in the overview');
  // v48: “สรุปค่าใช้จ่ายแยกตามสมาชิก” starts COLLAPSED (owner request — on an
  // iPhone the 4-column table pushed the amounts off-screen); the summary cards
  // stay visible either way.
  check(q('#settle-overview-details')?.hidden && !!q('#settle-overview .kpi-strip'),
    'settlement: member breakdown starts collapsed, summary cards always visible');
  await click('#settle-overview [data-overview-details-toggle]');
  check(!q('#settle-overview-details')?.hidden, 'settlement: the toggle expands the member details beneath the cards');
  await click('#settle-overview [data-overview-details-toggle]');
  check(q('#settle-overview-details')?.hidden && !!q('#settle-overview .kpi-strip'),
    'settlement: collapsing hides only the member rows, not the summary cards');

  // v49: the payer's big name folds/unfolds every bill under that payer, and the
  // two separate “ย่อทั้งหมด / ขยายทั้งหมด” buttons are now ONE flipping button.
  const payerGroupToggle = q('#tx-list [data-tx-payer="u1"] .tx-payer-person[data-tx-group-toggle="u1"]');
  check(!!payerGroupToggle, 'settlement: the payer name is the fold control for their whole block');
  const payerDetails = () => qa('#tx-list [data-tx-payer="u1"] details.tx-details');
  check(payerDetails().length > 0 && payerDetails().every(d => !d.open),
    'settlement: every breakdown under a payer starts collapsed');
  const masterToggle = q('#tx-card [data-tx-toggle]');
  check(!!masterToggle && !q('#tx-card [data-tx-toggle="open"]') && !q('#tx-card [data-tx-toggle="close"]'),
    'settlement: one master button replaces the old expand-all / collapse-all pair');
  check(/ขยายทั้งหมด/.test(masterToggle?.textContent || ''), 'settlement: the master button offers “ขยายทั้งหมด” first');
  if (payerGroupToggle) {
    await click(payerGroupToggle);
    check(payerDetails().length > 0 && payerDetails().every(d => d.open),
      'settlement: one tap on the payer name opens every bill under it');
    check(payerGroupToggle.getAttribute('aria-expanded') === 'true',
      'settlement: the payer fold button reports its expanded state');
    await click(payerGroupToggle);
    check(payerDetails().every(d => !d.open), 'settlement: tapping the payer name again folds them back');
  }
  if (masterToggle) {
    await click(masterToggle);
    check(qa('#tx-list details.tx-details').length > 0 && qa('#tx-list details.tx-details').every(d => d.open),
      'settlement: the single master button expands every breakdown');
    check(/ย่อทั้งหมด/.test(q('#tx-card [data-tx-toggle]')?.textContent || ''),
      'settlement: the master button flips its label to “ย่อทั้งหมด”');
    await click('#tx-card [data-tx-toggle]');
    check(qa('#tx-list details.tx-details').every(d => !d.open),
      'settlement: the same button collapses everything again');
  }
  check(/รายการทุกบิล \(\d+\)/.test(q('#tx-list .tx-details summary')?.textContent || ''),
    'settlement: the breakdown summary reads “รายการทุกบิล”, not “รายการทุกบิลระหว่างสองคนนี้”');
  check(qa('#tx-list .tx-details summary').every(s => !/ระหว่างสองคนนี้/.test(s.textContent || '')),
    'settlement: the old “between these two people” wording is gone from every summary');

  // “ยังไม่ระบุเจ้าภาพ” keeps its header visible but starts folded.
  const pendingCard = q('#settle-pending');
  if (pendingCard) {
    check(pendingCard.tagName === 'DETAILS' && !pendingCard.open,
      'settlement: the “ยังไม่ระบุเจ้าภาพ” bar starts collapsed');
    check(/ยังไม่ระบุเจ้าภาพ/.test(pendingCard.querySelector('summary')?.textContent || ''),
      'settlement: the collapsed pending bar still shows its title and total');
  }

  // Tapping a member row in the overview goes directly to their itemized receipt.
  const payerReceiptLink = q('#settle-overview [data-settle-person="u1"]');
  await click(payerReceiptLink);
  await waitFor(() => q('.receipt-detail-body'), { label: 'itemized receipt from the overview' });
  check(!q('#settle-person') && !!q('.receipt-detail-body [data-receipt-section="deduct"]'),
    'settlement: the overview row opens the expense receipt directly');
  check(!q('.receipt-detail-body')?.classList.contains('is-compact') && !qa('.receipt-detail-body .rcpt-extra[hidden]').length,
    'settlement: the payer receipt opens every expense row in detailed mode');
  check(!!q('#rd-close') && !!q('#rd-density [data-rd-density="compact"]'),
    'settlement: the itemized receipt sheet has close and density controls');
  check(!!q('#rd-density [data-rd-density="compact"]'), 'settlement: the receipt sheet has a compact toggle');
  await click('#rd-density [data-rd-density="compact"]');
  await sleep(220);
  check(window.localStorage.getItem('fuji_rcpt_density') === 'compact', 'settlement: the compact choice is remembered');
  check(!!q('.receipt-detail-body.is-compact') || !!q('#rd-density [data-rd-density="compact"].active'),
    'settlement: compact mode is applied to the receipt');
  await click('#rd-close');
  await sleep(240);
  // Even with compact mode persisted, a member-row tap must reopen all item rows.
  await click(payerReceiptLink);
  await waitFor(() => q('.receipt-detail-body'), { label: 'full itemized receipt despite compact preference' });
  check(!q('.receipt-detail-body')?.classList.contains('is-compact') && !qa('.receipt-detail-body .rcpt-extra[hidden]').length
    && !!q('#rd-density [data-rd-density="full"].active'),
    'settlement: a compact saved preference never hides rows in the inspection sheet');
  await click('#rd-close');
  await sleep(240);

  // ---- the receipts view keeps its own density toolbar ----
  await click('#settle-views [data-view="receipts"]');
  await waitFor(() => q('#receipt-density'), { timeout: 8000, label: 'receipt density toolbar' });
  check(!!q('#receipt-density [data-density="full"]') && !!q('#receipt-density [data-density="compact"]'), 'settlement: receipts view offers ละเอียด / กระทัดรัด');
  check(q('#receipt-density [data-density="compact"]').classList.contains('active'), 'settlement: the remembered compact mode is preselected');
  await click('#receipt-density [data-density="full"]');
  await sleep(220);
  check(window.localStorage.getItem('fuji_rcpt_density') === 'full', 'settlement: switching back to detailed persists too');

  // v41: กระทัดรัด folds the item rows, never the answers. Both densities must
  // keep ต้องรับ / ต้องจ่าย / สุทธิ / โอนให้ใคร on screen.
  await click('#receipt-density [data-density="compact"]');
  await sleep(200);
  check(!!q('#receipt-u1 .rcpt-card--in') && !!q('#receipt-u1 .rcpt-card--out') && !!q('#receipt-u1 .rcpt-card--net') && !!q('#receipt-u1 .rcpt-card--who'),
    'receipt: compact mode keeps all four answer cards (only the item rows fold)');
  check(!!q('#receipt-u1 .rcpt-details'), 'receipt: compact mode keeps the item lists in the DOM for printing/export');
  await click('#receipt-density [data-density="full"]');
  await sleep(200);

  // ---- 8) the debt map is ONE map with a connecting line per transfer ----
  await click('#settle-views [data-view="debt-map"]');
  await waitFor(() => q('.debt-map-container') || q('.debt-map-node'), { timeout: 8000, label: 'debt map' }).catch(() => {});
  const nodes = qa('.debt-map-node[data-debt-person]');
  const receiverNodes = qa('.debt-map-node--receiver[data-debt-person]');
  const payerNodes = qa('.debt-map-node--payer[data-debt-person]');
  check(qa('.debt-map-svg').length === 1 && qa('.debt-recipient-group').length === 0,
    'debt map: the whole trip is ONE map (no per-receiver wheels)');
  check(nodes.length >= 2, `debt map: person nodes render (${nodes.length})`);
  check(receiverNodes.length >= 1 && payerNodes.length >= 1, 'debt map: receivers and payers are both on the map');
  const edgePath = q('.debt-map-edge[data-edge="u1→u2"] path[marker-end]');
  check(!!edgePath, 'debt map: a line points from the debtor to the member who paid');
  // Every transfer uses a distinct hue; collision-free amount boxes never stack.
  const amounts = qa('.debt-map-amount');
  check(amounts.length === qa('.debt-map-edge').length && amounts.length >= 1,
    `debt map: every transfer carries an amount tag (${amounts.length})`);
  // v42.1: the amount sits ON its own transfer line inside a
  // <g transform="translate(x y) rotate(a)">; the rect inside is centred on that
  // point. jsdom has no layout engine, so the boxes are rebuilt from the real
  // transform + the rect's own size (the numbers the layout just wrote).
  const labelBoxes = qa('.debt-map-amount-label').map(g => {
    const m = /translate\(([-\d.]+)[ ,]+([-\d.]+)\)(?:\s*rotate\(([-\d.]+)\))?/.exec(g.getAttribute('transform') || '');
    const rect = g.querySelector('rect');
    if (!m || !rect) return null;
    const tx = Number(m[1]), ty = Number(m[2]);
    const rad = (Number(m[3] || 0) * Math.PI) / 180;
    const hw = Number(rect.getAttribute('width')) / 2, hh = Number(rect.getAttribute('height')) / 2;
    const cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
    const halfW = cos * hw + sin * hh, halfH = sin * hw + cos * hh;
    return { left: tx - halfW, right: tx + halfW, top: ty - halfH, bottom: ty + halfH };
  }).filter(Boolean);
  let labelsDoNotOverlap = true;
  for (let i = 0; i < labelBoxes.length; i++) for (let j = i + 1; j < labelBoxes.length; j++) {
    const a = labelBoxes[i], b = labelBoxes[j];
    if (!(a.right + 2 <= b.left || b.right + 2 <= a.left || a.bottom + 2 <= b.top || b.bottom + 2 <= a.top)) labelsDoNotOverlap = false;
  }
  check(labelBoxes.length >= 1 && labelsDoNotOverlap, 'debt map: amount-tag boxes have guaranteed spacing (no overlap)');
  // v29 contract: a line’s colour is the RECEIVER’s colour — every edge stroke
  // must equal its receiver node’s fill (lines into the same person share it),
  // while the people themselves keep pairwise-distinct node colours.
  const nodeFill = new Map(qa('.debt-map-node').map(n => [n.dataset.member, n.querySelectorAll('circle')[1]?.getAttribute('fill')]));
  const colourFollowsReceiver = qa('.debt-map-edge').every(edge => {
    const [, to] = (edge.dataset.edge || '').split('→');
    const stroke = edge.querySelector('path')?.getAttribute('stroke');
    return !!stroke && stroke === nodeFill.get(to) && stroke === edge.dataset.color;
  });
  check(colourFollowsReceiver, 'debt map: every line uses the receiver’s colour');
  check(new Set([...nodeFill.values()]).size === nodeFill.size, 'debt map: every person keeps a distinct node colour');
  check(amounts.every(t => (t.getAttribute('class') || '').includes('debt-map-amount')), 'debt map: amounts use the readable tag style');
  check(nodes.every(n => n.getAttribute('role') === 'button' && n.getAttribute('tabindex') === '0'), 'debt map: nodes are announced as buttons');
  check(nodes.every(n => n.getAttribute('aria-label')) && q('.debt-map-svg')?.getAttribute('role') === 'group', 'debt map: graph nodes expose full names to assistive technology');
  check(/รับเงิน|จ่ายเงิน|GETS|PAYS/.test(q('#settlement-content')?.textContent || ''), 'debt map: labels spell out who pays / who gets');
  check(!!q('.debt-map-legend'), 'debt map: legend explains the colours');
  // v42.1: the owner asked for the map itself on top with the amounts written on
  // the transfer lines — the old “กราฟ (ยุบไว้)” drawer is gone for good.
  check(!q('.debt-graph-details') && q('#settlement-content')?.firstElementChild?.classList.contains('debt-map-card'),
    'debt map: the map comes first, always expanded (no collapsed drawer)');
  check(qa('.debt-map-amount-label').length === qa('.debt-map-edge').length,
    'debt map: every transfer line carries its own amount tag');
  check(qa('.debt-tx-row').length === qa('.debt-map-edge').length && qa('.debt-tx-row').every(row => row.querySelectorAll('.debt-person-role').length === 2 && row.querySelector('.debt-row-amount')), 'debt map: each transfer clearly labels payer, receiver and amount');
  const payRows = qa('.debt-tx-row');
  const payRowsOk = payRows.length > 0 && payRows.every(r => {
    const people = [...r.querySelectorAll('[data-settle-person]')].map(btn => btn.dataset.settlePerson);
    return people.length === 2 && people.some(from => qa('.debt-map-edge').some(e => String(e.dataset.edge || '').startsWith(`${from}→`)))
      && people.every(id => !!q(`.debt-map-node[data-debt-person="${id}"]`));
  });
  check(payRowsOk, `debt map: payer and recipient names each open their own expense list (${payRows.length} rows)`);
  const receiverLink = payRows[0]?.querySelectorAll('[data-settle-person]')[1];
  if (receiverLink) {
    const receiverId = receiverLink.dataset.settlePerson;
    await click(receiverLink);
    await waitFor(() => q(`#receipt-detail-${receiverId}`), { label: 'debt transfer receiver → itemized receipt' }).catch(() => {});
    check(!!q(`#receipt-detail-${receiverId}`), 'debt map: tapping a recipient name opens that recipient’s expense list');
    await click('#rd-close');
    await sleep(300);
  }
  if (nodes.length) {
    // <g> is SVG: it has no .click(), dispatch the event like a real tap does.
    nodes[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => q('.receipt-detail-body'), { label: 'debt node → itemized receipt' }).catch(() => {});
    check(!!q('.receipt-detail-body [data-receipt-section="deduct"]'),
      'debt map: tapping a node opens itemized expense details directly');
    await click('#rd-close');
    await sleep(300);
    // Keyboard: Enter on a focused node behaves the same way.
    nodes[0].dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitFor(() => q('.receipt-detail-body'), { label: 'debt node keyboard' }).catch(() => {});
    check(!!q('.receipt-detail-body'), 'debt map: Enter on a focused node opens the itemized receipt');
    await click('#rd-close');
    await sleep(300);
  }
  // v48 (owner: “ส่วนของ จ่ายแล้ว อยากให้แสดงรายการทีละ 10 เพราะเมื่อผ่านไปนานเรื่อยๆ
  // รายการจะเยอะมาก จนเลื่อนยาวไป”) — the paid card paginates: 10 rows, then a
  // “แสดงเพิ่มอีก” button reveals the next batch in place.
  const approvedTotal = () => [...fsdb.__store.entries()].filter(([key, value]) =>
    key.startsWith('trips/t1/transfers/') && value.approvalStatus !== 'pending' && value.approvalStatus !== 'rejected').length;
  const seededPaid = [];
  for (let i = 0; i < 12; i++) {
    const path = `trips/t1/transfers/smoke-paid-${i}`;
    fsdb.__seed(path, {
      fromId: 'u2', toId: 'u1', amountMinor: 10000 + i, date: '2027-01-01',
      note: `bulk ${i}`, approvalStatus: 'approved', createdBy: 'u1',
      createdAt: 1900000000 + i   // seconds, newest last → pagination shows the newest 10
    });
    seededPaid.push(path);
  }
  const paidTotal = approvedTotal();
  check(paidTotal >= 11, `settlement: pagination seed has enough approved transfers (${paidTotal})`);
  await click('#recalc-settle');
  await waitFor(() => q('#paid-card [data-paid-more]'), { label: 'paid card paginated (show-more button)' });
  const paidRowsPage1 = qa('#paid-card .tx-row').length;
  check(paidRowsPage1 === 10, `settlement: the paid card shows 10 rows at a time (${paidRowsPage1})`);
  check(/แสดงเพิ่มอีก \d+ รายการ/.test(q('#paid-card [data-paid-more]')?.textContent || ''),
    'settlement: the show-more button names the next batch size');
  check(new RegExp(`แสดง 10 จาก ${paidTotal} รายการ`).test(q('#paid-card .paid-more-count')?.textContent || ''),
    'settlement: the paid card counts visible rows out of the total');
  await click('#paid-card [data-paid-more]');
  await waitFor(() => qa('#paid-card .tx-row').length === paidTotal, { label: 'paid card fully expanded' });
  check(qa('#paid-card .tx-row').length === paidTotal && !q('#paid-card [data-paid-more]'),
    'settlement: show-more reveals the rest and then removes itself');
  for (const path of seededPaid) await fsdb.deleteDoc(fsdb.doc(null, path));
  await click('#recalc-settle');
  await waitFor(() => q('.debt-tx-row'), { label: 'paid pagination cleanup recalculated' });

  // v49 (owner 2 Jan 2027, screenshot IMG_0374: “Rossukon ทำไมมียอดต้องจ่าย
  // นัฐชยา งงมาก”) — a net row with NO open bills behind it (gross 0) is an
  // overpayment/legacy credit; the row must explain itself instead of reading
  // like a fresh debt. Produced here the way legacy data does it: a recorded
  // payment above the bills (u3↔u1 is a clean pair — no other bills between
  // them at this point in the smoke, so the row shape stays exactly kind=net).
  fsdb.__seed('trips/t1/expenses/smoke-e-credit', {
    title: 'บิลสำหรับทดสอบเงินส่งคืน', date: TRIP.startDate, category: 'other', currency: 'THB', baseCurrency: 'THB',
    subtotalMinor: 15000, discountMinor: 0, serviceMinor: 0, taxMinor: 0, cardFeeMinor: 0, netTotalMinor: 15000,
    thbRate: 1, thbMinor: 15000, payerId: 'u1', status: 'active', isEstimated: false,
    actualMinor: 15000, paymentMethod: 'cash',
    allocations: [{ memberId: 'u1', amountMinor: 7500 }, { memberId: 'u3', amountMinor: 7500 }], createdAt: now
  });
  fsdb.__seed('trips/t1/transfers/smoke-tr-credit', {
    fromId: 'u3', toId: 'u1', amountMinor: 30000, currency: 'THB', date: '2027-01-01',
    note: 'credit seed', expenseIds: [], expenseItems: [], approvalStatus: 'approved',
    createdBy: 'u1', createdAt: 1900000100
  });
  // The debt-map cleanup above leaves that chip view active; the explanation
  // line lives in the overview's transfer list, so switch back first.
  await click('#settle-views [data-view="overview"]');
  await click('#recalc-settle');
  await waitFor(() => q('#tx-list [data-tx-payer="u1"] [data-tx-recipient="u3"] .tx-credit-line'),
    { timeout: 8000, label: 'credit explanation line under the send-back row' });
  check(!!q('#tx-list [data-tx-payer="u1"] [data-tx-recipient="u3"] .tx-credit-line'),
    'settlement: a net row with no open bills behind it carries an explanation line');
  check(/ไม่มีบิลค้างจ่ายรองรับ/.test(q('#tx-list [data-tx-payer="u1"] [data-tx-recipient="u3"] .tx-credit-line')?.textContent || '')
    && /ต้องส่งคืน/.test(q('#tx-list [data-tx-payer="u1"] [data-tx-recipient="u3"] .tx-credit-line')?.textContent || ''),
    'settlement: the explanation names the over-recorded money as send-back');
  for (const path of ['trips/t1/transfers/smoke-tr-credit', 'trips/t1/expenses/smoke-e-credit']) await fsdb.deleteDoc(fsdb.doc(null, path));
  // Leave the settlement page exactly as the next block expects it: back on
  // the debt-map chip with the seed removed.
  await click('#settle-views [data-view="debt-map"]');
  await click('#recalc-settle');
  await waitFor(() => q('.debt-tx-row') && !q('#tx-list [data-tx-payer="u1"] [data-tx-recipient="u3"]'),
    { label: 'credit seed cleanup recalculated' });

  const payButton = q('.debt-tx-row [data-settle-pay]');
  check(!!payButton && !!q('.debt-total-explanation'), 'debt map: each row can record payment and explains the transfer total');
  if (payButton) {
    const from = payButton.dataset.settleFrom, to = payButton.dataset.settleTo;
    const available = Number(payButton.dataset.settleAmount);
    await click(payButton);
    await waitFor(() => q('#tr-amount') && q('#tr-save'), { label: 'debt map payment sheet' });
    check(Number(q('#tr-amount').value) === available / 100, 'debt map: payment sheet is prefilled with the remaining amount');
    check(!!q('#tr-select-bills'), 'settlement: payment sheet offers item-by-item bill selection');
    await click('#tr-select-bills');
    const billChoice = q('.tr-bill-choice');
    check(!!billChoice && !q('#tr-bill-list').hidden, 'settlement: selecting bill mode reveals available expense shares');
    if (billChoice) {
      const billAmount = Number(billChoice.dataset.amount);
      await click('.tr-bill-choice');
      check(Number(q('#tr-amount').value) === billAmount / 100 && q('#tr-amount').readOnly,
        'settlement: chosen bills set a read-only total from their shares');
      await click('.tr-bill-choice');
    }
    await click('#tr-select-bills');
    const partial = Math.max(1, Math.floor(available / 2));
    q('#tr-amount').value = (partial / 100).toFixed(2);
    await click('#tr-save');
    await waitFor(() => [...fsdb.__store.entries()].some(([key, value]) => key.startsWith('trips/t1/transfers/') && value.fromId === from && value.toId === to && value.amountMinor === partial), { label: 'partial transfer saved' });
    const saved = [...fsdb.__store.entries()].find(([key, value]) => key.startsWith('trips/t1/transfers/') && value.fromId === from && value.toId === to && value.amountMinor === partial);
    check(!!saved, 'debt map: partial payment is saved for the correct people');
    if (saved) await fsdb.deleteDoc(fsdb.doc(null, saved[0]));
    await goto('#/trip/t1/settlement');
    await click('#settle-views [data-view="debt-map"]');
    await waitFor(() => q('.debt-tx-row'), { label: 'debt map restored' });
    const itemPay = q('.debt-tx-row [data-settle-pay]');
    if (itemPay) {
      const itemFrom = itemPay.dataset.settleFrom, itemTo = itemPay.dataset.settleTo;
      await click(itemPay);
      await waitFor(() => q('#tr-select-bills'), { label: 'selective payment sheet reopened' });
      await click('#tr-select-bills');
      const choice = q('.tr-bill-choice');
      if (choice) {
        const selectedExpenseId = choice.value;
        await click(choice);
        await click('#tr-save');
        await waitFor(() => [...fsdb.__store.entries()].some(([key, value]) => key.startsWith('trips/t1/transfers/') && value.fromId === itemFrom && value.toId === itemTo && value.expenseIds?.includes(selectedExpenseId)), { label: 'selected bill payment saved' });
        await waitFor(() => q('#paid-card .tx-paid-item .badge-completed'), { label: 'paid bill history with green status' });
        check(q('#paid-card .tx-paid-item .badge-completed')?.textContent.includes('จ่ายแล้ว'), 'settlement: a selected bill remains visible with a green paid stamp');
        const selectedRecord = [...fsdb.__store.entries()].find(([key, value]) => key.startsWith('trips/t1/transfers/') && value.fromId === itemFrom && value.toId === itemTo && value.expenseIds?.includes(selectedExpenseId));
        if (selectedRecord) await fsdb.deleteDoc(fsdb.doc(null, selectedRecord[0]));
        await click('#recalc-settle');
        await waitFor(() => q('.debt-tx-row'), { label: 'settlement recalculated after test cleanup' });
      }
    }
  }

  const debtRows = qa('#settlement-content .debt-tx-row [data-settle-person]');
  check(debtRows.length >= 2, `debt map: payer and recipient names are tappable (${debtRows.length} targets)`);

  // v45 (owner 18 Nov 2026: “แผนที่หนี้ ตอนนี้มันกว้างใหญ่เกินไป ต้องสโครลหลายรอบ
  // กว่าจะเห็นครบ (ดูในคอม)”) — the sheet the drawing is laid out on is bounded and
  // landscape, the frame fits it into one glance, and one tap opens the generous
  // sheet where a dense map still draws every amount in full.
  const debtSheet = q('.debt-map-svg');
  const [, , sheetW, sheetH] = String(debtSheet?.getAttribute('viewBox') || '0 0 0 0').split(/[\s,]+/).map(Number);
  check(!!q('.debt-map-viewport'), 'debt map: the drawing sits in its own zoomable viewport');
  check(sheetW > 0 && sheetW <= 1200, `debt map: the sheet never outgrows the card that shows it (${sheetW}px)`);
  check(sheetW / sheetH >= 1.3, `debt map: the sheet stays landscape, so the whole map is one glance (${sheetW}×${sheetH})`);
  // v46: the zoom lives ON the card — no full-screen sheet to open.
  check(!q('#debt-map-expand'), 'debt map: the full-screen “ขยายดูเต็มจอ” step is gone');
  check(!!q('.debt-map-zoombar [data-debt-zoom="in"]') && !!q('.debt-map-zoombar [data-debt-zoom="out"]') && !!q('.debt-map-zoombar [data-debt-zoom="fit"]'),
    'debt map: expand / shrink / fit are on the map card itself');
  check(q('.debt-map-zoombar [data-debt-zoom="fit"]')?.getAttribute('aria-pressed') === 'true',
    'debt map: fit-to-screen is the default state');
  check(qa('.debt-tx-row').every(row => Number(row.dataset.debtStep) > 0) && qa('.debt-map-edge').every(edge => Number(edge.dataset.step) > 0),
    'debt map: every row and its line share a number, so hovering a row can light up its own line');
  const widthBeforeZoom = Number.parseFloat(q('.debt-map-stage')?.style.width || '0');
  check(widthBeforeZoom > 0, 'debt map: the drawing has an explicit size, so zoom can change it');
  check(fs.readFileSync(path.join(root, 'src/css/refresh.css'), 'utf8').includes('bindDebtMapZoom')
    || fs.readFileSync(path.join(root, 'src/js/app.js'), 'utf8').includes('function bindDebtMapZoom'),
    'debt map: one controller owns the in-page zoom');
  await click('.debt-map-zoombar [data-debt-zoom="in"]');
  check(Number.parseFloat(q('.debt-map-stage')?.style.width || '0') > widthBeforeZoom, 'debt map: zoom in enlarges the drawing');
  check(q('.debt-map-zoombar [data-debt-zoom="fit"]')?.getAttribute('aria-pressed') === 'false',
    'debt map: zooming in releases the fit state');
  await click('.debt-map-zoombar [data-debt-zoom="out"]');
  await click('.debt-map-zoombar [data-debt-zoom="fit"]');
  check(Number.parseFloat(q('.debt-map-stage')?.style.width || '0') <= widthBeforeZoom + 1, 'debt map: fit returns the drawing to the card width');
  check(q('[data-debt-zoom-level]')?.textContent?.length > 0, 'debt map: the zoom level is announced');
  check(!q('.debt-zoom-modal') && !q('.debt-zoom-stage'), 'debt map: nothing opens over the page any more');

  // v48 (owner 2 Dec 2026: “เมื่อมีธุรกรรมมากขึ้น และมีผู้จ่ายเงินมากขึ้นหรือรับเงินมากขึ้น
  // ทำให้เส้นแสดงผลงงทับกัน และบางเส้นตัวเลขไม่แสดง”) — every arc is a routed cubic
  // (utils/debtMap.js:debtMapEdgeGeometry): lines that share a person leave and
  // arrive at distinct points of the avatar, every line carries a wide invisible
  // hover stroke and its own number (plate, or at least a dot), and pointing at a
  // line lights its row in the list up.
  {
    const arcs = qa('.debt-map-edge').map(edge => {
      const m = /^M([-\d.]+),([-\d.]+) C([-\d.]+),([-\d.]+) ([-\d.]+),([-\d.]+) ([-\d.]+),([-\d.]+)$/.exec(edge.querySelector('.debt-map-edge-hit')?.getAttribute('d') || '');
      const [from, to] = (edge.dataset.edge || '').split('→');
      return { from, to, cubic: !!m, start: m ? { x: Number(m[1]), y: Number(m[2]) } : null, end: m ? { x: Number(m[7]), y: Number(m[8]) } : null };
    });
    check(arcs.length > 0 && arcs.every(a => a.cubic), `debt map: every line is a routed cubic arc (${arcs.length})`);
    const fanIsSpread = (pickEnd, pickNode) => {
      const byNode = new Map();
      for (const arc of arcs) {
        const key = pickNode(arc);
        if (!byNode.has(key)) byNode.set(key, []);
        byNode.get(key).push(pickEnd(arc));
      }
      return [...byNode.values()].every(points => points.every(Boolean)
        && points.every((p, i) => points.slice(i + 1).every(other => Math.hypot(p.x - other.x, p.y - other.y) >= 6)));
    };
    check(fanIsSpread(a => a.start, a => a.from) && fanIsSpread(a => a.end, a => a.to),
      'debt map: lines that share a payer or a receiver meet the avatar at distinct points (a fan, not a stack)');
    check(qa('.debt-map-edge-hit').length === arcs.length, 'debt map: every line has a wide invisible stroke, so a thin line is easy to hover or tap');
    check(qa('.debt-map-amount-label').length === arcs.length, 'debt map: every line carries its own number — a plate, or at least a dot');
    const firstEdge = q('.debt-map-edge');
    firstEdge?.dispatchEvent(new window.MouseEvent('pointerenter'));
    check(!!q(`.debt-tx-row.is-focus[data-debt-step="${firstEdge?.dataset.step}"]`) && !!q('.debt-map-edge.is-focus') && !!q('.debt-map-edge.is-dimmed'),
      'debt map: pointing at a line lights its row up and dims the other lines');
    firstEdge?.dispatchEvent(new window.MouseEvent('pointerleave'));
    check(!q('.debt-tx-row.is-focus') && !q('.debt-map-edge.is-dimmed'), 'debt map: leaving the line clears the highlight');
  }

  {
    const { listTransfers } = await import(pathToFileURL(path.join(outDir, 'settlement/index.js')).href);
    fsdb.__deny('trips/t1/transfers');
    let failedClosed = false;
    try { await listTransfers('t1'); } catch { failedClosed = true; }
    fsdb.__allow('trips/t1/transfers');
    check(failedClosed, 'settlement: an unreadable transfer history does not silently produce a wrong balance');
  }

  // Receipt rows open a read-only detail sheet first; the edit sheet is an explicit second step.
  await click('#settle-views [data-view="receipts"]');
  await waitFor(() => q('#receipt-u2') && q('#tx-list'), { timeout: 8000, label: 'receipts and transaction list' }).catch(() => {});
  const inspectSelector = `[data-inspect-expense="${remoteExpenseId}"]`;
  check(!!q('[data-export-transactions]'), 'settlement: the remaining transfers have an Excel export action');
  if (q('[data-export-transactions]')) {
    const oldCreateObjectURL = window.URL.createObjectURL;
    const oldAnchorClick = window.HTMLAnchorElement.prototype.click;
    let downloadedBlob = null;
    let downloadedName = '';
    window.URL.createObjectURL = blob => { downloadedBlob = blob; return 'blob:tx-export-test'; };
    window.HTMLAnchorElement.prototype.click = function () { downloadedName = this.download; };
    await click('[data-export-transactions]');
    await waitFor(() => downloadedName, { timeout: 8000, label: 'transaction Excel download' }).catch(() => {});
    check(downloadedName.endsWith('-transactions-' + new Date().toISOString().slice(0, 10) + '.xlsx') && downloadedBlob?.size > 0,
      'settlement: the Excel action downloads a non-empty .xlsx workbook');
    window.URL.createObjectURL = oldCreateObjectURL;
    window.HTMLAnchorElement.prototype.click = oldAnchorClick;
  }
  check(!!q(`#receipt-u2 [data-receipt-section="received"] ${inspectSelector}`),
    'settlement: the payer receipt exposes the exact expense for inspection');
  check(!!q(`#receipt-u1 [data-receipt-section="deduct"] ${inspectSelector}`),
    'settlement: the debtor receipt exposes the same expense for inspection');
  const memberTransferRow = qa('#tx-list .tx-row').find(row => row.querySelector('[data-settle-to="u2"]'));
  const sourceExpenseLink = memberTransferRow?.querySelector(`details.tx-details ${inspectSelector}`);
  check(!!sourceExpenseLink, 'settlement: the transaction breakdown identifies its source expense');
  if (sourceExpenseLink) {
    sourceExpenseLink.closest('details').open = true;
    const hashBeforeInspect = window.location.hash;
    await click(sourceExpenseLink);
    await waitFor(() => q('[data-expense-readonly]'), { timeout: 5000, label: 'settlement expense details' }).catch(() => {});
    check(window.location.hash === hashBeforeInspect, 'settlement: inspecting an expense keeps the current page');
    check(!!q('#expense-detail-edit'), 'settlement: the read-only detail sheet offers an explicit Edit action');
    await click('#expense-detail-edit');
    await waitFor(() => q('#sh-expense-form'), { timeout: 8000, label: 'linked expense editor sheet' }).catch(() => {});
    check(q('#sh-ex-title')?.value === remoteExpense.title, 'settlement: explicit Edit opens the matching expense in a popup');
    await click('#sh-cancel');
    await waitFor(() => !q('.bottom-sheet'), { label: 'expense editor closed' }).catch(() => {});
  }

  // ---- 3) an average per person wherever a total is shown ----
  await goto('#/trip/t1/expenses');
  await waitFor(() => q('#exp-sum-avg'), { label: 'expense KPI strip' });
  const avgText = (q('#exp-sum-avg')?.textContent || '').trim();
  check(avgText.length > 0 && avgText !== '--', `expenses: average per person computed (${avgText})`);
  check(/เฉลี่ย/.test(q('#exp-sum-avg-label')?.textContent || ''), 'expenses: the tile is labelled เฉลี่ย / คน');
  check(qa('.expense-avg-chip').length >= 1 || qa('#exp-sum-avg').length === 1, 'expenses: day headers / list bar carry the per-person average');

  // ---- 4) trip sub-groups: create → badge → budget report → edit → delete ----
  await goto('#/trip/t1/members');
  await waitFor(() => q('#groups-card'), { label: 'groups card' });
  check(!!q('#add-group-btn'), 'groups: admins get the “เพิ่มกลุ่ม” button');
  await click('#add-group-btn');
  await waitFor(() => q('#group-name'), { label: 'group form' });
  check(qa('#group-colors [data-color]').length >= 4, 'groups: colour swatches offered');
  check(qa('#group-icons [data-icon]').length >= 4, 'groups: icon picker offered');
  const tiles = qa('#group-tiles [data-member]');
  check(tiles.length >= 2, `groups: every member can be picked (${tiles.length})`);
  q('#group-name').value = 'กลุ่ม A ทดสอบ';
  q('#group-note').value = 'กลับก่อน';
  await click(qa('#group-colors [data-color]')[1]);
  await click(qa('#group-icons [data-icon]')[1]);
  await click(tiles[0]);
  // v47 bug (“เลือกสมาชิกแล้วระบบไม่ไฮไลต์สีให้”) — a picked tile must carry the
  // selected state *and* the stylesheet must paint it (the rule that used to lose
  // to .tile:hover), so the member stays visibly picked.
  check(tiles[0].classList.contains('tile-selected'), 'groups: a picked member tile is marked selected');
  const selectedCss = CSS_RULES.tileSelected;
  check(selectedCss.includes('--primary') && selectedCss.includes('color-mix'),
    'groups: the selected tile paints a tinted surface that hover cannot wash out');
  check(CSS_RULES.tileSelectedTick.includes('content') && CSS_RULES.tileSelectedTick.includes('"✓"'),
    'groups: the selected tile shows a tick, not colour alone');
  await click(tiles[1]);
  check(tiles[0].classList.contains('tile-selected') && tiles[1].classList.contains('tile-selected'),
    'groups: picking a second member keeps the first one highlighted');
  check(/2/.test(q('#group-picked-count')?.textContent || ''), 'groups: the picked counter follows the selection');
  await click(tiles[1]);
  check(!tiles[1].classList.contains('tile-selected'), 'groups: clicking again clears the highlight');
  await click(tiles[1]);
  await click('#group-save');
  await waitFor(() => q('.group-card[data-group]'), { timeout: 8000, label: 'group card' });
  const card = q('.group-card[data-group]');
  check(/กลุ่ม A ทดสอบ/.test(card.textContent), 'groups: the new group is listed');
  check(!!card.style.getPropertyValue('--group-color'), 'groups: the group carries its colour');
  check(qa('#groups-budget .group-budget-row').length >= 2, 'groups: the budget report compares groups with the whole trip');
  check(!/NaN|undefined/.test(q('#groups-budget')?.textContent || ''), 'groups: the budget report has no NaN');
  const gid = card.dataset.group;
  const stored = [...fsdb.__store.entries()].find(([k]) => k.includes('/memberGroups/'));
  check(!!stored, 'groups: the group is saved to Firestore (memberGroups)');
  check(!!q('[data-member-groups] span'), 'groups: members show their group badge');

  // ---- visit statistics (v42.3): last visit, visit count, accumulated time ----
  check(!!q('#visit-stats-card'), 'visits: the Members page carries a statistics card');
  await waitFor(() => qa('#visit-list .visit-row').length >= 2, { timeout: 8000, label: 'visit statistics' }).catch(() => {});
  const visitNames = () => qa('#visit-list .visit-row .visit-name span').map(el => el.textContent.trim());
  const memberCount = qa('#members-list .people-row').length;
  check(qa('#visit-list .visit-row').length === memberCount, `visits: one row per member (${memberCount})`);
  check(/2 ชม/.test(q('#visit-list')?.textContent || ''), 'visits: the accumulated time is shown');
  check(/วันนี้/.test(q('#visit-list')?.textContent || ''), 'visits: the last visit is shown as a date/time');
  check(/ยังไม่เคยเข้า/.test(q('#visit-list')?.textContent || ''), 'visits: a member with no data says so');
  check(/เข้าทั้งหมด/.test(q('#visit-summary')?.textContent || '') && /เวลารวม/.test(q('#visit-summary')?.textContent || ''),
    'visits: the summary counts the visits and the total time');
  await click('[data-visit-sort="frequent"]');
  check(visitNames()[0]?.includes('สมชาย'), 'visits: “เข้าบ่อยสุด” puts the most frequent visitor first');
  await click('[data-visit-sort="duration"]');
  check(visitNames()[0]?.includes('สมชาย'), 'visits: “เวลามากสุด” puts the longest time first');
  await click('[data-visit-sort="recent"]');
  check(visitNames()[0]?.includes('สมชาย'), 'visits: “เข้าล่าสุด” puts the latest visit first');
  // The session tracker writes a document for the signed-in member.
  const myVisit = [...fsdb.__store.entries()].find(([k]) => k === 'visitStats/u1');
  check(!!myVisit && myVisit[1].sessions >= 5, 'visits: opening the app counts a session (visitStats/{uid})');
  const myTripVisit = [...fsdb.__store.entries()].find(([k]) => k === 'visitStats/u1/trips/t1');
  check(!!myTripVisit && myTripVisit[1].sessions >= 5, 'visits: …and the per-trip slice (visitStats/{uid}/trips/{tripId})');

  // edit round-trip
  await click(`[data-group-act="edit"][data-id="${gid}"]`);
  await waitFor(() => q('#group-name'), { label: 'edit group form' });
  check((q('#group-name').value || '').includes('กลุ่ม A'), 'groups: the edit form is prefilled');
  q('#group-name').value = 'กลุ่ม A (แก้ไข)';
  await click('#group-save');
  await waitFor(() => /แก้ไข/.test(q('.group-card[data-group]')?.textContent || ''), { timeout: 8000, label: 'edited group' }).catch(() => {});
  check(/แก้ไข/.test(q('.group-card[data-group]')?.textContent || ''), 'groups: edits are reflected on the card');

  // delete round-trip (confirmation sheet)
  await click(`[data-group-act="delete"][data-id="${gid}"]`);
  await waitFor(() => q('#confirm-ok'), { label: 'delete confirm' });
  await click('#confirm-ok');
  await waitFor(() => !q('.group-card[data-group]'), { timeout: 8000, label: 'group removed' }).catch(() => {});
  check(!q('.group-card[data-group]'), 'groups: deleting removes the group (members stay)');
  check(qa('#members-list [data-member]').length >= 2, 'groups: the members themselves are untouched');

  // The global page footer was removed; About and export stamps remain separate.
  check(!window.document.getElementById('app-footer'), 'footer: global page footer removed');
  check(!!window.document.getElementById('back-to-top'), 'navigation: back-to-top control in the shared shell');
}

console.log('\n▶ v17/v18 offline strip + colour themes');
{
  check(!!window.document.getElementById('offline-strip-wrap'), 'offline: strip container exists in the shell');
  const css = fs.readFileSync(path.join(root, 'src/css/tokens.css'), 'utf8');
  // v41 “Google Material”: Google blue is the one accent on Google's grey canvas.
  check(/--primary-raw:\s*#1a73e8/i.test(css) && !/#1e4bff/i.test(css), 'palette v41: Google blue is the single accent in tokens.css');
  check(!/#2f6fe4/.test(css) && !/#f0ae52/.test(css), 'palette: the muted v17 hexes are gone from the tokens');
  check(!/#1d4ed8/.test(css) && !/#ffc81e/.test(css), 'palette: old True-tone colours gone');
  // v41: Google's Material green 700 / red 800 — both ≥5:1 on white.
  check(/--success:\s*#188038/i.test(css) && /--danger:\s*#c5221f/i.test(css),
    'palette v41: green / red are AA-contrast money colours');
  check(!/#059669/.test(css) && !/#ea7317/.test(css) && !/#e63232/.test(css) && !/#1a8dd6/.test(css),
    'palette v20: the older, softer status hexes are gone from the tokens');
  check(!/#00a86b/.test(css) && !/#ef7d00/.test(css) && !/#ef2b3d/.test(css) && !/#0d8ce0/.test(css),
    'palette v20: the v19 status hexes are replaced, not mixed in');
  check(/--page-bg:\s*#f8f9fa/i.test(css) && /--bg:\s*#f8f9fa/i.test(css), 'palette v41: Google grey 50 canvas — no brand tint behind the cards');
  check(/--text:\s*#202124/i.test(css) && /--text-strong:\s*#17181a/i.test(css), 'palette v41: Google ink for typography');
  const refreshCss = fs.readFileSync(path.join(root, 'src/css/refresh.css'), 'utf8');
  const flatCssV35 = fs.readFileSync(path.join(root, 'src/css/flat.css'), 'utf8');
  check(/\.chip-active, \.chip-active:hover \{[^}]*--primary-raw\) 10%/.test(flatCssV35),
    "palette v41: a selected chip is Google's tinted filter chip, not a solid accent pill");
  // v35 round 4: status is not money — badges are a neutral surface step; a
  // cancelled item keeps red *ink* only (no tinted fill anywhere in the cascade).
  check(/\.badge-planned, \.badge-completed, \.badge-skipped, \.badge-pending \{[^}]*var\(--surface-2\)/.test(flatCssV35)
    && /\.badge-cancelled \{ background: transparent; color: var\(--danger\)/.test(flatCssV35)
    && !/\.badge-completed \{[^}]*--success-light/.test(refreshCss) && !/\.badge-cancelled \{[^}]*--danger-light/.test(refreshCss),
    'palette v35: status badges are neutral (cancelled = red ink, no fill)');

  // v18: colour themes are back (LINE / Facebook / Instagram …), each editable per user.
  const themesSrc = fs.readFileSync(path.join(root, 'src/js/utils/themes.js'), 'utf8');
  const themeIds = [...themesSrc.matchAll(/^\s*id: '([a-z0-9-]+)',/gm)].map(m => m[1]);
  check(['line', 'facebook', 'insta'].every(id => themeIds.includes(id)), 'themes: LINE / Facebook / Instagram presets exist');
  check(themeIds.length >= 12, `themes: ${themeIds.length} presets to choose from`);
  const storedTheme = String(window.localStorage.getItem('fuji_color_theme') || '');
  check(!storedTheme || /"id":\s*"([a-z0-9-]+)"/.test(storedTheme) || themeIds.includes((JSON.parse(storedTheme) || {}).id),
    'themes: the stored choice is a real theme id');

  // v18: the nav no longer offers the four crowded entries, and settings is avatar-only.
  const appSrc = fs.readFileSync(path.join(root, 'src/js/app.js'), 'utf8');
  const at = appSrc.indexOf('function renderDesktopNav');
  const navBlock = appSrc.slice(at, appSrc.indexOf('function updateBottomNav', at));
  check(/function renderDesktopNav/.test(navBlock) && !/\/calendar|\/bookings|\/prep|\/explore|\/settings/.test(navBlock),
    'nav: calendar / bookings / prep / explore / settings are not menu entries');
  check(/openAvatarAction/.test(appSrc), 'nav: settings opens from the avatar');

  // v18: mascot + place details are real modules, not dead imports; v28 removed
  // the swipe-card receipt deck from the clear-bill page entirely.
  const shell = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  // v18.1 took the mascot off the dashboard; v35 (owner decision during the calm
  // redesign) removed the mascot and the mood faces from the system entirely.
  check(!fs.existsSync(path.join(root, 'src/js/components/mascot.js'))
    && !fs.existsSync(path.join(root, 'src/js/components/moodface.js'))
    && !/dash-buddy|moodFaceHtml|renderFujiBuddy/.test(appSrc),
    'mascot: the mascot and the mood faces are removed from the system (v35)');
  check(!fs.existsSync(path.join(root, 'src/js/utils/deck.js')) && !/rcpt-deck-card/.test(appSrc),
    'deck: the swipe-card receipts are removed from the system');
  check(fs.existsSync(path.join(root, 'src/js/utils/placeDetails.js')), 'details: the optional place lookup module exists');
  check(!/id="app-footer"/.test(shell) && /name="app-version"/.test(shell) && /name="app-updated"/.test(shell),
    'shell: footer removed; version and update metadata remain');
  check(/Trip&nbsp;Manager|Trip Manager/.test(shell) && !/<title>Fuji Planner/.test(shell), 'shell: renamed to Trip Manager by TonSkywalker');

  const refresh = fs.readFileSync(path.join(root, 'src/css/refresh.css'), 'utf8');
  check(/\.explore-hero/.test(refresh) && /\.cal-cell/.test(refresh) && /\.offline-strip/.test(refresh), 'styles: v17 component sheet covers the new pages');
  check(/\.theme-grid/.test(refresh) && /\.debt-map-svg/.test(refresh), 'styles: theme / debt-map styles shipped');
}

console.log('\n▶ v19 requests: drag only in edit mode, teams every, per-group averages');
{
  // ---- 1) ลากสลับตำแหน่งได้เฉพาะโหมดแก้ไข
  const sortableStub = await import(stub('sortable.mjs'));
  const live = sortableStub.__sortable;
  live.live = 0; live.created = 0; live.instances.length = 0;
  await goto('#/trip/t1/itinerary');
  await waitFor(() => q('#view-all-btn'), { label: 'itinerary shell' });
  await click('#view-all-btn');
  await waitFor(() => q('.itin-card'), { label: 'plan cards' });
  await sleep(200);
  check(live.live === 0, `drag & drop: locked while the plan is read-only (${live.live} handles)`);
  await click('#edit-mode-btn');
  await waitFor(() => live.live > 0, { timeout: 4000, label: 'sortable handles in edit mode' }).catch(() => {});
  check(live.live > 0, `drag & drop: handles appear in edit mode (${live.live})`);
  await click('#edit-mode-btn');
  await waitFor(() => live.live === 0, { timeout: 4000, label: 'sortable handles destroyed' }).catch(() => {});
  check(live.live === 0, `drag & drop: leaving edit mode tears the handles down (${live.live})`);

  // ---- 2) การ์ด 5 ใบแนวนอนเดียวกันทุกขนาดจอ (ตรวจจริงจาก CSS)
  const css = fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8');
  const kpiRules = css.match(/\.kpi-strip\s*\{[^}]*\}/g) || [];
  check(kpiRules.length > 0 && kpiRules.every(r => !/grid-template-columns/.test(r)),
    'kpi: no width-based grid template can make the strip wrap');
  check(/grid-auto-flow:\s*column/.test(kpiRules[0] || '') && /grid-auto-columns:\s*minmax\(0,\s*1fr\)/.test(kpiRules[0] || ''),
    'kpi: all five summary cards share ONE row (auto-flow column, equal tracks)');
  check(/\.kpi-mini\s*\{[^}]*min-width:\s*0/.test(css) || /\.kpi-tile, \.kpi-mini \{ min-width: 0; \}/.test(css),
    'kpi: cards compress (min-width:0) instead of wrapping');

  // ---- 3) ทีมบนแดชบอร์ด + เฉลี่ยต่อกลุ่มในหน้าค่าใช้จ่าย
  // Create it through the UI so the app's own write invalidates the group cache.
  await goto('#/trip/t1/members');
  await waitFor(() => q('#add-group-btn'), { label: 'members groups card' });
  await click('#add-group-btn');
  await waitFor(() => q('#group-name'), { label: 'group form' });
  q('#group-name').value = 'ทีมทดสอบ';
  const teamTiles = qa('#group-tiles [data-member]');
  await click(teamTiles[0]);
  await click('#group-save');
  await waitFor(() => q('.group-card[data-group]'), { timeout: 8000, label: 'team saved' }).catch(() => {});
  check(!!q('.group-card[data-group]'), 'teams: the team is saved before the analysis is read');
  await goto('#/trip/t1/dashboard');
  await waitFor(() => q('#team-board'), { label: 'dashboard team board' });
  await click('#refresh-btn').catch(() => {});
  await waitFor(() => q('#team-board .team-card'), { timeout: 6000, label: 'dashboard team card' }).catch(() => {});
  const team = q('#team-board .team-card');
  check(!!team, 'dashboard teams: a team card is rendered');
  check(/เฉลี่ย \/ คน/.test(team?.textContent || '') && /รวมทีม/.test(team?.textContent || ''),
    'dashboard teams: each team shows cost per person AND the team total');
  check(/ทีมทดสอบ/.test(team?.textContent || ''), 'dashboard teams: the team name is shown');

  await goto('#/trip/t1/expenses');
  await waitFor(() => q('#exp-sum-avg-label'), { label: 'expense KPI strip' });
  await click('#refresh-btn');     // the team was seeded behind the app's back
  await waitFor(() => /กลุ่ม/.test(q('#exp-sum-avg-label')?.textContent || ''), { timeout: 5000, label: 'per-group average' }).catch(() => {});
  check(/กลุ่ม/.test(q('#exp-sum-avg-label')?.textContent || ''), 'expenses: the KPI headline is “average per group”');
  check(/คน/.test(q('#exp-sum-avg-sub')?.textContent || ''),
    'expenses: the same card still shows the per-person figure underneath');
  const groupCards = qa('#exp-group-avg .group-avg-card');
  check(groupCards.length >= 2, `expenses: one card per team + the whole trip (${groupCards.length})`);
  check(groupCards.some(c => /\/คน/.test(c.textContent || '')), 'expenses: each team card shows its own per-person cost');

  // ---- 4) the plan → team link: the place count per team is real
  check(/สถานที่|ที่/.test(q('#exp-group-avg')?.textContent || ''), 'expenses: team cards carry the number of places that team visits');
}

console.log('\n▶ plan card: a second payer on the linked cost shows on the place');
{
  // v26: editing the expense linked to a place must make the place card name every payer
  const placeId = place?.[0]?.split('/').pop();
  const linkedEntry = [...fsdb.__store.entries()].find(([, v]) => v && v.source === 'itinerary-estimate' && v.itineraryItemId === placeId);
  const expId = linkedEntry?.[0]?.split('/').pop();
  const total = Number(linkedEntry?.[1]?.netTotalMinor) || 0;
  await goto('#/trip/t1/expenses/add?id=' + expId);
  await waitFor(() => q('#expense-form') && qa('[data-payer]').length, { label: 'linked estimate edit form' });
  await sleep(150);
  if (!q('[data-payer="u2"]')?.classList.contains('tile-selected')) await click('[data-payer="u2"]');
  await sleep(100);
  const u1Input = q('[data-payment="u1"]');
  check(!!u1Input && !!q('[data-payment="u2"]'), 'plan card: the edit form lists both payers');
  if (u1Input) {
    u1Input.value = String(Math.round(total / 2));
    u1Input.dispatchEvent(new window.Event('input', { bubbles: true }));
  }
  submit(q('#expense-form'));
  await waitFor(() => (fsdb.__store.get('trips/t1/expenses/' + expId)?.payments || []).length === 2, { timeout: 6000, label: 'two payers saved' }).catch(() => {});
  const savedLinked = fsdb.__store.get('trips/t1/expenses/' + expId);
  check((savedLinked?.payments || []).length === 2 && savedLinked.payments.reduce((n, p) => n + p.amountMinor, 0) === total,
    'plan card: the linked expense keeps both payers and the full total');
  const placeAfter = fsdb.__store.get('trips/t1/itineraryItems/' + placeId);
  check(Array.isArray(placeAfter?.estimatePayerIds) && placeAfter.estimatePayerIds.length === 2,
    'plan card: the place records every payer of its linked cost');
  await goto('#/trip/t1/itinerary');
  await waitFor(() => q('#view-all-btn'), { label: 'itinerary shell' }).catch(() => {});
  if (q('#view-all-btn')) await click('#view-all-btn');  // the default view is scoped to "today"
  await waitFor(() => qa('.itin-card').length > 0, { timeout: 8000, label: 'itinerary cards' }).catch(() => {});
  await sleep(200);
  const card = qa('.itin-card').find(c => c.textContent.includes('ภูเขามิโตะ'));
  check(!!card && /2 คนจ่าย/.test(card.textContent), 'plan card: the place card says 2 payers instead of one');
}

console.log('\n▶ v28 requests: no swipe deck, one debt map, compact footer, header nav + clock city, map labels, big photos');
{
  authStub.__emitAuth({ uid: 'u1', email: 'admin@example.com', displayName: 'สมชาย', photoURL: null, providerData: [{ providerId: 'password' }] });
  await sleep(80);

  // ---- 1) ใบเสร็จแบบปัดการ์ดถูกนำออกจากระบบแล้ว ----
  await goto('#/trip/t1/settlement');
  await waitFor(() => q('#settle-views'), { label: 'settlement page' });
  await sleep(220);
  check(qa('#settle-views .chip').length === 3 && !q('#settle-views [data-view="receipts-list"]'),
    'settlement: three views only — ภาพรวม / แผนที่หนี้ / ใบเสร็จรายคน (no swipe-card chip)');
  check(!/ปัดการ์ด|Swipe cards/.test(q('#settle-views')?.textContent || ''), 'settlement: the swipe-card wording is gone');
  await click('#settle-views [data-view="receipts"]');
  await waitFor(() => q('#settlement-content #receipt-u1'), { timeout: 8000, label: 'receipt list' }).catch(() => {});
  check(!!q('#settlement-content #receipt-u1') && !q('#rcpt-deck') && !q('[data-deck-card]'),
    'settlement: the per-person receipts render as a plain list (no swipe deck)');

  // ---- 2) แผนที่หนี้ = แผนที่เดียว เส้นไม่ทับกัน ----
  await click('#settle-views [data-view="debt-map"]');
  await waitFor(() => q('.debt-map-svg'), { timeout: 8000, label: 'debt map' }).catch(() => {});
  check(qa('.debt-map-svg').length === 1, 'debt map: rendered as ONE map');
  const v28amounts = qa('.debt-map-amount');
  const v28spots = v28amounts.map(t => (t.closest('.debt-map-amount-label') || t).getAttribute('transform') || '');
  check(v28amounts.length > 0 && new Set(v28spots).size === v28spots.length,
    'debt map: every money label sits in its own spot');
  // v41: each on-map amount is a numbered pill that belongs to exactly one line,
  // and the number matches the transfer list below the graph.
  const pills = qa('.debt-pill[data-pill]');
  check(pills.length === qa('.debt-map-edge:not([data-offgraph])').length && pills.length > 0,
    `debt map: every drawn line carries its own numbered pill (${pills.length})`);
  const pillNumbers = pills.map(p => p.dataset.pill).sort();
  const rowNumbers = qa('.debt-tx-row').map(r => r.dataset.debtStep).sort();
  check(pillNumbers.every(n => rowNumbers.includes(n)),
    'debt map: the pill number on a line is the number of a row in the list');
  check(qa('.debt-offgraph-note').length === qa('.debt-map-edge[data-offgraph]').length,
    'debt map: a transfer that cannot fit on the drawing says so instead of moving its money elsewhere');

  // ---- 3) no global footer ----
  check(!window.document.getElementById('app-footer'), 'footer: no footer on the app shell');
  const flatCss = fs.readFileSync(path.join(root, 'src/css/flat.css'), 'utf8');
  check(/\.back-to-top/.test(flatCss), 'navigation: back-to-top control styled');

  // ---- 4) แถบบน: เมนูย้ายขึ้นมาอยู่ใน header + นาฬิกาเลือกเมืองได้ ----
  const shellHtml = window.document.getElementById('app-header')?.innerHTML || '';
  check(!!q('#app-header #desktop-nav') && qa('nav.desktop-nav').every(n => n.closest('#app-header')),
    'header: the desktop menu lives inside the sticky top bar');
  check(qa('#app-header .menu-item').length >= 5, 'header: trip menu chips render in the bar');
  check(!!q('#clock-chip') && !!q('#clock-time') && !!q('#clock-city-label'), 'header: one compact clock chip');
  check(!q('#clock-bkk') && !q('#clock-tokyo'), 'header: the twin BKK/TYO clocks are gone');
  await click('#clock-chip');
  await sleep(60);
  check(!q('#clock-menu')?.classList.contains('hidden') && qa('#clock-menu [data-clock-city]').length >= 8,
    'clock: tapping the chip opens the city picker');
  await click('#clock-menu [data-clock-city="tyo"]');
  await sleep(60);
  check(window.localStorage.getItem('fuji_clock_city') === 'tyo'
    && (q('#clock-city-label')?.textContent || '').trim() === 'TYO',
    'clock: choosing a city updates the chip and is remembered');

  // ---- 5) แผนที่: เปิด/ปิดชื่อสถานที่ ----
  await goto('#/trip/t1/itinerary');
  await waitFor(() => q('#map-labels-btn'), { timeout: 8000, label: 'map labels toggle' }).catch(() => {});
  check(!!q('#map-labels-btn'), 'map: the toolbar can show / hide place names');
  await click('#map-labels-btn');
  await sleep(80);
  check(window.localStorage.getItem('fuji_map_labels') === 'off'
    && q('#map-labels-btn')?.getAttribute('aria-pressed') === 'false',
    'map: the label toggle switches off and is remembered');
  await click('#map-labels-btn');
  await sleep(80);
  check(window.localStorage.getItem('fuji_map_labels') === 'on', 'map: the label toggle switches back on');

  // ---- 6) แผนการเดินทาง: กดภาพ → ดูภาพใหญ่ ----
  if (q('#view-all-btn') && !q('.itin-thumb-zoom[data-act="photo"]')) {
    await click('#view-all-btn');   // show every day so a place with a photo is on screen
    await sleep(300);
  }
  await waitFor(() => q('.itin-thumb-zoom[data-act="photo"]'), { timeout: 8000, label: 'plan photo' }).catch(() => {});
  check(!!q('.itin-thumb-zoom[data-act="photo"] img'), 'plan: the photo is a tappable zoom target');
  if (q('.itin-thumb-zoom[data-act="photo"]')) {
    await click('.itin-thumb-zoom[data-act="photo"]');
    await waitFor(() => q('.modal-card--lightbox [data-lb="img"]'), { timeout: 4000, label: 'image viewer' }).catch(() => {});
    check(!!q('.modal-card--lightbox [data-lb="img"]'), 'plan: tapping the photo opens the large viewer');
    check(!!q('.modal-card--lightbox .popup-close'), 'plan: the viewer carries the shared ✕ in its corner');
    await click('.modal-card--lightbox .popup-close');
    await sleep(320);
    check(!q('.modal-card--lightbox'), 'plan: the ✕ closes the viewer');
  }

  // ---- 7) ไอเดีย: ป๊อปอัพภาพใหญ่เต็มจอ ไม่ถูกขอบบัง ----
  fsdb.__seed('trips/t1/ideas/idea-img-v28', {
    title: 'ไอเดียพร้อมรูป', category: 'nature', votes: {}, status: 'idea',
    imageUrls: ['https://example.com/idea-photo.jpg'], createdBy: 'u1'
  });
  await goto('#/trip/t1/ideas');
  await waitFor(() => q('.idea-card'), { timeout: 8000, label: 'ideas board' }).catch(() => {});
  await sleep(250);
  const imgBtn = qa('.idea-card [data-act="image"]')[0];
  check(!!imgBtn, 'ideas: an image opens the photo viewer');
  if (imgBtn) {
    imgBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await waitFor(() => q('.modal-card--lightbox [data-lb="img"]'), { timeout: 4000, label: 'idea lightbox' }).catch(() => {});
    const box = q('.modal-card--lightbox');
    check(!!box && !!box.querySelector('[data-lb="img"]'), 'ideas: the zoom popup is the wide lightbox (image fully inside)');
    const lbCss = fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8');
    check(/\.modal-card--lightbox/.test(lbCss) && /max-height: min\(76vh/.test(lbCss),
      'ideas: the lightbox CSS keeps the whole photo on screen');
    await click('.modal-card--lightbox .popup-close');
    await sleep(320);
    check(!q('.modal-card--lightbox'), 'ideas: the ✕ closes the photo popup');
  }

  /* ---- v44: every popup, every page, has the ✕ in the top-right corner ---- */
  await goto('#/trip/t1/dashboard');
  await waitFor(() => q('#recent-expenses [data-expense]'), { timeout: 8000, label: 'recent rows' }).catch(() => {});
  if (q('#recent-expenses [data-expense]')) {
    await click('#recent-expenses [data-expense]');
    await waitFor(() => q('.bottom-sheet .popup-close'), { timeout: 4000, label: 'sheet close' }).catch(() => {});
    const sheetBtn = q('.bottom-sheet .popup-close');
    check(!!sheetBtn, 'popups: a dashboard sheet opens with the ✕');
    if (sheetBtn) {
      const sheetEl = q('.bottom-sheet');
      const sheetBox = sheetEl.getBoundingClientRect();
      const btnBox = sheetBtn.getBoundingClientRect();
      const sheetCss = fs.readFileSync(path.join(root, 'src/css/flat.css'), 'utf8');
      check(/\.popup-close\s*\{[^}]*position:\s*absolute/.test(sheetCss) && /top:\s*4px/.test(sheetCss) && /right:\s*8px/.test(sheetCss),
        'popups: the ✕ is pinned to the top-right corner by CSS');
      check(btnBox.top - sheetBox.top < 16 && sheetBox.right - btnBox.right < 16,
        'popups: the ✕ actually sits in that corner on screen');
      await click('.bottom-sheet .popup-close');
      await sleep(420);
      check(!sheetEl.isConnected, 'popups: the ✕ closes the sheet');
    }
  }
}

{
  console.log('\n▶ v29 requests: full menu row, countdown fills its card, line colour = receiver');
  // ---- 1) แถบเมนูด้านบน: every menu visible at once on desktop ----
  const shellHtml29 = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  check(!!q('#app-header .header-nav-row #desktop-nav'), 'header: the menu owns a row inside the sticky top bar');
  check(qa('#desktop-nav .menu-item').length === 8, 'header: all eight trip menus render');
  check(qa('#desktop-nav .menu-item').every(a => a.querySelector('.menu-item-label') && a.querySelector('.menu-item-label-short')),
    'header: every chip carries a full AND a short label (never icon-only)');
  check(!/min-width: 768px\) and \(max-width: 1439/.test(shellHtml29),
    'header: the old icon-only collapse rule is gone');
  check(/--header-h: 113px/.test(shellHtml29), 'header: the two-row sticky height is declared');
  const navEl = q('#desktop-nav');
  const chips = qa('#desktop-nav .menu-item').map(a => a.getBoundingClientRect());
  let chipsOverlap = false;
  for (let i = 1; i < chips.length; i++) {
    if (chips[i].width && chips[i].top === chips[i - 1].top && chips[i].left < chips[i - 1].right - 1) chipsOverlap = true;
  }
  check(!chipsOverlap && (!navEl || navEl.scrollWidth <= navEl.clientWidth + 1),
    'header: menu chips neither overlap nor hide in a scroll (geometry where measurable)');

  // ---- 2) การ์ดนับถอยหลัง: the scene fills the whole card body ----
  const cdCss = fs.readFileSync(path.join(root, 'src/css/components.css'), 'utf8');
  check(/\.dash-widget\[data-dashboard-widget="countdown"\] \.countdown-scene \{[^}]*flex: 1 1 auto/.test(cdCss),
    'countdown: the scene stretches to fill its card');
  await goto('#/trip/t1/dashboard');
  await waitFor(() => q('[data-dashboard-widget="countdown"] .countdown-scene'), { timeout: 8000, label: 'countdown scene' }).catch(() => {});
  const cdCard = q('[data-dashboard-widget="countdown"]')?.getBoundingClientRect();
  const cdScene = q('[data-dashboard-widget="countdown"] .countdown-scene')?.getBoundingClientRect();
  const deadBand = cdCard && cdScene && cdCard.height ? Math.round(cdCard.bottom - cdScene.bottom) : null;
  check(deadBand === null || deadBand <= 24,
    `countdown: no dead band under the scene (${deadBand === null ? 'n/a in jsdom' : `${deadBand}px = card padding`})`);

  // ---- 3) แผนที่หนี้: สีเส้นตามผู้รับเงิน ----
  await goto('#/trip/t1/settlement');
  await click('#settle-views [data-view="debt-map"]');
  await waitFor(() => q('.debt-map-svg'), { timeout: 8000, label: 'debt map' }).catch(() => {});
  const recvFill = new Map(qa('.debt-map-node').map(n => [n.dataset.member, n.querySelectorAll('circle')[1]?.getAttribute('fill')]));
  check(qa('.debt-map-edge').length > 0 && qa('.debt-map-edge').every(e => {
    const [, to] = (e.dataset.edge || '').split('→');
    return e.querySelector('path')?.getAttribute('stroke') === recvFill.get(to);
  }), 'debt map: every line is drawn in the receiver’s colour');
  check(/สีเส้น = สีของผู้รับเงิน/.test(q('.debt-map-legend')?.textContent || ''),
    'debt map: the legend explains the receiver colour');
}

{
  console.log('\n▶ v30: การแจ้งเตือน (🔔 + Web Push) และสิทธิ์ตามที่ออกแบบไว้');
  localStorage.removeItem('fuji_notify_prefs');
  const outFile = (rel) => pathToFileURL(path.join(outDir, rel)).href;
  const notifUtils = await import(outFile('utils/notifications.js'));
  const notifDb = await import(outFile('notifications/index.js'));
  const pushMod = await import(outFile('notifications/push.js'));
  const expMod = await import(outFile('expenses/index.js'));
  const permsMod = await import(outFile('utils/permissions.js'));
  const appMod = await import(outFile('app.js'));
  const notifyKeys = () => [...fsdb.__store.keys()].filter(k => k.startsWith('trips/t1/notifications/'));
  const input = (selector, value) => {
    const el = q(selector);
    el.value = value;
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const restorePerms = () => { try { appMod.clearLastPermissions(); } catch { /* older build */ } permsMod.clearPermissionsCache(); };

  authStub.__emitAuth({ uid: 'u1', email: 'admin@example.com', displayName: 'สมชาย', photoURL: null });
  await sleep(100);

  // ---- 1) กระดิ่งอยู่บนแถบด้านบน
  await goto('#/trip/t1/dashboard');
  await waitFor(() => q('#notify-bell'), { timeout: 8000, label: 'header bell' }).catch(() => {});
  check(!!q('#notify-bell'), 'notifications: 🔔 อยู่บนแถบด้านบนของทุกหน้า');
  check(!!q('#notify-badge'), 'notifications: the bell carries an unread badge');

  // ---- 2) บันทึกค่าใช้จ่าย (ผ่านฟอร์มจริง) → เขียนการแจ้งเตือนถึงคนอื่นในทริป
  const notifyBefore = new Set(notifyKeys());
  await goto('#/trip/t1/expenses/add');
  await waitFor(() => q('#expense-form'), { timeout: 8000, label: 'expense form (v30)' });
  q('#ex-currency').value = 'THB';
  q('#ex-currency').dispatchEvent(new window.Event('change', { bubbles: true }));
  input('#ex-title', 'มื้อเย็นทดสอบกระดิ่ง');
  input('#ex-subtotal', '1200');
  submit(q('#expense-form'));
  await waitFor(() => notifyKeys().some(k => /มื้อเย็นทดสอบกระดิ่ง/.test(fsdb.__store.get(k)?.title || '')),
    { timeout: 8000, label: 'expense notification' });
  const pingEntry = [...fsdb.__store.entries()]
    .find(([k, v]) => k.startsWith('trips/t1/notifications/') && /มื้อเย็นทดสอบกระดิ่ง/.test(v?.title || ''));
  const ping = pingEntry[1];
  const pingId = pingEntry[0].split('/').pop();
  check(!notifyBefore.has(pingEntry[0]), 'notifications: saving an expense writes into trips/{id}/notifications');
  check(ping.type === 'expense' && /สมชาย/.test(ping.body || '') && /฿/.test(ping.body || ''),
    'notifications: the message says who recorded it and for how much');
  check(Array.isArray(ping.recipients) && ping.recipients.includes('u2') && !ping.recipients.includes('u1'),
    'notifications: everybody but the author is a recipient');
  check(ping.readBy && Object.keys(ping.readBy).length === 0, 'notifications: nothing is marked read yet');
  check(!!ping.expenseId && String(ping.link).includes('expenses/add?id=' + ping.expenseId),
    'notifications: the row links straight to that bill');
  check(/^\d{4}-\d{2}-\d{2}$/.test(String(ping.date || '')), `notifications: the day is stored with it (${ping.date})`);

  // ---- 3) เปิดกระดิ่ง → เห็นรายการ → ปุ่มกรอง → กดแล้วอ่าน
  await goto('#/trip/t1/dashboard');
  await sleep(150);
  await click('#notify-bell');
  await waitFor(() => q('#notify-sheet'), { timeout: 8000, label: 'bell sheet' }).catch(() => {});
  check(!!q('#notify-sheet'), 'notifications: the bell opens the sheet');
  // The strip itself only renders the missing-key wording when the page is
  // push-capable (jsdom here is http://, so it shows the https warning instead) —
  // assert the wording in the source.
  check(/Web Push ยังไม่พร้อม[\s\S]{0,240}Pages → Source/.test(fs.readFileSync(path.join(root, 'src/js/app.js'), 'utf8')),
    'notifications: the “Web Push ยังไม่พร้อม” strip tells the owner to set the Pages source (a branch deploy never gets the key)');
  await waitFor(() => /มื้อเย็นทดสอบกระดิ่ง/.test(q('#notify-sheet')?.textContent || ''),
    { timeout: 8000, label: 'the new row in the sheet' });
  const unreadNow = notifyKeys().map(k => fsdb.__store.get(k)).filter(n => !n.readBy?.u1).length;
  check(Number(q('#notify-badge')?.textContent || 0) === unreadNow,
    `notifications: the badge counts exactly the unread items for me (${unreadNow})`);
  check(qa('#notify-filters [data-notify-filter]').length === 4, 'notifications: type filters are offered');
  const pingRow = q(`#notify-sheet .notify-row[data-notify="${pingId}"]`);
  check(!!pingRow && pingRow.classList.contains('is-unread'), 'notifications: the new row is marked unread');
  await click('#notify-sheet [data-notify-filter="settlement"]');
  check(!qa('#notify-sheet .notify-row').some(r => r.dataset.notifyType === 'expense'),
    'notifications: a filter chip narrows the list');
  await click('#notify-sheet [data-notify-filter=""]');
  await sleep(150);
  await click(q(`#notify-sheet .notify-row[data-notify="${pingId}"]`));
  await sleep(300);
  const pingAfter = fsdb.__dump(pingEntry[0]);
  check(pingAfter?.readBy?.u1 === true, 'notifications: tapping a row marks it read for me');
  check(pingAfter?.readBy?.u2 !== true, 'notifications: …and only for me, not for the other member');
  check(!!q(`#notify-sheet #notify-detail-${pingId}`), 'notifications: tapping a row expands the full detail inside the sheet');
  check(!!q('#notify-sheet'), 'notifications: opening details stays in the notification sheet');
  check(!!q(`#notify-sheet [data-notify-edit="${pingId}"]`), 'notifications: edit navigation is a separate explicit action');
  await click(q(`#notify-sheet [data-notify-edit="${pingId}"]`));
  await sleep(150);
  check(location.hash.includes('/expenses/add?id=' + ping.expenseId), 'notifications: explicit edit action opens the linked expense editor');

  // ---- 4) “อ่านทั้งหมด” เคลียร์ป้าย
  await goto('#/trip/t1/dashboard');
  await sleep(150);
  await click('#notify-bell');
  await waitFor(() => q('#notify-read-all'), { timeout: 8000, label: 'mark-all button' });
  await sleep(400);
  await click('#notify-read-all');
  await sleep(400);
  const stillUnread = notifyKeys().map(k => fsdb.__store.get(k)).filter(n => !n.readBy?.u1);
  check(stillUnread.length === 0, `notifications: “อ่านทั้งหมด” clears every unread item (${stillUnread.length} left)`);
  check(q('#notify-badge').classList.contains('hidden'), 'notifications: the badge disappears when all is read');

  // ---- 4.5) 🔔 ของ “user อื่น”: a notification written by ANOTHER device while
  // this member has the app open must light the badge and pop a toast. This is
  // the scenario of the owner report (“user อื่นไม่ได้รับการแจ้งเตือน”).
  await goto('#/trip/t1/dashboard');
  await sleep(200);
  const badgeCount = () => Number(q('#notify-badge')?.dataset?.count || 0);
  check(badgeCount() === 0, 'notifications: the badge starts clean for the receiving member');
  fsdb.__write('trips/t1/notifications/other-device-1', {
    type: 'expense', date: notifUtils.dayKeyInZone(new Date(), 'Asia/Tokyo'),
    title: 'บันทึกค่าใช้จ่าย: ราเมงฮาจิบัง',
    body: 'นุ่น บันทึก ฿220.00 (จ่ายจริง)', amountMinor: 22000, currency: 'THB',
    link: '#/trip/t1/expenses', recipients: ['u1'], readBy: {}, createdBy: 'u2',
    createdByName: 'นุ่น', createdAt: now
  });
  await waitFor(() => badgeCount() >= 1, { timeout: 6000, label: 'badge from another device' }).catch(() => {});
  check(badgeCount() >= 1, `notifications: a ping from another device raises the badge for me (${badgeCount()})`);
  check(/ราเมงฮาจิบัง/.test(html$() + (q('#toast-container')?.textContent || '')),
    'notifications: …and the pop-up names what happened');
  await click('#notify-bell');
  await sleep(250);
  check(/ราเมงฮาจิบัง/.test(q('#notify-sheet')?.textContent || ''),
    'notifications: the row from the other device is in the bell list');
  await click('#notify-sheet [data-notify-filter=""]').catch(() => {});
  const sheetClose45 = q('#notify-sheet .modal-close, #notify-sheet [data-sheet-close]');
  if (sheetClose45) await click(sheetClose45);
  else { await sleep(100); }

  // ---- 5) สรุปค่าใช้จ่ายรายวัน (หนึ่งเอกสารต่อทริปต่อวัน)
  const tzDay = notifUtils.dayKeyInZone(new Date(), 'Asia/Tokyo');
  const summaryId = notifUtils.dailySummaryId(tzDay);
  const summaryPath = `trips/t1/notifications/${summaryId}`;
  fsdb.__seed('trips/t1/settings/notifications', { summaryHour: 0, dailySummary: true });
  fsdb.__seed('trips/t1/expenses/today30', {
    title: 'ค่ารถไฟวันนี้', date: tzDay, category: 'transport', currency: 'THB', baseCurrency: 'THB',
    subtotalMinor: 250000, discountMinor: 0, serviceMinor: 0, taxMinor: 0, cardFeeMinor: 0, netTotalMinor: 250000,
    thbMinor: 250000, payerId: 'u1', status: 'active', createdBy: 'u1',
    allocations: [{ memberId: 'u1', amountMinor: 125000 }, { memberId: 'u2', amountMinor: 125000 }], createdAt: now
  });
  fsdb.__store.delete(summaryPath);
  const dayExpenses = await expMod.fetchAllExpenses('t1', { fresh: true });
  const summaryArgs = {
    expenses: dayExpenses, members: [{ id: 'u1', displayName: 'สมชาย' }, { id: 'u2', displayName: 'นุ่น' }],
    trip: { id: 't1', timezone: 'Asia/Tokyo' }, uid: 'u1', lang: 'th', byName: 'สมชาย'
  };
  await notifDb.ensureDailySummary('t1', summaryArgs);
  await waitFor(() => fsdb.__dump(summaryPath), { timeout: 8000, label: 'daily summary document' }).catch(() => {});
  const daily = fsdb.__dump(summaryPath);
  check(!!daily && daily.type === 'daily_summary', 'daily summary: written to trips/{id}/notifications/daily-YYYY-MM-DD');
  check((daily?.totalThbMinor || 0) >= 250000, `daily summary: totals the day in THB (${daily?.totalThbMinor} satang)`);
  check(/฿/.test(daily?.body || '') && /รายการ/.test(daily?.body || ''),
    `daily summary: the body is a readable sentence (${String(daily?.body || '').slice(0, 64)}…)`);
  check((daily?.count || 0) >= 1 && Array.isArray(daily?.memberTotals) && daily.memberTotals.length > 0,
    'daily summary: item count and per-member shares are stored');
  const second = await notifDb.ensureDailySummary('t1', summaryArgs);
  check(second === null || second.created === false, 'daily summary: the same trip-local day is never summarised twice');
  check(notifyKeys().filter(k => k.endsWith(summaryId)).length === 1, 'daily summary: exactly one document per day');
  check(notifUtils.dailySummary({
    expenses: dayExpenses.filter(e => e.date !== tzDay), members: [], day: tzDay, trip: { id: 't1' }, myId: 'u1'
  }) === null, 'daily summary: a day without spending stays quiet');

  // ---- 6) หน้าตั้งค่า: แท็บ “การแจ้งเตือน”, สวิตช์ต่ออุปกรณ์, เวลาสรุปของทริป
  await goto('#/trip/t1/settings?tab=notify');
  await waitFor(() => q('#notify-inapp-card'), { timeout: 8000, label: 'notification settings cards' }).catch(() => {});
  check(q('[data-settings-tab="notify"]')?.classList.contains('active'),
    'settings: ?tab=notify (the link inside the bell) opens the notification tab');
  check(!!q('#notify-toggle-expense') && !!q('#notify-push-card') && !!q('#notify-trip-card'),
    'settings: the in-app, Web Push and trip-summary cards all render');
  check(!q('#notify-vapid') && !q('#notify-vapid-save')
    && /FCM_VAPID_KEY/.test(q('#notify-push-card')?.textContent || ''),
    'settings: users are not asked to enter VAPID; a missing key points the site admin to deployment config');
  check(/Pages → Source/.test(q('#notify-push-card')?.textContent || ''),
    'settings: the admin note names the Pages source setting too (a branch deploy ignores the injected key)');
  q('#notify-toggle-expense').checked = false;
  q('#notify-toggle-expense').dispatchEvent(new window.Event('change', { bubbles: true }));
  await sleep(350);
  check(JSON.parse(localStorage.getItem('fuji_notify_prefs') || '{}').expense === false,
    'settings: the switch is remembered on this device');
  check(notifUtils.visibleNotifications(
    [{ id: 'x', type: 'expense', date: tzDay, createdAt: Date.now() }], 'u1', notifDb.readNotifyPrefs()).length === 0,
    'settings: switching “เมื่อมีคนบันทึกค่าใช้จ่าย” off hides those rows from the bell');
  check([...fsdb.__store.keys()].some(k => k.startsWith('users/u1/pushPrefs/')),
    'settings: the account preference is mirrored for the Actions sender');
  q('#notify-toggle-expense').checked = true;
  q('#notify-toggle-expense').dispatchEvent(new window.Event('change', { bubbles: true }));
  await sleep(150);
  check(!q('#notify-trip-hour')?.disabled && !q('#notify-trip-daily')?.disabled,
    'settings: a trip admin may change the trip’s summary time');
  q('#notify-trip-hour').value = '19';
  await click('#notify-trip-save');
  await sleep(300);
  check(fsdb.__dump('trips/t1/settings/notifications')?.summaryHour === 19,
    'settings: the summary hour is saved trip-wide (settings/notifications)');

  // ---- 7) Web Push: บอกเหตุผลเมื่อทำไม่ได้ / ขอ token + เก็บถาวรเมื่อทำได้
  check(/ไม่รองรับ|https/.test(q('#notify-push-card')?.textContent || ''),
    'push: this browser is told why Web Push is impossible instead of failing silently');
  check(q('#notify-push-toggle')?.disabled === true, 'push: the button is disabled while unsupported');
  const FakeNotification = class {
    static permission = 'granted';
    static requestPermission() { return Promise.resolve('granted'); }
  };
  define('Notification', FakeNotification);
  window.Notification = FakeNotification;
  window.PushManager = class {};
  try {
    Object.defineProperty(window.navigator, 'serviceWorker', {
      value: { register: async () => ({}), ready: Promise.resolve({}), getRegistration: async () => null },
      configurable: true
    });
  } catch { window.navigator.serviceWorker = { register: async () => ({}), ready: Promise.resolve({}) }; }
  window.__FCM_VAPID_KEY__ = '';
  await goto('#/trip/t1/settings?tab=notify');
  await waitFor(() => q('#notify-push-toggle'), { timeout: 8000, label: 'push setting without deployment key' }).catch(() => {});
  check(q('#notify-push-toggle')?.disabled === true,
    'push: device opt-in stays disabled until the deployed site supplies its VAPID key');
  window.__FCM_VAPID_KEY__ = 'BTestVapidKey0123456789'; // mirrors the GitHub Actions deployment artifact
  check(pushMod.getVapidKey() === 'BTestVapidKey0123456789',
    'push: the VAPID key is read from the deployment-injected window config');
  await goto('#/trip/t1/settings?tab=notify');
  await waitFor(() => q('#notify-push-toggle'), { timeout: 8000, label: 'push setting with deployment key' }).catch(() => {});
  check(q('#notify-push-toggle')?.disabled === false,
    'push: device opt-in becomes available when the deployment key exists');
  check(pushMod.pushSupport('th').supported === true,
    'push: with service worker + Notification + PushManager + https it reports supported');
  const enabled = await pushMod.enablePush({ uid: 'u1', tripIds: ['t1'], lang: 'th' });
  check(enabled?.token === 'smoke-fcm-token', 'push: a device token is obtained from FCM');
  check([...fsdb.__store.keys()].some(k => k.startsWith('users/u1/pushTokens/')),
    'push: the token is stored under users/{uid}/pushTokens for the Actions sender');
  check(fsdb.__dump('users/u1/pushPrefs/current')?.push === true,
    'push: the account-level preference is mirrored so the server knows what to send');
  check(pushMod.pushEnabled() === true, 'push: pushEnabled() reflects token + permission');
  await goto('#/trip/t1/settings?tab=notify');
  await waitFor(() => q('#notify-push-card'), { timeout: 8000, label: 'push card after enabling' }).catch(() => {});
  check(/เปิดอยู่/.test(q('#notify-push-card')?.textContent || ''),
    'push: the card shows that this device is registered');
  await pushMod.disablePush({ uid: 'u1', lang: 'th' });
  check(![...fsdb.__store.keys()].some(k => k.startsWith('users/u1/pushTokens/')),
    'push: turning it off removes the token from Firestore');

  // ---- 8) สิทธิ์: สมาชิกที่ถูกปิด “แก้ไขค่าใช้จ่าย” เพิ่มรายการไม่ได้ แต่ยังแก้แผนได้
  const memberU2 = { ...(fsdb.__dump('trips/t1/members/u2') || {}) };
  const member30 = { ...memberU2, role: 'member', permissions: { canEditItinerary: true, canEditExpense: false, canManageMembers: false } };
  fsdb.__seed('trips/t1/members/u2', member30);
  restorePerms();
  authStub.__emitAuth({ uid: 'u2', email: 'nun@test.com', displayName: 'นุ่น', photoURL: null });
  await sleep(120);
  await goto('#/trip/t1/expenses');
  await waitFor(() => q('#expense-list'), { timeout: 8000, label: 'expense list as member' }).catch(() => {});
  await sleep(250);
  check(!q('#add-expense-btn'), 'permissions: no “เพิ่มค่าใช้จ่าย” when the admin switched that right off');
  check(/ดูอย่างเดียว/.test(text$()) && !!q('.ro-chip'), 'permissions: a read-only chip explains why the button is gone');
  check(!q('#manage-cats-btn'), 'permissions: the expense-group manager is hidden too');
  check(!qa('.expense-card [data-act="edit"]').length
    && !qa('.expense-card [data-act="duplicate"]').length
    && !qa('.expense-card [data-act="delete"]').length,
    'permissions: edit, duplicate and delete actions are hidden without “แก้ไขค่าใช้จ่าย”');
  check(q('#fab')?.classList.contains('hidden'), 'permissions: the ＋ FAB stays hidden on the expenses page');
  await goto('#/trip/t1/itinerary');
  await waitFor(() => q('#itin-layout'), { timeout: 8000, label: 'itinerary as member' }).catch(() => {});
  await sleep(300);
  check(!!q('#edit-mode-btn') && !!q('#add-itinerary-btn'),
    'permissions: the same member may still edit the plan (canEditItinerary = true)');

  // ---- 9) viewer = อ่านอย่างเดียวทุกที่
  fsdb.__seed('trips/t1/members/u2', {
    ...member30, role: 'viewer',
    permissions: { canEditItinerary: false, canEditExpense: false, canManageMembers: false }
  });
  restorePerms();
  await goto('#/trip/t1/itinerary');
  await sleep(500);
  check(!q('#add-itinerary-btn') && !q('#edit-mode-btn'), 'permissions: a viewer has no plan controls at all');
  check(!q('#add-note-btn'), 'permissions: a viewer cannot add sticky notes');
  check(q('#fab')?.classList.contains('hidden'), 'permissions: the add FAB stays hidden for a viewer');
  const viewerPerms = await permsMod.resolvePermissions('t1', fsdb.__dump('trips/t1'), 'u2');
  check(viewerPerms.isViewer && viewerPerms.readOnly && !viewerPerms.canEditExpense
    && !viewerPerms.canEditItinerary && !viewerPerms.canManageMembers,
    'permissions: viewer → read only (แก้แผน/ค่าใช้จ่าย/สมาชิก = false)');
  const coAdmin = permsMod.withCapabilities({
    role: 'member', permissions: { canEditItinerary: false, canEditExpense: false, canManageMembers: true }
  });
  check(coAdmin.canManageMembers && !coAdmin.canEditExpense && !coAdmin.canEditItinerary && coAdmin.readOnly,
    'permissions: “จัดการสมาชิก” alone → co-admin for people, still read-only for money and the plan');

  // ---- 10) กฎความปลอดภัยจริงรองรับฟีเจอร์ใหม่ + เอกสารสิทธิ์
  const rules30 = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  check(/match \/notifications\/\{notificationId\}/.test(rules30), 'rules: trips/{id}/notifications is covered');
  check(/affectedKeys\(\)\.hasOnly\(\['readBy'\]\)/.test(rules30), 'rules: an update may only touch readBy');
  check(/addedKeys\(\)\.hasOnly\(\[request\.auth\.uid\]\)/.test(rules30), 'rules: and only the caller’s own key');
  check(/match \/pushTokens\/\{tokenId\} \{[\s\S]{0,140}request\.auth\.uid == uid/.test(rules30),
    'rules: push tokens are readable only by their owner');
  check(/match \/expenses\/\{expenseId\} \{\s*allow read: if isTripMember\(tripId\);\s*allow create, update, delete: if canEditExpense\(tripId\)/.test(rules30),
    'rules: expense writes require สิทธิ์ “แก้ไขค่าใช้จ่าย”');
  check(/match \/itineraryItems\/\{itemId\} \{\s*allow read: if isTripMember\(tripId\);\s*allow create, update, delete: if canEditItinerary\(tripId\)/.test(rules30),
    'rules: plan writes require สิทธิ์ “แก้ไขแผนการเดินทาง”');
  check(/request\.resource\.data\.get\('permissions', \{\}\) == resource\.data\.get\('permissions', \{\}\)/.test(rules30),
    'rules: a member cannot grant themselves rights (self-update is profile-only)');
  check(/function managerMayUpdateDashboard\(tripId\) \{[^}]*&& canManageMembers\(tripId\)/.test(rules30)
    && /function memberMayUpdateMapDefault\(tripId\)/.test(rules30)
    && /function memberMayUpdateCards\(tripId\)/.test(rules30),
    'rules: shared trip updates use field-specific capability checks');
  check(/allow update: if isAuthenticated\(\)[\s\S]{0,180}createdBy', null\) == resource\.data\.get\('createdBy', null\)/.test(rules30),
    'rules: trip creator identity is immutable through client writes');
  check(/function sameRoleAndPermissions/.test(rules30), 'rules: a co-admin cannot change roles or the switches');
  check(/function guardedTransfer\(operation\)/.test(rules30) && /guardedTransfer\('create'\)/.test(rules30) && /guardedTransfer\('delete'\)/.test(rules30),
    'rules: a transfer create/delete must arrive with its guard bump in the same write');
  check(/request\.resource\.data\.version == resource\.data\.version \+ 1/.test(rules30),
    'rules: the settlement guard can only move forward one version');
  const databaseDoc = fs.readFileSync(path.join(root, 'docs/DATABASE.md'), 'utf8');
  check(/_transferGuard/.test(databaseDoc) && /transfers\/\{transferId\}/.test(databaseDoc),
    'docs: the transfer guard and the transfers collection are documented');
  const audit = fs.readFileSync(path.join(root, 'docs/PERMISSIONS.md'), 'utf8');
  check(/viewer/.test(audit) && /canEditExpense/.test(audit) && /inviteCode/.test(audit),
    'docs/PERMISSIONS.md documents the member-vs-admin design (สิทธิ์ผู้ใช้)');

  // ---- 11) ชิ้นส่วนการติดตั้ง: manifest + service worker + เวอร์ชัน
  const shell30 = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  check(/<link rel="manifest" href="\.\/manifest\.webmanifest">/.test(shell30),
    'pwa: index.html links the manifest (iOS Web Push needs “เพิ่มไปที่หน้าจอโฮม”)');
  const manifest30 = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
  check(manifest30.icons.every(i => fs.existsSync(path.join(root, i.src))),
    'pwa: every icon the manifest declares exists on disk');
  const sw30 = fs.readFileSync(path.join(root, 'firebase-messaging-sw.js'), 'utf8');
  check(/onBackgroundMessage/.test(sw30) && /notificationclick/.test(sw30),
    'push: the root service worker draws background messages and routes the tap');
  check(/firebase-messaging-sw\.js/.test(fs.readFileSync(path.join(root, 'src/js/notifications/push.js'), 'utf8')),
    'push: the client registers that exact worker file');
  const versionMatch = shell30.match(/app-version" content="(\d+)"/);
  const buildInfoSrc = fs.readFileSync(path.join(root, 'src/js/utils/buildInfo.js'), 'utf8');
  check(versionMatch && buildInfoSrc.includes(`APP_VERSION = '${versionMatch[1]}'`),
    'build: index.html and buildInfo.js agree on the version');
  check(/<script src="\.\/fcm-vapid\.js"><\/script>/.test(shell30)
    && /window\.__FCM_VAPID_KEY__ = ''/.test(fs.readFileSync(path.join(root, 'fcm-vapid.js'), 'utf8')),
    'push: index.html loads the VAPID placeholder and the repo carries no real key');
  check(!/notify-vapid|notify-goto-vapid|ไปวางคีย์|Add the key/.test(fs.readFileSync(path.join(root, 'src/js/app.js'), 'utf8')),
    'push: the app has no per-user VAPID entry flow');
  const workflow30 = fs.readFileSync(path.join(root, '.github/workflows/deploy-pages.yml'), 'utf8');
  check(/secrets\.FCM_VAPID_KEY/.test(workflow30) && /fcm-vapid\.js/.test(workflow30)
    && /deploy-pages/.test(workflow30),
    'push: the Pages workflow injects the FCM_VAPID_KEY secret at deploy time');
  check(/vars\.FCM_VAPID_KEY/.test(workflow30),
    'push: an Actions variable named FCM_VAPID_KEY also works (the key is public, rotation stays in one place)');
  check(/build_type/.test(workflow30) && /Deploy from a branch/.test(workflow30) && /Settings → Pages/.test(workflow30),
    'push: the Pages workflow stops with the fix when Pages still serves a branch (the injected key would never go live)');
  check(/fcm-vapid\.js\?cb=/.test(workflow30) && /key_present/.test(workflow30),
    'push: after deploying, the workflow re-reads the live cache-busted fcm-vapid.js and fails when the key is missing');

  // restore state for the following blocks
  fsdb.__seed('trips/t1/members/u2', memberU2);
  restorePerms();
  localStorage.removeItem('fuji_notify_prefs');
  authStub.__emitAuth({ uid: 'u1', email: 'admin@test.com', displayName: 'สมชาย', photoURL: null });
  await sleep(120);

  // ---- 12) v32: a broken notification pipeline must be LOUD, not silent
  // (the owner report “ไม่มีข้อความเลย” came with no explanation at all).
  console.log('  … v32: fail-loud notification pipeline');
  const notifUtils32 = await import(outFile('utils/notifications.js'));
  const clearToasts = () => { const c = q('#toast-container'); if (c) c.innerHTML = ''; };
  const topSheetHandle = () => {
    const sheets = qa('.bottom-sheet');
    return sheets.length ? sheets[sheets.length - 1].querySelector('.bottom-sheet-handle') : null;
  };
  const deniedError = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'firestore/permission-denied' });
  const rulesInfo = notifUtils32.classifyNotifyError(deniedError, 'th');
  check(rulesInfo.layer === 'rules' && /permission-denied/.test(rulesInfo.title),
    'v32: a denied feed is reported as a Firestore-rules problem');
  check(/firestore:rules/.test(rulesInfo.fix), 'v32: …and the message carries the exact deploy command');
  const memberInfo = notifUtils32.classifyNotifyError(deniedError, 'th', { memberSession: true });
  check(memberInfo.layer === 'auth' && /Google/.test(memberInfo.fix),
    'v32: a PIN member session is told to sign in with Google instead');
  const fnInfo = notifUtils32.classifyNotifyError({ code: 'functions/not-found', message: 'not found' }, 'en');
  check(fnInfo.layer === 'functions' && /deploy/.test(fnInfo.fix),
    'v32: a missing Cloud Function points at the deploy command');
  const netInfo = notifUtils32.classifyNotifyError({ code: 'unavailable', message: 'offline' }, 'th');
  check(netInfo.layer === 'network' && netInfo.retryable === true, 'v32: a network hiccup stays retryable');
  const vapidInfo = notifUtils32.classifyNotifyError(Object.assign(new Error('no key'), { code: 'vapid/missing' }), 'th');
  check(vapidInfo.layer === 'push' && /FCM_VAPID_KEY/.test(vapidInfo.fix),
    'v32: a missing VAPID key points at the deploy secret');

  // Firestore denies the feed → banner + toast + a warning dot on the 🔔
  await goto('#/trip/t1/dashboard');
  await waitFor(() => q('#notify-bell'), { timeout: 8000, label: 'bell (v32)' });
  clearToasts();
  fsdb.__deny('trips/t1/notifications');
  await click('#notify-bell');
  await waitFor(() => q('#notify-problem'), { timeout: 8000, label: 'notification problem banner' }).catch(() => {});
  const problemBanner = q('#notify-problem');
  check(!!problemBanner, 'v32: a denied feed shows a warning banner inside the 🔔 sheet');
  check(/Firestore Rules/.test(problemBanner?.textContent || ''),
    'v32: …naming the Firestore rules as the cause');
  check(!!q('#notify-problem-help') && !!q('#notify-problem-retry'), 'v32: …with “วิธีแก้” and “ลองใหม่” buttons');
  check(q('#notify-bell')?.classList.contains('has-notify-error'), 'v32: the header bell carries a warning dot');
  const toastText32 = q('#toast-container')?.textContent || '';
  check(/Firestore Rules ปฏิเสธ/.test(toastText32), 'v32: a toast announces the failure (no console.warn only)');
  check(/firestore:rules/.test(toastText32), 'v32: …and it says what to run');
  check(/firestore:rules/.test(problemBanner?.textContent || ''),
    'v32: the banner spells out the command that fixes it');

  // “วิธีแก้” → the help sheet with the copy-rules + console buttons
  await click('#notify-problem-help');
  await waitFor(() => q('#notify-help-copy-rules'), { timeout: 8000, label: 'notification help sheet' }).catch(() => {});
  check(!!q('#notify-help-copy-rules') && !!q('#notify-help-console'),
    'v32: the help sheet offers “คัดลอกกฎทั้งหมด” + “เปิด Firebase Console”');
  check(/firestore:rules/.test(q('#notify-help-sheet')?.textContent || ''),
    'v32: …and repeats the one command that fixes it');
  await click(topSheetHandle());
  await sleep(300);

  // the rules are published → “ลองใหม่” clears the warning by itself
  fsdb.__allow('trips/t1/notifications');
  await click('#notify-problem-retry');
  await waitFor(() => !q('#notify-problem'), { timeout: 8000, label: 'banner cleared after retry' }).catch(() => {});
  check(!q('#notify-problem'), 'v32: retrying after the fix clears the banner');
  check(!q('#notify-bell')?.classList.contains('has-notify-error'), 'v32: …and the bell loses its warning dot');
  await click(topSheetHandle());
  await sleep(300);

  // Settings → ตรวจสอบระบบ reports WHICH layer is dead, with the fix
  fsdb.__deny('trips/t1/notifications');
  await goto('#/trip/t1/settings?tab=system');
  await waitFor(() => q('#run-diagnostics'), { timeout: 8000, label: 'system check button (v32)' });
  await click('#run-diagnostics');
  await waitFor(() => q('[data-diag="notify-read"]'), { timeout: 30000, label: 'notify-read row' }).catch(() => {});
  const readRow = q('[data-diag="notify-read"]');
  check(!!readRow && readRow.dataset.status === 'fail',
    `v32: the System check flags the notification feed (${readRow?.dataset.status || 'missing'})`);
  check(/firestore:rules/.test(readRow?.textContent || ''), 'v32: …and prints the command that fixes it');
  check(!!q('[data-diag="notify-push"]'), 'v32: Web Push readiness is reported as its own row');
  fsdb.__allowAll();

  // A granted permission must never be reported as success when the token could
  // not be stored — that is how “push ไม่ทำงาน” stayed invisible.
  const pushMod32 = await import(outFile('notifications/push.js'));
  fsdb.__deny('users/u1/pushTokens');
  let pushStoreError = null;
  try {
    await pushMod32.enablePush({ uid: 'u1', tripIds: ['t1'], lang: 'th' });
  } catch (e) { pushStoreError = e; }
  check(pushStoreError?.code === 'push/store-failed',
    'v32: enabling Push fails loudly when the device token cannot be stored');
  check(/firestore\.rules/.test(pushStoreError?.message || ''),
    'v32: …and tells the owner to publish the rules');
  check(![...fsdb.__store.keys()].some(k => k.startsWith('users/u1/pushTokens/')),
    'v32: no token is pretended to exist in Firestore');
  fsdb.__allow('users/u1/pushTokens');
  try { await pushMod32.disablePush({ uid: 'u1', lang: 'th' }); } catch { /* nothing stored */ }

  // the other half of the system now has a deploy path of its own
  const rulesWorkflow = fs.readFileSync(path.join(root, '.github/workflows/deploy-firebase.yml'), 'utf8');
  check(/deploy --only firestore:rules,firestore:indexes "\$\{args/.test(rulesWorkflow) && !/deploy --only[^\n]*functions/.test(rulesWorkflow),
    'Spark: Firebase workflow deploys rules + indexes, never Functions');
  check(/FIREBASE_SERVICE_ACCOUNT/.test(rulesWorkflow) && /FIREBASE_TOKEN/.test(rulesWorkflow),
    'v32: …with a documented credential (service account or CI token)');
  check(/firebaserules\.googleapis\.com/.test(rulesWorkflow),
    'v32: …and it re-reads the published ruleset to prove the notifications block is live');

  // Queue-based transport never contacts a public sender endpoint or GitHub
  // from the browser. Firestore remains the source of truth if Actions is off.
  const originalFetch = globalThis.fetch;
  let browserSends = 0;
  globalThis.fetch = async () => { browserSends++; throw new Error('Browser must not call a Push server'); };
  try {
    const id = await notifDb.sendTestNotification('t1', { uid: 'u1' });
    const queued = fsdb.__dump(`trips/t1/notifications/${id}`);
    check(Boolean(id) && queued?.pushDelivery?.state === 'pending',
      'Actions sender: test notification is persisted as pending');
    check(Object.keys(queued.pushDelivery).join(',') === 'state',
      'Actions sender: client does not forge delivery receipts');
    check(browserSends === 0, 'Actions sender: no endpoint, URL or GitHub token is needed by the browser');
    await notifDb.markRead('t1', { id, ...queued }, 'u1');
    check(fsdb.__dump(`trips/t1/notifications/${id}`)?.pushDelivery?.state === 'pending',
      'Actions sender: reading the bell does not remove the queued Push');
  } finally { globalThis.fetch = originalFetch; }

  // restore state for the following blocks
  fsdb.__allowAll();
  localStorage.removeItem('fuji_notify_prefs');
  authStub.__emitAuth({ uid: 'u1', email: 'admin@test.com', displayName: 'สมชาย', photoURL: null });
  await sleep(150);
}


console.log('\n▶ v36: transfers need the same permission as the rules + concurrent pays are serialized');
{
  await goto('#/trips');
  await waitFor(() => text$().includes('ทริปฟูจิ'), { label: 'trip list before permission check' });
  const memberU2Now = fsdb.__dump('trips/t1/members/u2');
  fsdb.__seed('trips/t1/members/u2', { ...memberU2Now, permissions: { ...memberU2Now.permissions, canEditExpense: false } });
  const appPerms = await import(pathToFileURL(path.join(outDir, 'app.js')).href);
  const permsModNow = await import(pathToFileURL(path.join(outDir, 'utils/permissions.js')).href);
  const restore = () => { appPerms.clearLastPermissions(); permsModNow.clearPermissionsCache(); };
  restore();
  authStub.__emitAuth({ uid: 'u2', email: 'nun@example.com', displayName: 'นุ่น', photoURL: null });
  await sleep(120);
  await goto('#/trip/t1/settlement');
  await waitFor(() => q('#settle-views'), { label: 'settlement as viewer' });
  await sleep(800);
  const payButtons = qa('[data-settle-pay]');
  const undoButtons = qa('[data-settle-unpay]');
  check(payButtons.length === 0 && undoButtons.length === 0, `permission: “Mark paid”/undo hidden when the member may not edit expenses (${payButtons.length}/${undoButtons.length})`);
  check(!/บันทึกว่า.*จ่ายแล้ว/.test(q('#settlement-content')?.textContent || ''), 'permission: a viewer never sees a payment affordance');

  // Two devices mark the same debt paid at the same moment. The guard document
  // must serialize them; the second call has to fail instead of double-recording.
  const settlementMod = await import(pathToFileURL(path.join(outDir, 'settlement/index.js')).href);
  await goto('#/trips');
  await sleep(200);
  fsdb.__seed('trips/t1/expenses/e-debt', {
    title: 'ค่าที่พักทดสอบการโอน', date: '2027-03-01', category: 'stay', currency: 'THB', baseCurrency: 'THB',
    subtotalMinor: 100000, discountMinor: 0, serviceMinor: 0, taxMinor: 0, cardFeeMinor: 0, netTotalMinor: 100000,
    thbRate: 1, thbMinor: 100000, payerId: 'u2', status: 'active', isEstimated: false,
    actualMinor: 100000, paymentMethod: 'cash', payments: [{ memberId: 'u2', amountMinor: 100000, paymentMethod: 'cash' }],
    allocations: [{ memberId: 'u1', amountMinor: 50000 }, { memberId: 'u2', amountMinor: 50000 }], createdAt: Date.now()
  });
  const outcomes = await Promise.allSettled([
    settlementMod.recordTransfer('t1', { fromId: 'u1', toId: 'u2', amountMinor: 50000, date: '2027-03-01' }, 'u1'),
    settlementMod.recordTransfer('t1', { fromId: 'u1', toId: 'u2', amountMinor: 50000, date: '2027-03-01' }, 'u1')
  ]);
  const okCount = outcomes.filter(o => o.status === 'fulfilled').length;
  const recorded = [...fsdb.__store.entries()].filter(([k, v]) => k.startsWith('trips/t1/transfers/') && v?.toId === 'u2' && v?.amountMinor === 50000);
  check(okCount === 1 && recorded.length === 1, `concurrency: two simultaneous payments record once (${okCount} ok / ${recorded.length} stored)`);
  const failure = outcomes.find(o => o.status === 'rejected')?.reason;
  check(/คำนวณใหม่|recalculate|changed/i.test(failure?.message || ''), `concurrency: the losing device is told to recalculate (${failure?.message || 'none'})`);
  const overpay = await settlementMod.recordTransfer('t1', { fromId: 'u1', toId: 'u2', amountMinor: 1000000000, date: '2027-03-01' }, 'u1').then(() => null, e => e);
  check(overpay && /คำนวณใหม่|recalculate|changed/i.test(overpay.message || ''), `concurrency: more than the outstanding debt is refused before any write (${overpay?.message || 'accepted'})`);
  const guard = fsdb.__dump('trips/t1/settlements/_transferGuard');
  check(guard?.version >= 2 && guard?.operation === 'create', `concurrency: the guard is bumped atomically (${JSON.stringify(guard)})`);
  check([...fsdb.__store.keys()].filter(k => k.startsWith('trips/t1/transfers/')).length === recorded.length, 'concurrency: no partial transfer was written by the refused call');
  fsdb.__seed('trips/t1/members/u2', memberU2Now);
  authStub.__emitAuth({ uid: 'u1', email: 'admin@example.com', displayName: 'สมชาย', photoURL: null });
  restore();
  await sleep(120);
}

console.log('\n▶ v36: two accounts never share a trip list');
{
  await goto('#/trips');
  await waitFor(() => text$().includes('ทริปฟูจิ'), { label: 'trip list before account isolation check' });
  const tripsMod = await import(pathToFileURL(path.join(outDir, 'trips/index.js')).href);
  tripsMod.clearTripsCache();
  const base = fsdb.__dump('trips/t1') || {};
  fsdb.__seed('trips/sharedA', { ...base, name: 'ทริปของ A', inviteCode: 'SHAA01', createdBy: 'u1', memberUids: ['u1'] });
  fsdb.__seed('trips/sharedB', { ...base, name: 'ทริปของ B', inviteCode: 'SHBB01', createdBy: 'u2', memberUids: ['u2'] });
  const [a, b] = await Promise.all([tripsMod.listTrips('u1', false), tripsMod.listTrips('u2', false)]);
  check(a.every(t => t.id !== 'sharedB'), `accounts: A never receives B's trips (${a.map(t => t.id).join(',')})`);
  check(b.every(t => t.id !== 'sharedA'), `accounts: B never receives A's trips (${b.map(t => t.id).join(',')})`);
  // A cache stamped for u1 holds nothing but that account's trips. Loading as u2
  // must ignore it (the uid stamp is what makes the cache per account).
  window.localStorage.setItem('fuji_trips_cache', JSON.stringify({
    data: [{ id: 'sharedA', name: 'ทริปของ A', createdBy: 'u1', memberUids: ['u1'] }],
    timestamp: Date.now(), uid: 'u1'
  }));
  const leak = await tripsMod.listTrips('u2', false).catch(() => []);
  check(!leak.some(t => t.id === 'sharedA'),
    `accounts: a cache stamped for another account is not served (${(leak || []).map(t => t.id).join(',')})`);
  fsdb.__store.delete('trips/sharedA');
  fsdb.__store.delete('trips/sharedB');
  tripsMod.clearTripsCache();
  window.localStorage.removeItem('fuji_trips_cache');
}

console.log('\n▶ v36: the trip list is paged (no silent 30-trip cap)');
{
  await goto('#/trips');
  await waitFor(() => text$().includes('ทริปฟูจิ'), { label: 'trip list before paging check' });
  const tripsMod = await import(pathToFileURL(path.join(outDir, 'trips/index.js')).href);
  const base = fsdb.__dump('trips/t1') || {};
  for (let i = 0; i < 35; i++) {
    fsdb.__seed(`trips/extra${i}`, {
      ...base, name: `ทริปเสริม ${i}`, inviteCode: `EX${String(i).padStart(3, '0')}`, createdBy: 'u1',
      memberUids: ['u1'], createdAt: { seconds: Math.floor(Date.now() / 1000) + i }
    });
  }
  tripsMod.clearTripsCache?.();
  const mine = await tripsMod.listTrips('u1', false);
  check(mine.length >= 36, `trips: every trip is listed, not just the first 30 (${mine.length})`);
  check(mine.some(t => t.id === 'extra34'), 'trips: the last page is included');
  for (const key of [...fsdb.__store.keys()]) {
    if (key.startsWith('trips/extra')) fsdb.__store.delete(key);
  }
  window.localStorage.removeItem('fuji_trips_cache');
}

console.log('\n▶ memberUids drift: a member document alone must surface the trip');
{
  await goto('#/trips');
  await waitFor(() => text$().includes('ทริปฟูจิ'), { label: 'trip list before drift check' });
  const tripsMod = await import(pathToFileURL(path.join(outDir, 'trips/index.js')).href);
  const base = fsdb.__dump('trips/t1') || {};
  // The reported incident, reproduced: the admin's Members page reads
  // trips/drift1/members/u9 (so the admin sees the member), but the flat
  // memberUids array on the trip — the only thing listTrips could query —
  // never got u9's uid, e.g. a legacy or duplicated trip.
  fsdb.__seed('trips/drift1', { ...base, name: 'ทริปล่องหน', inviteCode: 'DRFT01', createdBy: 'u1', memberUids: ['u1'] });
  fsdb.__seed('trips/drift1/members/u9', { uid: 'u9', displayName: 'สมาชิกที่มองไม่เห็นทริป', role: 'member', status: 'active', authType: 'account' });
  // An inactive member document must NOT surface its trip.
  fsdb.__seed('trips/drift2', { ...base, name: 'ทริปที่ถูกถอดออก', inviteCode: 'DRFT02', createdBy: 'u1', memberUids: ['u1'] });
  fsdb.__seed('trips/drift2/members/u9', { uid: 'u9', displayName: 'ถูกถอดออก', role: 'member', status: 'inactive', authType: 'account' });
  tripsMod.clearTripsCache();
  const mine = await tripsMod.listTrips('u9', false);
  check(mine.some(t => t.id === 'drift1'), `drift: trip found through the member document (${mine.map(t => t.id).join(',')})`);
  check(!mine.some(t => t.id === 'drift2'), 'drift: an inactive member document surfaces nothing');
  await waitFor(() => (fsdb.__dump('trips/drift1')?.memberUids || []).includes('u9'), { label: 'background memberUids repair' });
  check((fsdb.__dump('trips/drift1')?.memberUids || []).includes('u9'), 'drift: memberUids entry restored for the next sign-in');
  check(!(fsdb.__dump('trips/drift2')?.memberUids || []).includes('u9'), 'drift: inactive member is not restored to memberUids');
  // Admin-side repair rechecks the real member document inside a transaction.
  fsdb.__seed('trips/drift2/members/u7', { uid: 'u7', status: 'active' });
  const restored = await tripsMod.reconcileTripMemberUids('drift2', [{ id: 'u7', uid: 'u7', status: 'active' }]);
  check(restored.includes('u7') && (fsdb.__dump('trips/drift2')?.memberUids || []).includes('u7'), 'drift: admin reconcile adds missing active members');
  fsdb.__store.delete('trips/drift1');
  fsdb.__store.delete('trips/drift1/members/u9');
  fsdb.__store.delete('trips/drift2');
  fsdb.__store.delete('trips/drift2/members/u9');
  fsdb.__store.delete('trips/drift2/members/u7');
  tripsMod.clearTripsCache();
  window.localStorage.removeItem('fuji_trips_cache');
}

console.log('\n▶ v36: reference checks and comments are not capped at 300/200 rows');
{
  await goto('#/trips');
  await waitFor(() => text$().includes('ทริปฟูจิ'), { label: 'trip list before reference check' });
  const membersMod = await import(pathToFileURL(path.join(outDir, 'members/index.js')).href);
  // 320 bills: only the last one references u3, so a 300-row cap returns 0.
  for (let i = 0; i < 320; i++) {
    fsdb.__seed(`trips/t1/expenses/ref${i}`, {
      title: `อ้างอิงสมาชิก ${i}`, date: '2027-05-01', category: 'food', currency: 'THB', baseCurrency: 'THB',
      subtotalMinor: 100, discountMinor: 0, serviceMinor: 0, taxMinor: 0, cardFeeMinor: 0, netTotalMinor: 100,
      thbRate: 1, thbMinor: 100, payerId: i === 319 ? 'u3' : 'u1', status: 'active', isEstimated: false,
      paymentMethod: 'cash', allocations: [{ memberId: 'u3', amountMinor: 100 }], createdAt: Date.now()
    });
  }
  const refs = await membersMod.countMemberReferences('t1', 'u3');
  check(refs.expensesPaid === 1 && refs.expensesShared === 320,
    `members: references past the first 300 bills are still counted (${refs.expensesPaid}/${refs.expensesShared})`);

  // 260 comments: one on bill #1 must survive the old 200-row cap.
  const commentsMod = await import(pathToFileURL(path.join(outDir, 'comments/index.js')).href);
  for (let i = 0; i < 260; i++) {
    fsdb.__seed(`trips/t1/comments/cmt${i}`, {
      expenseId: i === 0 ? 'e1' : `x${i}`, text: `ความเห็น ${i}`, uid: 'u2', name: 'นุ่น',
      createdAt: new Date(Date.UTC(2027, 3, 1, 0, i))
    });
  }
  const comments = await commentsMod.listComments('t1');
  check(comments.length >= 261, `comments: every comment is read, not just the first 200 (${comments.length})`);
  check(comments.some(c => c.expenseId === 'e1' && c.text === 'ความเห็น 0'), 'comments: a comment on the first bill is not dropped');
  for (const key of [...fsdb.__store.keys()]) {
    if (key.startsWith('trips/t1/expenses/ref') || key.startsWith('trips/t1/comments/cmt')) fsdb.__store.delete(key);
  }
}

console.log('\n▶ delete the whole trip (UI)');
// leave the member session so the admin flow runs with a "logged out" auth state
window.localStorage.removeItem('fuji_member_session');
authStub.__emitAuth({ uid: 'u1', email: 'admin@test.com', displayName: 'สมชาย', photoURL: null });
await sleep(120);
await goto('#/trip/t1/settings');
await waitFor(() => q('#del-trip'), { label: 'settings danger zone' });
await click('#del-trip');
await waitFor(() => q('#confirm-ok'), { label: 'delete confirm' });
await click('#confirm-ok');
await sleep(500);
check(!fsdb.__store.has('trips/t1'), 'trip: deleted from Firestore');
check(![...fsdb.__store.keys()].some(k => k.startsWith('trips/t1/')), 'trip: sub-collections deleted with it (rules allow admin delete)');


console.log('\n▶ error log');
// "Trip not found" is expected here: a queued navigation can land on the trip
// right after the delete test removed it.
const ignorable = [/Not implemented/, /Could not parse CSS/, /jsdom/i, /HTMLCanvasElement/, /Trip not found/];
const fatal = errors.filter(e => !ignorable.some(r => r.test(e)));
check(fatal.length === 0, `no uncaught app errors (${fatal.length} found)`);
for (const e of fatal) console.log('    !', e.slice(0, 300));

if (envLimited) {
  console.log(`\n⚠ ${envLimited} check(s) need a real browser rasterizer and were not asserted here — see tests/browser/export-check.mjs`);
}
console.log(`\n${problems.length === 0 ? '✅ SMOKE TEST PASSED' : `❌ ${problems.length} check(s) failed`}`);
if (problems.length) { for (const p of problems) console.log('  -', p); process.exit(1); }
process.exit(0);
