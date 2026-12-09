import { describe, expect, it } from 'vitest';

import { getClassSlotsForDateWithOverrides } from '@/lib/class-schedule';

describe('getClassSlotsForDateWithOverrides', () => {
  it('replaces an old one-off occurrence after the recurring trainer has changed', () => {
    const slots = getClassSlotsForDateWithOverrides(
      {
        '4': [
          { start: '08:40', end: '09:30', className: 'Пилатес Реформър', trainer: 'Жени', capacity: 5 },
          { start: '10:00', end: '10:50', className: 'Пилатес Реформър', trainer: 'Жени', capacity: 5 },
          { start: '19:00', end: '19:50', className: 'Stretch Mat', trainer: 'Жени', capacity: 4 },
        ],
      },
      '2026-11-12',
      [
        {
          originalDate: '2026-11-12', originalTime: '08:40', originalClassName: 'Пилатес Реформър', originalTrainer: 'Ива',
          date: '2026-11-12', start: '08:40', end: '09:30', className: 'Пилатес Реформър', trainer: 'Жени', capacity: 5,
        },
        {
          originalDate: '2026-11-12', originalTime: '19:00', originalClassName: 'Stretch Mat', originalTrainer: 'Жени',
          date: '2026-11-12', start: '18:00', end: '18:50', className: 'Stretch Mat', trainer: 'Жени', capacity: 4,
        },
      ],
    );

    expect(slots.map((slot) => `${slot.start}|${slot.trainer}|${slot.className}`)).toEqual([
      '08:40|Жени|Пилатес Реформър',
      '10:00|Жени|Пилатес Реформър',
      '18:00|Жени|Stretch Mat',
    ]);
  });

  // An occurrence that loses its service cannot be matched against a package,
  // so a Reformer package would have had nothing to check against.
  it('inherits the service of the slot an override replaces', () => {
    const [slot] = getClassSlotsForDateWithOverrides(
      { '3': [{ start: '16:00', end: '16:50', serviceId: 'svc-reformer', className: 'Пилатес Реформър', trainer: 'Йоанна', capacity: 5 }] },
      '2026-12-16',
      [{
        originalDate: '2026-12-16', originalTime: '16:00',
        originalClassName: 'Пилатес Реформър', originalTrainer: 'Йоанна',
        date: '2026-12-16', start: '17:00', end: '17:50',
        className: 'Пилатес Реформър', trainer: 'Жени', capacity: 5,
      }],
    );
    expect(slot?.start).toBe('17:00');
    expect(slot?.serviceId).toBe('svc-reformer');
  });

  it('inherits the service when the class is moved to another day', () => {
    const [slot] = getClassSlotsForDateWithOverrides(
      { '3': [{ start: '16:00', end: '16:50', serviceId: 'svc-reformer', className: 'Пилатес Реформър', trainer: 'Йоанна', capacity: 5 }] },
      '2026-12-17',
      [{
        originalDate: '2026-12-16', originalTime: '16:00',
        originalClassName: 'Пилатес Реформър', originalTrainer: 'Йоанна',
        date: '2026-12-17', start: '16:00', end: '16:50',
        className: 'Пилатес Реформър', trainer: 'Йоанна', capacity: 5,
      }],
    );
    expect(slot?.serviceId).toBe('svc-reformer');
  });

  it('does not inherit the service when the class was renamed', () => {
    const [slot] = getClassSlotsForDateWithOverrides(
      { '3': [{ start: '16:00', end: '16:50', serviceId: 'svc-reformer', className: 'Пилатес Реформър', trainer: 'Йоанна', capacity: 5 }] },
      '2026-12-16',
      [{
        originalDate: '2026-12-16', originalTime: '16:00',
        originalClassName: 'Пилатес Реформър', originalTrainer: 'Йоанна',
        date: '2026-12-16', start: '16:00', end: '16:50',
        className: 'Mat Pilates', trainer: 'Йоанна', capacity: 5,
      }],
    );
    expect(slot?.className).toBe('Mat Pilates');
    expect(slot?.serviceId).toBeUndefined();
  });

  it("keeps the override's own service when it carries one", () => {
    const [slot] = getClassSlotsForDateWithOverrides(
      { '3': [{ start: '16:00', end: '16:50', serviceId: 'svc-reformer', className: 'Пилатес Реформър', trainer: 'Йоанна', capacity: 5 }] },
      '2026-12-16',
      [{
        originalDate: '2026-12-16', originalTime: '16:00',
        originalClassName: 'Пилатес Реформър', originalTrainer: 'Йоанна',
        date: '2026-12-16', start: '16:00', end: '16:50',
        serviceId: 'svc-mat', className: 'Mat Pilates', trainer: 'Йоанна', capacity: 5,
      }],
    );
    expect(slot?.serviceId).toBe('svc-mat');
  });
});
