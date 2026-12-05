import { describe, it, expect } from 'vitest';
import { runPool, runSizedPool } from '../pool.ts';

function delay(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

describe('runPool', () => {
  it('returns results in input order regardless of completion order', async () => {
    const res = await runPool([30, 5, 15, 1], 4, async (ms, i) => {
      await delay(ms);
      return i;
    });
    expect(res).toEqual([0, 1, 2, 3]);
  });

  it('never exceeds the concurrency limit and refills slots as they free up', async () => {
    let inFlight = 0;
    let peak = 0;
    const started: number[] = [];
    await runPool([40, 1, 1, 1, 1], 2, async (ms, i) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      started.push(i);
      await delay(ms);
      inFlight--;
    });
    expect(peak).toBe(2);
    // Items 2..4 run in the free slot while item 0 is still in flight:
    // no batch barrier waiting on the slowest item.
    expect(started).toEqual([0, 1, 2, 3, 4]);
  });

  it('stops scheduling after the first error and rejects with it', async () => {
    const seen: number[] = [];
    await expect(runPool([0, 1, 2, 3, 4, 5], 1, async (_, i) => {
      seen.push(i);
      if (i === 1) throw new Error('boom');
    })).rejects.toThrow('boom');
    expect(seen).toEqual([0, 1]);
  });

  it('handles an empty list', async () => {
    expect(await runPool([], 3, async () => 1)).toEqual([]);
  });

  it('runSizedPool caps concurrency for large items only', async () => {
    let inFlight = 0;
    const peaks = { small: 0, large: 0 };
    const sizes = [1, 1, 1, 1, 1, 1, 100, 100, 100, 100];
    await runSizedPool(sizes, n => n, 50, 6, 2, async (n) => {
      inFlight++;
      const kind = n >= 50 ? 'large' : 'small';
      peaks[kind] = Math.max(peaks[kind], inFlight);
      await delay(5);
      inFlight--;
    });
    expect(peaks).toEqual({ small: 6, large: 2 });
  });
});
