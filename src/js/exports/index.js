import { exportPageCuts } from './layout.js';
import { expensePayments } from '../utils/payments.js';
import { formatCurrency, toThbMinor } from '../utils/currency.js';
// Export helpers — PNG / PDF / clipboard text.
//
// html2canvas 1.4.x cannot parse modern colour syntax: Chromium serialises every
// `color-mix()` / `oklch()` value as `color(srgb …)`, and the parser then throws
//   "Attempting to parse an unsupported color function \"color\""
// which is exactly the error users kept seeing. The fix has three layers:
//
//   1. buildPlainClone()  — render a deep clone whose computed styles are written
//      inline with plain rgb()/rgba() colours. html2canvas reads values WE
//      produced, so no stylesheet (or custom property) can leak a modern colour.
//   2. sanitizeColorsForExport() + a plain background colour, used for the
//      fallback path that captures the live element.
//   3. hardPlainPalette() — last-resort flat repaint if a device still objects.
import {
  sanitizeColorsForExport, hardPlainPalette, resolveSafeBackgroundColor,
  buildPlainClone, findModernColors, injectPlainPseudoSheet
} from '../utils/colors.js';

export function downloadCanvas(canvas, filename) {
  const link = document.createElement('a');
  link.download = filename;
  link.href = canvas.toDataURL('image/png');
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function stackCanvases(canvases, { gap = 48, background = '#eef3fb' } = {}) {
  const list = (canvases || []).filter(Boolean);
  if (!list.length) return null;
  if (list.length === 1) return list[0];
  const width = Math.max(...list.map(c => c.width));
  const totalHeight = list.reduce((sum, c) => sum + c.height, 0) + gap * (list.length - 1);
  // Keep within common browser canvas limits.
  const MAX = 16000;
  const scale = Math.min(1, MAX / Math.max(width, 1), MAX / Math.max(totalHeight, 1));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(width * scale));
  out.height = Math.max(1, Math.round(totalHeight * scale));
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('เบราว์เซอร์นี้สร้างรูปไม่ได้');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, out.width, out.height);
  let y = 0;
  for (const c of list) {
    const w = Math.round(c.width * scale);
    const h = Math.round(c.height * scale);
    const x = Math.round((out.width - w) / 2);
    ctx.drawImage(c, x, Math.round(y), w, h);
    y += h + gap * scale;
  }
  return out;
}

let html2canvasPromise = null;
/** Imported once — a second tap on "PNG" must not wait for the module again. */
function loadHtml2Canvas() {
  if (!html2canvasPromise) {
    html2canvasPromise = import('https://esm.sh/html2canvas@1.4.1')
      .then(mod => mod.default || mod)
      .catch((e) => { html2canvasPromise = null; throw e; });
  }
  return html2canvasPromise;
}

/** Swap the element into the monochrome "receipt" look for the capture. */
function applyFlatMode(el) {
  const alreadyFlat = el.classList.contains('export-flat');
  el.classList.add('export-flat');
  return () => { if (!alreadyFlat) el.classList.remove('export-flat'); };
}

const nextFrame = () => new Promise((resolve) => {
  if (typeof requestAnimationFrame !== 'function') return setTimeout(resolve, 16);
  requestAnimationFrame(() => requestAnimationFrame(resolve));
});

/** Do not race Thai font loading against a short timer: metrics must be final. */
async function fontsReady() {
  if (!document.fonts) return;
  await Promise.all(['Google Sans', 'Google Sans Code', 'Noto Sans Thai'].flatMap(family =>
    [400, 500, 600, 700].map(weight =>
      document.fonts.load(`${weight} 16px "${family}"`, 'ผู้จ่าย น้ำ ค่าใช้จ่าย ฿ 123 ABC'))));
  await document.fonts.ready;
}

async function imagesReady(el) {
  await Promise.all([...el.querySelectorAll('img')].map(async image => {
    image.loading = 'eager';
    try { await image.decode(); } catch { /* missing external photos are optional */ }
  }));
}

