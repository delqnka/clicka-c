'use client';

import { CalendarDays, Check, ChevronDown, Clock, CreditCard, Loader2, MapPin, Plus, User, Users, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type Dispatch, type FocusEvent, type SetStateAction } from 'react';
import { useT } from '@/lib/i18n-react';
import { getClassSlotsForDateWithOverrides, normalizeTrainerName, type BookingClassSchedule, type BookingClassSlot, type ClassScheduleOverride } from '@/lib/class-schedule';
import {
  getBookingRowIndex,
  getCatalogDisplayPriceDuration,
  isCatalogServiceSelected,
  type BookingCatalogService,
} from '@/lib/booking-modal-catalog';
import { serviceMatchesCategory, type ServiceCategoryTab } from '@/lib/salon-service-categories';
import { formatPolicySummary, type CancelPolicyAction } from '@/lib/cancellation-policy';
import { SalonServiceCategoryTabs } from '@/components/salon/service-category-tabs';
import { BookingSuccessView } from '@/components/salon/BookingSuccessView';
import type { ActivePackageLookup, BookingCompanion, SlotsStatus } from '@/components/booking/types';

export type PublicStaffMember = {
  id: string;
  name: string;
  slug: string;
  bio: string | null;
  avatarUrl: string | null;
  serviceIds: string[];
};

export type BookingServiceOption = {
  id: string;
  name: string;
  description?: string;
  category?: string;
  price?: number;
  duration: number;
  variants?: { label: string; price: number; duration?: number }[];
};

type SalonBookingModalProps = {
  open: boolean;
  primaryColor: string;
  /**
   * Optional CSS gradient string for accent fills (CTAs, step indicators, borders).
   * Defaults to a solid-color gradient derived from `primaryColor`.
   * Example: 'linear-gradient(135deg, #e11d48, #db2777, #a855f7)'
   */
  accentGradient?: string;
  /**
   * BCP-47 locale for date label rendering (e.g. 'bg-BG', 'en-US', 'el-GR').
   * Default: 'bg-BG'.
   */
  locale?: string;
  /**
   * Pluggable price formatter. Receives a number in the salon's currency.
   * Default: `${amount} €` (no BGN/dual-currency).
   */
  formatPrice?: (amount: number) => string;
  /** One row per service (same as public site). */
  serviceCatalog: BookingCatalogService[];
  /** Expanded rows for booking API (includes variant rows). */
  services: BookingServiceOption[];
  categoryTabs: ServiceCategoryTab[];
  classSchedule?: BookingClassSchedule;
  classScheduleOverrides?: ClassScheduleOverride[];
  classScheduleStartDate?: string;
  staffProfileBasePath?: string;
  selectedServiceIdxs: number[];
  lockedService?: boolean;
  selectedDate: string;
  selectedTime: string;
  totalDuration: number;
  totalPrice: number;
  baseTotalPrice?: number;
  bookingQuantity?: number;
  selectedCapacity?: number;
  selectedTimeRemaining?: number | null;
  getRemainingCapacityForSlot?: (
    date: string,
    time: string,
    durationMin: number,
    capacity: number,
    staffMemberId?: string | null,
  ) => number | null;
  clientName: string;
  clientPhone: string;
  clientEmail: string;
  /** Retained for backwards compatibility; the standard modal does not render notes. */
  notes?: string;
  usePackage?: boolean | null;
  packageLookup?: ActivePackageLookup;
  /** Additional clients in the same capacity selection; each receives an individual booking. */
  companions?: BookingCompanion[];
  /** Per-companion active-package lookup result, indexed like `companions`. */
  companionLookups?: ActivePackageLookup[];
  onCompanionsChange?: Dispatch<SetStateAction<BookingCompanion[]>>;
  salonName: string;
  termsHref: string;
  privacyHref: string;
  minDate: string;
  maxDate: string;
  timeSlots: string[] | 'closed' | null;
  /** Defaults to 'ready'. */
  slotsStatus?: SlotsStatus;
  onRetrySlots?: () => void;
  paymentType?: 'none' | 'deposit' | 'full' | 'optional_full';
  depositAmount?: number;
  payOnline?: boolean;
  onPayOnlineChange?: (value: boolean) => void;
  cancelPolicyHours?: number;
  cancelPolicyAction?: CancelPolicyAction;
  isSubmitting: boolean;
  bookingError: string;
  bookingSuccess: string;
  bookingSuccessDetails?: { serviceName: string; dateLabel: string; time: string; quantity?: number; totalPrice?: number } | null;
  onClose: () => void;
  onToggleService: (idx: number) => void;
  onDateChange: (date: string) => void;
  onTimeChange: (time: string) => void;
  onBookingQuantityChange?: (quantity: number) => void;
  onClientNameChange: (v: string) => void;
  onClientPhoneChange: (v: string) => void;
  onClientEmailChange: (v: string) => void;
  onNotesChange?: (v: string) => void;
  onUsePackageChange?: (value: boolean | null) => void;
  onSubmit: (e: React.FormEvent) => void;
  /** TEAM plan: pass all non-owner staff members. Empty = SOLO flow (no staff step). */
  staffMembers?: PublicStaffMember[];
  selectedStaffMemberId?: string | null;
  onStaffMemberChange?: (id: string) => void;
  classTrainerFilterName?: string | null;
  onClassTrainerFilterChange?: (name: string | null) => void;
  /** Direct staff link: pre-filters catalog and skips staff step. */
  directStaffName?: string;
};

const cardShadow =
  'shadow-[0_2px_6px_rgba(0,0,0,0.14),0_10px_32px_rgba(0,0,0,0.18),0_1px_2px_rgba(0,0,0,0.1)]';
const backButtonShadow =
  'shadow-[0_4px_14px_rgba(0,0,0,0.22),0_14px_40px_rgba(0,0,0,0.16),0_1px_0_rgba(0,0,0,0.06)]';
const gradientCtaShadow = 'shadow-[0_8px_28px_rgba(0,0,0,0.18)]';
const gradientRingShadow = 'shadow-[0_2px_10px_rgba(0,0,0,0.08)]';
const blackCtaShadow = 'shadow-[0_4px_14px_rgba(0,0,0,0.15)]';

const fieldClass =
  `mt-1.5 block w-full min-w-0 max-w-full box-border rounded-2xl border border-black/[0.06] bg-white px-3.5 py-3 text-[16px] leading-tight text-[#111] touch-manipulation ${cardShadow} outline-none transition focus:border-[color:var(--salon-primary)]/40 focus:ring-2 focus:ring-[color:var(--salon-primary)]/12`;

/** On mobile the on-screen keyboard covers fields near the bottom of the modal
 * (e.g. email), forcing the person to scroll to see what they type. Once the
 * keyboard has opened, scroll the focused field into the visible area. */
