// Edge routes and label places for boxes at any position: view only, nothing here is stored in the model.
import { HANDLE_Y } from './graph.js';

type Point = { x: number; y: number };
export type Box = Point & { width: number; height: number };
/** A drawn edge: its corners, and the centre of its label. */
export type Route = { points: Point[]; label: Point };

/** A line runs straight this far out of a box before it turns: the crow's-foot marker is 30 long. */
const STUB = 32;
/** Distance a line keeps from a box it passes. */
const CLEAR = 14;
/** Distance between parallel lines. */
const LANE = 12;
const LABEL_H = 18;
/** Estimated width of an edge label (11px, theme.css .stc-edge-label), on the wide side since fonts differ. */
export const labelWidth = (text: string): number => text.length * 6.4 + 10;
export const labelBox = (at: Point, text: string): Box => ({ x: at.x - labelWidth(text) / 2, y: at.y - LABEL_H / 2, width: labelWidth(text), height: LABEL_H });

export const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
export const grow = (b: Box, by: number): Box => ({ x: b.x - by, y: b.y - by, width: b.width + 2 * by, height: b.height + 2 * by });

/** The box a list of points spans. */
export function span(ps: readonly Point[]): Box {
  const [xs, ys] = [ps.map((p) => p.x), ps.map((p) => p.y)];
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}
/** Each straight piece of a line, as a box without width or height. */
export const segments = (ps: readonly Point[]): Box[] => ps.slice(1).map((p, i) => span([ps[i]!, p]));
const total = (ns: readonly number[]): number => ns.reduce((a, b) => a + b, 0);

