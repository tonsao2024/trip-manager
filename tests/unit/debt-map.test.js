import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { debtMapColor, debtMapLabelAngle, layoutDebtMapAmounts, debtMapEdgeRuns } from '../../src/js/utils/debtMap.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function assert(condition, message) { if (!condition) throw new Error(message); }

const DEG = Math.PI / 180;
/** Smallest signed difference between two angles, in (−π, π]. */
const angleDelta = (a, b) => {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d <= -Math.PI) d += Math.PI * 2;
  return d;
};
/** Smallest pairwise angular distance within a fan (radians). */
const minSeparation = (angles) => {
  let best = Infinity;
  for (let i = 0; i < angles.length; i++) {
    for (let j = i + 1; j < angles.length; j++) best = Math.min(best, Math.abs(angleDelta(angles[i], angles[j])));
  }
  return best;
};

const bezier = (edge, t) => {
  const inverse = 1 - t;
  return {
    x: inverse * inverse * edge.start.x + 2 * inverse * t * edge.control.x + t * t * edge.end.x,
    y: inverse * inverse * edge.start.y + 2 * inverse * t * edge.control.y + t * t * edge.end.y
  };
};

const shares = (a, b, spacing = 0) => !(
  a.right + spacing <= b.left || b.right + spacing <= a.left ||
  a.bottom + spacing <= b.top || b.bottom + spacing <= a.top
);

export function testDebtMapTransferColoursStayDistinct() {
  const colors = Array.from({ length: 24 }, (_, i) => debtMapColor(i));
  assert(new Set(colors).size === colors.length, 'adjacent transfers must have distinct hues');
  assert(colors.every(color => /^hsl\(\d+ 76% 43%\)$/.test(color)), 'transfer colours use the high-contrast palette');
}

// v42 (owner report: “ตัวเลขบังรายชื่อคนจ่าย”): the amount is printed ALONG its
// own line. The placer returns the curve parameter and the tangent angle, so the
// SVG can rotate the plate with the arc — the label must sit exactly on that arc.
export function testDebtMapAmountRidesItsOwnArc() {
  const edge = { start: { x: 100, y: 250 }, control: { x: 410, y: 150 }, end: { x: 720, y: 250 }, label: '฿45,338.16' };
  const [spot] = layoutDebtMapAmounts([edge], [], { width: 820, height: 500 });
  assert(spot.kind === 'label', 'an empty canvas always accepts the plate');
  const onCurve = bezier(edge, spot.t);
  assert(Math.abs(onCurve.x - spot.x) < 0.001 && Math.abs(onCurve.y - spot.y) < 0.001, 'the plate is anchored on its own arc');

  // The plate is rotated with the line, and never upside-down.
  const angle = debtMapLabelAngle(edge, spot.t);
  assert(Math.abs(angle - spot.angle) < 0.001, 'the returned angle is the tangent angle');
  assert(angle > -90 && angle <= 90, 'the plate text stays upright');
  // The tangent's own sign decides the tilt: a rising segment reads bottom-left →
  // top-right (−°) and a falling one the other way, never upside-down.
  const risingEdge = { start: { x: 100, y: 300 }, control: { x: 410, y: 150 }, end: { x: 720, y: 300 } };
  const fallingEdge = { start: { x: 100, y: 150 }, control: { x: 410, y: 300 }, end: { x: 720, y: 150 } };
  assert(debtMapLabelAngle(risingEdge, 0.3) < 0, 'a rising arc tilts the plate up to the right');
  assert(debtMapLabelAngle(fallingEdge, 0.3) > 0, 'a falling arc tilts the plate down to the right');

  // A label wide enough for the amount, but never absurdly wide.
  assert(spot.width >= 60 && spot.width <= 220, 'the plate is sized to the amount text');
  assert(spot.box && spot.box.left < spot.x && spot.box.right > spot.x, 'the collision box is centred on the plate');
}

