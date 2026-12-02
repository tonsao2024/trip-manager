/**
 * How a debt map is drawn: where each transfer arc goes, and where its amount
 * label sits on that arc.
 *
 * v42 (owner report: “ตัวเลขจำนวนเงินบังรายชื่อคนจ่าย”): an amount is drawn *along
 * its line* — rotated to follow the arc — and the placer treats the member
 * name/role labels as solid obstacles, so a number can never land on a name
 * again. When a busy map has no room for the full plate, the transfer keeps a
 * numbered dot on its line and the amount is read from the numbered list.
 *
 * v48 (owner report 2 Dec 2026: “เมื่อมีธุรกรรมมากขึ้น และมีผู้จ่ายเงินมากขึ้นหรือรับเงิน
 * มากขึ้นทำให้เส้นแสดงผลงงทับกัน และบางเส้นตัวเลขไม่แสดง”): the arcs are routed
 * by `debtMapEdgeGeometry` — every person spreads the arcs it takes part in over
 * distinct departure angles (a fan), and each arc is a cubic that leaves and
 * arrives along those angles, so two lines sharing a payer or a receiver never
 * run glued together. The ring order is chosen for the fewest crossings
 * (`debtMapOrderNodes`). And the placer no longer gives up on a line: when the
 * sheet is too dense for the plate *and* for a free dot, the dot still goes on
 * its own arc at the spot with the fewest overlaps, so every transfer keeps a
 * visible number.
 *
 * Coordinates are SVG user units. `angle` is degrees, already flipped upright so
 * the text never reads upside-down. An arc is `{start, control, end}` (a
 * quadratic Bézier) or `{start, control, control2, end}` (a cubic) — every
 * helper here accepts both.
 */

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

/** Normalise an angle to [0, 2π). */
const normAngle = (a) => ((a % TAU) + TAU) % TAU;
/** Smallest signed difference `a − b`, in (−π, π]. */
const angleDelta = (a, b) => {
  const d = normAngle(a - b);
  return d > Math.PI ? d - TAU : d;
};

const curvePoint = (edge, t) => {
  const inverse = 1 - t;
  const { start, control, end } = edge;
  if (edge.control2) {
    return {
      x: inverse * inverse * inverse * start.x + 3 * inverse * inverse * t * control.x
        + 3 * inverse * t * t * edge.control2.x + t * t * t * end.x,
      y: inverse * inverse * inverse * start.y + 3 * inverse * inverse * t * control.y
        + 3 * inverse * t * t * edge.control2.y + t * t * t * end.y
    };
  }
  return {
    x: inverse * inverse * start.x + 2 * inverse * t * control.x + t * t * end.x,
    y: inverse * inverse * start.y + 2 * inverse * t * control.y + t * t * end.y
  };
};

const curveTangent = (edge, t) => {
  const { start, control, end } = edge;
  if (edge.control2) {
    return {
      x: 3 * (1 - t) * (1 - t) * (control.x - start.x) + 6 * (1 - t) * t * (edge.control2.x - control.x)
        + 3 * t * t * (end.x - edge.control2.x),
      y: 3 * (1 - t) * (1 - t) * (control.y - start.y) + 6 * (1 - t) * t * (edge.control2.y - control.y)
        + 3 * t * t * (end.y - edge.control2.y)
    };
  }
  return {
    x: 2 * (1 - t) * (control.x - start.x) + 2 * t * (end.x - control.x),
    y: 2 * (1 - t) * (control.y - start.y) + 2 * t * (end.y - control.y)
  };
};

const boxFor = ({ x, y, width, height, angle = 0 }) => {
  const radians = (angle * Math.PI) / 180;
  const cos = Math.abs(Math.cos(radians));
  const sin = Math.abs(Math.sin(radians));
  const halfW = (width * cos + height * sin) / 2;
  const halfH = (width * sin + height * cos) / 2;
  return { left: x - halfW, right: x + halfW, top: y - halfH, bottom: y + halfH };
};

const overlaps = (a, b, spacing) => !(
  a.right + spacing <= b.left || b.right + spacing <= a.left ||
  a.bottom + spacing <= b.top || b.bottom + spacing <= a.top
);

/** Text width of an amount (Google Sans Code is fixed-width, so this is tight). */
const widthFor = (label, charWidth, minWidth = 58) =>
  Math.max(minWidth, Math.ceil([...label].length * charWidth + 36));

