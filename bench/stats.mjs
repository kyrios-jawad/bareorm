/** Nearest-rank percentile of an ascending list: the smallest value that at least `p` percent do not exceed. */
export const percentile = (sorted, p) => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];

export const median = (list) => percentile(Float64Array.from(list).sort(), 50);

/** A percentile needs ten samples above it, or a single slow query would decide the figure. */
const enough = (count, p) => count >= Math.round(1000 / (100 - p));

/** Latency summary in milliseconds. A percentile without enough samples behind it is null. */
export function summarize(chunks) {
  const all = new Float64Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  all.sort();
  const round = (ms) => Number(ms.toPrecision(3));
  const pick = (p) => (enough(all.length, p) ? round(percentile(all, p)) : null);
  return { samples: all.length, p50: pick(50), p95: pick(95), p99: pick(99), p999: pick(99.9), max: all.length ? round(all.at(-1)) : null };
}

/** Small seeded generator (mulberry32), so every client gets the same requests at the same moments. */
export function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
