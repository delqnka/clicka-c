'use client';

import {
  forwardRef,
  lazy,
  Suspense,
  useImperativeHandle,
  useMemo,
} from 'react';
import { parseSalonServices, localizeService } from '@/lib/salon-services';
import {
  enrichServiceCategories,
  buildServiceCategoryTabs,
} from '@/lib/salon-service-categories';
import { mergeOpeningHours } from '@/lib/salon-opening-hours';
import { normalizeBookingBlocks } from '@/lib/booking-blocks';
import { normalizeClassSchedule, normalizeClassScheduleOverrides } from '@/lib/class-schedule';
import type { BookingCatalogService } from '@/lib/booking-modal-catalog';
import { useBookingFlow } from './useBookingFlow';
import type { BookingServiceItem, BookingWidgetHandle, BookingWidgetProps } from './types';
import { I18nProvider } from '@/lib/i18n-react';
import { normalizeLocale } from '@/lib/i18n';

const SalonBookingModal = lazy(() =>
  import('@/components/salon/SalonBookingModal').then((m) => ({ default: m.SalonBookingModal })),
);

// ── Inner component ────────────────────────────────────────────────────────────
// Must live *inside* I18nProvider so that useBookingFlow → useT() reads the
// correct locale. If useBookingFlow were called in the outer BookingWidget,
// it would be outside the provider and always get the 'bg' default.

type InnerProps = {
  forwardedRef: React.Ref<BookingWidgetHandle>;
  slug: string;
  openingHours: ReturnType<typeof mergeOpeningHours>;
  bookingBlocks: ReturnType<typeof normalizeBookingBlocks>;
  classSchedule: ReturnType<typeof normalizeClassSchedule>;
  classScheduleOverrides: ReturnType<typeof normalizeClassScheduleOverrides>;
  classScheduleStartDate?: string;
  staffProfileBasePath?: string;
  slotIntervalMin: number;
  bookingAdvanceDays: number;
  bookingServices: BookingServiceItem[];
  onlinePaymentsEnabled: boolean;
  serviceCatalog: BookingCatalogService[];
  categoryTabs: ReturnType<typeof buildServiceCategoryTabs>;
  engineUrl: string;
  apiKey?: string;
  primaryColor: string;
  accentGradient?: string;
  successUrl?: string;
  cancelUrl?: string;
  locale: string;
  formatPrice?: (amount: number) => string;
  onEvent?: (
    name: 'booking_started' | 'booking_completed',
    payload?: { serviceName?: string; value?: number; currency?: string },
  ) => void;
  salonName: string;
  basePath: string;
};