/** Tangent angle at `t`, normalised to (−90°, 90°] so the label text stays upright. */
export const debtMapLabelAngle = (edge, t = 0.5) => {
  const tangent = curveTangent(edge, t);
  let angle = (Math.atan2(tangent.y, tangent.x) * 180) / Math.PI;
  if (angle > 90 || angle <= -90) angle += 180;
  return angle;
};

/**
 * Spread a fan of angles (radians, any order) so that neighbours are at least
 * `minGap` apart while every angle moves as little as possible — isotonic
 * regression on the circle. Returns the spaced angles in the input order.
 *
 * Used per person: the arcs that leave (or arrive at) the same avatar each get
 * their own departure angle, so the lines fan out instead of overlapping.
 */
export function debtMapSpreadAngles(angles = [], minGap = 0) {
  const n = angles.length;
  if (n < 2 || !(minGap > 0)) return angles.map((a) => a);
  // n gaps of `minGap` have to fit on the circle at all.
  const gap = Math.min(minGap, TAU / n);
  // Unroll the circle starting right after its widest gap, so 350° and 10° are
  // neighbours (20° apart), not 340° apart.
  const sorted = angles.map((a, i) => ({ a: normAngle(a), i })).sort((p, q) => p.a - q.a);
  let widest = -1;
  let at = n - 1;
  for (let k = 0; k < n; k++) {
    const next = k + 1 < n ? sorted[k + 1].a : sorted[0].a + TAU;
    const gap = next - sorted[k].a;
    if (gap > widest) { widest = gap; at = k; }
  }
  const order = sorted.slice(at + 1).concat(sorted.slice(0, at + 1));
  const base = order[0].a;
  const values = order.map((p) => normAngle(p.a - base));
  // Minimise Σ(φₖ − θₖ)² with φₖ₊₁ − φₖ ≥ gap ⇔ isotonic regression of θₖ − k·gap.
  const blocks = [];
  for (let k = 0; k < n; k++) {
    blocks.push({ sum: values[k] - k * gap, count: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1];
      const a = blocks[blocks.length - 2];
      if (a.sum / a.count <= b.sum / b.count) break;
      blocks.splice(-2, 2, { sum: a.sum + b.sum, count: a.count + b.count });
    }
  }
  const out = new Array(n);
  let k = 0;
  for (const block of blocks) {
    const level = block.sum / block.count;
    for (let c = 0; c < block.count; c++, k++) out[order[k].i] = base + level + k * gap;
  }
  // A fan that fills the whole circle has no slack for a block boundary: check
  // the wrap-around gap too, and fall back to perfectly even spacing if it lost.
  let wrap = TAU - (out[order[n - 1].i] - out[order[0].i]);
  if (wrap < gap - 1e-9) {
    const step = TAU / n;
    order.forEach((p, i) => { out[p.i] = base + i * step; });
  }
  return out;
}

/**
 * The widest fan (largest gap) whose angles all stay within `reach` of where they
 * pointed. A lone direction next to a tight cluster would otherwise drag the whole
 * cluster towards it — least squares keeps the fan's centre, not each line's own
 * heading — and the lines would leave in wide S-curves. The displacement grows
 * with the gap, so the largest admissible gap is found by bisection.
 */
const fanWithinReach = (angles, minGap, reach) => {
  if (!(reach > 0) || angles.length < 2 || !(minGap > 0)) return debtMapSpreadAngles(angles, minGap);
  const displacement = (gap) => {
    const spaced = debtMapSpreadAngles(angles, gap);
    let worst = 0;
    for (let i = 0; i < angles.length; i++) worst = Math.max(worst, Math.abs(angleDelta(spaced[i], angles[i])));
    return worst;
  };
  if (displacement(minGap) <= reach) return debtMapSpreadAngles(angles, minGap);
  let low = 0;
  let high = minGap;
  for (let i = 0; i < 14; i++) {
    const mid = (low + high) / 2;
    if (displacement(mid) <= reach) low = mid;
    else high = mid;
  }
  return debtMapSpreadAngles(angles, low);
};

