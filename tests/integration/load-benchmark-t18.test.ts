import { describe, expect, it } from 'vitest';
import { runLoadBenchmark } from '../../scripts/load-test-t18.mjs';

describe('T18 Concurrent load & SQLite contention benchmark (CI profile)', () => {
  it('handles 25 concurrent attendants and 500 mixed API events with zero 5xx errors and P95 < 200ms', async () => {
    const report = await runLoadBenchmark({ attendants: 25, events: 500 });
    expect(report.events).toBe(500);
    expect(report.serverErrors).toBe(0);
    expect(report.p95Ms).toBeLessThan(200);
    expect(report.sloPassed).toBe(true);
  }, 30_000);
});