function scrollFieldIntoView(event: FocusEvent<HTMLInputElement>) {
  const el = event.currentTarget;
  window.setTimeout(() => {
    try {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch {
      /* older browsers: scrollIntoView without options */
    }
  }, 300);
}

const SERVICE_DESCRIPTION_PREVIEW_WORDS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

function addMinutesToTime(time: string, minutesToAdd: number): string {
  const [h, m] = time.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return time;
  const total = h * 60 + m + minutesToAdd;
  const outH = Math.floor(total / 60) % 24;
  const outM = total % 60;
  return `${String(outH).padStart(2, '0')}:${String(outM).padStart(2, '0')}`;
}

function isoDateAtOffset(baseIso: string, offsetDays: number): string {
  const date = new Date(`${baseIso}T12:00:00`);
  date.setDate(date.getDate() + offsetDays);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function toLocalISODate(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().split('T')[0]!;
}

function timeToMinutes(value: string): number | null {
  const match = String(value ?? '').match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function isTooSoonClassSlotForToday(iso: string, slot: BookingClassSlot): boolean {
  const now = new Date();
  if (iso !== toLocalISODate(now)) return false;
  const start = timeToMinutes(slot.start);
  if (start == null) return false;
  const minimumStart = now.getHours() * 60 + now.getMinutes() + 120;
  return start < minimumStart;
}

function normalizeServiceLookup(value: unknown): string {
  return String(value ?? '').trim().toLocaleLowerCase('bg-BG').replace(/\s+/g, ' ');
}

function normalizeServiceTokens(value: unknown): string[] {
  return normalizeServiceLookup(value)
    .replace(/[•·–—-]/g, ' ')
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 2 && token !== 'клас' && token !== 'class');
}

function getClassSlotServiceIndex(
  services: BookingServiceOption[],
  slot: BookingClassSlot,
  fallbackIndex: number,
): number {
  const serviceId = normalizeServiceLookup(slot.serviceId);
  if (serviceId) {
    const byId = services.findIndex((service) => {
      const rowId = normalizeServiceLookup(service.id);
      return rowId === serviceId || rowId.startsWith(`${serviceId}::`);
    });
    if (byId >= 0) return byId;
  }

  const className = normalizeServiceLookup(slot.className);
  if (!className) return fallbackIndex;

  const exact = services.findIndex((service) => normalizeServiceLookup(service.name) === className);
  if (exact >= 0) return exact;

  const partial = services.findIndex((service) => {
    const serviceName = normalizeServiceLookup(service.name);
    const haystack = normalizeServiceLookup(`${service.id} ${service.name} ${service.category ?? ''}`);
    return Boolean(serviceName) && (haystack.includes(className) || className.includes(serviceName));
  });
  if (partial >= 0) return partial;

  const classTokens = normalizeServiceTokens(slot.className);
  if (classTokens.length > 0) {
    const tokenMatch = services.findIndex((service) => {
      const serviceTokens = new Set(normalizeServiceTokens(`${service.id} ${service.name} ${service.category ?? ''}`));
      return classTokens.every((token) => serviceTokens.has(token));
    });
    if (tokenMatch >= 0) return tokenMatch;
  }

  return fallbackIndex;
}

function ServiceDescription({ text, locale }: { text?: string; locale: string }) {
  const description = text?.trim();
  const [expanded, setExpanded] = useState(false);
  if (!description) return null;
  const words = description.split(/\s+/).filter(Boolean);
  const canToggle = words.length > SERVICE_DESCRIPTION_PREVIEW_WORDS || description.includes('\n');
  const preview = canToggle
    ? `${words.slice(0, SERVICE_DESCRIPTION_PREVIEW_WORDS).join(' ')}...`
    : description;
  const isEnglish = locale.toLowerCase().startsWith('en');
  return (
    <div className="mt-1">
      <p className="whitespace-pre-line break-words text-[12px] leading-relaxed text-black/50">
        {expanded ? description : preview}
      </p>
      {canToggle ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="mt-1.5 text-[12px] font-semibold text-[color:var(--salon-primary)] underline underline-offset-2"
          aria-expanded={expanded}
        >
          {expanded ? (isEnglish ? 'Hide' : 'Скрий') : (isEnglish ? 'Read more' : 'Прочети повече')}
        </button>
      ) : null}
    </div>
  );
}

/** Package is detected automatically from the client's phone (or email) — the
 * client never picks "I have / I don't have a package". This removes a
 * confusing manual step and, crucially, makes it impossible for someone who
 * holds a package to be booked at the full price: the server applies the
 * credit whenever the phone matches an active package. */
function PackageStatus({
  isEnglish,
  packageLookup,
  locale,
}: {
  isEnglish: boolean;
  packageLookup?: ActivePackageLookup;
  locale: string;
}) {
  const packageInfo = packageLookup?.package;
  const status = packageLookup?.status ?? 'idle';
  const expiry = packageInfo?.expiresAt
    ? new Date(`${packageInfo.expiresAt.slice(0, 10)}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' })
    : null;
  if (status === 'idle') return null;
  return (
    <div className="space-y-2" aria-live="polite">
      {status === 'checking' ? (
        <p className="rounded-xl bg-black/[0.035] px-3 py-2.5 text-[12px] font-medium text-black/60" role="status">
          {isEnglish ? 'Checking for an active package…' : 'Проверяваме за активен пакет…'}
        </p>
      ) : null}
      {status === 'found' && packageInfo ? (
        <div className="rounded-xl border border-[#b9cbb1] bg-[#f1f6ef] px-3 py-2.5 text-[#243023]" role="status">
          <p className="text-[13px] font-semibold">
            {isEnglish ? `Active package: ${packageInfo.packageName}` : `Имате активен пакет „${packageInfo.packageName}“`}
          </p>
          <p className="mt-1 text-[12px] leading-snug text-[#3b5137]">
            {isEnglish
              ? `${packageInfo.remainingSessions} of ${packageInfo.totalSessions} credits remain${expiry ? ` · valid until ${expiry}` : ''}.`
              : `Остават ${packageInfo.remainingSessions} от ${packageInfo.totalSessions} кредита${expiry ? ` · валиден до ${expiry}` : ''}.`}
          </p>
          <p className="mt-1 text-[12px] font-semibold leading-snug">
            {isEnglish ? 'One credit will be used automatically for this class.' : 'За този клас автоматично ще бъде отнет 1 кредит.'}
          </p>
        </div>
      ) : null}
      {status === 'exhausted' && packageInfo ? (
        <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2.5 text-[#92400E]" role="status">
          <p className="text-[13px] font-semibold">
            {isEnglish
              ? `No credits left in your package „${packageInfo.packageName}“`
              : `Нямате оставащ кредит в пакета „${packageInfo.packageName}“`}
          </p>
          <p className="mt-1 text-[12px] leading-snug">
            {isEnglish
              ? `All ${packageInfo.totalSessions} credits are used. Please buy a new package — the booking continues without a credit.`
              : `Всичките ${packageInfo.totalSessions} кредита са изхабени. Моля, купете нов пакет — резервацията продължава без кредит.`}
          </p>
        </div>
      ) : null}
      {status === 'uncovered' && packageInfo ? (
        <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2.5 text-[#92400E]" role="status">
          <p className="text-[13px] font-semibold">
            {isEnglish
              ? `Your package „${packageInfo.packageName}“ does not cover this class`
              : `Пакетът „${packageInfo.packageName}“ не покрива този клас`}
          </p>
          <p className="mt-1 text-[12px] leading-snug">
            {isEnglish
              ? `You still have ${packageInfo.remainingSessions} credit${packageInfo.remainingSessions === 1 ? '' : 's'} for the classes it includes. No credit will be used — this booking is paid normally.`
              : `Остават ви ${packageInfo.remainingSessions} кредита за класовете, които включва. Кредит няма да бъде отнет — този час се заплаща нормално.`}
          </p>
        </div>
      ) : null}
      {status === 'not_found' ? (
        <p className="rounded-xl bg-black/[0.035] px-3 py-2.5 text-[12px] leading-snug text-black/60" role="status">
          {isEnglish ? 'No active package for these details — the booking continues normally.' : 'Няма активен пакет по тези данни — резервацията продължава нормално.'}
        </p>
      ) : null}
      {status === 'error' ? (
        <p className="rounded-xl bg-red-50 px-3 py-2.5 text-[12px] leading-snug text-red-700" role="alert">
          {isEnglish ? 'We could not check the package yet. Check the details or try again.' : 'Не успяхме да проверим пакета. Проверете данните или опитайте отново.'}
        </p>
      ) : null}
    </div>
  );
}

export function SalonBookingModal({
  open,
  primaryColor,
  accentGradient,
  locale = 'bg-BG',
  formatPrice,
  serviceCatalog,
  services,
  categoryTabs,
  classSchedule,
  classScheduleOverrides,
  classScheduleStartDate,
  selectedServiceIdxs,
  lockedService = false,
  selectedDate,
  selectedTime,
  totalDuration,
  totalPrice,
  baseTotalPrice,
  bookingQuantity = 1,
  selectedCapacity = 1,
  selectedTimeRemaining,
  getRemainingCapacityForSlot,
  clientName,
  clientPhone,
  clientEmail,
  notes: _notes,
  usePackage = null,
  packageLookup,
  companions = [],
  companionLookups = [],
  salonName,
  termsHref,
  privacyHref,
  minDate,
  maxDate,
  timeSlots,
  slotsStatus = 'ready',
  onRetrySlots,
  paymentType = 'none',
  depositAmount,
  payOnline = false,
  onPayOnlineChange,
  cancelPolicyHours,
  cancelPolicyAction,
  isSubmitting,
  bookingError,
  bookingSuccess,
  bookingSuccessDetails,
  onClose,
  onToggleService,
  onDateChange,
  onTimeChange,
  onBookingQuantityChange,
  onClientNameChange,
  onClientPhoneChange,
  onClientEmailChange,
  onNotesChange: _onNotesChange,
  onUsePackageChange,
  onCompanionsChange,
  onSubmit,
  staffMembers = [],
  selectedStaffMemberId,
  onStaffMemberChange,
  classTrainerFilterName,
  onClassTrainerFilterChange,
  directStaffName,
}: SalonBookingModalProps) {
  const t = useT();
  const isEnglish = locale.toLowerCase().startsWith('en');

  // Derive accent fill + gradient-border styles from props. White-label: the
  // consumer controls colors via `primaryColor` (single solid) or
  // `accentGradient` (full CSS gradient string).
  const accentFill = useMemo(
    () => accentGradient ?? `linear-gradient(135deg, ${primaryColor}, ${primaryColor})`,
    [accentGradient, primaryColor],
  );
  const accentFillStyle = useMemo(
    () => ({ backgroundImage: accentFill }),
    [accentFill],
  );
  const accentBorderStyle = useMemo(
    () => ({
      border: '1px solid transparent',
      backgroundImage: `linear-gradient(#ffffff, #ffffff), ${accentFill}`,
      backgroundOrigin: 'border-box' as const,
      backgroundClip: 'padding-box, border-box',
    }),
    [accentFill],
  );

  const fmtPrice = useMemo<(n: number) => string>(
    () => formatPrice ?? ((n) => `${Number.isInteger(n) ? n : n.toFixed(2)} €`),
    [formatPrice],
  );

  // isTeam = TEAM salon with multiple staff members; direct = pre-selected staff link
  const isTeam = staffMembers.length > 0 && !directStaffName;
  const hasClassSchedule = useMemo(
    () => Object.values(classSchedule ?? {}).some((slots) => Array.isArray(slots) && slots.length > 0),
    [classSchedule],
  );
  // Steps: 1=service, 2=staff(team only), 3=datetime, 4=contact
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [browseAllServices, setBrowseAllServices] = useState(true);
  const [selectedVariantByServiceId, setSelectedVariantByServiceId] = useState<Record<string, string>>({});
  const [variantDropdownOpenForServiceId, setVariantDropdownOpenForServiceId] = useState<string | null>(null);
  const [bioStaff, setBioStaff] = useState<PublicStaffMember | null>(null);
  useEffect(() => {
    if (!open) return;
    setStep(1);
    setSelectedCategory(null);
    setBrowseAllServices(!lockedService);
    setVariantDropdownOpenForServiceId(null);
    setBioStaff(null);
    const initial: Record<string, string> = {};
    for (const service of serviceCatalog) {
      const variants = service.variants ?? [];
      if (variants.length > 0) initial[service.id] = variants[0]!.label;
    }
    setSelectedVariantByServiceId(initial);
  }, [open, serviceCatalog, lockedService]);

  // Compute which staff members can perform ALL currently selected services.
  const selectedServiceIds = useMemo(() => {
    return selectedServiceIdxs
      .map((idx) => services[idx]?.id)
      .filter((id): id is string => Boolean(id));
  }, [selectedServiceIdxs, services]);

  const eligibleStaff = useMemo(() => {
    if (!isTeam) return [];
    if (selectedServiceIds.length === 0) return staffMembers;
    return staffMembers.filter((sm) =>
      sm.serviceIds.length === 0 || selectedServiceIds.every((sid) => sm.serviceIds.includes(sid)),
    );
  }, [isTeam, staffMembers, selectedServiceIds]);

  // Auto-select when exactly 1 eligible staff member.
  useEffect(() => {
    if (!isTeam || eligibleStaff.length !== 1) return;
    onStaffMemberChange?.(eligibleStaff[0]!.id);
  }, [isTeam, eligibleStaff, onStaffMemberChange]);

  useEffect(() => {
    if (selectedServiceIdxs.length === 0 && !lockedService) {
      setBrowseAllServices(true);
    }
  }, [lockedService, selectedServiceIdxs.length]);

  const hasServices = selectedServiceIdxs.length > 0;
  const endTime = useMemo(
    () => (selectedTime ? addMinutesToTime(selectedTime, Math.max(5, totalDuration || 0)) : ''),
    [selectedTime, totalDuration]
  );
  const selectedServices = useMemo(
    () =>
      selectedServiceIdxs
        .map((idx) => services[idx])
        .filter((svc): svc is BookingServiceOption => Boolean(svc)),
    [selectedServiceIdxs, services]
  );
  const emptyClassLabel = selectedServices.length === 1
    ? `${selectedServices[0]!.name} часове`
    : 'класове';
  const visibleCatalog = useMemo(
    () => serviceCatalog.filter((service) => serviceMatchesCategory(service, selectedCategory)),
    [serviceCatalog, selectedCategory],
  );
  const fallbackClassServiceIndex = useMemo(() => {
    const reformerIdx = services.findIndex((service) => {
      const haystack = `${service.id} ${service.name} ${service.category ?? ''}`.toLocaleLowerCase('bg-BG');
      return haystack.includes('reformer') || haystack.includes('реформ');
    });
    return reformerIdx >= 0 ? reformerIdx : (services.length > 0 ? 0 : -1);
  }, [services]);
  const classService = fallbackClassServiceIndex >= 0 ? services[fallbackClassServiceIndex] : null;
  const classMode = hasClassSchedule && services.length > 0;
  const classBaseFirstDate = useMemo(() => {
    const configured = /^\d{4}-\d{2}-\d{2}$/.test(String(classScheduleStartDate ?? ''))
      ? String(classScheduleStartDate)
      : '';
    if (!configured) return minDate;
    if (!minDate) return configured;
    return configured > minDate ? configured : minDate;
  }, [classScheduleStartDate, minDate]);
  const classFirstDate = useMemo(() => {
    const trainerFilter = normalizeTrainerName(classTrainerFilterName ?? '');
    const hasActiveClassFilter = trainerFilter || selectedServiceIdxs.length > 0;
    if (!hasActiveClassFilter || !classBaseFirstDate || !maxDate) return classBaseFirstDate;

    const start = new Date(`${classBaseFirstDate}T12:00:00`).getTime();
    const end = new Date(`${maxDate}T12:00:00`).getTime();
    const length = Math.max(1, Math.min(60, Math.floor((end - start) / DAY_MS) + 1));
    for (let index = 0; index < length; index += 1) {
      const iso = isoDateAtOffset(classBaseFirstDate, index);
      const hasMatchingSlot = getClassSlotsForDateWithOverrides(classSchedule ?? {}, iso, classScheduleOverrides ?? [])
        .filter((slot) => !isTooSoonClassSlotForToday(iso, slot))
        .some((slot) => {
          if (trainerFilter && normalizeTrainerName(slot.trainer) !== trainerFilter) return false;
          if (selectedServiceIdxs.length === 0) return true;

          const slotServiceIndex = getClassSlotServiceIndex(services, slot, fallbackClassServiceIndex);
          return slotServiceIndex >= 0 && selectedServiceIdxs.includes(slotServiceIndex);
        });
      if (hasMatchingSlot) return iso;
    }

    return classBaseFirstDate;
  }, [
    classBaseFirstDate,
    classSchedule,
    classScheduleOverrides,
    classTrainerFilterName,
    fallbackClassServiceIndex,
    maxDate,
    selectedServiceIdxs,
    services,
  ]);
  const displayDate = selectedDate || classFirstDate || minDate;
  const isDisplayDateToday = displayDate === toLocalISODate(new Date());
  const classDateOptions = useMemo(() => {
    if (!classFirstDate || !maxDate) return [];
    const start = new Date(`${classFirstDate}T12:00:00`).getTime();
    const end = new Date(`${maxDate}T12:00:00`).getTime();
    const length = Math.max(1, Math.min(21, Math.floor((end - start) / DAY_MS) + 1));
    return Array.from({ length }, (_, index) => {
      const iso = isoDateAtOffset(classFirstDate, index);
      const date = new Date(`${iso}T12:00:00`);
      return {
        iso,
        weekday: date.toLocaleDateString(locale, { weekday: 'short' }),
        day: date.toLocaleDateString(locale, { day: 'numeric' }),
      };
    });
  }, [classFirstDate, locale, maxDate]);
  useEffect(() => {
    if (!open || !classMode || selectedDate || !displayDate) return;
    onDateChange(displayDate);
  }, [classMode, displayDate, onDateChange, open, selectedDate]);
  const visibleClassSlots = useMemo(() => {
    const slots = getClassSlotsForDateWithOverrides(classSchedule ?? {}, displayDate, classScheduleOverrides ?? [])
      .filter((slot) => !isTooSoonClassSlotForToday(displayDate, slot));
    const trainerFilter = normalizeTrainerName(classTrainerFilterName ?? '');
    return slots.filter((slot) => {
      if (trainerFilter && normalizeTrainerName(slot.trainer) !== trainerFilter) return false;
      if (selectedServiceIdxs.length === 0) return true;

      const slotServiceIndex = getClassSlotServiceIndex(services, slot, fallbackClassServiceIndex);
      return slotServiceIndex >= 0 && selectedServiceIdxs.includes(slotServiceIndex);
    });
  }, [
    classSchedule,
    classScheduleOverrides,
    classTrainerFilterName,
    displayDate,
    fallbackClassServiceIndex,
    selectedServiceIdxs,
    services,
  ]);
  const selectedClassTrainerName = useMemo(
    () => staffMembers.find((member) => member.id === selectedStaffMemberId)?.name ?? null,
    [selectedStaffMemberId, staffMembers],
  );
  const maxBookableQuantity = Math.max(0, selectedTimeRemaining ?? selectedCapacity);
  const hasSelectedFullCapacitySlot = selectedCapacity > 1 && Boolean(selectedTime) && maxBookableQuantity <= 0;
  const showQuantityPicker = selectedCapacity > 1 && Boolean(selectedTime) && maxBookableQuantity > 0;
  const bedAvailabilityLabel = !selectedTime
    ? t('booking.modal.selectTimeForBeds')
    : hasSelectedFullCapacitySlot
      ? t('booking.modal.noBedsAvailable')
      : t('booking.modal.freeBeds', { count: maxBookableQuantity });
  const quantityPickerRef = useRef<HTMLDivElement | null>(null);
  const modalContentRef = useRef<HTMLDivElement | null>(null);
  const initialViewportHeightRef = useRef<number | null>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [keyboardViewportHeight, setKeyboardViewportHeight] = useState<number | null>(null);
  const [formFieldFocused, setFormFieldFocused] = useState(false);
  const fieldBlurTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    if (!showQuantityPicker) return;
    const frame = window.requestAnimationFrame(() => {
      quantityPickerRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [showQuantityPicker, selectedTime]);

  useEffect(() => {
    if (!selectedCategory) return;
    const hasCategory = serviceCatalog.some((svc) => serviceMatchesCategory(svc, selectedCategory));
    if (!hasCategory) setSelectedCategory(null);
  }, [serviceCatalog, selectedCategory]);

  function toggleCatalogService(service: BookingCatalogService) {
    const variants = service.variants ?? [];
    const variantLabel = variants.length > 0 ? selectedVariantByServiceId[service.id] ?? variants[0]!.label : null;
    const idx = getBookingRowIndex(services, service.id, variantLabel);
    if (idx < 0) return;
    onToggleService(idx);
  }

  function selectClassSlot(slot: BookingClassSlot) {
    const slotServiceIndex = getClassSlotServiceIndex(services, slot, fallbackClassServiceIndex);
    if (slotServiceIndex < 0) return;
    const matchingStaff = staffMembers.find(
      (member) => normalizeTrainerName(member.name) === normalizeTrainerName(slot.trainer),
    );
    if (!selectedServiceIdxs.includes(slotServiceIndex)) {
      onToggleService(slotServiceIndex);
    }
    if (matchingStaff) onStaffMemberChange?.(matchingStaff.id);
    onDateChange(displayDate);
    onTimeChange(slot.start);
    setStep(2);
  }

  const dateOptions = useMemo(() => {
    if (!minDate || !maxDate) return [];
    const out: { iso: string; weekday: string; day: string }[] = [];
    const start = new Date(`${minDate}T12:00:00`);
    const end = new Date(`${maxDate}T12:00:00`);
    const cursor = new Date(start);
    while (cursor <= end && out.length < 45) {
      const iso = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`;
      out.push({
        iso,
        weekday: cursor.toLocaleDateString(locale, { weekday: 'short' }),
        day: cursor.toLocaleDateString(locale, { day: 'numeric', month: 'short' }),
      });
      cursor.setDate(cursor.getDate() + 1);
    }
    return out;
  }, [minDate, maxDate, locale]);

  function goToStep(target: 1 | 2 | 3 | 4) {
    if (classMode) {
      if (target >= 2 && (!hasServices || !selectedDate || !selectedTime)) return;
      setStep(target);
      return;
    }
    if (isTeam) {
      if (target >= 2 && !hasServices) return;
      if (target >= 3 && !selectedStaffMemberId) return;
      if (target >= 4 && (!hasServices || !selectedTime)) return;
    } else {
      if (target >= 2 && !hasServices) return;  // step 2 = datetime for solo
      if (target >= 3 && (!hasServices || !selectedTime)) return;
    }
    setStep(target);
  }

  // Step label definitions differ between SOLO and TEAM.
  const stepLabels = classMode
    ? [
        { n: 1 as const, label: 'Клас' },
        { n: 2 as const, label: t('booking.modal.stepDetails') },
      ]
    : isTeam
    ? [
        { n: 1 as const, label: t('booking.modal.stepService') },
        { n: 2 as const, label: t('booking.modal.stepSpecialist') },
        { n: 3 as const, label: t('booking.modal.stepTime') },
        { n: 4 as const, label: t('booking.modal.stepDetails') },
      ]
    : [
        { n: 1 as const, label: t('booking.modal.stepService') },
        { n: 2 as const, label: t('booking.modal.stepTime') },
        { n: 3 as const, label: t('booking.modal.stepDetails') },
      ];

  function requestClose() {
    if (typeof window !== 'undefined') {
      const shouldClose = window.confirm(t('booking.modal.confirmClose'));
      if (!shouldClose) return;
    }
    onClose();
  }

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    document.documentElement.style.setProperty('overflow', 'hidden');
    document.documentElement.style.setProperty('background-color', '#ffffff');
    document.body.style.setProperty('overflow', 'hidden');
    document.body.style.setProperty('position', 'fixed');
    document.body.style.setProperty('inset', '0');
    document.body.style.setProperty('width', '100%');
    document.body.style.setProperty('background-color', '#ffffff');
    const scrollY = window.scrollY;
    document.body.style.setProperty('top', `-${scrollY}px`);
    return () => {
      document.documentElement.style.removeProperty('overflow');
      document.documentElement.style.removeProperty('background-color');
      document.body.style.removeProperty('overflow');
      document.body.style.removeProperty('position');
      document.body.style.removeProperty('inset');
      document.body.style.removeProperty('width');
      document.body.style.removeProperty('background-color');
      document.body.style.removeProperty('top');
      window.scrollTo(0, scrollY);
    };
  }, [open]);

  // Mobile Safari keeps the layout viewport tall while the on-screen keyboard
  // is open. Use VisualViewport when available so the focused field stays in
  // the visible area instead of behind the sticky reservation footer.
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const viewport = window.visualViewport;
    if (!viewport) return;
    const updateKeyboardLayout = () => {
      // On iOS, innerHeight sometimes shrinks together with VisualViewport.
      // Compare against the last full viewport height instead, which remains
      // reliable when the keyboard pushes Safari's toolbar/layout around.
      const baseline = initialViewportHeightRef.current ?? viewport.height;
      if (viewport.height > baseline - 20) {
        initialViewportHeightRef.current = viewport.height;
      }
      const keyboardHeight = (initialViewportHeightRef.current ?? viewport.height) - viewport.height;
      const openKeyboard = keyboardHeight > 100;
      setKeyboardOpen(openKeyboard);
      setKeyboardViewportHeight(openKeyboard ? Math.round(viewport.height) : null);
    };
    updateKeyboardLayout();
    viewport.addEventListener('resize', updateKeyboardLayout);
    viewport.addEventListener('scroll', updateKeyboardLayout);
    return () => {
      viewport.removeEventListener('resize', updateKeyboardLayout);
      viewport.removeEventListener('scroll', updateKeyboardLayout);
      initialViewportHeightRef.current = null;
    };
  }, [open]);

  function keepFocusedFieldVisible(event: React.FocusEvent<HTMLElement>) {
    const target = event.target as HTMLElement;
    if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
    if (fieldBlurTimeoutRef.current != null) window.clearTimeout(fieldBlurTimeoutRef.current);
    setFormFieldFocused(true);
    window.requestAnimationFrame(() => {
      target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    });
  }

  function restoreFooterAfterFieldBlur() {
    if (fieldBlurTimeoutRef.current != null) window.clearTimeout(fieldBlurTimeoutRef.current);
    fieldBlurTimeoutRef.current = window.setTimeout(() => {
      const activeElement = document.activeElement;
      const stillEditing = Boolean(
        activeElement &&
        modalContentRef.current?.contains(activeElement) &&
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeElement.tagName),
      );
      setFormFieldFocused(stillEditing);
    }, 100);
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[110] overflow-hidden bg-white sm:bg-transparent" role="presentation">
      <div className="absolute inset-0 hidden bg-black/30 backdrop-blur-sm sm:block" aria-hidden />

      <div
        role="dialog"
        aria-modal
        aria-label={t('booking.modal.ariaLabel')}
        className="absolute inset-x-0 bottom-0 z-10 mx-auto flex h-[100dvh] w-full max-w-none flex-col overflow-hidden bg-white sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:h-auto sm:max-h-[88vh] sm:w-full sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[1.6rem] sm:bg-white sm:shadow-[0_25px_60px_rgba(0,0,0,0.12)]"
        style={keyboardViewportHeight ? { height: `${keyboardViewportHeight}px` } : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-black/10 sm:hidden" aria-hidden />

        <div className="relative z-[1] flex shrink-0 items-center justify-between gap-2 bg-white px-4 pb-3 pt-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <h3 className="text-[17px] font-semibold tracking-tight text-black">
              {directStaffName ? t('booking.modal.titleWithStaff', { name: directStaffName }) : t('booking.modal.titleDefault')}
            </h3>
            <div className="flex items-center gap-1.5">
              {stepLabels.map(({ n, label }) => {
                const active = step === n;
                const complete = step > n;
                const disabled = classMode
                  ? n >= 2 && (!hasServices || !selectedDate || !selectedTime)
                  : isTeam
                    ? (n >= 2 && !hasServices) || (n >= 3 && !selectedStaffMemberId) || (n >= 4 && (!hasServices || !selectedTime))
                    : (n >= 2 && !hasServices) || (n >= 3 && (!hasServices || !selectedTime));
                return (
                  <button
                    key={`header-step-${n}`}
                    type="button"
                    disabled={disabled}
                    onClick={() => goToStep(n)}
                    className={`inline-flex h-7 min-w-[1.75rem] items-center justify-center rounded-full px-2.5 text-[11px] font-bold transition disabled:opacity-20 ${
                      active || complete
                        ? `text-white ${gradientCtaShadow}`
                        : `bg-white text-black/50 ${cardShadow}`
                    }`}
                    style={active || complete ? accentFillStyle : undefined}
                    title={label}
                    aria-label={t('booking.modal.stepAria', { n, label })}
                  >
                    {complete && !active ? '✓' : n}
                  </button>
                );
              })}
            </div>
          </div>
          <button
            type="button"
            className={`shrink-0 rounded-full bg-white p-2 text-black/40 transition active:bg-black/[0.03] ${cardShadow}`}
            onClick={requestClose}
            aria-label={t('booking.modal.closeAria')}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div
          ref={modalContentRef}
          onFocusCapture={keepFocusedFieldVisible}
          onBlurCapture={restoreFooterAfterFieldBlur}
          className="relative z-[1] min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-white px-4 py-5 sm:px-5"
        >
          {bookingSuccess ? (
            bookingSuccessDetails ? (
              <BookingSuccessView
                serviceName={bookingSuccessDetails.serviceName}
                dateLabel={bookingSuccessDetails.dateLabel}
                time={bookingSuccessDetails.time}
                quantity={bookingSuccessDetails.quantity}
                totalPriceLabel={
                  typeof bookingSuccessDetails.totalPrice === 'number'
                    ? fmtPrice(bookingSuccessDetails.totalPrice)
                    : undefined
                }
                salonName={salonName}
                onClose={onClose}
              />
            ) : (
              <p className="rounded-2xl bg-emerald-50 px-3.5 py-3 text-sm leading-relaxed text-emerald-700">
                {bookingSuccess}
              </p>
            )
          ) : (
            <form id="salon-booking-form" onSubmit={onSubmit} className="min-w-0 space-y-3.5 bg-white">
              {step === 1 && classMode ? (
                <div className="space-y-4">
                  <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 scrollbar-none">
                    {classDateOptions.map((d) => {
                      const active = displayDate === d.iso;
                      const classCount = getClassSlotsForDateWithOverrides(classSchedule ?? {}, d.iso, classScheduleOverrides ?? []).filter(
                        (slot) => !isTooSoonClassSlotForToday(d.iso, slot),
                      ).length;
                      return (
                        <button
                          key={d.iso}
                          type="button"
                          onClick={() => onDateChange(d.iso)}
                          className={`flex h-[4.6rem] w-[4.2rem] shrink-0 flex-col items-center justify-center rounded-2xl text-center transition ${
                            active
                              ? 'text-white shadow-[0_8px_22px_rgba(0,0,0,0.18)]'
                              : 'bg-white text-black/60 shadow-[0_1px_4px_rgba(0,0,0,0.08),0_5px_16px_rgba(0,0,0,0.06)]'
                          }`}
                          style={active ? accentFillStyle : undefined}
                          aria-label={d.iso}
                        >
                          <span className="text-[10px] font-semibold uppercase leading-none tracking-[0.08em] opacity-70">
                            {d.weekday}
                          </span>
                          <span className="mt-1 text-[20px] font-semibold leading-none tabular-nums">{d.day}</span>
                          <span className={`mt-1 h-1 w-1 rounded-full ${classCount > 0 ? (active ? 'bg-white' : 'bg-black/25') : 'bg-transparent'}`} />
                        </button>
                      );
                    })}
                  </div>

                  <div className="space-y-3">
                    {classTrainerFilterName ? (
                      <div className="flex items-center justify-between gap-3 rounded-2xl bg-black/[0.04] px-4 py-3">
                        <p className="text-[13px] font-semibold text-black/65">
                          Показани са часовете на {classTrainerFilterName}
                        </p>
                        <button
                          type="button"
                          onClick={() => onClassTrainerFilterChange?.(null)}
                          className="text-[12px] font-semibold text-black/45 underline underline-offset-2"
                        >
                          Всички
                        </button>
                      </div>
                    ) : null}
                    {/* Classes stay bookable: the server still rejects a full one. */}
                    {slotsStatus === 'error' && visibleClassSlots.length > 0 ? (
                      <div className="flex items-center justify-between gap-3 rounded-2xl bg-black/[0.04] px-4 py-3" role="alert">
                        <p className="text-[13px] font-semibold text-black/65">{t('booking.modal.spotsError')}</p>
                        <button
                          type="button"
                          onClick={onRetrySlots}
                          className="shrink-0 text-[12px] font-semibold text-black/65 underline underline-offset-2"
                        >
                          {t('booking.modal.slotsRetry')}
                        </button>
                      </div>
                    ) : null}
                    {visibleClassSlots.length === 0 ? (
                      <div className={`rounded-[1.35rem] bg-white px-4 py-6 text-center ${cardShadow}`}>
                        <p className="text-[14px] font-semibold text-black/55">
                          {isDisplayDateToday
                            ? 'Няма свободни класове за днес.'
                            : classTrainerFilterName
                            ? `Няма активни ${emptyClassLabel} при ${classTrainerFilterName} за този ден.`
                            : `Няма активни ${emptyClassLabel} за този ден.`}
                        </p>
                        <p className="mt-1 text-[12px] text-black/40">
                          {isDisplayDateToday
                            ? 'Избери по-късен час или друг ден от календара.'
                            : 'Избери друг ден от календара.'}
                        </p>
                      </div>
                    ) : visibleClassSlots.map((slot) => {
                      const slotServiceIndex = getClassSlotServiceIndex(services, slot, fallbackClassServiceIndex);
                      const slotService = slotServiceIndex >= 0 ? services[slotServiceIndex] : null;
                      const serviceName = slot.className?.trim() || slotService?.name || classService?.name || 'Клас';
                      const price = Number(slot.price ?? slotService?.price ?? classService?.price ?? 0) || 0;
                      const duration = Math.max(5, Number(slotService?.duration ?? classService?.duration ?? 50) || 50);
                      const slotStaff = staffMembers.find(
                        (member) => normalizeTrainerName(member.name) === normalizeTrainerName(slot.trainer),
                      );
                      const remainingCapacity = getRemainingCapacityForSlot?.(
                        displayDate,
                        slot.start,
                        duration,
                        slot.capacity,
                        slotStaff?.id,
                      ) ?? null;
                      const isFullClassSlot = remainingCapacity !== null && remainingCapacity <= 0;
                      const dateLabel = new Date(`${displayDate}T12:00:00`).toLocaleDateString(locale, {
                        weekday: 'long',
                        day: 'numeric',
                        month: 'long',
                      });
                      const selected =
                        selectedDate === displayDate &&
                        selectedTime === slot.start &&
                        (slotServiceIndex < 0 || selectedServiceIdxs.includes(slotServiceIndex)) &&
                        normalizeTrainerName(selectedClassTrainerName) === normalizeTrainerName(slot.trainer);
                      return (
                        <article
                          key={`${displayDate}-${slot.start}-${slot.trainer}`}
                          className={`rounded-[1.5rem] bg-white p-4 transition ${
                            selected ? `ring-1 ring-black/10 ${gradientRingShadow}` : cardShadow
                          }`}
                        >
                          <div className="min-w-0">
                            <h4 className="break-words text-[26px] font-semibold leading-[1.05] tracking-tight text-black">
                              {serviceName}
                            </h4>
                          </div>

                          <div className="my-4 h-px bg-black/10" />

                          <div className="space-y-3">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <p className="flex items-center gap-2 text-[16px] font-semibold text-black">
                                <User className="h-4 w-4 text-black/40" aria-hidden />
                                Клас с {slot.trainer}
                              </p>
                              {slotStaff ? (
                                <button
                                  type="button"
                                  onClick={() => setBioStaff(slotStaff)}
                                  className="text-[13px] font-semibold text-black/55 underline underline-offset-2"
                                >
                                  Виж био
                                </button>
                              ) : (
                                <span className="text-[13px] font-semibold text-black/30">Виж био</span>
                              )}
                            </div>
                            <p className="flex items-center gap-2 text-[16px] font-semibold text-black">
                              <CalendarDays className="h-4 w-4 text-black/40" aria-hidden />
                              {dateLabel}
                            </p>
                            <p className="flex items-baseline gap-2 text-black">
                              <Clock className="h-4 w-4 text-black/40" aria-hidden />
                              <span className="text-[25px] font-bold leading-tight tracking-tight">
                                {slot.start} – {slot.end}
                              </span>
                              <span className="text-[13px] font-medium text-black/45">
                                · {duration} мин
                              </span>
                            </p>
                            {slot.note ? (
                              <p className="text-[13px] font-medium leading-relaxed text-black/50">
                                {slot.note}
                              </p>
                            ) : null}
                          </div>

                          <div className="mt-4 flex items-center justify-between gap-3 border-t border-black/10 pt-4">
                            <div className="min-w-0">
                              <p className="text-[30px] font-semibold tracking-tight text-black">
                                {fmtPrice(price)}
                              </p>
                              {slot.capacity > 1 && remainingCapacity !== null ? (
                                <p className={`mt-1 text-[13px] font-semibold ${isFullClassSlot ? 'text-red-700' : 'text-black/45'}`}>
                                  {isFullClassSlot
                                    ? t('booking.modal.noBedsAvailable')
                                    : t('booking.modal.freeBeds', { count: remainingCapacity })}
                                </p>
                              ) : null}
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                if (!isFullClassSlot) selectClassSlot(slot);
                              }}
                              disabled={isFullClassSlot}
                              className={`rounded-2xl px-7 py-3.5 text-[15px] font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-45 active:scale-[0.98] disabled:active:scale-100 ${blackCtaShadow}`}
                              style={accentFillStyle}
                            >
                              Запази
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {step === 1 && !classMode ? (
                <div className="space-y-3">
                  {hasServices && !browseAllServices ? (
                    <>
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="text-[13px] font-semibold text-black">{t('booking.modal.selectedServices')}</p>
                        <p className="text-[12px] font-medium tabular-nums text-black/40">
                          {t(selectedServices.length === 1 ? 'booking.modal.serviceCountOne' : 'booking.modal.serviceCountMany', { count: selectedServices.length })}
                        </p>
                      </div>
                      {selectedServiceIdxs.map((idx) => {
                        const svc = services[idx];
                        if (!svc) return null;
                        return (
                          <div
                            key={`selected-${svc.id}-${idx}`}
                            className={`rounded-2xl p-px transition ${gradientRingShadow}`}
                            style={accentBorderStyle}
                          >
                            <div className="flex items-start justify-between gap-3 rounded-[15px] bg-white px-3.5 py-3.5">
                              <div className="min-w-0 flex-1">
                                <p className="break-words text-[16px] font-semibold leading-tight text-black">{svc.name}</p>
                                <ServiceDescription text={svc.description} locale={locale} />
                                <p className="mt-1 text-[13px] tabular-nums text-black/70">
                                  {svc.duration} {t('booking.modal.minSuffix')} · {fmtPrice(Number(svc.price ?? 0))}
                                </p>
                              </div>
                              {!lockedService ? (
                                <button
                                  type="button"
                                  onClick={() => onToggleService(idx)}
                                  className={`mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full border border-black/10 bg-white px-2.5 py-1.5 text-xs font-semibold text-black/60 transition active:bg-black/[0.04] ${cardShadow}`}
                                  aria-label={t('booking.modal.removeAria')}
                                >
                                  <X className="h-3.5 w-3.5" aria-hidden />
                                  {t('booking.modal.remove')}
                                </button>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                      {!lockedService ? (
                        <button
                          type="button"
                          onClick={() => setBrowseAllServices(true)}
                          className={`flex w-full items-center justify-center gap-1.5 rounded-2xl bg-white px-3.5 py-3 text-sm font-semibold text-black ${cardShadow}`}
                        >
                          <Plus className="h-4 w-4" aria-hidden />
                          {t('booking.modal.addMoreServices')}
                        </button>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="text-[13px] font-semibold text-black">{t('booking.modal.services')}</p>
                        <p className="text-[12px] font-medium tabular-nums text-black/40">
                          {t(visibleCatalog.length === 1 ? 'booking.modal.serviceCountOne' : 'booking.modal.serviceCountMany', { count: visibleCatalog.length })}
                        </p>
                      </div>

                      {hasServices ? (
                        <button
                          type="button"
                          onClick={() => setBrowseAllServices(false)}
                          className="text-[12px] font-semibold text-black underline underline-offset-2"
                        >
                          {t('booking.modal.hideList', { count: selectedServices.length })}
                        </button>
                      ) : null}

                      {!lockedService ? (
                        <SalonServiceCategoryTabs
                          categories={categoryTabs}
                          selectedId={selectedCategory}
                          onSelect={setSelectedCategory}
                          size="sm"
                          className="-mx-1 px-1"
                          accentFill={accentFill}
                        />
                      ) : null}

                      {visibleCatalog.map((service) => {
                    const variants = service.variants ?? [];
                    const variantLabel =
                      variants.length > 0
                        ? selectedVariantByServiceId[service.id] ?? variants[0]!.label
                        : null;
                    const active = isCatalogServiceSelected(
                      selectedServiceIdxs,
                      services,
                      service,
                      variantLabel,
                    );
                    const { price, duration } = getCatalogDisplayPriceDuration(service, variantLabel);
                    return (
                      <div
                        key={service.id}
                        className={`rounded-2xl transition ${
                          active ? `p-px ${gradientRingShadow}` : `bg-white ${cardShadow}`
                        }`}
                        style={active ? accentBorderStyle : undefined}
                      >
                        <div
                          className={`flex items-start justify-between gap-3 ${
                            active ? 'rounded-[15px] bg-white px-3.5 py-3.5' : 'px-3.5 py-3.5'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="break-words text-[16px] font-semibold leading-tight text-black">{service.name}</p>
                            <ServiceDescription text={service.description} locale={locale} />
                            {variants.length > 0 ? (
                              <div className="relative mt-1.5 max-w-full">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setVariantDropdownOpenForServiceId((prev) =>
                                      prev === service.id ? null : service.id,
                                    )
                                  }
                                  className="flex w-full items-center justify-between rounded-full border border-black/12 bg-white px-3 py-1.5 text-left text-xs transition hover:border-black/25"
                                >
                                  <span className="truncate">{variantLabel}</span>
                                  <ChevronDown className="ml-1 h-3.5 w-3.5 shrink-0 text-black/45" aria-hidden />
                                </button>
                                {variantDropdownOpenForServiceId === service.id ? (
                                  <div className="absolute left-0 right-0 z-20 mt-1 overflow-hidden rounded-xl border border-black/10 bg-white shadow-[0_8px_24px_rgba(0,0,0,0.12)]">
                                    {variants.map((variant) => (
                                      <button
                                        key={variant.label}
                                        type="button"
                                        onClick={() => {
                                          setSelectedVariantByServiceId((prev) => ({
                                            ...prev,
                                            [service.id]: variant.label,
                                          }));
                                          setVariantDropdownOpenForServiceId(null);
                                        }}
                                        className={`w-full px-3 py-2 text-left text-xs hover:bg-black/[0.04] ${
                                          variantLabel === variant.label ? 'font-semibold text-black' : 'text-black/70'
                                        }`}
                                      >
                                        {variant.label} · {fmtPrice(Number(variant.price) || 0)}
                                      </button>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            ) : null}
                            <p className="mt-1.5 text-[13px] tabular-nums text-black/45">
                              {duration} {t('booking.modal.minSuffix')} · {fmtPrice(Number(price) || 0)}
                            </p>
                          </div>
                          {active ? (
                            <button
                              type="button"
                              onClick={() => toggleCatalogService(service)}
                              className={`mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full border border-black/10 bg-white px-2.5 py-1.5 text-xs font-semibold text-black/60 transition active:bg-black/[0.04] ${cardShadow}`}
                              aria-label={t('booking.modal.removeAria')}
                            >
                              <X className="h-3.5 w-3.5" aria-hidden />
                              {t('booking.modal.remove')}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => toggleCatalogService(service)}
                              className={`mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-semibold text-white transition ${gradientCtaShadow}`}
                              style={accentFillStyle}
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden />
                              {t('booking.modal.add')}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {visibleCatalog.length === 0 ? (
                    <p className={`rounded-2xl bg-white px-3.5 py-3 text-sm text-black/40 ${cardShadow}`}>
                      {t('booking.modal.noServicesInCategory')}
                    </p>
                  ) : null}
                    </>
                  )}
                </div>
              ) : null}

              {/* Staff selection step — TEAM only, step 2 */}
              {step === 2 && isTeam && !classMode ? (
                <div className="space-y-3">
                  <p className="text-[13px] font-semibold text-black">{t('booking.modal.selectSpecialist')}</p>
                  {selectedServiceIds.length > 0 && (
                    <p className="text-[12px] text-black/45">
                      {t('booking.modal.availableFor')}&nbsp;
                      <span className="font-medium text-black/70">
                        {selectedServiceIds
                          .map((sid) => serviceCatalog.find((s) => s.id === sid)?.name ?? sid)
                          .join(' + ')}
                      </span>
                    </p>
                  )}
                  {eligibleStaff.length === 0 ? (
                    <div className={`rounded-2xl bg-white px-4 py-5 text-center ${cardShadow}`}>
                      <p className="text-[14px] font-medium text-black/50">
                        {t('booking.modal.serviceUnavailable')}
                      </p>
                      <button
                        type="button"
                        onClick={() => setStep(1)}
                        className="mt-3 text-[13px] font-semibold text-[color:var(--salon-primary)] underline underline-offset-2"
                      >
                        {t('booking.modal.selectOtherService')}
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {eligibleStaff.map((sm) => {
                        const selected = selectedStaffMemberId === sm.id;
                        return (
                          <button
                            key={sm.id}
                            type="button"
                            onClick={() => onStaffMemberChange?.(sm.id)}
                            className={`flex w-full items-center gap-3 rounded-2xl px-4 py-3.5 text-left transition ${
                              selected
                                ? `p-px ${gradientRingShadow}`
                                : `bg-white ${cardShadow}`
                            }`}
                            style={selected ? accentBorderStyle : undefined}
                          >
                            {selected ? (
                              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white" style={accentFillStyle}>
                                <Check className="h-4 w-4" aria-hidden />
                              </div>
                            ) : (
                              <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-black/30 ${cardShadow}`}>
                                <User className="h-4 w-4" aria-hidden />
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              <p className="text-[15px] font-semibold text-black">{sm.name}</p>
                              {sm.bio && (
                                <p className="mt-0.5 truncate text-[12px] text-black/45">{sm.bio}</p>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : null}

              {/* Date/time step — step 2 for SOLO/direct, step 3 for TEAM */}
              {(!classMode && ((isTeam && step === 3) || (!isTeam && step === 2))) ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="text-[13px] font-semibold text-black">
                      {selectedStaffMemberId
                        ? t('booking.modal.timeWithStaff', { name: staffMembers.find((s) => s.id === selectedStaffMemberId)?.name ?? '' })
                        : t('booking.modal.dateTime')}
                    </p>
                    {!lockedService ? (
                      <button
                        type="button"
                        onClick={() => setStep(1)}
                        className={`inline-flex items-center gap-1 rounded-full bg-white px-3 py-1.5 text-xs font-semibold text-[color:var(--salon-primary)] ${cardShadow} active:bg-black/[0.03]`}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {t('booking.modal.addService')}
                      </button>
                    ) : null}
                  </div>

                  {hasServices ? (
                    <p className="text-[15px] font-semibold text-black">
                      {selectedServices.map((s) => s.name).join(' + ')}
                    </p>
                  ) : null}

                  <div className="min-w-0">
                    <label className="block text-[13px] font-semibold text-black">
                      {t('booking.modal.date')}
                    </label>
                    <div className="-mx-1 mt-2 flex gap-2.5 overflow-x-auto px-1 pb-1.5 scrollbar-none">
                      {dateOptions.map((d) => {
                        const active = selectedDate === d.iso;
                        return (
                          <button
                            key={d.iso}
                            type="button"
                            onClick={() => onDateChange(d.iso)}
                            className={`flex h-[4.25rem] w-[4.25rem] shrink-0 flex-col items-center justify-center rounded-2xl text-center transition ${
                              active
                                ? 'text-white shadow-[0_4px_14px_rgba(0,0,0,0.18)]'
                                : 'border border-black/[0.06] bg-white text-black/60 shadow-[0_1px_4px_rgba(0,0,0,0.06),0_4px_12px_rgba(0,0,0,0.04)]'
                            }`}
                            style={active ? { backgroundColor: '#000' } : undefined}
                          >
                            <span className="text-[10px] font-medium uppercase leading-none tabular-nums opacity-75">
                              {d.weekday}
                            </span>
                            <span className="mt-1 text-[12px] font-bold leading-tight tabular-nums">{d.day}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {selectedCapacity > 1 ? (
                    <div ref={quantityPickerRef} className={`rounded-2xl bg-white px-3.5 py-3.5 ${cardShadow}`}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="flex items-center gap-1.5 text-[13px] font-semibold text-black">
                            <Users className="h-4 w-4 text-black/45" aria-hidden />
                            {bedAvailabilityLabel}
                          </p>
                          <p className={`mt-1 text-[12px] leading-relaxed ${hasSelectedFullCapacitySlot ? 'text-red-700' : 'text-black/45'}`}>
                            {hasSelectedFullCapacitySlot ? t('booking.modal.noBedsHelp') : t('booking.modal.bedsHelp')}
                          </p>
                        </div>
                      </div>
                      {showQuantityPicker ? (
                        <div className="mt-3 grid grid-cols-5 gap-2">
                          {Array.from({ length: Math.min(maxBookableQuantity, selectedCapacity) }, (_, i) => i + 1).map((qty) => {
                            const active = bookingQuantity === qty;
                            return (
                              <button
                                key={qty}
                                type="button"
                                onClick={() => onBookingQuantityChange?.(qty)}
                                className={`h-10 rounded-full text-[14px] font-bold tabular-nums transition ${
                                  active
                                    ? `text-white ${gradientCtaShadow}`
                                    : 'border border-black/[0.08] bg-white text-black/65 shadow-[0_1px_4px_rgba(0,0,0,0.08)]'
                                }`}
                                style={active ? accentFillStyle : undefined}
                              >
                                {qty}
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="min-w-0">
                    <label className="block text-[13px] font-semibold text-black">
                      {t('booking.modal.time')}
                    </label>
                    {!selectedDate ? (
                      <p className="mt-1.5 text-sm text-black/35">{t('booking.modal.selectDateFirst')}</p>
                    ) : timeSlots === 'closed' ? (
                      <p className="mt-1.5 text-sm text-black/35">{t('booking.modal.dayClosed')}</p>
                    ) : Array.isArray(timeSlots) && slotsStatus === 'loading' ? (
                      <p className="mt-1.5 text-sm text-black/35" role="status">{t('booking.modal.slotsLoading')}</p>
                    ) : Array.isArray(timeSlots) && slotsStatus === 'error' ? (
                      <div className="mt-1.5" role="alert">
                        <p className="text-sm text-black/60">{t('booking.modal.slotsError')}</p>
                        <button
                          type="button"
                          onClick={onRetrySlots}
                          className="mt-1 py-1 text-sm font-semibold text-black underline underline-offset-2"
                        >
                          {t('booking.modal.slotsRetry')}
                        </button>
                      </div>
                    ) : Array.isArray(timeSlots) && timeSlots.length === 0 ? (
                      <p className="mt-1.5 text-sm text-black/35">{t('booking.modal.noSlots')}</p>
                    ) : Array.isArray(timeSlots) ? (
                      <div className="mt-2 grid w-full max-w-full grid-cols-3 gap-2.5 sm:grid-cols-4">
                        {timeSlots.map((t) => {
                          const active = selectedTime === t;
                          return (
                            <button
                              key={t}
                              type="button"
                              onClick={() => onTimeChange(t)}
                              className={`min-w-0 touch-manipulation rounded-2xl px-2 py-3 text-center text-[14px] font-semibold tabular-nums transition ${
                                active
                                  ? 'text-white shadow-[0_4px_14px_rgba(0,0,0,0.22)]'
                                  : 'border border-black/[0.08] bg-white text-black shadow-[0_2px_8px_rgba(0,0,0,0.12),0_4px_16px_rgba(0,0,0,0.08)] active:bg-black/[0.03] active:shadow-[0_1px_2px_rgba(0,0,0,0.10)]'
                              }`}
                              style={active ? { backgroundColor: '#000' } : undefined}
                            >
                              {t}
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="mt-1.5 text-sm text-black/35">{t('booking.modal.selectServiceFirst')}</p>
                    )}
                  </div>

                </div>
              ) : null}

              {/* Contact step — step 3 for SOLO/direct, step 4 for TEAM */}
              {((classMode && step === 2) || (!classMode && ((isTeam && step === 4) || (!isTeam && step === 3)))) ? (
                <div className="space-y-3.5">
                  <p className="text-[13px] font-semibold text-black">
                    {t('booking.modal.contactDetails')}
                  </p>
                  {classMode && selectedTime ? (
                    <div className={`rounded-2xl bg-white px-3.5 py-3.5 ${cardShadow}`}>
                      <p className="text-[15px] font-semibold text-black">
                        {selectedServices.map((s) => s.name).join(' + ') || classService?.name}
                      </p>
                      <p className="mt-1 text-[13px] text-black/55">
                        {selectedClassTrainerName ? `${selectedClassTrainerName} · ` : ''}
                        {selectedTime} – {endTime} · {Math.max(0, totalDuration)} мин
                      </p>
                      {selectedCapacity > 1 ? (
                        <div className="mt-3 border-t border-black/10 pt-3">
                          <p className="flex items-center gap-1.5 text-[13px] font-semibold text-black">
                            <Users className="h-4 w-4 text-black/45" aria-hidden />
                            {bedAvailabilityLabel}
                          </p>
                          {showQuantityPicker ? (
                            <div className="mt-3 grid grid-cols-5 gap-2">
                              {Array.from({ length: Math.min(maxBookableQuantity, selectedCapacity) }, (_, i) => i + 1).map((qty) => {
                                const active = bookingQuantity === qty;
                                return (
                                  <button
                                    key={qty}
                                    type="button"
                                    onClick={() => onBookingQuantityChange?.(qty)}
                                    className={`h-10 rounded-full text-[14px] font-bold tabular-nums transition ${
                                      active
                                        ? `text-white ${gradientCtaShadow}`
                                        : 'border border-black/[0.08] bg-white text-black/65 shadow-[0_1px_4px_rgba(0,0,0,0.08)]'
                                    }`}
                                    style={active ? accentFillStyle : undefined}
                                  >
                                    {qty}
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {companions.length > 0 ? (
                    <div className="pt-1">
                      <p className="text-[14px] font-semibold text-black">{isEnglish ? 'Client 1' : 'Клиент 1'}</p>
                      <p className="mt-0.5 text-[12px] text-black/45">{isEnglish ? 'Your details' : 'Вашите данни'}</p>
                    </div>
                  ) : null}
                  <div className="min-w-0">
                    <label className="block text-[13px] font-semibold text-black">
                      {t('booking.modal.name')}
                    </label>
                    <input
                      className={fieldClass}
                      value={clientName}
                      onChange={(e) => onClientNameChange(e.target.value)}
                      onFocus={scrollFieldIntoView}
                      autoComplete="name"
                      required
                    />
                  </div>

                  <div className="min-w-0">
                    <label className="block text-[13px] font-semibold text-black">
                      {t('booking.modal.phone')}
                    </label>
                    <input
                      type="tel"
                      className={fieldClass}
                      value={clientPhone}
                      onChange={(e) => onClientPhoneChange(e.target.value)}
                      onFocus={scrollFieldIntoView}
                      autoComplete="tel"
                      inputMode="tel"
                      required
                    />
                  </div>

                  <div className="min-w-0">
                    <label className="block text-[13px] font-semibold text-black">
                      {t('booking.modal.email')}
                    </label>
                    <input
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      className={fieldClass}
                      value={clientEmail}
                      onChange={(e) => onClientEmailChange(e.target.value)}
                      onFocus={scrollFieldIntoView}
                      required
                    />
                  </div>

                  <PackageStatus
                    isEnglish={isEnglish}
                    packageLookup={packageLookup}
                    locale={locale}
                  />

                  {companions.map((companion, index) => (
                    <section key={index} className="space-y-3 rounded-2xl border border-black/[0.08] bg-[#fbfcfa] px-3.5 py-3.5">
                      <div>
                        <p className="text-[14px] font-semibold text-black">
                          {isEnglish ? `Client ${index + 2}` : `Клиент ${index + 2}`}
                        </p>
                        <p className="mt-0.5 text-[12px] leading-snug text-black/45">
                          {isEnglish
                            ? 'A separate reservation will be created for this client.'
                            : 'За този клиент ще се създаде отделна резервация.'}
                        </p>
                      </div>
                      <div className="min-w-0">
                        <label className="block text-[13px] font-semibold text-black">{t('booking.modal.name')}</label>
                        <input
                          className={fieldClass}
                          value={companion.name}
                          onChange={(e) => onCompanionsChange?.((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, name: e.target.value } : item))}
                          onFocus={scrollFieldIntoView}
                          autoComplete="name"
                          required
                        />
                      </div>
                      <div className="min-w-0">
                        <label className="block text-[13px] font-semibold text-black">{t('booking.modal.phone')}</label>
                        <input
                          type="tel"
                          className={fieldClass}
                          value={companion.phone}
                          onChange={(e) => onCompanionsChange?.((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, phone: e.target.value } : item))}
                          onFocus={scrollFieldIntoView}
                          autoComplete="tel"
                          inputMode="tel"
                          required
                        />
                      </div>
                      <div className="min-w-0">
                        <label className="block text-[13px] font-semibold text-black">{t('booking.modal.email')}</label>
                        <input
                          type="email"
                          inputMode="email"
                          autoComplete="email"
                          className={fieldClass}
                          value={companion.email}
                          onChange={(e) => onCompanionsChange?.((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, email: e.target.value } : item))}
                          onFocus={scrollFieldIntoView}
                          required
                        />
                      </div>
                      <PackageStatus
                        isEnglish={isEnglish}
                        packageLookup={companionLookups?.[index]}
                        locale={locale}
                      />
                    </section>
                  ))}

                </div>
              ) : null}

              {bookingError ? (
                <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
                  {bookingError}
                </p>
              ) : null}
            </form>
          )}
        </div>

        {!bookingSuccess && !bookingSuccessDetails && (!classMode || step > 1) ? (
          <div className="relative z-[2] shrink-0 border-t border-black/[0.06] bg-white px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5 sm:px-5 sm:pb-[max(1rem,env(safe-area-inset-bottom))] sm:pt-3">
            {hasServices ? (
              <div className="mb-2 flex items-center justify-between gap-2 px-1 text-[12px] font-medium tabular-nums text-black/60 sm:hidden">
                <span className="min-w-0 truncate">{Math.max(0, totalDuration)} {isEnglish ? 'min' : 'мин'}</span>
                <span className="shrink-0 font-semibold text-black/75">{fmtPrice(totalPrice)}</span>
                {selectedTime ? <span className="shrink-0 text-black">{selectedTime}–{endTime}</span> : null}
              </div>
            ) : null}
            {hasServices ? (
              <div className="hidden sm:mb-3 sm:block sm:px-1">
                <p className="text-[12px] tabular-nums text-black/50 sm:text-[13px]">
                  {t('booking.modal.totalDuration', { min: Math.max(0, totalDuration) })}
                </p>
                <p className="text-[15px] font-semibold leading-tight tabular-nums text-black/70 sm:text-[17px]">
                  {t('booking.modal.totalPrice', { price: fmtPrice(totalPrice) })}
                </p>
                {selectedCapacity > 1 && bookingQuantity > 1 ? (
                  <p className="hidden text-[12px] tabular-nums text-black/45 sm:mt-0.5 sm:block">
                    {t('booking.modal.pricePerBed', { count: bookingQuantity, price: fmtPrice(baseTotalPrice ?? totalPrice) })}
                  </p>
                ) : null}
                {selectedTime ? (
                  <p className="text-[12px] font-semibold tabular-nums text-black sm:mt-0.5 sm:text-[13px]">
                    {t('booking.modal.startTime', { start: selectedTime, end: endTime })}
                  </p>
                ) : step > 1 ? (
                  <p className="truncate text-[12px] font-semibold text-black sm:mt-0.5 sm:text-[13px]">
                    {selectedServices.map((s) => s.name).join(' + ')}
                  </p>
                ) : null}
              </div>
            ) : null}

            {((classMode && step === 2) || (!classMode && step === 3)) && paymentType === 'optional_full' && usePackage === false ? (
              <div className="mb-2.5 space-y-2 px-1">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-[12px] font-semibold text-black/55">
                    {t('booking.modal.optionalPaymentTitle')}
                  </p>
                  <p className="text-[11px] font-medium text-black/35">
                    {payOnline ? t('booking.modal.onlinePaymentHint') : t('booking.modal.studioPaymentHint')}
                  </p>
                </div>
                <div role="radiogroup" aria-label={t('booking.modal.optionalPaymentTitle')} className="space-y-1.5">
                  <label className={`flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13px] transition ${payOnline ? 'bg-[#f1f5ef] text-black' : 'text-black/60 hover:bg-black/[0.025]'}`}>
                    <input
                      type="radio"
                      name="optional-payment"
                      checked={payOnline}
                      onChange={() => onPayOnlineChange?.(true)}
                      className="sr-only"
                    />
                    <span className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border ${payOnline ? 'border-[#607657] bg-[#607657]' : 'border-black/25 bg-white'}`} aria-hidden>
                      {payOnline ? <span className="h-1.5 w-1.5 rounded-full bg-white" /> : null}
                    </span>
                    <CreditCard className="h-3.5 w-3.5 text-black/45" aria-hidden />
                    <span className="font-medium">{t('booking.modal.payOnlineChoice')}</span>
                  </label>
                  <label className={`flex cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13px] transition ${!payOnline ? 'bg-[#f1f5ef] text-black' : 'text-black/60 hover:bg-black/[0.025]'}`}>
                    <input
                      type="radio"
                      name="optional-payment"
                      checked={!payOnline}
                      onChange={() => onPayOnlineChange?.(false)}
                      className="sr-only"
                    />
                    <span className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border ${!payOnline ? 'border-[#607657] bg-[#607657]' : 'border-black/25 bg-white'}`} aria-hidden>
                      {!payOnline ? <span className="h-1.5 w-1.5 rounded-full bg-white" /> : null}
                    </span>
                    <MapPin className="h-3.5 w-3.5 text-black/45" aria-hidden />
                    <span className="font-medium">{t('booking.modal.payAtStudioChoice')}</span>
                  </label>
                </div>
              </div>
            ) : null}

            {((classMode && step === 2) || (!classMode && step === 3)) && paymentType !== 'none' && (paymentType !== 'optional_full' || payOnline) && (
              <div className="mb-2.5 space-y-1 text-center">
                <p className="flex items-center justify-center gap-1.5 text-[13px] font-semibold text-[#635BFF]">
                  <svg width="14" height="14" viewBox="0 0 60 60" fill="none" aria-hidden>
                    <rect width="60" height="60" rx="8" fill="#635BFF"/>
                    <path d="M27.5 22.5c0-1.7 1.4-2.4 3.6-2.4 3.2 0 7.3 1 10.4 2.7v-9.8c-3.5-1.4-7-2-10.4-2C23.1 11 18 15.2 18 22.9c0 12.1 16.6 10.2 16.6 15.4 0 2-1.7 2.7-4.1 2.7-3.5 0-8-1.5-11.5-3.5v9.9c3.9 1.7 7.9 2.4 11.5 2.4 8.8 0 14.8-4.3 14.8-12.2C45.3 25.4 27.5 27.6 27.5 22.5z" fill="white"/>
                  </svg>
                  {paymentType === 'deposit' && depositAmount && depositAmount > 0
                    ? <>{t('booking.modal.depositRequired')} <strong className="mx-0.5">{fmtPrice(Number(depositAmount) || 0)}</strong></>
                    : <>{t('booking.modal.paymentFrom')} <strong className="mx-0.5">{fmtPrice(totalPrice)}</strong></>
                  }
                </p>
                <p className="text-[11px] text-black/35">
                  {t('booking.modal.securePayment')} <span className="font-bold text-[#635BFF]">Stripe</span>
                </p>
                {cancelPolicyHours ? (
                  <p className="mx-auto max-w-[320px] text-[11px] leading-relaxed text-black/45">
                    {formatPolicySummary({
                      cancelPolicyHours,
                      cancelPolicyAction: cancelPolicyAction ?? 'keep_deposit',
                      depositAmountEuros: depositAmount,
                    })}
                  </p>
                ) : null}
              </div>
            )}
            {(() => {
              const maxStep = classMode ? 2 : (isTeam ? 4 : 3);
              const isLastStep = step === maxStep;
              const packageChoiceMissing = usePackage == null || companions.some((companion) => companion.usePackage == null);
              const requiresOnlinePayment = usePackage === false && paymentType !== 'none' && (paymentType !== 'optional_full' || payOnline);
              const submitLabel = requiresOnlinePayment
                ? (paymentType === 'optional_full' ? t('booking.modal.payOnlineCta', { price: fmtPrice(totalPrice) }) : t('booking.modal.payAndBook'))
                : (usePackage ? t('booking.modal.reserveWithPackageCta') : (paymentType === 'optional_full' ? t('booking.modal.reserveAtStudioCta') : t('booking.modal.sendRequest')));
              const nextDisabled =
                classMode
                  ? step === 1 && (!hasServices || !selectedDate || !selectedTime || hasSelectedFullCapacitySlot)
                  : (step === 1 && !hasServices) ||
                    (isTeam && step === 2 && (!selectedStaffMemberId || eligibleStaff.length === 0)) ||
                    (isTeam ? step === 3 : step === 2) && (!selectedDate || !selectedTime || hasSelectedFullCapacitySlot);
              return (
                <>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setStep((s) => (s > 1 ? ((s - 1) as 1 | 2 | 3 | 4) : s))}
                    disabled={step === 1}
                    className="rounded-full border border-black/10 bg-white py-2.5 text-[14px] font-medium text-black/60 transition disabled:opacity-25 active:scale-[0.98]"
                  >
                    {t('booking.modal.back')}
                  </button>
                  {!isLastStep ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (!nextDisabled) setStep((s) => (s < maxStep ? ((s + 1) as 1 | 2 | 3 | 4) : s));
                      }}
                      disabled={nextDisabled}
                      className={`rounded-full py-3 text-[15px] font-semibold text-white transition disabled:opacity-40 sm:py-3.5 ${gradientCtaShadow}`}
                      style={accentFillStyle}
                    >
                      {t('booking.modal.continue')}
                    </button>
                  ) : (
                    <button
                      type="submit"
                      form="salon-booking-form"
                      disabled={isSubmitting || !selectedTime || !hasServices || hasSelectedFullCapacitySlot || packageChoiceMissing}
                      className={`flex items-center justify-center gap-2 rounded-full py-3 text-[15px] font-semibold text-white transition disabled:opacity-40 sm:py-3.5 ${gradientCtaShadow}`}
                      style={accentFillStyle}
                    >
                      {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                      {submitLabel}
                    </button>
                  )}
                </div>
                {isLastStep ? (
                  <p className="mt-2 max-h-[2.5rem] overflow-hidden text-center text-[10px] leading-snug text-black/35 sm:mt-2.5 sm:max-h-none sm:text-[10.5px]">
                    {t('booking.modal.disclaimerPre')}
                    {' '}{t('booking.modal.disclaimerAccept')}{' '}
                    <a href={termsHref} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                      {t('booking.modal.terms')}
                    </a>{' '}
                    {t('booking.modal.smsConsentAnd')}{' '}
                    <a href={privacyHref} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                      {t('booking.modal.privacy')}
                    </a>
                    .
                  </p>
                ) : null}
              </>
              );
            })()}
          </div>
        ) : null}
      </div>

      {bioStaff ? (
        <div
          className="absolute inset-0 z-30 flex items-center justify-center bg-black/30 px-4 py-5 backdrop-blur-sm"
          role="dialog"
          aria-modal
          aria-label={`Био на ${bioStaff.name}`}
          onClick={() => setBioStaff(null)}
        >
          <div
            className="relative flex max-h-[calc(100dvh-2.5rem)] w-full max-w-[520px] flex-col items-center overflow-auto rounded-[2rem] bg-white px-6 pb-6 pt-12 text-center shadow-[0_28px_80px_rgba(0,0,0,0.22)]"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setBioStaff(null)}
              className="absolute right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full bg-black/[0.06] text-black/70 transition active:scale-95"
              aria-label="Затвори"
            >
              <X className="h-5 w-5" aria-hidden />
            </button>

            <div className="flex h-32 w-32 items-center justify-center overflow-hidden rounded-full bg-[#eee9df] shadow-[0_16px_40px_rgba(0,0,0,0.12)]">
              {bioStaff.avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={bioStaff.avatarUrl} alt={bioStaff.name} className="h-full w-full object-cover" />
              ) : (
                <span className="text-[42px] font-semibold text-black/45">{bioStaff.name.charAt(0)}</span>
              )}
            </div>

            <h3 className="mt-6 text-[32px] font-semibold leading-tight tracking-tight text-black">
              {bioStaff.name}
            </h3>
            <p className="mt-2 text-[16px] text-black/50">Инструктор</p>
            <p className="mt-6 whitespace-pre-line text-[16px] leading-relaxed text-black/65">
              {bioStaff.bio?.trim() || 'Скоро ще добавим кратко био за тази треньорка.'}
            </p>
            <button
              type="button"
              onClick={() => {
                onClassTrainerFilterChange?.(bioStaff.name);
                setBioStaff(null);
                setStep(1);
              }}
              className={`mt-8 w-full rounded-full py-3.5 text-[15px] font-semibold text-white transition active:scale-[0.98] ${gradientCtaShadow}`}
              style={accentFillStyle}
            >
              Запази час
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
