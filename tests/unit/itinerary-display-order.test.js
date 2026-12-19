import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { reorderedCardIds, numberedMapItems } from '../../src/js/itinerary/displayOrder.js';
import { addItineraryMarkers } from '../../src/js/maps/index.js';

export function testDraggedCardsIgnoreNestedControlsAndVirtualStays() {
  const doc = new JSDOM(`<div id="list">
    <div class="itin-card" data-id="b"><button data-id="b"></button><button data-id="b"></button></div>
    <div class="itin-leg"></div><div class="itin-card itin-card--departure" data-id="hotel@leave-1"></div>
    <div class="itin-card" data-id="a"><button data-id="a"></button></div>
    <div class="itin-card itin-card--stay-return" data-id="hotel@stay-1"></div>
  </div>`).window.document;
  assert.deepEqual(reorderedCardIds(doc.querySelector('#list')), ['b', 'a']);
}

export function testMapPinsAndRouteFollowCardOrder() {
  const dom = new JSDOM('<div id="map"></div>');
  const previous = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle };
  globalThis.document = dom.window.document;
  globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  try {
    const positions = [];
    const layer = { addTo() { return this; }, clearLayers() {} };
    const L = {
      layerGroup: () => layer,
      divIcon: opts => opts,
      marker: (pos, opts) => ({ addTo() { positions.push({ pos, html: opts.icon.html, marker: this }); return this; }, bindPopup(html) { this.popup = html; } }),
      polyline: points => ({ addTo() { this.points = points; return this; } })
    };
    const map = { getContainer: () => dom.window.document.querySelector('#map') };
    const items = [
      { id: 'b', date: '2026-01-01', title: 'B', coordinates: { lat: 2, lng: 2 } },
      { id: 'no-location', date: '2026-01-01' },
      { id: 'a', date: '2026-01-01', title: 'A', coordinates: { lat: 1, lng: 1 } },
      { id: 'return', date: '2026-01-01', virtualStay: true, coordinates: { lat: 4, lng: 4 } },
      { id: 'c', date: '2026-01-02', title: 'C', coordinates: { lat: 3, lng: 3 } }
    ];
    const draw = list => addItineraryMarkers(map, L, numberedMapItems(list), {}, { fitBounds: false });
    let result = draw(items);
    assert.deepEqual(result.polyline.points, [[2, 2], [1, 1], [3, 3]]);
    assert.deepEqual(positions.map(p => p.html.match(/<span>(\d+)<\/span>/)[1]), ['1', '3', '1']);
    assert.match(positions[1].marker.popup, /3\. A/);
    positions.length = 0;
    result = draw([items[2], items[1], items[0], items[3], items[4]]);
    assert.deepEqual(result.polyline.points, [[1, 1], [2, 2], [3, 3]]);
    assert.deepEqual(positions.map(p => p.html.match(/<span>(\d+)<\/span>/)[1]), ['1', '3', '1']);
  } finally {
    globalThis.document = previous.document;
    globalThis.getComputedStyle = previous.getComputedStyle;
    dom.window.close();
  }
}