function BookingWidgetInner({
  forwardedRef,
  slug,
  openingHours,
  bookingBlocks,
  classSchedule,
  classScheduleOverrides,
  classScheduleStartDate,
  staffProfileBasePath,
  slotIntervalMin,
  bookingAdvanceDays,
  bookingServices,
  onlinePaymentsEnabled,
  serviceCatalog,
  categoryTabs,
  engineUrl,
  apiKey,
  primaryColor,
  accentGradient,
  successUrl,
  cancelUrl,
  locale,
  formatPrice,
  onEvent,
  salonName,
  basePath,
}: InnerProps) {
  const flow = useBookingFlow({
    slug,
    openingHours,
    bookingBlocks,
    classSchedule,
    classScheduleOverrides,
    slotIntervalMin,
    bookingAdvanceDays,
    bookingServices,
    onlinePaymentsEnabled,
    engineUrl,
    apiKey,
    successUrl,
    cancelUrl,
    locale,
    onEvent,
  });

  useImperativeHandle(forwardedRef, () => ({
    open:  (serviceId, options) => flow.open(serviceId, options),
    close: () => flow.close(),
  }), [flow.open, flow.close]);

  const firstSelected = flow.selectedServices[0];
  const firstSelectedPaymentType = firstSelected?.payment_type ?? 'none';
  const modalPaymentType =
    firstSelectedPaymentType === 'none' && onlinePaymentsEnabled && Number(firstSelected?.price ?? 0) > 0
      ? 'optional_full'
      : firstSelectedPaymentType;

  return (
    <Suspense fallback={null}>
    <SalonBookingModal
      open={flow.bookingOpen}
      primaryColor={primaryColor}
      accentGradient={accentGradient}
      locale={locale}
      formatPrice={formatPrice}
      serviceCatalog={serviceCatalog}
      categoryTabs={categoryTabs}
      classSchedule={classSchedule}
      classScheduleOverrides={classScheduleOverrides}
      classScheduleStartDate={classScheduleStartDate}
      staffProfileBasePath={staffProfileBasePath}
      services={bookingServices}
      selectedServiceIdxs={flow.selectedServiceIdxs}
      lockedService={flow.lockedService}
      selectedDate={flow.selectedDate}
      selectedTime={flow.selectedTime}
      totalDuration={flow.totalDuration}
      totalPrice={flow.totalPrice}
      baseTotalPrice={flow.baseTotalPrice}
      bookingQuantity={flow.bookingQuantity}
      selectedCapacity={flow.selectedCapacity}
      selectedTimeRemaining={flow.selectedTimeRemaining}
      getRemainingCapacityForSlot={flow.getRemainingCapacityForSlot}
      clientName={flow.clientName}
      clientPhone={flow.clientPhone}
      clientEmail={flow.clientEmail}
      usePackage={flow.usePackage}
      packageLookup={flow.packageLookup}
      companionLookups={flow.companionLookups}
      companions={flow.companions}
      salonName={salonName}
      termsHref={`${basePath}/terms`}
      privacyHref={`${basePath}/privacy`}
      minDate={flow.minDate}
      maxDate={flow.maxDate}
      timeSlots={flow.timeSlots}
      slotsStatus={flow.slotsStatus}
      onRetrySlots={flow.retrySlots}
      paymentType={modalPaymentType}
      depositAmount={firstSelected?.deposit_amount}
      payOnline={flow.payOnline}
      onPayOnlineChange={flow.setPayOnline}
      cancelPolicyHours={firstSelected?.cancel_policy_hours}
      cancelPolicyAction={firstSelected?.cancel_policy_action}
      isSubmitting={flow.isSubmitting}
      bookingError={flow.bookingError}
      bookingSuccess={flow.bookingSuccess}
      bookingSuccessDetails={flow.bookingSuccessDetails}
      staffMembers={flow.staffMembers}
      selectedStaffMemberId={flow.selectedStaffMemberId}
      classTrainerFilterName={flow.classTrainerFilterName}
      onClose={flow.close}
      onToggleService={flow.toggleService}
      onDateChange={flow.setDate}
      onTimeChange={flow.setTime}
      onBookingQuantityChange={flow.setBookingQuantity}
      onClientNameChange={flow.setClientName}
      onClientPhoneChange={flow.setClientPhone}
      onClientEmailChange={flow.setClientEmail}
      onUsePackageChange={flow.setUsePackage}
      onCompanionsChange={flow.setCompanions}
      onStaffMemberChange={flow.setStaffMemberId}
      onClassTrainerFilterChange={flow.setClassTrainerFilterName}
      onSubmit={flow.submit}
    />
    </Suspense>
  );
}

// ── Public component ───────────────────────────────────────────────────────────