/** Scope layout repairs to this capture and restore the exact original state. */
function prepareCapture(el) {
  // A Leaflet viewport must retain its exact tile/projection geometry.
  if (el.matches('.leaflet-container')) return () => {};
  const previousClass = el.getAttribute('class');
  const previousStyle = el.getAttribute('style');
  const folded = [...el.querySelectorAll('.rcpt-extra[hidden], #settle-overview-details[hidden]')];
  folded.forEach(node => node.removeAttribute('hidden'));
  el.classList.add('export-capture');
  if (!el.matches('.itin-sheet, .leaflet-container')) {
    const width = Math.max(el.getBoundingClientRect().width, el.matches('.receipt') ? 600 : 960);
    el.style.setProperty('width', `${width}px`, 'important');
    el.style.setProperty('max-width', 'none', 'important');
  }
  return () => {
    folded.forEach(node => node.setAttribute('hidden', ''));
    if (previousClass == null) el.removeAttribute('class'); else el.setAttribute('class', previousClass);
    if (previousStyle == null) el.removeAttribute('style'); else el.setAttribute('style', previousStyle);
  };
}

function rememberPageRanges(canvas, node) {
  const root = node.getBoundingClientRect();
  const ratio = canvas.width / Math.max(root.width, node.scrollWidth, 1);
  const ranges = [];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    if (!walker.currentNode.textContent.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    for (const rect of range.getClientRects()) {
      if (rect.height && rect.width) ranges.push({ top: (rect.top - root.top) * ratio, bottom: (rect.bottom - root.top) * ratio });
    }
  }
  for (const row of node.querySelectorAll('tr, .debt-tx-row, svg')) {
    const rect = row.getBoundingClientRect();
    ranges.push({ top: (rect.top - root.top) * ratio, bottom: (rect.bottom - root.top) * ratio });
  }
  canvas.exportProtectedRanges = ranges;
  return canvas;
}

function baseOptions(el, options = {}) {
  const width = Math.ceil(Math.max(el.getBoundingClientRect().width, el.scrollWidth, el.clientWidth, 1));
  const height = Math.ceil(Math.max(el.getBoundingClientRect().height, el.scrollHeight, el.clientHeight, 1));
  // Stay below browser canvas limits for long statements instead of a blank PNG.
  const scale = Math.min(options.scale || 2, 16000 / Math.max(width, height), Math.sqrt(64000000 / (width * height)));
  return {
    scale,
    width,
    height,
    useCORS: true,
    allowTaint: false,
    logging: false,
    // NEVER hand html2canvas a computed colour string: Chromium serialises
    // color-mix() as `color(srgb …)` and html2canvas throws on it.
    // flat===true forces the old monochrome look (white paper); the default keeps
    // the real on-screen colours and only resolves the background to a safe value.
    backgroundColor: options.flat === true ? '#ffffff' : resolveSafeBackgroundColor(el),
    windowWidth: Math.max(document.documentElement.clientWidth, el.scrollWidth || 0, el.clientWidth || 0, 320) + 24,
    windowHeight: Math.max(el.scrollHeight || 0, el.clientHeight || 0, 200) + 24,
    scrollX: 0,
    scrollY: 0
  };
}

function resolveTarget(elementId, options = {}) {
  let el = typeof elementId === 'string' ? document.getElementById(elementId) : elementId;
  if (!el && options.fallbackSelector) el = document.querySelector(options.fallbackSelector);
  return el;
}

/**
 * Run the layered pipeline on one element and return the canvas.
 * Order: plain clone → sanitised live element → flat palette on the live element.
 */
