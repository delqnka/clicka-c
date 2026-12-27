import 'server-only';

import { neon, type NeonQueryFunction } from '@neondatabase/serverless';

let rawSql: ReturnType<typeof neon> | null = null;

function getDb(): ReturnType<typeof neon> {
  if (!rawSql) {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL не е зададена');
    }
    rawSql = neon(process.env.DATABASE_URL);
  }
  return rawSql;
}

// Waits between attempts. Neon marks an error `neon:retryable` when the query
// never reached the database (e.g. "Couldn't connect to compute node"), so those
// get a longer window. Other connection errors may hit after a write was
// already applied, so they keep the short one.
const SAFE_RETRY_DELAYS_MS = [150, 300, 700, 1200];
const RETRY_DELAYS_MS = [150, 300];

function isNeonRetryable(err: unknown): boolean {
  return Boolean(err) && typeof err === 'object' && (err as Record<string, unknown>)['neon:retryable'] === true;
}

function isRetryable(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as Record<string, unknown>;
  if (isNeonRetryable(err)) return true;
  const msg = typeof e.message === 'string' ? e.message.toLowerCase() : '';
  return (
    msg.includes('control plane request failed') ||
    msg.includes('connection closed') ||
    msg.includes('connection terminated') ||
    msg.includes('fetch failed')
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      const delays = isNeonRetryable(err) ? SAFE_RETRY_DELAYS_MS : RETRY_DELAYS_MS;
      const delay = delays[attempt];
      if (delay === undefined || !isRetryable(err)) throw err;
      await sleep(delay);
    }
  }
}

export const sql = ((strings: TemplateStringsArray, ...values: unknown[]) =>
  withRetry(() =>
    (getDb() as unknown as (s: TemplateStringsArray, ...v: unknown[]) => Promise<unknown[]>)(
      strings,
      ...values,
    ),
  )) as unknown as NeonQueryFunction<false, false>;

export async function sqlTransaction<T extends unknown[] = unknown[][]>(
  run: (txn: NeonQueryFunction<false, false>) => unknown[],
  opts?: { isolationMode?: 'ReadUncommitted' | 'ReadCommitted' | 'RepeatableRead' | 'Serializable' },
): Promise<T> {
  const db = getDb() as ReturnType<typeof neon> & {
    transaction: (
      run: (txn: NeonQueryFunction<false, false>) => unknown[],
      opts?: { isolationMode?: 'ReadUncommitted' | 'ReadCommitted' | 'RepeatableRead' | 'Serializable' },
    ) => Promise<T>;
  };
  return withRetry(() => db.transaction(run, opts));
}