export function testDebtMapAmountsAvoidMemberLabelsAndEachOther() {
  const edges = Array.from({ length: 14 }, (_, i) => ({
    start: { x: 90 + (i % 4) * 30, y: 300 },
    control: { x: 410, y: 120 + (i % 5) * 14 },
    end: { x: 730 - (i % 3) * 25, y: 300 },
    label: `฿${(i + 1) * 1234}.56`
  }));
  // Member name/role labels are solid obstacles (two people at the top, one low).
  const obstacles = [
    { left: 340, right: 470, top: 40, bottom: 88 },
    { left: 640, right: 780, top: 96, bottom: 150 },
    { left: 60, right: 180, top: 318, bottom: 366 }
  ];
  const result = layoutDebtMapAmounts(edges, obstacles, { width: 820, height: 500 });
  assert(result.length === edges.length, 'every transfer receives a placement');
  assert(result.every(item => ['label', 'number', 'none'].includes(item.kind)), 'placements use one of the three kinds');

  const plates = result.filter(item => item.kind === 'label');
  assert(plates.length > 0, 'a map with room prints at least some amounts on the drawing');
  for (const plate of plates) {
    for (const obstacle of obstacles) {
      assert(!shares(plate.box, obstacle, 3), 'an on-map amount must never touch a member name');
    }
    assert(plate.box.left >= 7 && plate.box.right <= 813 && plate.box.top >= 7 && plate.box.bottom <= 493,
      'a plate stays inside the drawing');
  }
  for (let i = 0; i < plates.length; i++) {
    for (let j = i + 1; j < plates.length; j++) {
      assert(!shares(plates[i].box, plates[j].box, 3), 'two amount plates never overlap');
    }
  }

  // Numbered dots also keep clear of the people; each still carries its amount
  // so the numbered list below the drawing can print it.
  for (const dot of result.filter(item => item.kind === 'number')) {
    assert(!obstacles.some(obstacle => shares(dot.box, obstacle, 3)), 'a numbered dot must not sit on a name');
    assert(dot.label.startsWith('฿'), 'a numbered dot still knows its amount');
  }
}

// A dense drawing never invents room: it drops to numbered dots — and (v48) it
// never drops the dot itself, so no line is left without its number.
export function testCrowdedDebtMapFallsBackToNumbers() {
  const edges = Array.from({ length: 10 }, (_, i) => ({
    start: { x: 5, y: 20 }, control: { x: 30, y: 20 }, end: { x: 55, y: 20 }, label: `฿${i + 1}.00`
  }));
  const result = layoutDebtMapAmounts(edges, [], { width: 60, height: 40 });
  assert(result.every(item => item.kind !== 'label'), 'a tiny drawing has no room for amount plates');
  // v48 (owner: “บางเส้นตัวเลขไม่แสดง”): a crowded sheet used to give up on a line
  // and leave it unmarked. Now every transfer keeps its numbered dot.
  assert(result.every(item => item.kind === 'number'), 'every transfer keeps its numbered dot — no line is left unmarked');
  assert(result.every(item => item.x >= 0 && item.x <= 60 && item.y >= 0 && item.y <= 40), 'every placement stays inside the drawing');
  assert(result.every(item => Math.abs(item.y - 20) < 0.001), 'a crowded dot still sits on its own line');
  assert(result.every(item => item.label.startsWith('฿')), 'a crowded dot still knows its amount');

  // Given room along the line (but none for a plate: the sheet is only 36 high),
  // the dots spread out instead of piling up.
  const roomy = layoutDebtMapAmounts(
    edges.map(e => ({ ...e, start: { x: 5, y: 18 }, control: { x: 30, y: 18 }, end: { x: 395, y: 18 } })), [],
    { width: 400, height: 36, numberSize: 10 }
  );
  assert(roomy.every(item => item.kind === 'number' && !item.crowded), 'with room, every dot finds a free spot');
  const boxed = roomy.filter(item => item.box);
  for (let i = 0; i < boxed.length; i++) {
    for (let j = i + 1; j < boxed.length; j++) {
      assert(!shares(boxed[i].box, boxed[j].box, 2), 'number dots never overlap each other when the line has room');
    }
  }

  // When every spot is taken, the crowded dot prefers the cheaper overlap: another
  // transfer's plate (which it only partly hides) over a person's name.
  const nameLeft = { left: 0, right: 160, top: 0, bottom: 200 };
  const nameRight = { left: 240, right: 400, top: 0, bottom: 200 };
  const two = layoutDebtMapAmounts([
    { start: { x: 50, y: 100 }, control: { x: 200, y: 100 }, end: { x: 350, y: 100 }, label: '฿1.00' },
    { start: { x: 100, y: 100 }, control: { x: 200, y: 100 }, end: { x: 300, y: 100 }, label: '฿2.00' }
  ], [nameLeft, nameRight], { width: 400, height: 200, numberSize: 10 });
  assert(two[0].kind === 'label', 'the first transfer keeps its plate between the two names');
  const crowdedDot = two[1];
  assert(crowdedDot.kind === 'number' && crowdedDot.crowded === true, 'the second transfer falls back to a crowded dot');
  assert(!shares(crowdedDot.box, nameLeft, 0) && !shares(crowdedDot.box, nameRight, 0), 'the crowded dot stays off the names');
  assert(shares(crowdedDot.box, two[0].box, 0), '…and sits on the plate instead, which it only partly hides');

  // No geometry at all → the transfer reports “none” instead of throwing.
  const hopeless = layoutDebtMapAmounts([{ label: '฿1.00' }], [], { width: 20, height: 20 });
  assert(hopeless[0].kind === 'none', 'a broken canvas degrades to the list instead of throwing');
  assert(hopeless[0].box === null, 'a “none” placement has no collision box');
}