export const BookingWidget = forwardRef<BookingWidgetHandle, BookingWidgetProps>(
  function BookingWidget({ slug, salon, openingHours: openingHoursProp, bookingBlocks: blocksProp, classSchedule: classScheduleProp, classScheduleOverrides: classScheduleOverridesProp, classScheduleStartDate, staffProfileBasePath, basePath = '', engineUrl = '', apiKey, accentGradient, successUrl, cancelUrl, locale: localeProp, formatPrice, onEvent }, ref) {

    // ── Opening hours ──────────────────────────────────────────────────
    const openingHours = useMemo(
      () => mergeOpeningHours(
        salon.working_hours as Record<string, { open?: string; close?: string; closed?: boolean }> | undefined,
        salon.opening_hours,
      ),
      [salon.working_hours, salon.opening_hours],
    );

    const resolvedHours  = openingHoursProp  ?? openingHours;
    const resolvedBlocks = blocksProp ?? normalizeBookingBlocks(
      salon.opening_hours && typeof salon.opening_hours === 'object'
        ? (salon.opening_hours as Record<string, unknown>).booking_blocks
        : null,
    );
    const salonClassSchedule = normalizeClassSchedule(
      salon.opening_hours && typeof salon.opening_hours === 'object'
        ? (salon.opening_hours as Record<string, unknown>).class_schedule
        : null,
    );
    const fallbackClassSchedule = normalizeClassSchedule(classScheduleProp);
    const resolvedClassSchedule =
      Object.keys(salonClassSchedule).length > 0 ? salonClassSchedule : fallbackClassSchedule;
    const resolvedClassScheduleOverrides = normalizeClassScheduleOverrides(
      salon.opening_hours && typeof salon.opening_hours === 'object'
        ? (salon.opening_hours as Record<string, unknown>).class_schedule_overrides
        : classScheduleOverridesProp,
    );

    // ── Slot config from salon settings ───────────────────────────────
    const slotIntervalMin = useMemo((): number => {
      const oh = salon.opening_hours;
      if (oh && typeof oh === 'object') {
        const v = Number((oh as Record<string, unknown>).slot_interval_min);
        if ([15, 20, 30, 45, 60].includes(v)) return v;
      }
      return 30;
    }, [salon.opening_hours]);

    const bookingAdvanceDays = useMemo((): number => {
      const oh = salon.opening_hours;
      if (oh && typeof oh === 'object') {
        const v = Number((oh as Record<string, unknown>).booking_advance_days);
        if (Number.isFinite(v) && v >= 1) return Math.round(v);
      }
      return 60;
    }, [salon.opening_hours]);

    // ── Locale ────────────────────────────────────────────────────────
    const providerLocale = normalizeLocale(
      localeProp ?? (typeof salon.language === 'string' ? salon.language : 'bg'),
    );
    const resolvedLocale = localeProp ?? (providerLocale === 'en' ? 'en-US' : 'bg-BG');

    // ── Services processing ────────────────────────────────────────────
    const serviceCatalog = useMemo(
      () => enrichServiceCategories(
        parseSalonServices(salon.services).map((s) => localizeService(s, providerLocale))
      ) as BookingCatalogService[],
      [salon.services, providerLocale],
    );

    const categoryTabs = useMemo(
      () => buildServiceCategoryTabs(serviceCatalog),
      [serviceCatalog],
    );

    const bookingServices = useMemo<BookingServiceItem[]>(() => {
      const out: BookingServiceItem[] = [];
      for (const svc of serviceCatalog) {
        const variants = Array.isArray(svc.variants) ? svc.variants : [];
        if (variants.length === 0) {
          out.push(svc as unknown as BookingServiceItem);
          continue;
        }
        for (const v of variants) {
          out.push({
            ...(svc as unknown as BookingServiceItem),
            id:       `${svc.id}::${v.label}`,
            name:     `${svc.name} – ${v.label}`,
            price:    Number(v.price ?? svc.price ?? 0) || 0,
            duration: Math.max(5, Number(v.duration ?? svc.duration ?? 30) || 30),
            variants: undefined,
          });
        }
      }
      return out;
    }, [serviceCatalog]);

    const onlinePaymentsEnabled = Boolean(
      salon.stripe_payments_enabled === true || salon.stripePaymentsEnabled === true,
    );

    // ── Derived display props ─────────────────────────────────────────
    const primaryColor = typeof salon.primary_color === 'string' && salon.primary_color
      ? salon.primary_color
      : '#5B21B6';

    return (
      <I18nProvider locale={providerLocale}>
        <BookingWidgetInner
          forwardedRef={ref}
          slug={slug}
          openingHours={resolvedHours}
          bookingBlocks={resolvedBlocks}
          classSchedule={resolvedClassSchedule}
          classScheduleOverrides={resolvedClassScheduleOverrides}
          classScheduleStartDate={classScheduleStartDate}
          staffProfileBasePath={staffProfileBasePath}
          slotIntervalMin={slotIntervalMin}
          bookingAdvanceDays={bookingAdvanceDays}
          bookingServices={bookingServices}
          onlinePaymentsEnabled={onlinePaymentsEnabled}
          serviceCatalog={serviceCatalog}
          categoryTabs={categoryTabs}
          engineUrl={engineUrl}
          apiKey={apiKey}
          primaryColor={primaryColor}
          accentGradient={accentGradient}
          successUrl={successUrl}
          cancelUrl={cancelUrl}
          locale={resolvedLocale}
          formatPrice={formatPrice}
          onEvent={onEvent}
          salonName={String(salon.name ?? '')}
          basePath={basePath}
        />
      </I18nProvider>
    );
  },
);
