import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchOccupiedSlots } from '@/components/booking/occupied-slots';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function stubFetch(...responses: Array<() => Response>) {
  const mock = vi.fn(async () => (responses.length > 1 ? responses.shift()! : responses[0]!)());
  vi.stubGlobal('fetch', mock);
  return mock;
}

afterEach(() => vi.unstubAllGlobals());

describe('fetchOccupiedSlots', () => {
  it('returns normalized slots', async () => {
    stubFetch(() => json({ occupied: [{ time: '10:00', duration: 50 }, { time: '', duration: 5 }] }));
    expect(await fetchOccupiedSlots('/x')).toEqual([{ time: '10:00', duration: 50, quantity: 1 }]);
  });

  it('retries once after a server error', async () => {
    const mock = stubFetch(() => json({}, 500), () => json({ occupied: [] }));
    expect(await fetchOccupiedSlots('/x', { retryDelayMs: 0 })).toEqual([]);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('throws instead of reporting an empty day when the server keeps failing', async () => {
    stubFetch(() => new Response('Internal Server Error', { status: 500 }));
    await expect(fetchOccupiedSlots('/x', { retryDelayMs: 0 })).rejects.toThrow();
  });

  it('does not retry when rate limited', async () => {
    const mock = stubFetch(() => json({ error: 'x' }, 429));
    await expect(fetchOccupiedSlots('/x', { retryDelayMs: 0 })).rejects.toThrow();
    expect(mock).toHaveBeenCalledTimes(1);
  });
});