/**
 * Route every transfer as a cubic arc that leaves its payer and arrives at its
 * receiver along the person's *own* fan angle.
 *
 * v48 (owner: “เส้นแสดงผลงงทับกัน”): an arc used to point straight at the other
 * avatar, so from a person on one side of the ring everyone on the far side sat
 * at nearly the same angle and their lines ran on top of each other for half the
 * drawing — and the arrowheads piled up on one spot of the receiver. Now:
 *  · each person spreads the arcs it takes part in over distinct angles
 *    (`debtMapSpreadAngles`, ≥ `minGap` apart, never wider than the ring has
 *    room for), so the lines leave and arrive as a fan;
 *  · each arc is a cubic Bézier whose handles follow those angles — smooth at
 *    both ends, a clear crossing in the middle instead of two lines glued
 *    together;
 *  · every arc bows gently towards the ring's centre (`bend`), the side where
 *    there are no name labels, and turns the same way when the chord runs
 *    through the centre (so the long lines cross like a chord diagram).
 *  · no arc is pushed more than `reach` off the direction it naturally points
 *    in, so a lone line next to a tight cluster never sets off in a wide S-curve;
 *    the fan takes the widest gap that respects that.
 *
 * @param {Array<{p1:{x,y},p2:{x,y}}>} edges  payer / receiver avatar centres
 * @param {{centre:{x,y},nodeRadius?:number,startGap?:number,endGap?:number,bend?:number,minGap?:number,reach?:number,handle?:number,maxHandle?:number}} [options]
 *   `bend`, `minGap`, `reach` in degrees; `handle` is a fraction of the chord.
 * @returns {Array<{start:{x,y},control:{x,y},control2:{x,y},end:{x,y},d:string,arc:number,departure:number,arrival:number}>}
 */