async function renderToCanvas(el, options = {}) {
  const html2canvas = await loadHtml2Canvas();
  const warnings = [];
  const restoreCapture = prepareCapture(el);
  // "flat" forces a monochrome receipt look. Default OFF: keep the real (web)
  // colours — buildPlainClone already makes the capture html2canvas-safe by
  // inlining resolved rgb() values, so stripping the design is unnecessary and
  // was the reason exported receipts lost their colour.
  const useFlat = options.flat === true;
  const restoreFlat = useFlat ? applyFlatMode(el) : () => {};

  try {
    await fontsReady();
    await imagesReady(el);
    await nextFrame();

    // --- attempt 1: the plain clone (bullet-proof against modern colours) ---
    const plain = buildPlainClone(el);
    if (plain) {
      // The clone is inline-styled, but ::before/::after still come from CSS.
      const sheet = injectPlainPseudoSheet();
      try {
        for (const svg of plain.node.querySelectorAll('svg')) {
          if (svg.querySelector('text')) await embedSvgFonts(svg, svg);
          await Promise.all([...svg.querySelectorAll('image')].map(async image => {
            const data = await hrefToDataUrl(image.getAttribute('href') || image.getAttribute('xlink:href'));
            if (data) { image.setAttribute('href', data); image.removeAttribute('xlink:href'); }
            else image.remove();
          }));
        }
        const leftovers = findModernColors(plain.node);
        if (!leftovers.length) {
          const canvas = await html2canvas(plain.node, baseOptions(plain.node, options));
          return rememberPageRanges(canvas, plain.node);
        }
        warnings.push(`clone still had ${leftovers.length} modern colour(s): ${leftovers.slice(0, 3).join(', ')}`);
      } catch (e) {
        warnings.push(`clone capture failed: ${e?.message || e}`);
      } finally {
        try { sheet?.remove?.(); } catch { /* ignore */ }
        plain.cleanup();
      }
    }

    // --- attempt 2: the live element, colours sanitised in place ---
    const restore = sanitizeColorsForExport(el);
    try {
      const canvas = await html2canvas(el, baseOptions(el, options));
      return rememberPageRanges(canvas, el);
    } catch (e) {
      warnings.push(`sanitised capture failed: ${e?.message || e}`);
    } finally {
      restore();
    }

    // --- attempt 3: flat palette (no gradients, shadows or filters at all) ---
    const restoreHard = hardPlainPalette(el);
    try {
      return rememberPageRanges(await html2canvas(el, baseOptions(el, options)), el);
    } catch (e2) {
      warnings.push(`flat palette failed: ${e2?.message || e2}`);
      const err = new Error(`${warnings.join(' | ')}`);
      err.warnings = warnings;
      throw err;
    } finally {
      restoreHard();
    }
  } finally {
    restoreFlat();
    restoreCapture();
  }
}

/**
 * Render an element to a PNG file download.
 * @param {string} elementId
 * @param {string} filename
 * @param {{scale?:number, flat?:boolean, fallbackSelector?:string, backgroundColor?:string}} [options]
 *   `flat` forces a monochrome/plain look (opt-in). Default is false so the
 *   export keeps the real on-screen colours.
 */
export async function exportToPng(elementId, filename = 'export.png', options = {}) {
  const el = resolveTarget(elementId, options);
  if (!el) throw new Error('ไม่พบเนื้อหาที่จะบันทึกเป็นรูป (element หายไป)');
  let canvas;
  try {
    canvas = await renderToCanvas(el, options);
  } catch (e) {
    throw new Error(`ส่งออกรูปไม่สำเร็จ: ${e.message} — ลองใหม่ หรือใช้ปุ่ม "พิมพ์ / PDF" แทน`);
  }
  downloadCanvas(canvas, filename);
  return canvas;
}

/**
 * Same pipeline as exportToPng but returns the canvas instead of downloading —
 * used by the "share receipt" button and by the itinerary export (which embeds
 * the captured map).
 */
export async function exportToPngToCanvas(elementId, options = {}) {
  const el = resolveTarget(elementId, options);
  if (!el) throw new Error('ไม่พบเนื้อหาที่จะบันทึกเป็นรูป (element หายไป)');
  return renderToCanvas(el, options);
}

