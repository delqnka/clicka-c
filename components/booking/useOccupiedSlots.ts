'use client';

import { useCallback, useEffect, useState } from 'react';
import { fetchOccupiedSlots } from './occupied-slots';
import type { OccupiedSlot, SlotsStatus } from './types';

const AUTO_RETRY_STEP_MS = 4_000;
const AUTO_RETRY_MAX_MS = 30_000;

/**
 * Occupied slots per cache key (a date, optionally scoped to a staff member).
 * `slotsStatus` describes the current key only; days already loaded stay
 * 'ready' while they refresh, even if that refresh fails. A failed day keeps
 * retrying in the background, less and less often, until it loads.
 */
export function useOccupiedSlots({
  cacheKey,
  url,
  headers,
}: {
  /** Empty while no date is selected. */
  cacheKey: string;
  url: string;
  headers?: Record<string, string>;
}) {
  const [occupiedByDate, setOccupiedByDate] = useState<Record<string, OccupiedSlot[]>>({});
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (!cacheKey) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const load = () => fetchOccupiedSlots(url, { headers, signal: controller.signal })
      .then((slots) => {
        if (controller.signal.aborted) return;
        setOccupiedByDate((prev) => ({ ...prev, [cacheKey]: slots }));
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setFailedKey(cacheKey);
        failures += 1;
        timer = setTimeout(load, Math.min(AUTO_RETRY_STEP_MS * failures, AUTO_RETRY_MAX_MS));
      });
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [cacheKey, url, headers, retryCount]);

  const slotsStatus: SlotsStatus =
    !cacheKey || occupiedByDate[cacheKey] ? 'ready' : failedKey === cacheKey ? 'error' : 'loading';
  const retrySlots = useCallback(() => {
    setFailedKey(null);
    setRetryCount((n) => n + 1);
  }, []);

  return { occupiedByDate, setOccupiedByDate, slotsStatus, retrySlots };
}
