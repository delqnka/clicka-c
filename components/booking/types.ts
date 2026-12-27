import type { OpeningDayRecord } from '@/lib/salon-opening-hours';
import type { BookingBlock } from '@/lib/booking-blocks';
import type { BookingClassSchedule, ClassScheduleOverride } from '@/lib/class-schedule';
import type { CancelPolicyAction } from '@/lib/cancellation-policy';
import type { Dispatch, SetStateAction } from 'react';

export type { OpeningDayRecord, BookingBlock, BookingClassSchedule, ClassScheduleOverride };

export type OccupiedSlot = { time: string; duration: number; quantity?: number; blocksAll?: boolean };

/** Whether the occupied slots for the selected day are known. */
export type SlotsStatus = 'loading' | 'ready' | 'error';

export type BookingSuccessDetails = {
  serviceName: string;
  dateLabel: string;
  time: string;
  quantity?: number;
  totalPrice?: number;
};

export type BookingCompanion = {
  name: string;
  phone: string;
  email: string;
  usePackage: boolean | null;
};

/** A read-only preview shown before a reservation consumes a package session. */
export type ActivePackageLookup = {
  // 'exhausted' — a package exists and is still valid, but every credit is
  // used up, so the client is told to buy a new one before this booking.
  // 'uncovered' — the client holds credits, but the package does not cover the
  // class being booked (a Reformer package against a Mat class). The server
  // will not spend a credit here, so the form must not promise one.
  status: 'idle' | 'checking' | 'found' | 'not_found' | 'exhausted' | 'uncovered' | 'error';
  package: {
    packageName: string;
    totalSessions: number;
    usedSessions: number;
    remainingSessions: number;
    expiresAt: string;
  } | null;
};

export type BookingOpenOptions = {
  lockService?: boolean;
  staffName?: string;
  trainerName?: string;
};

export type PublicStaffMember = {
  id: string;
  name: string;
  slug: string;
  bio: string | null;
  avatarUrl: string | null;
  serviceIds: string[];
};

/** One bookable row — either a base service or an expanded variant. */
export type BookingServiceItem = {
  id: string;
  name: string;
  description?: string;
  duration: number;
  capacity?: number;
  price?: number;
  original_price?: number;
  category?: string;
  images?: string[];
  variants?: { label: string; price: number; duration?: number }[];
  payment_type?: 'none' | 'deposit' | 'full' | 'optional_full';
  deposit_amount?: number;
  cancel_policy_hours?: number;
  cancel_policy_action?: CancelPolicyAction;
};

export type UseBookingFlowOptions = {
  /** Tenant identifier — maps to /api/bookings?slug= */
  slug: string;
  openingHours: OpeningDayRecord;
  bookingBlocks: BookingBlock[];
  /** Optional fixed class timetable. When populated, only these starts are bookable. */
  classSchedule?: BookingClassSchedule;
  classScheduleOverrides?: ClassScheduleOverride[];
  /** Minutes between bookable slot starts. Must be one of 15|20|30|45|60. */
  slotIntervalMin: number;
  /** How many calendar days ahead to allow bookings. */
  bookingAdvanceDays: number;
  /** Expanded flat list of bookable rows (variants already split out). */
  bookingServices: BookingServiceItem[];
  /** Whether this public salon can accept Stripe payments. */
  onlinePaymentsEnabled?: boolean;
  /** Engine origin for cross-domain API calls (Variant B separate repos). */
  engineUrl?: string;
  /** Optional public API key sent as `X-API-Key` to the engine. */
  apiKey?: string;
  /**
   * Absolute URL Stripe should redirect to after a successful payment.
   * Default: engine origin `/booking/success` (do NOT rely on this in a white-label client site).
   */
  successUrl?: string;
  /** Absolute URL Stripe should redirect to if the user cancels checkout. */
  cancelUrl?: string;
  /** BCP-47 locale used for the success-message date label. Default 'bg-BG'. */
  locale?: string;
  /**
   * Optional analytics callback. If provided, the SDK fires `booking_started`
   * and `booking_completed` here instead of touching window.fbq / gtag.
   */
  onEvent?: (
    name: 'booking_started' | 'booking_completed',
    payload?: { serviceName?: string; value?: number; currency?: string },
  ) => void;
};