/** PNG data-URL of an element (used to embed the map inside another export). */
export async function elementToPngDataUrl(elementId, options = {}) {
  const el = resolveTarget(elementId, options);
  if (!el) return null;
  try {
    const canvas = await renderToCanvas(el, { flat: false, scale: options.scale || 2, ...options });
    return canvas?.toDataURL ? canvas.toDataURL('image/png') : null;
  } catch (e) {
    console.warn('elementToPngDataUrl failed', e?.message || e);
    return null;
  }
}

/**
 * Rasterise one live inline `<svg>` to a PNG download.
 *
 * v44 — the debt map is a drawing, not a page: capturing it with html2canvas
 * would re-lay-out the card around it. Instead the SVG is cloned, every computed
 * colour/font is written onto the clone (the drawing uses `var(--…)` and CSS
 * classes, which mean nothing once the markup leaves the document), the avatar
 * `<image href>`s are turned into data URLs so the canvas stays untainted, and
 * the result is drawn onto a 2× canvas.
 *
 * @param {SVGSVGElement} svgEl
 * @param {string} filename
 * @param {{scale?:number, background?:string}} [options]
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function exportSvgToPng(svgEl, filename = 'diagram.png', { scale = 2, background = '' } = {}) {
  if (!svgEl || svgEl.tagName?.toLowerCase() !== 'svg') throw new Error('ไม่พบแผนภาพที่จะบันทึกเป็นรูป (SVG หายไป)');
  const viewBox = svgEl.viewBox?.baseVal;
  const rect = svgEl.getBoundingClientRect();
  const width = Math.round((viewBox?.width || rect.width) || 0);
  const height = Math.round((viewBox?.height || rect.height) || 0);
  if (!width || !height) throw new Error('แผนภาพยังไม่มีขนาด — รอสักครู่แล้วลองใหม่');

  await fontsReady();
  const clone = svgEl.cloneNode(true);

  /* 1. Freeze the computed look onto the clone. */
  const sourceNodes = [svgEl, ...svgEl.querySelectorAll('*')];
  const cloneNodes = [clone, ...clone.querySelectorAll('*')];
  const properties = [
    'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity',
    'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'opacity',
    'font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing',
    'text-anchor', 'dominant-baseline', 'paint-order', 'visibility', 'display'
  ];
  sourceNodes.forEach((node, i) => {
    const target = cloneNodes[i];
    if (!target?.style) return;
    const computed = window.getComputedStyle(node);
    for (const property of properties) {
      const value = computed.getPropertyValue(property);
      if (value) target.style.setProperty(property, value);
    }
  });

  /* 2. Inline the avatar photos (same-origin or CORS) so the canvas is untainted. */
  const sourceImages = [...svgEl.querySelectorAll('image')];
  const cloneImages = [...clone.querySelectorAll('image')];
  await Promise.all(cloneImages.map(async (image, i) => {
    const href = sourceImages[i]?.getAttribute('href') || sourceImages[i]?.getAttribute('xlink:href') || '';
    const dataUrl = await hrefToDataUrl(href);
    if (dataUrl) {
      image.setAttribute('href', dataUrl);
      image.removeAttribute('xlink:href');
    } else {
      // Better a cut-out than a broken/tainted export: the coloured avatar circle
      // is still underneath, so the person keeps their identity on the drawing.
      image.remove();
    }
  }));

  /* 2b. Carry the fonts with the drawing. A standalone SVG is rendered without
     the page's webfonts, so a device with no Thai system font (and every headless
     renderer) turns every label into ▯▯▯. The .woff2 files are same-origin, so the
     faces the labels actually need are embedded as data URLs. */
  await embedSvgFonts(svgEl, clone);

  clone.style.setProperty('width', `${width}px`, 'important');
  clone.style.setProperty('height', `${height}px`, 'important');
  clone.style.setProperty('min-width', '0', 'important');
  clone.style.setProperty('max-width', 'none', 'important');
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));

  /* 3. Draw the serialised drawing onto a canvas and download it. */
  const markup = new XMLSerializer().serializeToString(clone);
  const blobUrl = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const image = new Image();
    image.decoding = 'sync';
    await new Promise((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('วาดแผนภาพเป็นรูปไม่สำเร็จ — ลองใหม่'));
      image.src = blobUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('เบราว์เซอร์นี้สร้างรูปไม่ได้');
    if (background && background !== 'rgba(0, 0, 0, 0)' && background !== 'transparent') {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    downloadCanvas(canvas, filename);
    return canvas;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

/**
 * Embed the @font-face subsets a drawing needs, as data URLs, inside the clone.
 * Only faces whose `unicode-range` covers a character that actually appears in
 * the drawing are inlined, so a Thai diagram carries the Thai + latin + symbol
 * subsets and nothing else.
 */
async function embedSvgFonts(sourceSvg, cloneSvg) {
  const textNodes = [...sourceSvg.querySelectorAll('text')];
  if (!textNodes.length) return;
  const codepoints = new Set();
  for (const node of textNodes) for (const char of node.textContent || '') codepoints.add(char.codePointAt(0));
  const families = new Set();
  const stacks = new Map();
  for (const node of textNodes) {
    const stack = window.getComputedStyle(node).fontFamily || '';
    stacks.set(node, stack);
    for (const family of stack.split(',')) families.add(family.trim().replace(/^["']|["']$/g, '').toLowerCase());
  }

  const faces = [];
  for (const sheet of [...document.styleSheets]) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; }   // cross-origin sheet
    for (const rule of rules || []) {
      if (!/^@font-face/i.test(rule.cssText || '')) continue;
      const css = rule.cssText;
      const family = (/font-family:\s*([^;]+);/i.exec(css)?.[1] || '').trim().replace(/^["']|["']$/g, '').toLowerCase();
      if (!family || !families.has(family)) continue;
      const range = /unicode-range:\s*([^;}]+)/i.exec(css)?.[1]?.trim();
      if (range && !unicodeRangeMatches(range, codepoints)) continue;
      const href = /url\(\s*['"]?([^'")]+)['"]?\s*\)/i.exec(/src:\s*([^;}]+)/i.exec(css)?.[1] || '')?.[1];
      if (!href) continue;
      const dataUrl = await hrefToDataUrl(new URL(href, sheet.href || location.href).href);
      if (!dataUrl) continue;
      const weight = /font-weight:\s*([^;}]+)/i.exec(css)?.[1]?.trim() || '400';
      const style = /font-style:\s*([^;}]+)/i.exec(css)?.[1]?.trim() || 'normal';
      faces.push(`@font-face{font-family:'${family}';font-style:${style};font-weight:${weight};src:url(${dataUrl}) format('woff2');${range ? `unicode-range:${range};` : ''}}`);
    }
  }
  if (!faces.length) return;
  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  style.textContent = faces.join('\n');
  cloneSvg.insertBefore(style, cloneSvg.firstChild);
}

/** Does an @font-face `unicode-range` value cover any of `codepoints`? */
function unicodeRangeMatches(range, codepoints) {
  const parts = String(range).split(',').map(part => part.trim()).filter(Boolean);
  if (!parts.length) return true;
  for (const part of parts) {
    const match = /^u\+([0-9a-f?]+)(?:-([0-9a-f]+))?$/i.exec(part);
    if (!match) continue;
    const start = match[1].includes('?')
      ? parseInt(match[1].replace(/\?/g, '0'), 16)
      : parseInt(match[1], 16);
    const end = match[1].includes('?')
      ? parseInt(match[1].replace(/\?/g, 'F'), 16)
      : (match[2] ? parseInt(match[2], 16) : start);
    for (const code of codepoints) if (code >= start && code <= end) return true;
  }
  return false;
}

/** Same-origin / CORS image → data URL (null when it cannot be read). */
async function hrefToDataUrl(href) {
  if (!href) return null;
  if (href.startsWith('data:')) return href;
  try {
    const response = await fetch(href, { mode: 'cors', credentials: 'omit' });
    if (!response.ok) return null;
    const blob = await response.blob();
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

function addCanvasToPdf(pdf, canvas, { margin = 12, startNewPage = false } = {}) {
  const printableWidth = pdf.internal.pageSize.getWidth() - margin * 2;
  const printableHeight = pdf.internal.pageSize.getHeight() - margin * 2;
  const pixelsPerMm = canvas.width / printableWidth;
  const cuts = exportPageCuts(canvas.height, Math.floor(printableHeight * pixelsPerMm), canvas.exportProtectedRanges);
  for (let i = 1; i < cuts.length; i++) {
    if (startNewPage || i > 1) pdf.addPage();
    startNewPage = true;
    const slice = document.createElement('canvas');
    slice.width = canvas.width;
    slice.height = cuts[i] - cuts[i - 1];
    slice.getContext('2d').drawImage(canvas, 0, cuts[i - 1], canvas.width, slice.height, 0, 0, slice.width, slice.height);
    pdf.addImage(slice.toDataURL('image/png'), 'PNG', margin, margin, printableWidth, slice.height / pixelsPerMm, undefined, 'FAST');
  }
  return true;
}

export async function exportToPdf(elementId, filename = 'export.pdf', orientation = 'portrait') {
  const el = resolveTarget(elementId);
  if (!el) throw new Error('ไม่พบเนื้อหาที่จะบันทึกเป็น PDF (element หายไป)');

  // Exactly the PNG pipeline: fonts, expanded layout, safe palette and cleanup.
  const [canvas, { jsPDF }] = await Promise.all([
    renderToCanvas(el), import('https://esm.sh/jspdf@2.5.2')
  ]);
  const pdf = new jsPDF({ orientation, unit: 'mm', format: 'a4', compress: true });
  addCanvasToPdf(pdf, canvas);
  pdf.save(filename);
}

export async function exportCanvasesToPdf(canvases, filename = 'export.pdf', orientation = 'portrait') {
  const list = (canvases || []).filter(Boolean);
  if (!list.length) throw new Error('ไม่พบเนื้อหาที่จะบันทึกเป็น PDF');
  const { jsPDF } = await import('https://esm.sh/jspdf@2.5.2');
  const pdf = new jsPDF({ orientation, unit: 'mm', format: 'a4', compress: true });
  list.forEach((canvas, idx) => addCanvasToPdf(pdf, canvas, { startNewPage: idx > 0 }));
  pdf.save(filename);
}

export function copyExpenseAsLineText(expense, membersMap) {
  const payer = { displayName: expensePayments(expense).map(p => `${membersMap[p.memberId]?.displayName || p.memberId}: ${formatCurrency(p.amountMinor, expense.currency)}`).join(', ') };
  const baht = toThbMinor(expense.netTotalMinor, expense.currency, expense.thbRate);
  const total = (expense.currency !== 'THB' && baht != null ? `${formatCurrency(baht, 'THB')} (≈ ${formatCurrency(expense.netTotalMinor, expense.currency)})` : formatCurrency(expense.netTotalMinor, expense.currency));
  const allocText = (expense.allocations || []).map(a => {
    const m = membersMap[a.memberId] || { displayName: a.memberId };
    return `${m.displayName}: ${formatCurrency(a.amountMinor, expense.currency)}`;
  }).join(', ');
  const text = `💰 ${expense.title} - ${total}\nจ่ายโดย: ${payer.displayName}\nแบ่ง: ${allocText}\nวันที่: ${expense.date}`;
  return text;
}

export function copySettlementAsLineText(transactions, membersMap, currency = 'THB') {
  return transactions.map(t => {
    const from = membersMap[t.from]?.displayName || t.from;
    const to = membersMap[t.to]?.displayName || t.to;
    const amt = formatCurrency(t.amountMinor, currency);
    return `${from} → ${to}: ${amt}`;
  }).join('\n');
}

/** All native print buttons wait for the same final font/image metrics. */
export async function printDocument() {
  await fontsReady();
  await imagesReady(document.body);
  await nextFrame();
  window.print();
}
