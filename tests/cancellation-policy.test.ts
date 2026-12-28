import { describe, expect, it } from 'vitest';
import {
  evaluateResetBodyCancellationPolicy,
  resetBodyClassType,
} from '@/lib/cancellation-policy';
import { parseSofiaAppointment } from '@/lib/sofia-time';

// Reset Body Lab rules (Dec 2026): Reformer classes 24h, Mat classes 12h.
// In time → credit back / full refund. Late → nothing back. Times are Sofia
// wall-clock; run with TZ=UTC to match the servers.
function cancel(service: string, classDate: string, classTime: string, cancelDate: string, cancelTime: string, paidCents = 0) {
  return evaluateResetBodyCancellationPolicy({
    bookingDatetime: parseSofiaAppointment(classDate, classTime),
    now: parseSofiaAppointment(cancelDate, cancelTime),
    amountPaidCents: paidCents,
    serviceName: service,
  });
}

describe('Reset Body Lab class type', () => {
  it('classifies every RBL service', () => {
    expect(resetBodyClassType('Пилатес Реформър')).toBe('reformer');
    expect(resetBodyClassType('Пилатес Реформър - Начинаещи')).toBe('reformer');
    expect(resetBodyClassType('Mat Pilates')).toBe('mat');
    expect(resetBodyClassType('Strong Mat')).toBe('mat');
    expect(resetBodyClassType('Stretch Mat')).toBe('mat');
  });
});

describe('Reformer: 24-hour window', () => {
  it('restores the credit 24h before', () => {
    const r = cancel('Пилатес Реформър', '2026-12-29', '10:00', '2026-12-28', '10:00');
    expect(r.creditShouldBeRestored).toBe(true);
    expect(r.windowHours).toBe(24);
  });

  it('keeps the credit 23h59m before', () => {
    const r = cancel('Пилатес Реформър', '2026-12-29', '10:00', '2026-12-28', '10:01');
    expect(r.kind).toBe('late');
    expect(r.creditShouldBeRestored).toBe(false);
  });

  it('keeps the credit 12h05m before (the Nadezhda case under the new rules)', () => {
    const r = cancel('Пилатес Реформър', '2026-12-27', '10:00', '2026-12-26', '21:55');
    expect(r.creditShouldBeRestored).toBe(false);
    expect(r.creditMessage()).toContain('24 часа');
  });

  it('applies to the beginners Reformer class too', () => {
    expect(cancel('Пилатес Реформър - Начинаещи', '2026-12-29', '18:00', '2026-12-29', '06:00').kind).toBe('late');
  });
});

describe('Mat: 12-hour window', () => {
  it('restores the credit 12h before', () => {
    const r = cancel('Mat Pilates', '2026-12-29', '18:00', '2026-12-29', '06:00');
    expect(r.creditShouldBeRestored).toBe(true);
    expect(r.windowHours).toBe(12);
  });

  it('keeps the credit 11h59m before', () => {
    expect(cancel('Strong Mat', '2026-12-29', '18:00', '2026-12-29', '06:01').creditShouldBeRestored).toBe(false);
  });

  it('does not depend on the time of day any more', () => {
    // 8h before a 14:00 class: late for Mat, whatever the old afternoon rule said.
    expect(cancel('Stretch Mat', '2026-12-29', '14:00', '2026-12-29', '06:00').kind).toBe('late');
  });
});

describe('money', () => {
  it('refunds a card payment in full when cancelled in time', () => {
    const r = cancel('Mat Pilates', '2026-12-30', '10:00', '2026-12-29', '09:00', 1800);
    expect(r.refundCents).toBe(1800);
    expect(r.keepCents).toBe(0);
  });

  it('refunds nothing on a late cancellation', () => {
    const r = cancel('Пилатес Реформър', '2026-12-30', '10:00', '2026-12-29', '20:00', 1800);
    expect(r.refundCents).toBe(0);
    expect(r.keepCents).toBe(1800);
  });
});