export type UseBookingFlowReturn = {
  // Modal visibility
  bookingOpen: boolean;
  open: (serviceId?: string, options?: BookingOpenOptions) => void;
  close: () => void;
  lockedService: boolean;

  // Service selection
  selectedServiceIdxs: number[];
  toggleService: (idx: number) => void;
  totalDuration: number;
  totalPrice: number;
  baseTotalPrice: number;
  bookingQuantity: number;
  setBookingQuantity: (v: number) => void;
  selectedCapacity: number;
  selectedTimeRemaining: number | null;
  getRemainingCapacityForSlot: (
    date: string,
    time: string,
    durationMin: number,
    capacity: number,
    staffMemberId?: string | null,
  ) => number | null;
  selectedServices: BookingServiceItem[];

  // Date / time
  selectedDate: string;
  setDate: (d: string) => void;
  selectedTime: string;
  setTime: (t: string) => void;
  timeSlots: string[] | 'closed' | null;
  slotsStatus: SlotsStatus;
  retrySlots: () => void;
  minDate: string;
  maxDate: string;

  // Contact fields
  clientName: string;
  setClientName: (v: string) => void;
  clientPhone: string;
  setClientPhone: (v: string) => void;
  clientEmail: string;
  setClientEmail: (v: string) => void;
  /** Backward-compatible state for custom embeds; not rendered by the default modal. */
  notes: string;
  setNotes: (v: string) => void;
  usePackage: boolean | null;
  setUsePackage: (v: boolean | null) => void;
  packageLookup: ActivePackageLookup;
  companionLookups: ActivePackageLookup[];
  companions: BookingCompanion[];
  setCompanions: Dispatch<SetStateAction<BookingCompanion[]>>;

  // Staff (TEAM plan)
  staffMembers: PublicStaffMember[];
  selectedStaffMemberId: string | null;
  setStaffMemberId: (id: string) => void;
  classTrainerFilterName: string | null;
  setClassTrainerFilterName: (name: string | null) => void;

  // Submission
  isSubmitting: boolean;
  bookingError: string;
  bookingSuccess: string;
  bookingSuccessDetails: BookingSuccessDetails | null;
  payOnline: boolean;
  setPayOnline: (v: boolean) => void;
  submit: (e: React.FormEvent) => Promise<void>;
};

export type BookingWidgetHandle = {
  open: (serviceId?: string, options?: BookingOpenOptions) => void;
  close: () => void;
};

export type BookingWidgetProps = {
  /** Business slug used for all API calls. */
  slug: string;
  /** Raw salon record straight from DB / getPublicSalonPageData. */
  salon: Record<string, unknown>;
  /** Pre-processed opening hours. Derived from salon if omitted. */
  openingHours?: OpeningDayRecord;
  /** Pre-processed booking blocks. Derived from salon if omitted. */
  bookingBlocks?: BookingBlock[];
  /** Fixed class timetable. Derived from salon.opening_hours.class_schedule if omitted. */
  classSchedule?: BookingClassSchedule;
  /** One-off class occurrence edits for concrete dates. */
  classScheduleOverrides?: ClassScheduleOverride[];
  /** Optional ISO date (`YYYY-MM-DD`) before which class cards are hidden. */
  classScheduleStartDate?: string;
  /** Public base path for staff profiles. Default: `/book`. */
  staffProfileBasePath?: string;
  /** Base path for /terms and /privacy links. Default: ''. */
  basePath?: string;
  /**
   * Origin of the booking engine API.
   * Set this when the client site is a SEPARATE repo from the engine.
   * Example: 'https://app.alternine.co'
   * Leave empty (default) when the site runs inside the engine repo.
   */
  engineUrl?: string;
  /** Optional public API key sent as `X-API-Key` to the engine. */
  apiKey?: string;
  /** CSS gradient string for accent fills. Defaults to a solid gradient from primaryColor. */
  accentGradient?: string;
  /**
   * Stripe success redirect URL (white-label: keep users on the salon's own domain).
   * Should land on a page that reads `?booking_id=` from the query string.
   */
  successUrl?: string;
  /** Stripe cancel redirect URL. */
  cancelUrl?: string;
  /** BCP-47 locale for date/label formatting. If omitted, falls back to `salon.language`. */
  locale?: string;
  /** Pluggable price formatter. Default: `${n} €`. */
  formatPrice?: (amount: number) => string;
  /** Analytics callback. If provided, replaces direct window.fbq / gtag calls. */
  onEvent?: (
    name: 'booking_started' | 'booking_completed',
    payload?: { serviceName?: string; value?: number; currency?: string },
  ) => void;
};

export type BookingProviderScheduleProps = {
  /**
   * Fallback fixed class timetable. The salon admin timetable from
   * `salon.opening_hours.class_schedule` wins when it has rows.
   */
  classSchedule?: BookingClassSchedule;
  classScheduleOverrides?: ClassScheduleOverride[];
  /** Optional ISO date (`YYYY-MM-DD`) before which class cards are hidden. */
  classScheduleStartDate?: string;
  /** Public base path for staff profiles. Default: `/book`. */
  staffProfileBasePath?: string;
};