/** Index of the first item of a sorted list that `ok` holds for (it then holds for the rest). */
function firstFrom<T>(list: readonly T[], ok: (item: T) => boolean): number {
  let [lo, hi] = [0, list.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ok(list[mid]!)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Drops repeated points and points in the middle of a straight piece. */
const tidy = (ps: readonly Point[]): Point[] =>
  ps
    .filter((p, i) => i === 0 || p.x !== ps[i - 1]!.x || p.y !== ps[i - 1]!.y)
    .filter((p, i, all) => {
      const [a, b] = [all[i - 1], all[i + 1]];
      return !a || !b || !((a.x === p.x && p.x === b.x) || (a.y === p.y && p.y === b.y));
    });

/** Ways to draw one edge, out of either side of each box: with one upright, or with two and a level piece above or below the boxes between. */
function* candidates(a: Box, b: Box, near: readonly Box[]): Generator<Point[]> {
  const [sy, ty] = [a.y + HANDLE_Y, b.y + HANDLE_Y];
  for (const [da, db] of [[1, -1], [-1, 1], [1, 1], [-1, -1]] as const) {
    const s = { x: da > 0 ? a.x + a.width : a.x, y: sy };
    const t = { x: db > 0 ? b.x + b.width : b.x, y: ty };
    const [s1, t1] = [s.x + da * STUB, t.x + db * STUB];
    const path = (...corners: Point[]) => tidy([s, ...corners, t]);
    if (da === db) {
      const out = da > 0 ? Math.max(s1, t1) : Math.min(s1, t1);
      for (const i of [0, 1, 2, 3]) yield path({ x: out + da * i * LANE, y: sy }, { x: out + da * i * LANE, y: ty });
    } else {
      const mid = (s1 + t1) / 2;
      for (const x of [mid, mid - LANE, mid + LANE, mid - 2 * LANE, mid + 2 * LANE, s1, t1]) if ((x - s1) * da >= 0 && (t1 - x) * da >= 0) yield path({ x, y: sy }, { x, y: ty });
    }
    const [lo, hi] = [Math.min(s1, t1), Math.max(s1, t1)];
    const levels = near
      .filter((n) => n.x < hi && n.x + n.width > lo)
      .flatMap((n) => [n.y - CLEAR, n.y - CLEAR - LANE, n.y + n.height + CLEAR, n.y + n.height + CLEAR + LANE]);
    const detour = (y: number) => Math.abs(y - sy) + Math.abs(y - ty);
    for (const y of [...new Set(levels)].sort((p, q) => detour(p) - detour(q) || p - q).slice(0, 6))
      for (const i of [0, 1]) {
        const [x1, x2] = [s1 + da * i * LANE, t1 + db * i * LANE];
        yield path({ x: x1, y: sy }, { x: x1, y }, { x: x2, y }, { x: x2, y: ty });
      }
  }
}

/**
 * A right-angled route for every edge whose boxes are both known, that goes round the other boxes and keeps off the
 * other lines, with its label where it covers no box and no other label when there is room. Same input, same output.
 */
export function routeEdges(boxes: ReadonlyMap<string, Box>, edges: readonly { id: string; source: string; target: string; label?: string }[]): Map<string, Route> {
  const all = [...boxes.values()];
  const todo = edges
    .filter((e) => boxes.has(e.source) && boxes.has(e.target))
    .map((e) => {
      const [a, b] = [boxes.get(e.source)!, boxes.get(e.target)!];
      return { ...e, a, b, gap: Math.abs(a.x - b.x) + Math.abs(a.y - b.y) };
    })
    // Short edges first: they have the fewest ways round.
    .sort((p, q) => p.gap - q.gap || (p.id < q.id ? -1 : 1));

  const drawn: { id: string; label: string; ends: string[]; points: Point[]; box: Box; segs: Box[] }[] = [];
  for (const e of todo) {
    const corner = (b: Box) => ({ x: b.x + b.width, y: b.y + b.height });
    // shortcut: only looks 200 beyond the two boxes, so a longer way round is not found and the line crosses a box.
    const area = grow(span([e.a, corner(e.a), e.b, corner(e.b)]), 200);
    const near = all.filter((n) => overlaps(n, area));
    // Shrunk or grown by a hair once, here: the loops below run for every candidate of every edge.
    const solid = near.map((n) => grow(n, -1));
    const lines = drawn
      .filter((d) => overlaps(grow(d.box, 1), area))
      .flatMap((d) => {
        const related = d.ends.includes(e.source) || d.ends.includes(e.target);
        return d.segs.filter((s) => overlaps(grow(s, 1), area)).map((s) => ({ at: grow(s, 2), level: s.width > 0, along: related ? 150 : 400, across: related ? 10 : 40 }));
      });
    // In order of position across the line, so a piece looks only at the few lines within its reach.
    const levels = lines.filter((l) => l.level).sort((p, q) => p.at.y - q.at.y);
    const uprights = lines.filter((l) => !l.level).sort((p, q) => p.at.x - q.at.x);
    let best: Point[] = [];
    let least = Infinity;
    const ways = [...candidates(e.a, e.b, near)].map((points) => {
      const segs = segments(points);
      return { points, segs, base: total(segs.map((s) => s.width + s.height)) + 40 * points.length };
    });
    // Shortest first, so the search stops once length alone costs more than the best way found.
    for (const { points, segs, base } of ways.sort((p, q) => p.base - q.base)) {
      if (base >= least) break;
      let cost = base;
      // Boxes before lines: a line through a box costs most, which rules a way out soonest.
      for (const g of segs) for (const n of solid) if (overlaps(g, n)) cost += 2000;
      for (const g of segs) {
        if (cost >= least) break;
        const level = g.width > 0;
        // Two lines on top of each other read as one; a crossing is only untidy.
        for (let i = firstFrom(levels, (l) => l.at.y + l.at.height > g.y); i < levels.length && levels[i]!.at.y < g.y + g.height; i++)
          if (overlaps(g, levels[i]!.at)) cost += level ? levels[i]!.along : levels[i]!.across;
        for (let i = firstFrom(uprights, (l) => l.at.x + l.at.width > g.x); i < uprights.length && uprights[i]!.at.x < g.x + g.width; i++)
          if (overlaps(g, uprights[i]!.at)) cost += level ? uprights[i]!.across : uprights[i]!.along;
      }
      if (cost < least) [best, least] = [points, cost];
    }
    drawn.push({ id: e.id, label: e.label ?? '', ends: [e.source, e.target], points: best, box: span(best), segs: segments(best) });
  }

  const markers = drawn.flatMap(({ points: p }) =>
    [[p[0]!, p[1]!], [p.at(-1)!, p.at(-2)!]].map(([end, next]) => ({ x: next!.x < end!.x ? end!.x - 30 : end!.x, y: end!.y - 10, width: 30, height: 20 })),
  );
  const out = new Map<string, Route>();
  const labels: Box[] = [];
  for (const d of drawn) {
    const area = grow(d.box, labelWidth(d.label));
    const within = (bs: readonly Box[]) => bs.filter((b) => overlaps(b, area));
    const [near, others, marks] = [within(all), within(labels), within(markers)];
    const lines = within(drawn.filter((l) => l !== d && overlaps(grow(l.box, 1), area)).flatMap((l) => l.segs.map((s) => grow(s, 1))));
    const half = total(d.segs.map((s) => s.width + s.height)) / 2;
    let label = d.points[0]!;
    let least = Infinity;
    let walked = 0;
    for (const [i, s] of d.segs.entries()) {
      const [from, to] = [d.points[i]!, d.points[i + 1]!];
      const size = s.width + s.height;
      for (const f of [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9]) {
        const at = { x: from.x + (to.x - from.x) * f, y: from.y + (to.y - from.y) * f };
        const hits = (bs: readonly Box[]) => bs.filter((b) => overlaps(b, labelBox(at, d.label))).length;
        const cost = 4000 * (hits(near) + hits(others)) + 800 * hits(marks) + 150 * hits(lines) + Math.abs(walked + size * f - half);
        if (cost < least) [label, least] = [at, cost];
      }
      walked += size;
    }
    if (d.label) labels.push(labelBox(label, d.label));
    out.set(d.id, { points: d.points, label });
  }
  return out;
}