export function debtMapEdgeGeometry(edges = [], {
  centre = { x: 0, y: 0 },
  nodeRadius = 25,
  startGap = 6,
  endGap = 9,
  bend = 16,
  minGap = 24,
  reach = 28,
  handle = 0.42,
  maxHandle = 260
} = {}) {
  const list = (edges || []).map((edge, index) => ({ edge, index })).filter(({ edge }) => edge?.p1 && edge?.p2);
  if (!list.length) return [];

  // 1) Where each arc would leave if it pointed straight at the other person,
  //    tilted by `bend` towards the ring's centre (the same side at both ends).
  const base = list.map(({ edge }) => {
    const dx = edge.p2.x - edge.p1.x;
    const dy = edge.p2.y - edge.p1.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const heading = Math.atan2(uy, ux);
    const mx = (edge.p1.x + edge.p2.x) / 2 - centre.x;
    const my = (edge.p1.y + edge.p2.y) / 2 - centre.y;
    // Of the two perpendiculars, which one points at the centre? (dot with C − M.)
    // A chord through the centre has no preference and turns left of travel.
    const towardsLeft = uy * mx - ux * my;
    const side = towardsLeft >= 0 ? 1 : -1;
    return { s: heading + side * bend * DEG, e: heading + Math.PI - side * bend * DEG };
  });

  // 2) Per person: fan the arcs out over distinct departure / arrival angles.
  const byNode = new Map();
  const nodeKey = (point) => `${point.x},${point.y}`;
  list.forEach(({ edge, index }) => {
    for (const [point, side] of [[edge.p1, 's'], [edge.p2, 'e']]) {
      const key = nodeKey(point);
      if (!byNode.has(key)) byNode.set(key, []);
      byNode.get(key).push({ index, side });
    }
  });
  const spread = new Map();
  for (const items of byNode.values()) {
    if (items.length < 2) continue;
    const angles = items.map(({ index, side }) => base[index][side]);
    const spaced = fanWithinReach(angles, minGap * DEG, reach * DEG);
    items.forEach(({ index, side }, k) => spread.set(`${index}:${side}`, spaced[k]));
  }

  // 3) The cubic: leaves along the fan angle, arrives along the other fan angle.
  const f = (p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  return list.map(({ edge, index }) => {
    const a1 = spread.get(`${index}:s`) ?? base[index].s;
    const a2 = spread.get(`${index}:e`) ?? base[index].e;
    const d1 = { x: Math.cos(a1), y: Math.sin(a1) };
    const d2 = { x: Math.cos(a2), y: Math.sin(a2) };
    const start = { x: edge.p1.x + d1.x * (nodeRadius + startGap), y: edge.p1.y + d1.y * (nodeRadius + startGap) };
    const end = { x: edge.p2.x + d2.x * (nodeRadius + endGap), y: edge.p2.y + d2.y * (nodeRadius + endGap) };
    const chord = Math.hypot(end.x - start.x, end.y - start.y) || 1;
    const h = Math.min(maxHandle, chord * handle);
    const control = { x: start.x + d1.x * h, y: start.y + d1.y * h };
    const control2 = { x: end.x + d2.x * h, y: end.y + d2.y * h };
    return {
      start, control, control2, end,
      d: `M${f(start)} C${f(control)} ${f(control2)} ${f(end)}`,
      arc: chord, departure: a1, arrival: a2
    };
  });
}

/**
 * Order the people around the ring so that the fewest transfer lines cross
 * (and, given equal crossings, the lines are shortest).
 *
 * Barycentre sweeps — each person moves to the mean angle of the people it
 * transfers with — repeated up to `sweeps` times from each of three starts (the
 * order passed in, a breadth-first and a depth-first walk of the transfer graph);
 * the best order seen is kept, so the result is never worse than the order passed
 * in. v48: one sweep from the net-balance order used to be the whole story.
 *
 * @param {string[]} ids  people, in the order they would sit on the ring
 * @param {Array<[string,string]>} pairs  undirected transfers
 * @param {(i:number)=>number} angleOf  ring angle of slot i (radians, clockwise from the top)
 * @param {{radiusX?:number,radiusY?:number,sweeps?:number}} [options]
 * @returns {string[]}
 */
export function debtMapOrderNodes(ids = [], pairs = [], angleOf, { radiusX = 1, radiusY = 1, sweeps = 6 } = {}) {
  const n = ids.length;
  if (n < 3) return ids.slice();
  const neighbours = new Map(ids.map((id) => [id, []]));
  const unique = new Set();
  for (const [a, b] of pairs || []) {
    if (a === b || !neighbours.has(a) || !neighbours.has(b)) continue;
    const key = [a, b].sort().join('\u0000');
    if (unique.has(key)) continue;
    unique.add(key);
    neighbours.get(a).push(b);
    neighbours.get(b).push(a);
  }
  const slotAngle = (i) => (typeof angleOf === 'function' ? angleOf(i) : -Math.PI / 2 + (TAU * i) / n);
  const slotPoint = (i) => ({ x: radiusX * Math.cos(slotAngle(i)), y: radiusY * Math.sin(slotAngle(i)) });
  const points = ids.map((_, i) => slotPoint(i));

  const score = (order) => {
    const pos = new Map(order.map((id, i) => [id, i]));
    const lines = [];
    let length = 0;
    for (const [a, b] of pairs || []) {
      const pa = pos.get(a);
      const pb = pos.get(b);
      if (pa === undefined || pb === undefined || pa === pb) continue;
      lines.push([Math.min(pa, pb), Math.max(pa, pb)]);
      length += Math.hypot(points[pa].x - points[pb].x, points[pa].y - points[pb].y);
    }
    let crossings = 0;
    for (let i = 0; i < lines.length; i++) {
      const [a, b] = lines[i];
      const inside = (x) => x > a && x < b;
      for (let j = i + 1; j < lines.length; j++) {
        if (inside(lines[j][0]) !== inside(lines[j][1])) crossings++;
      }
    }
    return { crossings, length };
  };
  const better = (x, y) => x.crossings !== y.crossings ? x.crossings < y.crossings : x.length < y.length - 1e-6;

  // Sweeps from each start: the caller's order, plus a traversal of the transfer
  // graph (everyone next to the people they transfer with). A folded ring — the
  // classic barycentre trap, where every line spans the whole circle and every
  // sweep lands back in the same zig-zag — unwinds from the traversal start.
  const byId = (a, b) => String(a).localeCompare(String(b));
  const traversal = (depthFirst) => {
    const root = ids.slice().sort((a, b) => neighbours.get(b).length - neighbours.get(a).length || byId(a, b))[0];
    const seen = new Set([root]);
    const pending = [root];
    const out = [];
    while (pending.length) {
      const id = depthFirst ? pending.pop() : pending.shift();
      out.push(id);
      for (const other of neighbours.get(id).slice().sort(byId)) {
        if (seen.has(other)) continue;
        seen.add(other);
        pending.push(other);
      }
    }
    return out.concat(ids.filter((id) => !seen.has(id)));
  };
  const starts = [ids.slice(), traversal(false), traversal(true)];

  let best = ids.slice();
  let bestScore = score(best);
  for (const start of starts) {
    let current = start;
    for (let sweep = 0; sweep < sweeps && bestScore.crossings > 0; sweep++) {
      const index = new Map(current.map((id, i) => [id, i]));
      const keyed = current.map((id) => {
        const ns = neighbours.get(id);
        if (!ns.length) return { id, key: index.get(id) };
        let sx = 0;
        let sy = 0;
        for (const other of ns) {
          const a = slotAngle(index.get(other));
          sx += Math.cos(a);
          sy += Math.sin(a);
        }
        // The (fractional) slot whose angle is the mean of the neighbours' angles.
        const mean = normAngle(Math.atan2(sy, sx) - slotAngle(0));
        return { id, key: (mean / TAU) * n };
      });
      current = keyed
        .sort((a, b) => a.key - b.key || byId(a.id, b.id))
        .map((o) => o.id);
      const candidate = score(current);
      if (better(candidate, bestScore)) { best = current.slice(); bestScore = candidate; }
    }
    if (bestScore.crossings === 0) break;
  }
  return best;
}

/**
 * Place every transfer's amount ON its own arc, rotated with the line.
 *
 * @param {Array<{start:{x,y},control:{x,y},control2?:{x,y},end:{x,y},label:string}>} edges
 * @param {Array<{left:number,top:number,right:number,bottom:number}>} obstacles
 * @param {{width?:number,height?:number,padding?:number,gap?:number,labelHeight?:number,charWidth?:number,numberSize?:number}} options
 * @returns {Array<{kind:'label'|'number'|'none',x:number,y:number,t:number,angle:number,width:number,height:number,label:string,box:{left,right,top,bottom}}>}
 */
export function layoutDebtMapAmounts(edges = [], obstacles = [], {
  width = 820,
  height = 500,
  padding = 8,
  gap = 4,
  labelHeight = 21,
  charWidth = 6.7,
  numberSize = 20,
  amountOnly = false
} = {}) {
  // Search from the payer towards the receiver. Collision boxes include the
  // whole rotated plate, so the first fit is the closest readable source slot.
  const samples = Array.from({ length: 97 }, (_, i) => 0.02 + i * 0.01);
  const placed = [];
  const placedPlates = [];
  const placedDots = [];
  const positions = [];

  const fits = (box, extraObstacles = []) => {
    if (box.left < padding || box.right > width - padding || box.top < padding || box.bottom > height - padding) return false;
    if ((obstacles || []).some(obstacle => overlaps(box, obstacle, gap))) return false;
    if (extraObstacles.some(obstacle => overlaps(box, obstacle, gap))) return false;
    return true;
  };
  const dotAt = (edge, t) => {
    const point = curvePoint(edge, t);
    return { point, box: boxFor({ ...point, width: numberSize, height: numberSize, angle: 0 }) };
  };

  for (const edge of edges || []) {
    const label = String(edge?.label ?? '');
    let position = null;
    if (edge?.start && edge?.control && edge?.end) {
      const labelWidth = widthFor(label, charWidth);
      for (const t of samples) {
        const point = curvePoint(edge, t);
        const angle = debtMapLabelAngle(edge, t);
        const box = boxFor({ ...point, width: labelWidth, height: labelHeight, angle });
        if (!fits(box, placed)) continue;
        position = { kind: 'label', ...point, t, angle, width: labelWidth, height: labelHeight, label, box };
        break;
      }
      // No room for the plate → a small numbered dot still marks the line, and
      // the numbered list carries the amount. A dot only has to dodge the people.
      if (!position && amountOnly) {
        // Last-resort placement remains on the actual arc, never in a callout.
        const candidates = samples.map(t => {
          const point = curvePoint(edge, t);
          const angle = debtMapLabelAngle(edge, t);
          const box = boxFor({ ...point, width: labelWidth, height: labelHeight, angle });
          const score = [...obstacles, ...placed].filter(other => overlaps(box, other, gap)).length;
          return { kind: 'label', ...point, t, angle, width: labelWidth, height: labelHeight, label, box, score };
        });
        position = candidates.sort((a, b) => a.score - b.score)[0];
      }
      if (!position) {
        for (const t of samples) {
          const { point, box } = dotAt(edge, t);
          if (!fits(box, placed)) continue;
          position = { kind: 'number', ...point, t, angle: 0, width: numberSize, height: numberSize, label, box };
          break;
        }
      }
      // v48: a dense sheet no longer leaves a line unmarked. Even when no spot is
      // free, the dot goes ON its own arc where it covers the least — a person's
      // name costs more than a plate, a plate more than another dot, and the
      // middle of the line is preferred when all else is equal.
      if (!position) {
        let bestDot = null;
        let bestScore = Infinity;
        for (const t of samples) {
          const { point, box } = dotAt(edge, t);
          let score = Math.abs(t - 0.5) * 0.5;
          for (const obstacle of obstacles || []) if (overlaps(box, obstacle, gap)) score += 5;
          for (const other of placedPlates) if (overlaps(box, other, gap)) score += 3;
          for (const other of placedDots) if (overlaps(box, other, gap)) score += 1;
          if (score < bestScore) {
            bestScore = score;
            bestDot = { kind: 'number', ...point, t, angle: 0, width: numberSize, height: numberSize, label, box, crowded: true };
          }
        }
        position = bestDot;
      }
    }
    if (!position) {
      position = { kind: 'none', x: width / 2, y: height / 2, t: 0.5, angle: 0, width: 0, height: 0, label, box: null };
    } else {
      placed.push(position.box);
      (position.kind === 'label' ? placedPlates : placedDots).push(position.box);
    }
    positions.push(position);
  }
  return positions;
}

/** Keep every full amount visible when the arcs run out of space.
 * Prefer free space nearest the source, with a short leader to its own arc.
 * Only grow downwards if the original sheet has no collision-free slot left.
 */
export function completeDebtMapAmounts(placements, edges, obstacles = [], {
  width = 820, height = 500, gap = 4, padding = 8, charWidth = 6.7, labelHeight = 21
} = {}) {
  const occupied = [...obstacles, ...placements.filter(p => p.kind === 'label').map(p => p.box)];
  let bottom = height;
  const positions = placements.map((position, i) => {
    if (position.kind === 'label') return position;
    const edge = edges[i];
    const label = String(edge.label ?? '');
    const plateWidth = widthFor(label, charWidth);
    const anchor = curvePoint(edge, 0.06);
    const candidates = [];
    for (let y = padding + labelHeight / 2; y <= height - padding - labelHeight / 2; y += labelHeight + gap) {
      for (let x = padding + plateWidth / 2; x <= width - padding - plateWidth / 2; x += 12) {
        candidates.push({ x, y });
      }
    }
    candidates.sort((a, b) => Math.hypot(a.x - anchor.x, a.y - anchor.y) - Math.hypot(b.x - anchor.x, b.y - anchor.y));
    let point = candidates.find(p => {
      const box = boxFor({ ...p, width: plateWidth, height: labelHeight });
      return !occupied.some(other => overlaps(box, other, gap));
    });
    if (!point) {
      point = {
        x: Math.max(padding + plateWidth / 2, Math.min(width - padding - plateWidth / 2, anchor.x)),
        y: bottom + gap + labelHeight / 2
      };
      bottom = point.y + labelHeight / 2 + padding;
    }
    const box = boxFor({ ...point, width: plateWidth, height: labelHeight });
    occupied.push(box);
    return { kind: 'label', ...point, angle: 0, width: plateWidth, height: labelHeight, label, box, leader: anchor };
  });
  return { positions, width: Math.max(width, ...positions.map(p => p.box.right + padding)), height: bottom };
}

/** Stable, high-contrast colours for debt-map participants and transfer lines. */
export function debtMapColor(index = 0) {
  const numericIndex = Number.isFinite(Number(index)) ? Number(index) : 0;
  const hue = ((Math.round(numericIndex * 137.508 + 203) % 360) + 360) % 360;
  return `hsl(${hue} 76% 43%)`;
}

/**
 * The visible pieces of one transfer arc, with the member labels cut out.
 *
 * v44 (owner: “ชื่อสมาชิกในแผนภาพ ไม่ควรโดนเส้นบัง …”) — the amount plates were
 * already kept off the names, but the *lines* themselves still ran straight
 * through a person's name. A stroke across Thai text makes the label hard to read
 * even when the text is painted on top of it, so each arc is now sampled and
 * split into the runs that stay clear of every name/role box. The result is a
 * clean gap where a line meets a label — the same trick printed maps use.
 *
 * Each run is a polyline `d` string (96 samples of a quadratic or cubic are
 * visually identical to the curve). The first and last runs are always kept so
 * the line still leaves the payer and reaches the receiver's arrow head.
 *
 * @param {{start:{x,y},control:{x,y},control2?:{x,y},end:{x,y}}} edge
 * @param {Array<{left:number,top:number,right:number,bottom:number}>} obstacles text boxes
 * @param {{samples?:number,gap?:number,minRun?:number}} [options]
 * @returns {string[]} one `d` per visible run, in drawing order
 */
export function debtMapEdgeRuns(edge, obstacles = [], { samples = 96, gap = 5, minRun = 7 } = {}) {
  if (!edge?.start || !edge?.control || !edge?.end) return [];
  const boxes = (obstacles || []).filter(Boolean);
  const polyline = (points) => points.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  if (!boxes.length) {
    const points = [];
    for (let i = 0; i <= samples; i++) points.push(curvePoint(edge, i / samples));
    return [polyline(points)];
  }
  const blocked = (point) => boxes.some(box =>
    point.x >= box.left - gap && point.x <= box.right + gap &&
    point.y >= box.top - gap && point.y <= box.bottom + gap
  );
  const runs = [];
  let current = [];
  let sawBlocked = false;
  for (let i = 0; i <= samples; i++) {
    const point = curvePoint(edge, i / samples);
    if (blocked(point)) {
      sawBlocked = true;
      if (current.length) runs.push(current);
      current = [];
    } else {
      current.push(point);
    }
  }
  if (current.length) runs.push(current);

  // No name in the way → keep the single unbroken curve.
  if (!sawBlocked) return [polyline(runs[0])];

  const length = (run) => run.reduce((sum, p, i) => (i ? sum + Math.hypot(p.x - run[i - 1].x, p.y - run[i - 1].y) : 0), 0);
  const kept = runs.filter((run, i) => i === 0 || i === runs.length - 1 || (run.length > 1 && length(run) >= minRun));
  return kept
    .filter(run => run.length > 1)
    .map(polyline);
}

/** Place amounts that could not fit on their arcs in a dedicated diagram column.
 * The caller reserves this column and enough height; no plate overlaps a node. */
export function layoutDebtMapCallouts(placements, edges, graphWidth, { charWidth = 7, labelHeight = 23 } = {}) {
  let row = 0;
  return placements.map((position, i) => {
    if (position.kind === 'label') return position;
    const label = String(edges[i]?.label ?? '');
    const width = widthFor(label, charWidth);
    const x = graphWidth + 18 + width / 2;
    const y = 22 + row++ * (labelHeight + 8);
    return { kind: 'callout', x, y, angle: 0, width, height: labelHeight, label,
      box: boxFor({ x, y, width, height: labelHeight }) };
  });
}

/** Equal arc-length slots avoid crowding at the narrow ends of an ellipse. */
export function debtMapNodeAngles(count, radiusX, radiusY) {
  if (count <= 0) return [];
  const steps = Math.max(720, count * 32);
  const lengths = [0];
  let previous = { x: 0, y: -radiusY };
  for (let i = 1; i <= steps; i++) {
    const angle = i / steps * Math.PI * 2 - Math.PI / 2;
    const point = { x: radiusX * Math.cos(angle), y: radiusY * Math.sin(angle) };
    lengths.push(lengths[i - 1] + Math.hypot(point.x - previous.x, point.y - previous.y));
    previous = point;
  }
  let cursor = 1;
  return Array.from({ length: count }, (_, i) => {
    const target = lengths[steps] * i / count;
    while (cursor < steps && lengths[cursor] < target) cursor++;
    const fraction = (target - lengths[cursor - 1]) / (lengths[cursor] - lengths[cursor - 1] || 1);
    return (cursor - 1 + fraction) / steps * Math.PI * 2 - Math.PI / 2;
  });
}

/**
 * The sheet a debt map is drawn on.
 *
 * v45 (owner report 18 Nov 2026: “แผนที่หนี้ ตอนนี้มันกว้างใหญ่เกินไป ต้องสโครล
 * หลายรอบ กว่าจะเห็นครบ (ดูในคอม)”): the SVG is scaled to fit its card, so the
 * sheet's size *is* the reading experience —
 *  · a sheet much wider than the card shrinks every label below reading size
 *    (a 1323×1544 sheet in a 1200px card renders 11.5px amounts at ~10px, and
 *    taller sheets pushed it under 8px), and
 *  · a sheet taller than the screen turns one diagram into several screens of
 *    scrolling, which is exactly what the owner had to do.
 * The on-page sheet is therefore bounded: never wider than a desktop card (so
 * labels render at ~100%) and always landscape (so the whole map is one glance).
 * Retries widen it gently and stop at the cap; a map that is still too dense for
 * a full amount pill keeps that pill's numbered dot on its own line, and the
 * numbered list right below the drawing carries the amount.
 *
 * `detailed: true` is the expanded view (one tap → full-screen sheet): it keeps
 * the old generous growth, because there the reader can pan and zoom, so every
 * amount is drawn in full on its own line.
 */
export const DEBT_MAP_SHEET = {
  fitWidth: 1200,          // ≈ the desktop card's inner width
  fitCompactWidth: 1000,   // phones keep their own horizontal scroll
  fitGrowth: 0.12,         // gentle widening per retry
  fitMaxAttempt: 6,
  fitMaxRatio: 0.76,       // height ≤ 0.76 × width → landscape
  fitMinRatio: 0.5,
  detailWidth: 3600,       // expanded view: room for every pill
  detailGrowth: 0.35,
  detailMaxAttempt: 12
};

/**
 * @param {{people?:number,transfers?:number,attempt?:number,compact?:boolean,detailed?:boolean,maxWidth?:number}} [options]
 * @returns {{width:number,height:number,aspect:number,growth:number,attempt:number,maxAttempt:number,capped:boolean,canGrow:boolean}}
 */
export function debtMapCanvas({ people = 0, transfers = 0, attempt = 0, compact = false, detailed = false, maxWidth = 0 } = {}) {
  const n = Math.max(2, Math.round(Number(people) || 0));
  const moves = Math.max(1, Math.round(Number(transfers) || 0));
  const step = Math.max(0, Math.round(Number(attempt) || 0));

  if (detailed) {
    const maxAttempt = DEBT_MAP_SHEET.detailMaxAttempt;
    const cappedAttempt = Math.min(step, maxAttempt);
    const growth = 1 + cappedAttempt * DEBT_MAP_SHEET.detailGrowth;
    const cap = Number(maxWidth) > 0 ? Number(maxWidth) : DEBT_MAP_SHEET.detailWidth;
    const width = Math.min(cap, Math.max(900, n * 100 + 180) * growth);
    const height = Math.min(width * 1.6, Math.max(620, n * 90 + 160, moves * 38 + 80) * growth);
    return {
      width: Math.round(width), height: Math.round(height), aspect: Number((width / height).toFixed(3)),
      growth, attempt: cappedAttempt, maxAttempt, capped: width >= cap - 0.5,
      canGrow: width < cap - 0.5 && cappedAttempt < maxAttempt
    };
  }

  const maxAttempt = DEBT_MAP_SHEET.fitMaxAttempt;
  const cappedAttempt = Math.min(step, maxAttempt);
  const growth = 1 + cappedAttempt * DEBT_MAP_SHEET.fitGrowth;
  const cap = Number(maxWidth) > 0 ? Number(maxWidth) : (compact ? DEBT_MAP_SHEET.fitCompactWidth : DEBT_MAP_SHEET.fitWidth);
  const baseWidth = compact ? Math.max(560, n * 86 + 150) : Math.max(780, n * 98 + 210);
  const width = Math.min(cap, baseWidth * growth);
  // Height follows the width (landscape) with room for the people and the lines.
  const wanted = Math.max(compact ? 380 : 440, n * (compact ? 52 : 58) + 150, moves * (compact ? 15 : 17) + 200) * growth;
  const height = Math.min(width * DEBT_MAP_SHEET.fitMaxRatio, Math.max(wanted, width * DEBT_MAP_SHEET.fitMinRatio));
  return {
    width: Math.round(width), height: Math.round(height), aspect: Number((width / height).toFixed(3)),
    growth, attempt: cappedAttempt, maxAttempt, capped: width >= cap - 0.5,
    canGrow: width < cap - 0.5 && cappedAttempt < maxAttempt
  };
}