// v48 — the fan: angles around one person are pushed apart to at least `minGap`,
// each moving as little as possible, order preserved, centre of the fan kept.
export async function testDebtMapSpreadAnglesKeepOrderGapAndCentre() {
  const { debtMapSpreadAngles } = await import('../../src/js/utils/debtMap.js');
  const fan = [350, 0, 5, 10].map(d => d * DEG);          // a 20° fan across north
  const spaced = debtMapSpreadAngles(fan, 20 * DEG);
  assert(spaced.length === 4, 'one spaced angle per input');
  assert(minSeparation(spaced) >= 20 * DEG - 1e-9, 'neighbours end up at least minGap apart (across the 0° wrap too)');
  // Least squares keeps every block's mean, so the fan as a whole does not drift.
  const drift = spaced.reduce((sum, a, i) => sum + angleDelta(a, fan[i]), 0);
  assert(Math.abs(drift) < 1e-9, 'the fan keeps its centre (no net drift)');
  assert(spaced.every((a, i) => Math.abs(angleDelta(a, fan[i])) < 60 * DEG), 'each angle moves only as far as it must');
  // A fan with room already is left alone; a single angle has nothing to spread against.
  const wide = [0, 90, 180, 270].map(d => d * DEG);
  assert(debtMapSpreadAngles(wide, 20 * DEG).every((a, i) => Math.abs(angleDelta(a, wide[i])) < 1e-9), 'a fan that already has its gaps is unchanged');
  assert(debtMapSpreadAngles([1.234], 1).length === 1 && debtMapSpreadAngles([], 1).length === 0, 'degenerate fans are returned as given');
}

