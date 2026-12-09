'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isDateBlockedAllDay, isBlockedForStartTime } from '@/lib/booking-blocks';
import { findClassSlotForBooking, getClassSlotsForDateWithOverrides, normalizeTrainerName } from '@/lib/class-schedule';
import { trackBookingStarted, trackBookingCompleted } from '@/lib/tracking-events';
import { useT } from '@/lib/i18n-react';
import type {
  BookingOpenOptions,
  UseBookingFlowOptions,
  UseBookingFlowReturn,
  BookingServiceItem,
  BookingSuccessDetails,
  OccupiedSlot,
  PublicStaffMember,
  BookingCompanion,
  ActivePackageLookup,
} from './types';

const DAY_KEYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const VIRTUAL_STAFF_PREFIX = 'trainer:';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function toLocalISODate(d: Date): string {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().split('T')[0]!;
}

function timeToMinutes(value: string): number | null {
  const match = String(value ?? '').match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function isTooSoonStartTimeForToday(date: string, time: string): boolean {
  const now = new Date();
  if (date !== toLocalISODate(now)) return false;
  const slotStart = timeToMinutes(time);
  if (slotStart == null) return false;
  const minimumStart = now.getHours() * 60 + now.getMinutes() + 120;
  return slotStart < minimumStart;
}

function isVirtualStaffId(id: string | null): boolean {
  return Boolean(id?.startsWith(VIRTUAL_STAFF_PREFIX));
}

function virtualStaffId(name: string): string {
  return `${VIRTUAL_STAFF_PREFIX}${name}`;
}

function normalizeServiceId(value: unknown): string {
  return String(value ?? '').trim().toLocaleLowerCase('bg-BG');
}

function serviceMatchesClassSlot(serviceId: string | undefined, slotServiceId: string | undefined): boolean {
  const requested = normalizeServiceId(serviceId);
  const slotId = normalizeServiceId(slotServiceId);
  if (!slotId) return true;
  if (!requested) return false;
  return requested === slotId || requested.startsWith(`${slotId}::`);
}

export function useBookingFlow({
  slug,
  openingHours,
  bookingBlocks,
  classSchedule,
  classScheduleOverrides,
  slotIntervalMin,
  bookingAdvanceDays,
  bookingServices,
  onlinePaymentsEnabled = false,
  engineUrl = '',
  apiKey,
  successUrl,
  cancelUrl,
  locale = 'bg-BG',
  onEvent,
}: UseBookingFlowOptions): UseBookingFlowReturn {
  const t = useT();
  const api = engineUrl.replace(/\/$/, '');
  const slugPath = `/api/public/v1/salons/${encodeURIComponent(slug)}`;
  const requestHeaders = useMemo(
    () => ({
      'Content-Type': 'application/json',
      ...(apiKey ? { 'X-API-Key': apiKey } : {}),
    }),
    [apiKey],
  );

  // ── Modal visibility ─────────────────────────────────────────────────
  const [bookingOpen, setBookingOpen] = useState(false);
  const [lockedService, setLockedService] = useState(false);

  // ── Service selection ────────────────────────────────────────────────
  const [selectedServiceIdxs, setSelectedServiceIdxs] = useState<number[]>([]);

  // ── Date / time ──────────────────────────────────────────────────────
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedTime, setSelectedTime] = useState('');
  const [bookingQuantity, setBookingQuantityState] = useState(1);
  const [occupiedByDate, setOccupiedByDate] = useState<Record<string, OccupiedSlot[]>>({});
  const [minDate, setMinDate] = useState('');
  const [maxDate, setMaxDate] = useState('');

  // ── Contact fields ───────────────────────────────────────────────────
  const [clientName, setClientName] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [clientEmail, setClientEmail] = useState('');
  // Kept internally for backward-compatible embedding APIs; the default modal
  // no longer renders a notes field.
  const [notes, setNotes] = useState('');
  // Do not silently assume a payment path. The client must explicitly choose
  // whether this reservation uses an active package.
  const [usePackage, setUsePackage] = useState<boolean | null>(null);
  const [packageLookup, setPackageLookup] = useState<ActivePackageLookup>({ status: 'idle', package: null });
  const [companions, setCompanions] = useState<BookingCompanion[]>([]);
  const [companionLookups, setCompanionLookups] = useState<ActivePackageLookup[]>([]);
  const [payOnline, setPayOnline] = useState(false);

  // ── Staff (TEAM plan) ────────────────────────────────────────────────
  const [staffMembers, setStaffMembers] = useState<PublicStaffMember[]>([]);
  const [selectedStaffMemberId, setSelectedStaffMemberIdState] = useState<string | null>(null);
  const [classTrainerFilterName, setClassTrainerFilterName] = useState<string | null>(null);
  const staffFetchedRef = useRef(false);

  const derivedClassStaffMembers = useMemo<PublicStaffMember[]>(() => {
    const names = new Map<string, string>();
    for (const slots of Object.values(classSchedule ?? {})) {
      for (const slot of slots) {
        const normalized = normalizeTrainerName(slot.trainer);
        if (normalized && !names.has(normalized)) names.set(normalized, slot.trainer.trim());
      }
    }
    return Array.from(names.values()).map((name) => ({
      id: virtualStaffId(name),
      name,
      slug: normalizeTrainerName(name).replace(/\s+/g, '-'),
      bio: null,
      avatarUrl: null,
      serviceIds: [],
    }));
  }, [classSchedule]);

  const effectiveStaffMembers = staffMembers.length > 0 ? staffMembers : derivedClassStaffMembers;
  const selectedStaffMember = effectiveStaffMembers.find((member) => member.id === selectedStaffMemberId) ?? null;

  // ── Submission ───────────────────────────────────────────────────────
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [bookingError, setBookingError] = useState('');
  const [bookingSuccess, setBookingSuccess] = useState('');
  const [bookingSuccessDetails, setBookingSuccessDetails] = useState<BookingSuccessDetails | null>(null);

  // ── Compute min/max dates on mount ──────────────────────────────────
  useEffect(() => {
    const today = new Date();
    setMinDate(toLocalISODate(today));
    const max = new Date(today);
    max.setDate(today.getDate() + Math.max(1, bookingAdvanceDays));
    setMaxDate(toLocalISODate(max));
  }, [bookingAdvanceDays]);

  // ── Fetch staff members once when modal first opens ──────────────────
  useEffect(() => {
    if (!bookingOpen || staffFetchedRef.current) return;
    staffFetchedRef.current = true;
    fetch(`${api}${slugPath}/staff`, {
      cache: 'no-store',
      headers: requestHeaders,
    })
      .then((r) => r.json())
      .then((d: { staff?: PublicStaffMember[] }) => {
        if (Array.isArray(d.staff)) setStaffMembers(d.staff);
      })
      .catch(() => {});
  }, [api, bookingOpen, requestHeaders, slugPath]);

  // ── Fetch occupied slots whenever date or staff changes ──────────────
  useEffect(() => {
    if (!selectedDate) return;
    let cancelled = false;
    const staffParam = selectedStaffMemberId && !isVirtualStaffId(selectedStaffMemberId)
      ? `&staffMemberId=${encodeURIComponent(selectedStaffMemberId)}`
      : '';
    fetch(
      `${api}${slugPath}/slots?date=${encodeURIComponent(selectedDate)}${staffParam}`,
      { cache: 'no-store', headers: requestHeaders },
    )
      .then((r) => r.json())
      .then((d: { occupied?: Array<{ time?: string; duration?: number; quantity?: number; blocksAll?: boolean }> }) => {
        if (cancelled || !Array.isArray(d.occupied)) return;
        const slots: OccupiedSlot[] = d.occupied
          .map((x) => ({
            time: String(x?.time ?? ''),
            duration: Math.max(5, Number(x?.duration ?? 30) || 30),
            quantity: Math.max(1, Math.round(Number(x?.quantity ?? 1) || 1)),
            ...(x?.blocksAll === true ? { blocksAll: true } : {}),
          }))
          .filter((x) => x.time.length >= 4);
        const cacheKey = selectedStaffMemberId
          ? `${selectedDate}:${selectedStaffMemberId}`
          : selectedDate;
        if (!cancelled) setOccupiedByDate((prev) => ({ ...prev, [cacheKey]: slots }));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [api, requestHeaders, selectedDate, selectedStaffMemberId, slugPath]);

  // ── Derived: selected service objects ────────────────────────────────
  const selectedServices = useMemo<BookingServiceItem[]>(
    () =>
      selectedServiceIdxs
        .map((i) => bookingServices[i])
        .filter((s): s is BookingServiceItem => Boolean(s)),
    [selectedServiceIdxs, bookingServices],
  );

  const totalDuration = useMemo(
    () => selectedServices.reduce((sum, s) => sum + (Number(s.duration) || 0), 0),
    [selectedServices],
  );

  const baseTotalPrice = useMemo(
    () => selectedServices.reduce((sum, s) => sum + (Number(s.price) || 0), 0),
    [selectedServices],
  );

  const selectedCapacity = useMemo(() => {
    const classSlot = selectedDate && selectedTime
      ? findClassSlotForBooking(
          classSchedule ?? {},
          selectedDate,
          selectedTime,
          selectedStaffMember?.name ?? null,
        )
      : null;
    const overrideClassSlot = selectedDate && selectedTime
      ? findClassSlotForBooking(
          { [String(new Date(`${selectedDate}T12:00:00`).getDay())]: getClassSlotsForDateWithOverrides(classSchedule ?? {}, selectedDate, classScheduleOverrides ?? []) },
          selectedDate,
          selectedTime,
          selectedStaffMember?.name ?? null,
        )
      : null;
    if (overrideClassSlot) return overrideClassSlot.capacity;
    if (classSlot) return classSlot.capacity;
    if (selectedServices.length === 0) return 1;
    return Math.max(
      1,
      Math.min(...selectedServices.map((s) => Math.max(1, Math.round(Number(s.capacity ?? 1) || 1)))),
    );
  }, [classSchedule, classScheduleOverrides, selectedDate, selectedServices, selectedStaffMember, selectedTime]);

  const usedQuantityForSlot = useCallback((
    date: string,
    time: string,
    durationMin: number,
    capacityForBlocks = selectedCapacity,
    staffMemberId = selectedStaffMemberId,
  ): number | null => {
    if (!date || !time) return null;
    const cacheKey = staffMemberId
      ? `${date}:${staffMemberId}`
      : date;
    const occupied = occupiedByDate[cacheKey] ?? (staffMemberId ? occupiedByDate[date] : undefined);
    if (!occupied) return null;
    const [hh = 0, mm = 0] = time.split(':').map(Number);
    const start = hh * 60 + mm;
    const end = start + Math.max(5, durationMin || 30);
    let used = 0;
    for (const booking of occupied) {
      const [bh = 0, bm = 0] = booking.time.split(':').map(Number);
      const bookingStart = bh * 60 + bm;
      const bookingEnd = bookingStart + Math.max(5, booking.duration);
      if (bookingStart < end && bookingEnd > start) {
        if (booking.blocksAll === true) return capacityForBlocks;
        used += Math.max(1, Math.round(Number(booking.quantity ?? 1) || 1));
      }
    }
    return used;
  }, [occupiedByDate, selectedCapacity, selectedStaffMemberId]);

  const getRemainingCapacityForSlot = useCallback((
    date: string,
    time: string,
    durationMin: number,
    capacity: number,
    staffMemberId?: string | null,
  ): number | null => {
    const normalizedCapacity = Math.max(1, Math.round(Number(capacity) || 1));
    const used = usedQuantityForSlot(date, time, durationMin, normalizedCapacity, staffMemberId ?? null);
    if (used == null) return null;
    return Math.max(0, normalizedCapacity - used);
  }, [usedQuantityForSlot]);

  const selectedTimeRemaining = useMemo(() => {
    if (!selectedDate || !selectedTime || selectedServices.length === 0) return null;
    const used = usedQuantityForSlot(selectedDate, selectedTime, totalDuration || 30);
    if (used == null) return null;
    return Math.max(0, selectedCapacity - used);
  }, [selectedCapacity, selectedDate, selectedServices.length, selectedTime, totalDuration, usedQuantityForSlot]);

  const totalPrice = useMemo(
    () => baseTotalPrice * Math.max(1, bookingQuantity),
    [baseTotalPrice, bookingQuantity],
  );

  const setBookingQuantity = useCallback((value: number) => {
    const max = selectedTimeRemaining ?? selectedCapacity;
    setBookingQuantityState(Math.max(1, Math.min(Math.max(1, max), Math.round(Number(value) || 1))));
  }, [selectedCapacity, selectedTimeRemaining]);

  // Never consume a credit while merely filling in the form. This only looks
  // up a matching package, then the normal booking endpoint consumes it after
  // a successful reservation is created.
  useEffect(() => {
    const normalizedName = clientName.trim();
    const normalizedEmail = clientEmail.trim().toLowerCase();
    const phoneDigits = clientPhone.replace(/\D/g, '');
    const hasValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail);
    const canLookUp = bookingOpen && normalizedName.length >= 2 && (phoneDigits.length >= 7 || hasValidEmail);
    // Tell the server which class this is, so a package that does not cover it
    // is not announced as a credit. Only with a single service is the answer
    // unambiguous; otherwise fall back to the unfiltered lookup.
    const packageServiceId = selectedServices.length === 1 ? String(selectedServices[0]?.id ?? '') : '';

    if (!canLookUp) {
      setPackageLookup({ status: 'idle', package: null });
      setUsePackage(null);
      return;
    }

    const controller = new AbortController();
    setPackageLookup({ status: 'checking', package: null });
    setUsePackage(null);
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`${api}${slugPath}/package-status`, {
          method: 'POST',
          headers: requestHeaders,
          signal: controller.signal,
          body: JSON.stringify({
            clientName: normalizedName,
            clientPhone: clientPhone.trim(),
            clientEmail: normalizedEmail,
            serviceId: packageServiceId,
          }),
        });
        if (!response.ok) throw new Error('Package lookup failed');
        const result = (await response.json()) as {
          package?: ActivePackageLookup['package'];
          exhaustedPackage?: { packageName: string; totalSessions: number; expiresAt: string } | null;
          uncoveredPackage?: ActivePackageLookup['package'];
        };
        if (controller.signal.aborted) return;
        if (result.package) {
          setPackageLookup({ status: 'found', package: result.package });
          setUsePackage(true);
        } else if (result.uncoveredPackage) {
          // Credits exist but not for this class: the booking is paid normally.
          setPackageLookup({ status: 'uncovered', package: result.uncoveredPackage });
          setUsePackage(false);
        } else if (result.exhaustedPackage) {
          setPackageLookup({
            status: 'exhausted',
            package: {
              packageName: result.exhaustedPackage.packageName,
              totalSessions: result.exhaustedPackage.totalSessions,
              usedSessions: result.exhaustedPackage.totalSessions,
              remainingSessions: 0,
              expiresAt: result.exhaustedPackage.expiresAt,
            },
          });
          setUsePackage(false);
        } else {
          setPackageLookup({ status: 'not_found', package: null });
          setUsePackage(false);
        }
      } catch {
        if (!controller.signal.aborted) {
          setPackageLookup({ status: 'error', package: null });
          setUsePackage(null);
        }
      }
    }, 450);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // selectedServices is memoized, so this re-checks when the chosen class
    // changes — a package may cover one class but not the next.
  }, [api, bookingOpen, clientEmail, clientName, clientPhone, requestHeaders, slugPath, selectedServices]);

  // Detect each companion's own active package (friends booked in the same
  // slot). Display only — the server independently applies each participant's
  // package by phone, so this never decides whether a credit is used.
  useEffect(() => {
    if (!bookingOpen) { setCompanionLookups([]); return; }
    const controllers = companions.map(() => new AbortController());
    const timers: number[] = [];
    companions.forEach((person, index) => {
      const name = person.name.trim();
      const email = person.email.trim().toLowerCase();
      const phoneDigits = person.phone.replace(/\D/g, '');
      const hasValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
      const setAt = (value: ActivePackageLookup) =>
        setCompanionLookups((prev) => {
          const next = prev.slice(0, companions.length);
          next[index] = value;
          return next;
        });
      if (!(name.length >= 2 && (phoneDigits.length >= 7 || hasValidEmail))) {
        setAt({ status: 'idle', package: null });
        return;
      }
      setAt({ status: 'checking', package: null });
      const timer = window.setTimeout(async () => {
        try {
          const response = await fetch(`${api}${slugPath}/package-status`, {
            method: 'POST', headers: requestHeaders, signal: controllers[index].signal,
            body: JSON.stringify({
              clientName: name,
              clientPhone: person.phone.trim(),
              clientEmail: email,
              serviceId: selectedServices.length === 1 ? String(selectedServices[0]?.id ?? '') : '',
            }),
          });
          if (!response.ok) throw new Error('Companion package lookup failed');
          const result = (await response.json()) as {
            package?: ActivePackageLookup['package'];
            uncoveredPackage?: ActivePackageLookup['package'];
          };
          if (controllers[index].signal.aborted) return;
          if (result.package) setAt({ status: 'found', package: result.package });
          else if (result.uncoveredPackage) setAt({ status: 'uncovered', package: result.uncoveredPackage });
          else setAt({ status: 'not_found', package: null });
        } catch {
          if (!controllers[index].signal.aborted) setAt({ status: 'error', package: null });
        }
      }, 450);
      timers.push(timer);
    });
    return () => {
      timers.forEach((t) => window.clearTimeout(t));
      controllers.forEach((c) => c.abort());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, bookingOpen, requestHeaders, slugPath, companions.map((c) => `${c.name}|${c.phone}|${c.email}`).join('~')]);

  useEffect(() => {
    setCompanions((current) => {
      const needed = Math.max(0, bookingQuantity - 1);
      if (current.length === needed) return current;
      return Array.from({ length: needed }, (_, index) => current[index] ?? { name: '', phone: '', email: '', usePackage: null });
    });
  }, [bookingQuantity]);

  useEffect(() => {
    const max = selectedTimeRemaining ?? selectedCapacity;
    setBookingQuantityState((current) => Math.max(1, Math.min(Math.max(1, max), current)));
  }, [selectedCapacity, selectedTimeRemaining]);

  // ── Slot calculation ─────────────────────────────────────────────────
  const slotsForDate = useCallback(
    (date: string, durationMin: number): string[] | 'closed' | null => {
      if (!date) return null;
      const dayKey = DAY_KEYS[new Date(`${date}T12:00:00`).getDay()];
      const h = openingHours[dayKey] as { open?: string; close?: string } | null | undefined;
      if (!h?.open || !h?.close) return 'closed';
      if (isDateBlockedAllDay(bookingBlocks, date)) return 'closed';

      const dur = Math.max(5, durationMin || 30);
      const cacheKey = selectedStaffMemberId
        ? `${date}:${selectedStaffMemberId}`
        : date;
      const occupied = occupiedByDate[cacheKey] ?? [];
      const selectedStaffName = selectedStaffMember?.name ?? null;
      const classSlots = getClassSlotsForDateWithOverrides(classSchedule ?? {}, date, classScheduleOverrides ?? []);
      const selectedServiceIds = selectedServices.map((service) => service.id).filter(Boolean);

      if (classSlots.length > 0) {
        const trainerName = normalizeTrainerName(selectedStaffName);
        const slots: string[] = [];
        for (const classSlot of classSlots) {
          if (trainerName && normalizeTrainerName(classSlot.trainer) !== trainerName) continue;
          if (!selectedStaffMemberId && classSlot.trainer) continue;
          if (classSlot.serviceId && !selectedServiceIds.some((serviceId) => serviceMatchesClassSlot(serviceId, classSlot.serviceId))) continue;
          if (isTooSoonStartTimeForToday(date, classSlot.start)) continue;
          const [slotHour = 0, slotMinute = 0] = classSlot.start.split(':').map(Number);
          const t = slotHour * 60 + slotMinute;
          const slotEnd = t + dur;
          const overlappingBookings = occupied.filter(({ time, duration: d }) => {
            const [bh = 0, bm = 0] = time.split(':').map(Number);
            const existStart = bh * 60 + bm;
            const existEnd = existStart + Math.max(5, d);
            return existStart < slotEnd && existEnd > t;
          });
          const blocksAll = overlappingBookings.some((booking) => booking.blocksAll === true);
          const usedQuantity = overlappingBookings.reduce(
            (sum, booking) => sum + Math.max(1, Math.round(Number(booking.quantity ?? 1) || 1)),
            0,
          );
          if (!blocksAll && usedQuantity < classSlot.capacity && !isBlockedForStartTime(bookingBlocks, date, classSlot.start, dur)) {
            slots.push(classSlot.start);
          }
        }
        return slots;
      }

      const [oh = 0, om = 0] = h.open.split(':').map(Number);
      const [ch = 0, cm = 0] = h.close.split(':').map(Number);
      const start = oh * 60 + om;
      const latestStart = ch * 60 + cm - dur;
      const slots: string[] = [];

      for (let t = start; t <= latestStart; t += slotIntervalMin) {
        const slot = `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
        if (isTooSoonStartTimeForToday(date, slot)) continue;
        const slotEnd = t + dur;
        const overlappingBookings = occupied.filter(({ time, duration: d }) => {
          const [bh = 0, bm = 0] = time.split(':').map(Number);
          const existStart = bh * 60 + bm;
          const existEnd = existStart + Math.max(5, d);
          return existStart < slotEnd && existEnd > t;
        });
        const blocksAll = overlappingBookings.some((booking) => booking.blocksAll === true);
        const usedQuantity = overlappingBookings.reduce(
          (sum, booking) => sum + Math.max(1, Math.round(Number(booking.quantity ?? 1) || 1)),
          0,
        );
        const capacityFull = usedQuantity >= selectedCapacity;
        if (!blocksAll && !capacityFull && !isBlockedForStartTime(bookingBlocks, date, slot, dur)) {
          slots.push(slot);
        }
      }
      return slots;
    },
    [openingHours, bookingBlocks, classSchedule, classScheduleOverrides, occupiedByDate, selectedCapacity, selectedServices, selectedStaffMember, selectedStaffMemberId, slotIntervalMin],
  );

  const timeSlots = useMemo<string[] | 'closed' | null>(
    () =>
      selectedServiceIdxs.length === 0
        ? null
        : slotsForDate(selectedDate, totalDuration || 30),
    [selectedServiceIdxs.length, slotsForDate, selectedDate, totalDuration],
  );

  // ── Actions ──────────────────────────────────────────────────────────
  const open = useCallback((serviceId?: string, options?: BookingOpenOptions) => {
    setBookingError('');
    setBookingSuccess('');
    setBookingSuccessDetails(null);
    const trainerFilter = (options?.staffName || options?.trainerName || '').trim();
    setClassTrainerFilterName(trainerFilter || null);
    if (serviceId) {
      const normalizedServiceId = serviceId.trim().toLowerCase();
      const idx = bookingServices.findIndex((s) => {
        const id = s.id.trim().toLowerCase();
        const name = s.name.trim().toLowerCase();
        return id === normalizedServiceId || name === normalizedServiceId;
      });
      setLockedService(Boolean(options?.lockService && idx >= 0));
      setSelectedServiceIdxs(idx >= 0 ? [idx] : []);
    } else {
      setLockedService(false);
      setSelectedServiceIdxs([]);
    }
    setSelectedDate('');
    setSelectedTime('');
    setSelectedStaffMemberIdState(null);
    setBookingQuantityState(1);
    setClientName('');
    setClientPhone('');
    setClientEmail('');
    setNotes('');
    setUsePackage(null);
    setPackageLookup({ status: 'idle', package: null });
    setCompanionLookups([]);
    setPayOnline(false);
    setBookingOpen(true);
    if (onEvent) onEvent('booking_started');
    else trackBookingStarted();
  }, [bookingServices, onEvent]);

  const close = useCallback(() => {
    setBookingOpen(false);
    setUsePackage(null);
    setPackageLookup({ status: 'idle', package: null });
    setCompanionLookups([]);
    setBookingSuccessDetails(null);
    setLockedService(false);
    setSelectedStaffMemberIdState(null);
    setClassTrainerFilterName(null);
    setSelectedDate('');
    setSelectedTime('');
    setBookingQuantityState(1);
  }, []);

  const toggleService = useCallback((idx: number) => {
    setSelectedServiceIdxs((prev) => {
      const has = prev.includes(idx);
      if (classSchedule && Object.keys(classSchedule).length > 0) return has ? [] : [idx];
      return has ? prev.filter((x) => x !== idx) : [...prev, idx];
    });
    setSelectedTime('');
    setBookingQuantityState(1);
  }, [classSchedule]);

  const setDate = useCallback((d: string) => {
    setSelectedDate(d);
    setSelectedTime('');
    setBookingQuantityState(1);
  }, []);

  const setStaffMemberId = useCallback((id: string) => {
    setSelectedStaffMemberIdState(id);
    setSelectedDate('');
    setSelectedTime('');
    setBookingQuantityState(1);
  }, []);

  const setTime = useCallback((time: string) => {
    setSelectedTime(time);
    setBookingQuantityState(1);
  }, []);

  const markSlotOccupied = useCallback((date: string, time: string, duration: number, quantity: number) => {
    if (!date || !time) return;
    const dur = Math.max(5, Number(duration) || 30);
    const qty = Math.max(1, Math.round(Number(quantity) || 1));
    setOccupiedByDate((prev) => {
      const cacheKey = selectedStaffMemberId ? `${date}:${selectedStaffMemberId}` : date;
      const day = prev[cacheKey] ?? [];
      return { ...prev, [cacheKey]: [...day, { time, duration: dur, quantity: qty }] };
    });
  }, [selectedStaffMemberId]);

  const submit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    setBookingError('');
    setBookingSuccess('');

    if (selectedServices.length === 0) { setBookingError(t('booking.errors.noService')); return; }
    if (!clientName.trim())  { setBookingError(t('booking.errors.noName')); return; }
    if (!clientPhone.trim()) { setBookingError(t('booking.errors.noPhone')); return; }
    if (!clientEmail.trim()) { setBookingError(t('booking.errors.noEmail')); return; }
    if (!selectedDate)       { setBookingError(t('booking.errors.noDate')); return; }
    if (!selectedTime)       { setBookingError(t('booking.errors.noTime')); return; }
    // The package is detected automatically from the phone/email — no manual
    // "I have / I don't have a package" step. Only wait while a lookup is still
    // in flight so the detected package (and any deposit waiver) is settled.
    if (packageLookup.status === 'checking' || packageLookup.status === 'error' || companionLookups.some((l) => l?.status === 'checking')) {
      setBookingError(locale.startsWith('bg') ? 'Проверяваме за активен пакет — опитайте пак след момент.' : 'Checking for an active package — try again in a moment.');
      return;
    }
    if (companions.some((person) => !person.name.trim() || !person.phone.trim() || !person.email.trim())) {
      setBookingError(locale.startsWith('bg') ? 'Попълнете име, телефон и имейл за всеки участник.' : 'Enter a name, phone and email for every participant.');
      return;
    }

    const serviceName = selectedServices.map((s) => s.name).join(' + ');
    const duration    = totalDuration || 30;
    const firstSvc    = selectedServices[0];
    const rawPaymentType = firstSvc?.payment_type ?? 'none';
    const configuredPaymentType = rawPaymentType === 'none' && onlinePaymentsEnabled && Number(firstSvc?.price ?? 0) > 0
      ? 'optional_full'
      : rawPaymentType;
    const paymentType = usePackage ? 'none' : configuredPaymentType === 'optional_full'
      ? (payOnline ? 'full' : 'none')
      : configuredPaymentType;
    const depositAmt  = firstSvc?.deposit_amount ?? 0;
    const amountEuros =
      paymentType === 'deposit' ? depositAmt :
      paymentType === 'full'    ? (totalPrice ?? 0) : 0;
    // A single checkout cannot be attributed safely to two different people.
    // Group reservations are therefore created as individual pay-at-studio
    // bookings unless each participant uses their own package.
    const requiresPayment = companions.length === 0 && paymentType !== 'none' && amountEuros > 0;

    setIsSubmitting(true);
    try {
      const participants = [
        { name: clientName.trim(), phone: clientPhone.trim(), email: clientEmail.trim().toLowerCase(), usePackage },
        ...companions.map((person) => ({ name: person.name.trim(), phone: person.phone.trim(), email: person.email.trim().toLowerCase(), usePackage: person.usePackage })),
      ];
      let bookingId: string | undefined;
      for (const participant of participants) {
        const res = await fetch(`${api}${slugPath}/bookings`, {
          method: 'POST', headers: requestHeaders,
          body: JSON.stringify({
            clientName: participant.name, clientPhone: participant.phone, clientEmail: participant.email,
            serviceName, serviceId: selectedServices.length === 1 ? selectedServices[0]?.id : undefined,
            servicePrice: baseTotalPrice, serviceDuration: duration, bookingQuantity: 1,
            date: selectedDate, time: selectedTime, usePackage: participant.usePackage,
            requiresPayment: requiresPayment && participant === participants[0],
            staffMemberId: selectedStaffMemberId && !isVirtualStaffId(selectedStaffMemberId) ? selectedStaffMemberId : undefined,
            staffMemberName: selectedStaffMember?.name ?? undefined,
          }),
        });
        const json = (await res.json().catch(() => ({}))) as { error?: string; bookingId?: string; id?: string };
        if (!res.ok) throw new Error(json.error ?? t('booking.errors.saveFailed'));
        bookingId ??= json.bookingId ?? json.id;
      }

      // Stripe Checkout redirect for paid bookings
      if (requiresPayment && bookingId) {
        const payRes = await fetch(`${api}${slugPath}/booking-checkout`, {
          method: 'POST',
          headers: requestHeaders,
          body: JSON.stringify({
            bookingId,
            salonSlug: slug,
            serviceName,
            amountEuros,
            paymentType,
            successUrl,
            cancelUrl,
          }),
        });
        const payJson = (await payRes.json().catch(() => ({}))) as {
          checkoutUrl?: string; error?: string;
        };
        if (!payRes.ok || !payJson.checkoutUrl) {
          throw new Error(payJson.error ?? t('booking.errors.paymentFailed'));
        }
        window.location.href = payJson.checkoutUrl;
        return;
      }

      const dateLabel = new Date(`${selectedDate}T12:00:00`).toLocaleDateString(locale, {
        weekday: 'long', day: 'numeric', month: 'long',
      });
      markSlotOccupied(selectedDate, selectedTime, duration, bookingQuantity);
      setBookingSuccessDetails({
        serviceName,
        dateLabel,
        time: selectedTime,
        quantity: bookingQuantity,
        totalPrice,
      });
      setBookingSuccess(`${serviceName} — ${dateLabel} ${selectedTime}`);
      const eventPayload = {
        serviceName,
        value: totalPrice > 0 ? totalPrice : undefined,
        currency: 'EUR',
      };
      if (onEvent) onEvent('booking_completed', eventPayload);
      else trackBookingCompleted(eventPayload);
    } catch (err) {
      setBookingError(err instanceof Error ? err.message : t('booking.errors.generic'));
    } finally {
      setIsSubmitting(false);
    }
  }, [
    api, bookingQuantity, cancelUrl, clientEmail, clientName, clientPhone, companions, locale, markSlotOccupied, packageLookup.status, usePackage,
    onEvent, payOnline, requestHeaders, selectedDate, selectedServices, selectedStaffMember, selectedStaffMemberId, selectedTime,
    slug, slugPath, successUrl, t, totalDuration, totalPrice, baseTotalPrice, onlinePaymentsEnabled,
  ]);

  return {
    bookingOpen, open, close,
    lockedService, selectedServiceIdxs, toggleService, totalDuration, totalPrice, baseTotalPrice, bookingQuantity, setBookingQuantity, selectedCapacity, selectedTimeRemaining, getRemainingCapacityForSlot, selectedServices,
    selectedDate, setDate,
    selectedTime, setTime,
    timeSlots, minDate, maxDate,
    clientName, setClientName,
    clientPhone, setClientPhone,
    clientEmail, setClientEmail,
    notes, setNotes,
    usePackage, setUsePackage, packageLookup, companionLookups, companions, setCompanions,
    staffMembers: effectiveStaffMembers, selectedStaffMemberId, setStaffMemberId,
    classTrainerFilterName, setClassTrainerFilterName,
    isSubmitting, bookingError, bookingSuccess, bookingSuccessDetails,
    payOnline, setPayOnline,
    submit,
  };
}
