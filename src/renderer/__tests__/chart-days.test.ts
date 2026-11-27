import { layoutDays, type Point } from '../chart-days';

/** A point on 20 October 2026 plus `d` days, at hour `h` local time. */
const p = (id: string, d: number, v: number, h = 12): Point => ({ id, t: new Date(2026, 9, 20 + d, h).getTime(), v });

describe('layoutDays', () => {
  it('has nothing to lay out without points', () => {
    expect(layoutDays([])).toEqual([]);
  });

  it('gives each point a bar and labels the first bar of each day with its date', () => {
    const cells = layoutDays([p('a', 0, 1), p('b', 1, 2)]);

    expect(cells).toEqual([
      { kind: 'bar', id: 'a', v: 1, day: 0, label: '20.10' },
      { kind: 'bar', id: 'b', v: 2, day: 1, label: '21.10' },
    ]);
  });

  it('puts one empty cell, dated, for every day without a point between the first and the last', () => {
    const cells = layoutDays([p('a', 0, 1), p('b', 3, 2)]);

    expect(cells.map((c) => [c.kind, c.day, c.label])).toEqual([
      ['bar', 0, '20.10'],
      ['gap', 1, '21.10'],
      ['gap', 2, '22.10'],
      ['bar', 3, '23.10'],
    ]);
  });

  it('keeps several points of one day side by side and labels only the first', () => {
    const cells = layoutDays([p('a', 0, 1, 8), p('b', 0, 2, 9), p('c', 1, 3)]);

    expect(cells.map((c) => [c.kind === 'bar' ? c.id : 'gap', c.day, c.label])).toEqual([
      ['a', 0, '20.10'],
      ['b', 0, undefined],
      ['c', 1, '21.10'],
    ]);
  });

  it('orders points by time whatever the order given', () => {
    const cells = layoutDays([p('late', 2, 2), p('early', 0, 1)]);

    expect(cells.map((c) => (c.kind === 'bar' ? c.id : 'gap'))).toEqual(['early', 'gap', 'late']);
  });

  it('counts calendar days across the end of a month, not 24-hour steps', () => {
    const cells = layoutDays([p('a', 10, 1), p('b', 12, 2)]);

    expect(cells.map((c) => c.label)).toEqual(['30.10', '31.10', '01.11']);
  });

  it('shows only the last 90 days that the data spans', () => {
    const cells = layoutDays([p('old', 0, 1), p('mid', 50, 2), p('new', 100, 3)]);

    expect(cells[0]).toMatchObject({ kind: 'bar', id: 'mid' });
    expect(cells.at(-1)).toMatchObject({ kind: 'bar', id: 'new' });
    expect(cells).toHaveLength(51);
  });
});
