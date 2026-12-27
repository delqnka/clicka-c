import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@neondatabase/serverless', () => ({ neon: () => query }));

import { sql } from '@/lib/db';

const computeDown = () =>
  Object.assign(new Error("Server error (HTTP status 500): Couldn't connect to compute node"), { 'neon:retryable': true });

describe('sql retry', () => {
  beforeEach(() => {
    vi.stubEnv('DATABASE_URL', 'postgres://test');
    vi.useFakeTimers();
    query.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  async function run() {
    const result = sql`SELECT 1`.then((rows) => ({ rows }), (error) => ({ error }));
    await vi.runAllTimersAsync();
    return result;
  }

  it('recovers when the compute node comes back on the fifth attempt', async () => {
    for (let i = 0; i < 4; i++) query.mockRejectedValueOnce(computeDown());
    query.mockResolvedValueOnce([{ ok: 1 }]);
    expect(await run()).toEqual({ rows: [{ ok: 1 }] });
  });

  it('gives up after five attempts', async () => {
    query.mockImplementation(async () => { throw computeDown(); });
    expect(await run()).toHaveProperty('error');
    expect(query).toHaveBeenCalledTimes(5);
  });

  it('keeps three attempts for errors that may follow an applied write', async () => {
    query.mockImplementation(async () => { throw new Error('fetch failed'); });
    expect(await run()).toHaveProperty('error');
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('does not retry ordinary query errors', async () => {
    query.mockImplementation(async () => { throw new Error('syntax error'); });
    expect(await run()).toHaveProperty('error');
    expect(query).toHaveBeenCalledTimes(1);
  });
});
