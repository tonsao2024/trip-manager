import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const source = readFileSync(new URL('../../src/js/app.js', import.meta.url), 'utf8');
const start = source.indexOf('  function bindDebtMapZoom(content) {');
const end = source.indexOf('\n  /** Debt-map interactions:', start);
const controller = source.slice(start, end);
const assert = (condition, message) => { if (!condition) throw new Error(message); };

export function testDebtMapFitContainsBothDimensionsAndResizes() {
  for (const [width, height, naturalW, naturalH] of [
    [360, 740, 1200, 800], [1100, 600, 1200, 2000], [200, 320, 800, 600], [900, 450, 700, 500]
  ]) {
    const dom = new JSDOM(`<div id="content">
      <button data-debt-zoom="out"></button><button data-debt-zoom="in"></button>
      <button data-debt-zoom="fit"></button><span data-debt-zoom-level></span>
      <div data-debt-zoom-viewport style="padding:4px;border:1px solid">
        <div data-debt-zoom-stage><svg width="${naturalW}" height="${naturalH}"></svg></div>
      </div></div>`);
    const { window } = dom;
    const content = window.document.getElementById('content');
    const viewport = content.querySelector('[data-debt-zoom-viewport]');
    const svg = content.querySelector('svg');
    let clientWidth = width;
    Object.defineProperty(viewport, 'clientWidth', { get: () => clientWidth });
    window.innerHeight = height;
    const bind = new Function('window', 'document', 'getComputedStyle', 'MutationObserver', 'ResizeObserver', 'th', `${controller}; return bindDebtMapZoom;`)(
      window, window.document, window.getComputedStyle.bind(window), window.MutationObserver, undefined, (_th, en) => en
    );
    const checkFit = () => {
      assert(viewport.classList.contains('is-fitted'), 'fit is the active state');
      assert(parseFloat(svg.style.width) + 8 <= clientWidth, 'whole SVG and horizontal padding fit');
      assert(parseFloat(svg.style.height) + 10 <= Math.floor(window.innerHeight * 0.8), 'whole SVG and frame fit vertically');
      assert(viewport.scrollLeft === 0 && viewport.scrollTop === 0, 'fit clears both pan offsets');
      assert(content.querySelector('[data-debt-zoom="fit"]').getAttribute('aria-pressed') === 'true', 'fit button is selected');
    };
    bind(content);
    checkFit();
    content.querySelector('[data-debt-zoom="in"]').click();
    assert(!viewport.classList.contains('is-fitted'), 'deliberate zoom restores scrolling');
    viewport.scrollTop = 120;
    viewport.scrollLeft = 80;
    content.querySelector('[data-debt-zoom="fit"]').click();
    checkFit();
    clientWidth = Math.floor(width * 0.7);
    window.innerHeight = Math.floor(height * 0.75);
    window.dispatchEvent(new window.Event('resize'));
    checkFit();
    window.close();
  }
}

export function testDebtMapFitCSSDoesNotCreateOuterScrollbars() {
  const css = readFileSync(new URL('../../src/css/dimension.css', import.meta.url), 'utf8');
  const refresh = readFileSync(new URL('../../src/css/refresh.css', import.meta.url), 'utf8');
  assert(/\.debt-map-viewport\.is-fitted\s*\{[^}]*overflow: hidden/.test(css), 'fitted viewport has no scrollbars');
  assert(/\.debt-map-viewport\s*\{[^}]*box-sizing: border-box/.test(css), 'frame fits inside card width');
  assert(!/\.debt-map-container\s*\{[^}]*overflow-x: auto/.test(refresh), 'outer container cannot introduce a horizontal scrollbar');
}