// v48 (owner: “เมื่อมีธุรกรรมมากขึ้น … เส้นแสดงผลงงทับกัน”): lines that share a
// payer or a receiver leave / arrive at distinct angles — a fan around the
// avatar, not a stack of strokes on one ray.
export async function testDebtMapArcsFanOutAroundSharedPeople() {
  const { debtMapEdgeGeometry } = await import('../../src/js/utils/debtMap.js');
  const centre = { x: 500, y: 300 };
  const pts = Array.from({ length: 8 }, (_, i) => {
    const a = -Math.PI / 2 + (i / 8) * Math.PI * 2;
    return { x: centre.x + 400 * Math.cos(a), y: centre.y + 200 * Math.sin(a) };
  });
  // person 0 pays everyone; everyone pays person 4 — two busy people.
  const pairs = [];
  for (let i = 1; i < 8; i++) pairs.push([0, i]);
  for (let i = 1; i < 8; i++) if (i !== 4) pairs.push([i, 4]);
  const arcs = debtMapEdgeGeometry(pairs.map(([a, b]) => ({ p1: pts[a], p2: pts[b] })), { centre, nodeRadius: 25, minGap: 24 });

  assert(arcs.length === pairs.length, 'one arc per transfer');
  arcs.forEach((arc, i) => {
    const [from, to] = pairs[i];
    assert(/^M[-\d.,]+ C[-\d., ]+ [-\d., ]+ [-\d.,]+$/.test(arc.d), 'every arc is a cubic Bézier path');
    assert(Math.abs(Math.hypot(arc.start.x - pts[from].x, arc.start.y - pts[from].y) - 31) < 1e-6, 'the arc starts just outside the payer avatar');
    assert(Math.abs(Math.hypot(arc.end.x - pts[to].x, arc.end.y - pts[to].y) - 34) < 1e-6, 'the arc ends just outside the receiver avatar');
    // The handles follow the fan angles, so the stroke really leaves / arrives there.
    const leaving = Math.atan2(arc.control.y - arc.start.y, arc.control.x - arc.start.x);
    const arriving = Math.atan2(arc.control2.y - arc.end.y, arc.control2.x - arc.end.x);
    assert(Math.abs(angleDelta(leaving, arc.departure)) < 1e-6, 'the first handle follows the departure angle');
    assert(Math.abs(angleDelta(arriving, arc.arrival)) < 1e-6, 'the second handle follows the arrival angle');
  });

  const leavingPayer = arcs.filter((_, i) => pairs[i][0] === 0);
  const arrivingAtReceiver = arcs.filter((_, i) => pairs[i][1] === 4);
  assert(leavingPayer.length === 7 && arrivingAtReceiver.length === 7, 'the busy people have seven lines each');
  assert(minSeparation(leavingPayer.map(a => a.departure)) >= 24 * DEG - 1e-9, 'lines leaving the same payer are ≥ minGap apart');
  assert(minSeparation(arrivingAtReceiver.map(a => a.arrival)) >= 24 * DEG - 1e-9, 'lines arriving at the same receiver are ≥ minGap apart');
  // Which also means the strokes are physically apart where they meet the avatar.
  for (const group of [leavingPayer.map(a => a.start), arrivingAtReceiver.map(a => a.end)]) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        assert(Math.hypot(group[i].x - group[j].x, group[i].y - group[j].y) >= 2 * 31 * Math.sin(12 * DEG) - 1e-6,
          'two lines sharing a person never touch the avatar at the same spot');
      }
    }
  }
  // The old routing pointed every line straight at the other avatar: from person 0
  // (top of the ring) persons 1 and 7 sit 12° and 168° away, so without the fan two
  // lines would be far closer than minGap. Here they are not.
  const natural = leavingPayer.map((_, k) => Math.atan2(pts[k + 1].y - pts[0].y, pts[k + 1].x - pts[0].x));
  assert(minSeparation(natural) < 24 * DEG, 'the fixture really is a case the old routing glued together');

  // Every arc whose chord has a centre side (i.e. is not a diameter) bows towards
  // the ring's centre — the side with no name labels — measured across its chord.
  let bowedInwards = 0;
  let checked = 0;
  arcs.forEach((arc, i) => {
    const [from, to] = pairs[i];
    const chordMid = { x: (pts[from].x + pts[to].x) / 2, y: (pts[from].y + pts[to].y) / 2 };
    if (Math.hypot(chordMid.x - centre.x, chordMid.y - centre.y) < 60) return;   // through the middle: no centre side
    checked++;
    const mid = { x: (arc.start.x + arc.end.x) / 2, y: (arc.start.y + arc.end.y) / 2 };
    const len = Math.hypot(arc.end.x - arc.start.x, arc.end.y - arc.start.y) || 1;
    const ux = (arc.end.x - arc.start.x) / len, uy = (arc.end.y - arc.start.y) / len;
    // the chord's perpendicular that points at the centre
    let nx = -uy, ny = ux;
    if (nx * (centre.x - chordMid.x) + ny * (centre.y - chordMid.y) < 0) { nx = -nx; ny = -ny; }
    const t = 0.5;
    const u = 1 - t;
    const onCurve = {
      x: u * u * u * arc.start.x + 3 * u * u * t * arc.control.x + 3 * u * t * t * arc.control2.x + t * t * t * arc.end.x,
      y: u * u * u * arc.start.y + 3 * u * u * t * arc.control.y + 3 * u * t * t * arc.control2.y + t * t * t * arc.end.y
    };
    const across = (onCurve.x - mid.x) * nx + (onCurve.y - mid.y) * ny;
    assert(across > 0, 'an arc bows towards the middle of the ring, away from the names');
    if (across > 4) bowedInwards++;
  });
  assert(checked > arcs.length / 2 && bowedInwards === checked, 'every arc with a centre side visibly bows inwards');
  // Degenerate input is harmless.
  assert(debtMapEdgeGeometry([], { centre }).length === 0, 'no transfers → no arcs');
  assert(debtMapEdgeGeometry([{ p1: pts[0] }], { centre }).length === 0, 'a transfer without both people is skipped');
}

// v48 — the ring order is chosen for the fewest crossing lines, and is never
// worse than the order the caller already had.
export async function testDebtMapOrderingMinimisesCrossings() {
  const { debtMapOrderNodes } = await import('../../src/js/utils/debtMap.js');
  const n = 10;
  const ids = Array.from({ length: n }, (_, i) => `p${i}`);
  const angleOf = (i) => -Math.PI / 2 + (i / n) * Math.PI * 2;
  const crossings = (order, pairs) => {
    const pos = new Map(order.map((id, i) => [id, i]));
    const lines = pairs.map(([a, b]) => [Math.min(pos.get(a), pos.get(b)), Math.max(pos.get(a), pos.get(b))]);
    let count = 0;
    for (let i = 0; i < lines.length; i++) {
      for (let j = i + 1; j < lines.length; j++) {
        const [a, b] = lines[i];
        const inside = (x) => x > a && x < b;
        if (inside(lines[j][0]) !== inside(lines[j][1])) count++;
      }
    }
    return count;
  };
  // A chain p0–p1–…–p9 folded onto itself crosses 8 times; the sweep unrolls it.
  const chain = ids.slice(1).map((id, i) => [ids[i], id]);
  const folded = ['p0', 'p2', 'p4', 'p6', 'p8', 'p9', 'p7', 'p5', 'p3', 'p1'];
  const unrolled = debtMapOrderNodes(folded, chain, angleOf, { radiusX: 400, radiusY: 200 });
  assert(unrolled.length === n && new Set(unrolled).size === n, 'everyone is still on the ring exactly once');
  assert(crossings(unrolled, chain) === 0, `a chain settles into a ring order with no crossing (got ${crossings(unrolled, chain)})`);

  // Random graphs: never worse than the input, usually better.
  let seed = 11;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let round = 0; round < 25; round++) {
    const pairs = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (rnd() < 0.35) pairs.push([ids[i], ids[j]]);
    const shuffled = ids.slice().sort(() => rnd() - 0.5);
    const ordered = debtMapOrderNodes(shuffled, pairs, angleOf);
    assert(crossings(ordered, pairs) <= crossings(shuffled, pairs), 'the sweep never adds crossings');
  }
  // Fewer than three people: nothing to optimise.
  assert(debtMapOrderNodes(['a', 'b'], [['a', 'b']], angleOf).join() === 'a,b', 'two people keep their order');
}

