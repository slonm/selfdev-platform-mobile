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

/** First and last local day number a chart covers. */
export type Span = [from: number, to: number];

/** The days from the earliest to the latest point, at most the newest `maxDays`; undefined without points. */
export function spanOf(points: Point[], maxDays = MAX_DAYS): Span | undefined {
  if (points.length === 0) return undefined;
  const days = points.map((pt) => dayNumber(pt.t));
  const to = Math.max(...days);
  return [Math.max(Math.min(...days), to - maxDays + 1), to];
}

/**
 * Lays points out left to right in time, one bar per point, with one empty dated cell for each calendar
 * day of `span` that has no point. The first cell of a day carries its date. Series drawn together share
 * one span so their days line up; by default the span is the points' own.
 */
export function layoutDays(points: Point[], span: Span | undefined = spanOf(points)): Cell[] {
  if (!span) return [];
  const [from, to] = span;
  const sorted = points.map((pt) => ({ ...pt, n: dayNumber(pt.t) })).sort((a, b) => a.t - b.t);
  const cells: Cell[] = [];
  for (let n = from; n <= to; n++) {
    const ofDay = sorted.filter((pt) => pt.n === n);
    if (ofDay.length === 0) cells.push({ kind: 'gap', day: n - from, label: dateLabel(n) });
    else ofDay.forEach((pt, i) => cells.push({ kind: 'bar', id: pt.id, v: pt.v, day: n - from, ...(i === 0 ? { label: dateLabel(n) } : {}) }));
  }
  return cells;
}
