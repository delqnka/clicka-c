import type { OccupiedSlot } from './types';

const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 800;
const ATTEMPT_TIMEOUT_MS = 10_000;

type RawSlot = { time?: string; duration?: number; quantity?: number; blocksAll?: boolean };

function normalizeOccupied(raw: RawSlot[]): OccupiedSlot[] {
  return raw
    .map((x) => ({
      time: String(x?.time ?? ''),
      duration: Math.max(5, Number(x?.duration ?? 30) || 30),
      quantity: Math.max(1, Math.round(Number(x?.quantity ?? 1) || 1)),
      ...(x?.blocksAll === true ? { blocksAll: true } : {}),
    }))
    .filter((x) => x.time.length >= 4);
}

/**
 * Loads the occupied slots for a day. Throws when they could not be loaded, so
 * a failure is never mistaken for "nothing is booked". Network errors and 5xx
 * get one more try; 4xx (including 429) do not.
 */
export async function fetchOccupiedSlots(
  url: string,
  init: { headers?: Record<string, string>; signal?: AbortSignal; retryDelayMs?: number } = {},
): Promise<OccupiedSlot[]> {
  const { headers, signal, retryDelayMs = RETRY_DELAY_MS } = init;
  for (let attempt = 1; ; attempt++) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    signal?.addEventListener('abort', abort);
    const timer = setTimeout(abort, ATTEMPT_TIMEOUT_MS);
    let retryable = true;
    try {
      const res = await fetch(url, { cache: 'no-store', headers, signal: controller.signal });
      if (!res.ok) {
        retryable = res.status >= 500;
        throw new Error(`Slots request failed: ${res.status}`);
      }
      const data = (await res.json()) as { occupied?: RawSlot[] };
      if (!Array.isArray(data?.occupied)) throw new Error('Slots response has no occupied list');
      return normalizeOccupied(data.occupied);
    } catch (err) {
      if (signal?.aborted || !retryable || attempt >= MAX_ATTEMPTS) throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
  }
}