// The run-cutter and the placer understand the cubic arcs exactly like the
// old quadratic ones (same point / tangent maths, same name avoidance).
export async function testDebtMapHelpersAcceptCubicArcs() {
  const edge = { start: { x: 60, y: 250 }, control: { x: 220, y: 150 }, control2: { x: 600, y: 150 }, end: { x: 760, y: 250 }, label: '฿45,338.16' };
  const cubic = (t) => {
    const u = 1 - t;
    return {
      x: u * u * u * edge.start.x + 3 * u * u * t * edge.control.x + 3 * u * t * t * edge.control2.x + t * t * t * edge.end.x,
      y: u * u * u * edge.start.y + 3 * u * u * t * edge.control.y + 3 * u * t * t * edge.control2.y + t * t * t * edge.end.y
    };
  };
  const plain = debtMapEdgeRuns(edge, [], {});
  assert(plain.length === 1 && plain[0].startsWith('M60.0,250.0') && plain[0].trim().endsWith('760.0,250.0'), 'a clear cubic is one run from payer to receiver');
  const runs = debtMapEdgeRuns(edge, [{ left: 380, right: 442, top: 165, bottom: 190 }], { gap: 5 });
  assert(runs.length === 2 && runs[0].startsWith('M60.0,250.0') && runs[1].trim().endsWith('760.0,250.0'), 'a cubic is cut around a name on both sides');
  const points = runs.flatMap(run => run.slice(1).split('L').map(pair => pair.split(',').map(Number)));
  for (const [x, y] of points) {
    assert(x < 375 || x > 447 || y < 160 || y > 195, 'no drawn point sits on the name');
  }
  const [spot] = layoutDebtMapAmounts([edge], [], { width: 820, height: 500 });
  assert(spot.kind === 'label', 'a cubic arc hosts its plate');
  const onCurve = cubic(spot.t);
  assert(Math.abs(onCurve.x - spot.x) < 1e-9 && Math.abs(onCurve.y - spot.y) < 1e-9, 'the plate is anchored on the cubic');
  const angle = debtMapLabelAngle(edge, spot.t);
  assert(Math.abs(angle - spot.angle) < 1e-9 && angle > -90 && angle <= 90, 'the plate is rotated with the cubic and stays upright');
}

