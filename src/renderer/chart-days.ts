export type Point = { id: string; t: number; v: number };
export type Cell =
  | { kind: 'bar'; id: string; v: number; day: number; label?: string }
  | { kind: 'gap'; day: number; label: string };

/** Longest stretch of calendar days a chart shows, counted back from its newest point. */
const MAX_DAYS = 90;
const DAY_MS = 86_400_000;

/** Local calendar day number: equal for two instants on the same local date, one apart on neighbouring dates. */
const dayNumber = (t: number) => {
  const d = new Date(t);
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
};
const p2 = (n: number) => String(n).padStart(2, '0');
const dateLabel = (day: number) => {
  const d = new Date(day * DAY_MS);
  return `${p2(d.getUTCDate())}.${p2(d.getUTCMonth() + 1)}`;
};

/**
 * Lays points out left to right in time, one bar per point, with one empty dated cell for each calendar
 * day that has no point between the first and the last. The first cell of a day carries its date. Only
 * the newest MAX_DAYS days are kept.
 */
export function layoutDays(points: Point[]): Cell[] {
  if (points.length === 0) return [];
  const sorted = points.map((pt) => ({ ...pt, n: dayNumber(pt.t) })).sort((a, b) => a.t - b.t);
  const last = sorted[sorted.length - 1]!.n;
  const kept = sorted.filter((pt) => pt.n > last - MAX_DAYS);
  const first = kept[0]!.n;
  const cells: Cell[] = [];
  for (let n = first; n <= last; n++) {
    const ofDay = kept.filter((pt) => pt.n === n);
    if (ofDay.length === 0) cells.push({ kind: 'gap', day: n - first, label: dateLabel(n) });
    else ofDay.forEach((pt, i) => cells.push({ kind: 'bar', id: pt.id, v: pt.v, day: n - first, ...(i === 0 ? { label: dateLabel(n) } : {}) }));
  }
  return cells;
}
