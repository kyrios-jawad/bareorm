import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript, used only by the benchmarks
import { median, percentile, seeded, summarize } from '../../bench/stats.mjs';

const upTo = (n: number) => Float64Array.from({ length: n }, (_, i) => i + 1);

describe('benchmark statistics', () => {
  it('uses the nearest rank', () => {
    expect([50, 95, 99, 100].map((p) => percentile(upTo(100), p))).toEqual([50, 95, 99, 100]);
    expect(percentile(upTo(1), 99)).toBe(1);
    expect(median([9, 1, 5])).toBe(5);
  });

  it('pools slices before taking percentiles', () => {
    const slow = Float64Array.from({ length: 20 }, () => 500);
    expect(summarize([upTo(980), slow])).toMatchObject({ samples: 1000, p50: 500, p99: 970, max: 980 });
  });

  it('leaves out percentiles that too few samples support', () => {
    expect(summarize([upTo(999)])).toMatchObject({ p95: 950, p99: null, p999: null });
    expect(summarize([upTo(10_000)])).toMatchObject({ p99: 9900, p999: 9990 });
    expect(summarize([])).toEqual({ samples: 0, p50: null, p95: null, p99: null, p999: null, max: null });
  });

  it('repeats the same sequence for the same seed', () => {
    const [a, b] = [seeded(7), seeded(7)];
    expect(Array.from({ length: 5 }, a)).toEqual(Array.from({ length: 5 }, b));
  });
});
