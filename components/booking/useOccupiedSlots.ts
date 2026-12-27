'use client';

import { useCallback, useEffect, useState } from 'react';
import { fetchOccupiedSlots } from './occupied-slots';
import type { OccupiedSlot, SlotsStatus } from './types';

/**
 * Occupied slots per cache key (a date, optionally scoped to a staff member).
 * `slotsStatus` describes the current key only; days already loaded stay
 * 'ready' while they refresh, even if that refresh fails.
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
    setFailedKey(null);
    fetchOccupiedSlots(url, { headers, signal: controller.signal })
      .then((slots) => {
        if (controller.signal.aborted) return;
        setOccupiedByDate((prev) => ({ ...prev, [cacheKey]: slots }));
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailedKey(cacheKey);
      });
    return () => controller.abort();
  }, [cacheKey, url, headers, retryCount]);

  const slotsStatus: SlotsStatus =
    !cacheKey || occupiedByDate[cacheKey] ? 'ready' : failedKey === cacheKey ? 'error' : 'loading';
  const retrySlots = useCallback(() => setRetryCount((n) => n + 1), []);

  return { occupiedByDate, setOccupiedByDate, slotsStatus, retrySlots };
}