// v48 — the app draws the fanned arcs, gives every line a wide invisible hover
// stroke, and lights the matching list row up from the drawing.
export function testDebtMapFanOutIsWiredIntoTheApp() {
  const appSource = readFileSync(path.join(here, '../../src/js/app.js'), 'utf8');
  const components = readFileSync(path.join(here, '../../src/css/components.css'), 'utf8');
  const dimension = readFileSync(path.join(here, '../../src/css/dimension.css'), 'utf8');
  assert(/debtMapEdgeGeometry\(/.test(appSource) && /debtMapOrderNodes\(/.test(appSource), 'arcs are routed and the ring ordered by utils/debtMap.js');
  assert(!/ Q\$\{edge\.control\.x/.test(appSource), 'no quadratic arc is drawn by hand any more');
  assert(/control2: edgeRows\[i\]\.control2/.test(appSource), 'the amount placer receives the cubic arcs');
  assert(/class="debt-map-edge-hit"[^>]*pointer-events="stroke"/.test(appSource), 'every line carries a wide invisible hover stroke');
  assert(/\.debt-map-edge:hover path:not\(\.debt-map-edge-hit\)/.test(components), 'hovering thickens the visible stroke, not the hit stroke');
  assert(/\.debt-map-edge\.is-focus path:not\(\.debt-map-edge-hit\)/.test(dimension), 'focus thickens the visible stroke only');
  assert(/row\.classList\.toggle\('is-focus'/.test(appSource) && /\.debt-tx-row\.is-focus\s*\{/.test(dimension), 'pointing at a line lights its row in the list up');
}

// v44 (owner: “ชื่อสมาชิกในแผนภาพ ไม่ควรโดนเส้นบัง”): a transfer line is lifted out
// of the way of every member name / role label, instead of being painted through it.
export function testDebtMapEdgeBreaksAroundMemberNames() {
  const edge = { start: { x: 60, y: 250 }, control: { x: 410, y: 150 }, end: { x: 760, y: 250 } };

  // No label in the way → one unbroken run that starts at the payer.
  const plain = debtMapEdgeRuns(edge, [], {});
  assert(plain.length === 1, 'a clear arc is drawn as one run');
  assert(plain[0].startsWith('M60.0,250.0'), 'the run starts at the payer');

  // A member name sits right on the arc → the stroke stops on both sides of it.
  const nameBox = { left: 380, right: 442, top: 175, bottom: 200 };
  const runs = debtMapEdgeRuns(edge, [nameBox], { gap: 5 });
  assert(runs.length === 2, `the arc is cut in two around the name (got ${runs.length})`);
  const points = runs.flatMap(run => run.slice(1).split('L').map(pair => pair.split(',').map(Number)));
  for (const [x, y] of points) {
    assert(x < nameBox.left - 4 || x > nameBox.right + 4 || y < nameBox.top - 4 || y > nameBox.bottom + 4,
      'no drawn point sits on the name');
  }
  // The arrow head must stay on the line: the last run still ends at the receiver.
  const last = runs[runs.length - 1];
  assert(last.trim().endsWith('760.0,250.0'), 'the last run still reaches the receiver');
  assert(runs[0].startsWith('M60.0,250.0'), 'the first run still leaves the payer');
}

// The labels themselves are haloed in the drawing's background colour, and the
// diagram can be exported as a PNG (the two other v44 debt-map requests).
export function testDebtMapLabelsAndExportAreWired() {
  const appSource = readFileSync(path.join(here, '../../src/js/app.js'), 'utf8');
  const css = readFileSync(path.join(here, '../../src/css/components.css'), 'utf8');
  const exportsSource = readFileSync(path.join(here, '../../src/js/exports/index.js'), 'utf8');
  assert(/class="debt-map-label"/.test(appSource), 'the member name and role carry the halo class');
  assert(/\.debt-map-label\s*\{[^}]*paint-order:\s*stroke fill/.test(css), 'the halo is painted behind the glyphs');
  assert(/\.debt-map-label\s*\{[^}]*stroke:\s*var\(--bg-secondary\)/.test(css), 'the halo matches the drawing background');
  assert(/id="export-debt-map-png"/.test(appSource), 'the diagram heading carries an export button');
  assert(/exportSvgToPng\(svg, `debt-map-/.test(appSource), 'the button rasterises the diagram itself');
  assert(/export async function exportSvgToPng/.test(exportsSource), 'the SVG → PNG helper exists');
  assert(/@font-face\{font-family/.test(exportsSource), 'the export embeds the fonts, so Thai labels do not turn into boxes');
  // Real profile photos: the map already draws <image> for a member with a photo,
  // and member rows that predate photos are backfilled from the account directory.
  assert(/hydrateMemberPhotos/.test(appSource), 'the settlement page backfills missing profile photos');
}

export async function testCrowdedDebtMapCalloutsShowEveryAmount() {
  const { layoutDebtMapCallouts } = await import('../../src/js/utils/debtMap.js');
  const edges = Array.from({ length: 15 }, (_, i) => ({ label: `฿${i + 1},234.56` }));
  const placements = edges.map(() => ({ kind: 'none' }));
  const result = layoutDebtMapCallouts(placements, edges, 820);
  assert(result.length === edges.length && result.every(p => p.kind === 'callout'), 'all crowded transfers have a visible amount');
  for (let i = 0; i < result.length; i++) {
    assert(result[i].label === edges[i].label && result[i].box.left > 820, 'amount stays in the separate column');
    if (i) assert(!shares(result[i - 1].box, result[i].box, 4), 'callouts never overlap');
  }
}

export async function testDebtMapPeopleUseEvenPerimeterSpacing() {
  const { debtMapNodeAngles } = await import('../../src/js/utils/debtMap.js');
  const angles = debtMapNodeAngles(24, 600, 300);
  const points = angles.map(a => ({ x: 600 * Math.cos(a), y: 300 * Math.sin(a) }));
  const distances = points.map((p, i) => {
    const next = points[(i + 1) % points.length];
    return Math.hypot(p.x - next.x, p.y - next.y);
  });
  assert(Math.max(...distances) / Math.min(...distances) < 1.06, 'people should not bunch up at ellipse ends');
}

export function testAmountOnlyFallbackStaysOnItsLine() {
  const edge = { start: { x: 20, y: 100 }, control: { x: 200, y: 100 }, end: { x: 380, y: 100 }, label: '฿1,234.00' };
  const [spot] = layoutDebtMapAmounts([edge], [{ left: 0, right: 400, top: 0, bottom: 200 }], { width: 400, height: 200, amountOnly: true });
  assert(spot.kind === 'label', 'full amounts must not become callouts or numbered dots');
  assert(spot.y === 100, 'amount must remain on the transfer line');
}

export function testDesktopDebtMapFitsCardWithoutHorizontalScrolling() {
  const app = readFileSync(path.join(here, '../../src/js/app.js'), 'utf8');
  const css = readFileSync(path.join(here, '../../src/css/dimension.css'), 'utf8');
  const responsive = readFileSync(path.join(here, '../../src/css/refresh.css'), 'utf8');
  assert(app.includes('style="--debt-map-natural-width:${W}px"'), 'natural size is a CSS variable, not a forced inline minimum');
  assert(!app.includes('style="min-width:${W}px"'), 'inline width must not force desktop overflow');
  const desktop = css.slice(css.indexOf('@media (min-width: 1024px)'));
  assert(desktop.includes('.debt-map-scroll-hint { display: none; }'), 'desktop does not ask users to scroll');
  // v46: no stylesheet may impose a minimum width on the drawing any more — that
  // was the rule that made a phone scroll the map sideways instead of fitting it,
  // and it silently overrode the zoom controller's own width.
  assert(!/min-width: var\(--debt-map-natural-width/.test(responsive), 'no layer forces the natural width back onto the SVG');
  assert(!/\.debt-map-svg[^{]*\{[^}]*min-width: 540px/.test(responsive), 'the old 540px SVG floor is gone, so “fit” really fits');
  assert(/\.debt-map-viewport\s*\{[^}]*overflow: auto/.test(css), 'the drawing pans inside its own viewport, never the page');
}

// v45 (owner report 18 Nov 2026: “แผนที่หนี้ ตอนนี้มันกว้างใหญ่เกินไป ต้องสโครล
// หลายรอบ กว่าจะเห็นครบ (ดูในคอม)”): the SVG is scaled to fit its card, so the
// sheet's own size is the reading experience. A sheet wider than the card shrinks
// every label below reading size; a sheet taller than the screen turns one
// diagram into several screens of scrolling. Both are bounded now.
export async function testDebtMapSheetStaysInsideOneDesktopGlance() {
  const { debtMapCanvas } = await import('../../src/js/utils/debtMap.js');
  for (const [people, transfers] of [[2, 1], [4, 6], [6, 15], [8, 28], [10, 45], [12, 66]]) {
    for (let attempt = 0; attempt <= 12; attempt++) {
      const sheet = debtMapCanvas({ people, transfers, attempt });
      assert(sheet.width <= 1200, `${people}p/${transfers}t: the sheet never outgrows the card that shows it (${sheet.width})`);
      assert(sheet.width / sheet.height >= 1.3, `${people}p/${transfers}t: the sheet stays landscape (${sheet.width}×${sheet.height})`);
      assert(sheet.height >= 400, `${people}p/${transfers}t: the sheet keeps enough room for the ring of people (${sheet.height})`);
    }
    // Growth is gentle and stops at the cap instead of inflating forever.
    const grown = debtMapCanvas({ people, transfers, attempt: 1 });
    const capped = debtMapCanvas({ people, transfers, attempt: 12 });
    assert(capped.width >= grown.width, 'a retry never shrinks the sheet');
    assert(capped.canGrow === false, 'at the cap the layout stops retrying');
    assert(capped.width === debtMapCanvas({ people, transfers, attempt: 99 }).width, 'attempts past the cap change nothing');
  }
  // Phones keep their own budget: a natural-size drawing they can scroll sideways.
  const phone = debtMapCanvas({ people: 8, transfers: 28, compact: true, attempt: 6 });
  assert(phone.width <= 1000 && phone.width >= 560, `phone sheets stay scrollable, not endless (${phone.width})`);
}

export async function testDebtMapExpandKeepsTheGenerousSheet() {
  const { debtMapCanvas } = await import('../../src/js/utils/debtMap.js');
  // The expanded view is where a dense map gets room for every amount in full, so
  // it keeps growing well past the on-page cap (the reader pans and zooms it).
  const page = debtMapCanvas({ people: 12, transfers: 66, attempt: 6 });
  const expanded = debtMapCanvas({ people: 12, transfers: 66, attempt: 6, detailed: true });
  assert(expanded.width * expanded.height > page.width * page.height, 'expanding gives the drawing more sheet, not less');
  assert(expanded.width <= 3600, 'even the expanded sheet stays inside a rasterisable size');
  assert(debtMapCanvas({ people: 4, transfers: 6, detailed: true, attempt: 12 }).canGrow === false, 'the expanded sheet stops growing too');
  // v44 behaviour is preserved for the expanded sheet: the old generous formula.
  const legacy = debtMapCanvas({ people: 8, transfers: 28, attempt: 1, detailed: true });
  assert(legacy.width === Math.round(Math.max(900, 8 * 100 + 180) * 1.35), 'the expanded sheet keeps the v44 width formula');
}

// v46 (owner: the fullscreen popup is no longer needed — zoom must work from the
// map on the page, and fit-to-screen is the default everywhere).
export function testDebtMapZoomLivesOnTheCard() {
  const app = readFileSync(path.join(here, '../../src/js/app.js'), 'utf8');
  const css = readFileSync(path.join(here, '../../src/css/dimension.css'), 'utf8');
  assert(/class="debt-map-viewport"[^>]*data-debt-zoom-viewport/.test(app), 'the drawing sits in its own zoom viewport');
  assert(!/id="debt-map-expand"/.test(app), 'there is no full-screen expand step any more');
  assert(!/debt-zoom-modal/.test(app) && !/\.debt-zoom-(modal|controls)\s*\{/.test(css),
    'the full-screen sheet and its styles are gone');
  assert(/data-debt-zoom="in"/.test(app) && /data-debt-zoom="out"/.test(app) && /data-debt-zoom="fit"/.test(app),
    'expand / shrink / fit are on the map card itself');
  assert(/id="export-debt-map-png"/.test(app), 'the PNG export stays available without the sheet');
  assert(/function bindDebtMapZoom/.test(app) && /bindDebtMapZoom\(content\)/.test(app), 'one controller owns zoom, pan and fit');
  // Fit is the default state, not an action the reader has to find first.
  assert(/const fit = \(\) => \{[^}]*fitted = true/.test(app) && /fit\(\);\n    buttons/.test(app), 'the map starts fitted to the screen');
  assert(/aria-pressed="true"/.test(app), 'the fit button announces that it is the current state');
  assert(/touch-action: pan-x pan-y/.test(css), 'pinch-zoom is ours, one-finger scroll still moves the page');
  assert(/\.debt-zoom-btn[^{]*\{[^}]*min-height: 40px/.test(css), 'the zoom buttons are real touch targets');
  assert(/\.debt-map-edge\.is-dimmed/.test(css), 'hovering a transfer row dims the other lines');
}

export function testDebtMapAmountsPreferPayerEndInBothDirections() {
  for (const reverse of [false, true]) {
    const edge = {
      start: { x: reverse ? 720 : 100, y: 250 },
      control: { x: 410, y: 250 },
      end: { x: reverse ? 100 : 720, y: 250 }, label: '฿12,345.67'
    };
    const obstacle = { left: edge.start.x - 30, right: edge.start.x + 30, top: 220, bottom: 280 };
    const [spot] = layoutDebtMapAmounts([edge], [obstacle]);
    assert(spot.kind === 'label' && spot.t < 0.2, 'full amount sits near the payer, not the middle or receiver');
    assert(!shares(spot.box, obstacle, 4), 'the full plate clears the source avatar');
  }
}

export async function testDebtMapDenseLayoutKeepsFullAmountsWithoutCollisions() {
  const { completeDebtMapAmounts } = await import('../../src/js/utils/debtMap.js');
  const edges = Array.from({ length: 25 }, (_, i) => ({
    start: { x: 80, y: 100 }, control: { x: 200, y: 40 }, end: { x: 320, y: 100 },
    label: `฿${i + 1},234,567.89`
  }));
  const obstacles = [{ left: 50, right: 110, top: 70, bottom: 130 }];
  const options = { width: 400, height: 200 };
  const initial = layoutDebtMapAmounts(edges, obstacles, options);
  const result = completeDebtMapAmounts(initial, edges, obstacles, options);
  assert(result.positions.length === edges.length, 'every transfer has its full amount');
  result.positions.forEach((p, i) => {
    assert(p.kind === 'label' && p.label === edges[i].label, 'never replace amounts with reference numbers');
    assert(p.box.left >= 8 && p.box.right <= result.width - 8 && p.box.bottom <= result.height - 8, 'plates remain in the exported SVG');
    assert(!obstacles.some(box => shares(p.box, box, 4)), 'callouts avoid names and avatars');
    for (const other of result.positions.slice(0, i)) assert(!shares(p.box, other.box, 4), 'full amounts never overlap');
  });
}
