import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@/lib/db';
import {
  claimOfferSlotAfterBooking,
  deleteBookingById,
  insertBookingIfNoOverlap,
} from '@/lib/booking-insert';
import { dispatchBookingNotifications } from '@/lib/booking-notifications';
import { inspectEmail, normalizeEmail } from '@/lib/email-validation';
import {
  formatLegacyDateDMY,
  isCancelledStatus,
  parseTimeToMinutes,
} from '@/lib/booking-time';
import { ensureBookingsSchema } from '@/lib/ensure-bookings-schema';
import { ensureStaffSchema } from '@/lib/ensure-staff-schema';
import { ensureOffersSchema } from '@/lib/ensure-offers-schema';
import { offerHasSpotsLeft, offerVisibleToClient } from '@/lib/salon-offers';
import type { SalonOfferRow } from '@/lib/salon-offers';
import { requireAdminRequestAccess, resolveSalonBySlugOrHost } from '@/lib/admin-auth';
import { normalizeServices } from '@/lib/salon-services';
import { isDateBlockedAllDay, isBlockedForStartTime, normalizeBookingBlocks } from '@/lib/booking-blocks';
import { findClassSlotForBooking, getClassSlotsForDate, getClassSlotsForDateWithOverrides, normalizeClassSchedule, normalizeTrainerName } from '@/lib/class-schedule';
import { listClassScheduleOverrides } from '@/lib/class-schedule-overrides';
import { runAfterResponse } from '@/lib/run-after-response';
import { sendBookingConfirmation, sendGoogleReviewInvitation } from '@/lib/resend';
import { loadExternalCalendarEventsForRange } from '@/lib/calendar-external-events';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';
import { getStaffMemberById, getStaffMembers } from '@/lib/staff-members';
import { consumePackageForCompletedBooking, findActiveClientPackage, restorePackageCreditForBooking } from '@/lib/client-packages';
import { normalizePhoneForMatch } from '@/lib/salon-clients';

type BookingStatus = 'pending' | 'confirmed' | 'cancelled' | 'completed';
type OccupiedSlot = { time: string; duration: number; quantity: number; blocksAll?: boolean };

// CORS for public endpoints — allows BookingWidget from separate client repos.
const PUBLIC_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
} as const;

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: PUBLIC_CORS });
}

function formatBgDateDMY(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('bg-BG');
}

function normalizeServiceCapacity(value: unknown): number {
  const capacity = Number(value);
  return Number.isFinite(capacity) ? Math.max(1, Math.round(capacity)) : 1;
}

function isIsoDate(value: string | null): value is string {
  return Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value));
}

function resolveBookingCapacity(
  services: ReturnType<typeof normalizeServices>,
  serviceName: string,
): number {
  const requestedNames = serviceName
    .split(' + ')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (requestedNames.length === 0) return 1;

  const capacities = requestedNames.map((requestedName) => {
    const matched = services.find((service) => {
      const normalized = service.name.toLowerCase();
      return requestedName === normalized || requestedName.includes(normalized);
    });
    return normalizeServiceCapacity((matched as Record<string, unknown> | undefined)?.capacity);
  });

  return Math.max(1, Math.min(...capacities));
}

/**
 * A package is a payment method, never a bookable service. Older admin flows
 * could send the package title in `serviceName`, which made a single class
 * look like an €80 package sale in the schedule and revenue reports.
 */
async function isPackageNameUsedAsService(
  salonId: string,
  serviceName: string,
  services: ReturnType<typeof normalizeServices>,
): Promise<boolean> {
  const normalizedName = serviceName.trim().toLowerCase();
  if (!normalizedName) return false;
  if (services.some((service) => service.name.trim().toLowerCase() === normalizedName)) {
    return false;
  }

  const rows = await sql`
    SELECT 1
    FROM client_packages
    WHERE salon_id = ${salonId}
      AND lower(trim(package_name)) = ${normalizedName}
    LIMIT 1
  `.catch(() => [] as Record<string, unknown>[]);
  return rows.length > 0;
}

async function resolveSalonFromRequest(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const lookup = await resolveSalonBySlugOrHost({
    slug: request.headers.get('x-salon-slug') || searchParams.get('slug'),
    host: request.headers.get('host'),
    includeInactive: false,
  });

  if (!lookup) {
    return { error: NextResponse.json({ error: 'Неидентифициран салон' }, { status: 400 }) } as const;
  }

  const salons = await sql`
    SELECT CAST(id AS text) AS salon_id, name, email, slug, phone, city, address,
           owner_name, telegram_chat_id, google_place_id, opening_hours, language,
           custom_domain
    FROM salons
    WHERE slug = ${lookup.slug} AND is_active = true
  `;

  if (salons.length === 0) {
    return { error: NextResponse.json({ error: 'Салонът не е намерен' }, { status: 404 }) } as const;
  }

  return { salonSlug: lookup.slug, salon: salons[0] } as const;
}

export async function GET(request: NextRequest) {
  const { searchParams: requestSearchParams } = new URL(request.url);

  if (requestSearchParams.get('public') === '1' && requestSearchParams.get('date')) {
    // Rate limit public slot checks — 30 requests per minute per IP to stop enumeration
    const ip = getClientIp(request as unknown as Request);
    const rl = await checkRateLimit('bookings-public', ip, 30, 60 * 1000);
    if (rl.limited) {
      return NextResponse.json({ error: 'Твърде много заявки.' }, { status: 429, headers: PUBLIC_CORS });
    }

    const resolved = await resolveSalonFromRequest(request);
    if ('error' in resolved) return resolved.error;
    const salonId = String((resolved.salon as Record<string, unknown>).salon_id ?? '');
    const date = String(requestSearchParams.get('date') ?? '').trim();
    if (!date) return NextResponse.json({ occupied: [] });
    const legacyDate = formatLegacyDateDMY(date);
    // For TEAM salons the widget passes staffMemberId so slots are scoped per staff.
    const staffMemberId = requestSearchParams.get('staffMemberId')?.trim() || null;
    const occupiedRows = await sql`
      SELECT time, service_duration, booking_quantity, status
      FROM bookings
      WHERE salon_id = ${salonId}
        AND date IN (${date}, ${legacyDate ?? date})
        AND NOT (
          payment_status IN ('pending', 'unpaid')
          AND created_at < now() - interval '5 minutes'
        )
        AND (${staffMemberId}::uuid IS NULL OR staff_member_id = ${staffMemberId}::uuid)
      ORDER BY time ASC
    `;
    const occupied: OccupiedSlot[] = occupiedRows
      .filter((r) => !isCancelledStatus((r as Record<string, unknown>).status))
      .map((r) => {
        const row = r as Record<string, unknown>;
        const mins = parseTimeToMinutes(row.time);
        if (mins == null) return null;
        const hh = String(Math.floor(mins / 60)).padStart(2, '0');
        const mm = String(mins % 60).padStart(2, '0');
        return {
          time: `${hh}:${mm}`,
          duration: Math.max(5, Number(row.service_duration ?? 30) || 30),
          quantity: Math.max(1, Math.round(Number(row.booking_quantity ?? 1) || 1)),
        };
      })
      .filter((x): x is OccupiedSlot => x != null);

    const bookingBlocks = normalizeBookingBlocks(
      resolved.salon.opening_hours && typeof resolved.salon.opening_hours === 'object'
        ? (resolved.salon.opening_hours as Record<string, unknown>).booking_blocks
        : null,
    );
    for (const block of bookingBlocks) {
      if (block.date !== date) continue;
      if (block.allDay) {
        occupied.push({ time: '00:00', duration: 24 * 60, quantity: 1, blocksAll: true });
        continue;
      }
      const startMins = block.start ? parseTimeToMinutes(block.start) : null;
      const endMins = block.end ? parseTimeToMinutes(block.end) : null;
      if (startMins == null || endMins == null || endMins <= startMins || !block.start) continue;
      occupied.push({
        time: block.start,
        duration: Math.max(5, endMins - startMins),
        quantity: 1,
        blocksAll: true,
      });
    }

    const externalEvents = await loadExternalCalendarEventsForRange(salonId, date, date).catch(() => []);
    for (const ev of externalEvents) {
      if (ev.allDay) continue;
      const startMins = parseTimeToMinutes(ev.startTime);
      const endMins = parseTimeToMinutes(ev.endTime);
      if (startMins == null || endMins == null) continue;
      const duration = Math.max(5, endMins - startMins);
      occupied.push({ time: ev.startTime, duration, quantity: 1, blocksAll: true });
    }

    return NextResponse.json({ occupied }, { headers: PUBLIC_CORS });
  }

  const auth = await requireAdminRequestAccess(request, requestSearchParams.get('slug'));
  if (!auth.ok) return auth.response;

  const resolved = await resolveSalonFromRequest(request);
  if ('error' in resolved) return resolved.error;

  const status = requestSearchParams.get('status') as BookingStatus | null;
  const limitRaw = requestSearchParams.get('limit');
  const limit = Math.min(Math.max(Number(limitRaw ?? '50') || 50, 1), 500);
  const before = requestSearchParams.get('before'); // cursor: YYYY-MM-DD
  const from = requestSearchParams.get('from')?.trim() ?? null;
  const to = requestSearchParams.get('to')?.trim() ?? null;

  if (status && !['pending', 'confirmed', 'cancelled', 'completed'].includes(status)) {
    return NextResponse.json({ error: 'Невалиден статус' }, { status: 400 });
  }

  const salonId = String((resolved.salon as Record<string, unknown>).salon_id ?? '');
  await ensureStaffSchema();

  const rows = isIsoDate(from) && isIsoDate(to)
    ? status
      ? await sql`
          SELECT b.id, b.client_name, b.client_phone, b.client_email,
            b.service_name, b.service_price, b.service_duration, b.booking_quantity,
            CAST(b.staff_member_id AS text) AS staff_member_id,
            sm.name AS staff_name,
            b.date, b.time, b.status, b.payment_status, b.amount_paid, b.notes, b.created_at
          FROM bookings b
          LEFT JOIN staff_members sm ON sm.id = b.staff_member_id
          WHERE b.salon_id = ${salonId}
            AND b.status = ${status}
            AND (
              (date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND date >= ${from} AND date <= ${to})
              OR (
                date ~ '^[0-9]{2}\\.[0-9]{2}\\.[0-9]{4}$'
                AND to_date(date, 'DD.MM.YYYY') >= ${from}::date
                AND to_date(date, 'DD.MM.YYYY') <= ${to}::date
              )
            )
          ORDER BY
            CASE
              WHEN date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN date::date
              WHEN date ~ '^[0-9]{2}\\.[0-9]{2}\\.[0-9]{4}$' THEN to_date(date, 'DD.MM.YYYY')
              ELSE NULL
            END DESC,
            b.time DESC
          LIMIT ${limit}
        `
      : await sql`
          SELECT b.id, b.client_name, b.client_phone, b.client_email,
            b.service_name, b.service_price, b.service_duration, b.booking_quantity,
            CAST(b.staff_member_id AS text) AS staff_member_id,
            sm.name AS staff_name,
            b.date, b.time, b.status, b.payment_status, b.amount_paid, b.notes, b.created_at
          FROM bookings b
          LEFT JOIN staff_members sm ON sm.id = b.staff_member_id
          WHERE b.salon_id = ${salonId}
            AND (
              (date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND date >= ${from} AND date <= ${to})
              OR (
                date ~ '^[0-9]{2}\\.[0-9]{2}\\.[0-9]{4}$'
                AND to_date(date, 'DD.MM.YYYY') >= ${from}::date
                AND to_date(date, 'DD.MM.YYYY') <= ${to}::date
              )
            )
          ORDER BY
            CASE
              WHEN date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN date::date
              WHEN date ~ '^[0-9]{2}\\.[0-9]{2}\\.[0-9]{4}$' THEN to_date(date, 'DD.MM.YYYY')
              ELSE NULL
            END DESC,
            b.time DESC
          LIMIT ${limit}
        `
    : status
    ? before
      ? await sql`
          SELECT b.id, b.client_name, b.client_phone, b.client_email,
            b.service_name, b.service_price, b.service_duration, b.booking_quantity,
            CAST(b.staff_member_id AS text) AS staff_member_id,
            sm.name AS staff_name,
            b.date, b.time, b.status, b.payment_status, b.amount_paid, b.notes, b.created_at
          FROM bookings b
          LEFT JOIN staff_members sm ON sm.id = b.staff_member_id
          WHERE b.salon_id = ${salonId} AND b.status = ${status} AND b.date < ${before}
          ORDER BY b.date DESC, b.time DESC
          LIMIT ${limit}
        `
      : await sql`
          SELECT b.id, b.client_name, b.client_phone, b.client_email,
            b.service_name, b.service_price, b.service_duration, b.booking_quantity,
            CAST(b.staff_member_id AS text) AS staff_member_id,
            sm.name AS staff_name,
            b.date, b.time, b.status, b.payment_status, b.amount_paid, b.notes, b.created_at
          FROM bookings b
          LEFT JOIN staff_members sm ON sm.id = b.staff_member_id
          WHERE b.salon_id = ${salonId} AND b.status = ${status}
          ORDER BY b.date DESC, b.time DESC
          LIMIT ${limit}
        `
    : before
      ? await sql`
          SELECT b.id, b.client_name, b.client_phone, b.client_email,
            b.service_name, b.service_price, b.service_duration, b.booking_quantity,
            CAST(b.staff_member_id AS text) AS staff_member_id,
            sm.name AS staff_name,
            b.date, b.time, b.status, b.payment_status, b.amount_paid, b.notes, b.created_at
          FROM bookings b
          LEFT JOIN staff_members sm ON sm.id = b.staff_member_id
          WHERE b.salon_id = ${salonId} AND b.date < ${before}
          ORDER BY b.date DESC, b.time DESC
          LIMIT ${limit}
        `
      : await sql`
          SELECT b.id, b.client_name, b.client_phone, b.client_email,
            b.service_name, b.service_price, b.service_duration, b.booking_quantity,
            CAST(b.staff_member_id AS text) AS staff_member_id,
            sm.name AS staff_name,
            b.date, b.time, b.status, b.payment_status, b.amount_paid, b.notes, b.created_at
          FROM bookings b
          LEFT JOIN staff_members sm ON sm.id = b.staff_member_id
          WHERE b.salon_id = ${salonId}
          ORDER BY b.date DESC, b.time DESC
          LIMIT ${limit}
        `;

  const nextCursor = rows.length === limit
    ? String((rows[rows.length - 1] as Record<string, unknown>).date ?? '')
    : null;

  // A package label in the admin schedule must come from the immutable usage
  // record, never from a fuzzy name/phone match. That keeps past bookings
  // correct even after a client buys another package or changes contacts.
  const packageUsages = await sql`
    SELECT
      u.booking_id::text AS booking_id,
      cp.package_name,
      cp.total_sessions,
      cp.used_sessions,
      GREATEST(0, cp.total_sessions - cp.used_sessions)::int AS remaining_sessions,
      COALESCE(u.credit_value_snapshot, COALESCE(cp.price, def.price) / NULLIF(cp.total_sessions, 0)) AS credit_value
    FROM client_package_usages u
    INNER JOIN client_packages cp ON cp.id = u.package_id
    LEFT JOIN client_package_definitions def ON def.id = cp.package_definition_id
    WHERE u.salon_id = ${salonId}
  `.catch(() => [] as Record<string, unknown>[]);
  const packageUsageByBookingId = new Map(
    packageUsages.map((usage) => [
      String(usage.booking_id ?? ''),
      {
        packageName: String(usage.package_name ?? ''),
        totalSessions: Math.max(1, Number(usage.total_sessions) || 1),
        usedSessions: Math.max(0, Number(usage.used_sessions) || 0),
        remainingSessions: Math.max(0, Number(usage.remaining_sessions) || 0),
        isApplied: true,
        creditValue: usage.credit_value == null ? null : Number(usage.credit_value),
      },
    ]),
  );
  // A reservation created before package enforcement (or manually by the
  // studio) may legitimately have no consumed credit. Still show the active
  // package in the schedule, without claiming that a credit was deducted.
  const activePackages = await sql`
    SELECT package_name, total_sessions, used_sessions, client_phone, client_email
    FROM client_packages
    WHERE salon_id = ${salonId}
      AND expires_at >= CURRENT_DATE
      AND used_sessions < total_sessions
  `.catch(() => [] as Record<string, unknown>[]);
  const activePackageByEmail = new Map<string, Record<string, unknown>>();
  const activePackageByPhone = new Map<string, Record<string, unknown>>();
  const ambiguousPackageEmails = new Set<string>();
  for (const pkg of activePackages) {
    const email = String(pkg.client_email ?? '').trim().toLowerCase();
    const phone = normalizePhoneForMatch(String(pkg.client_phone ?? ''));
    if (email) {
      if (activePackageByEmail.has(email)) {
        activePackageByEmail.delete(email);
        ambiguousPackageEmails.add(email);
      } else if (!ambiguousPackageEmails.has(email)) {
        activePackageByEmail.set(email, pkg);
      }
    }
    if (phone && !activePackageByPhone.has(phone)) activePackageByPhone.set(phone, pkg);
  }
  const bookingsWithPackageUsage = rows.map((booking) => ({
    ...booking,
    package_usage: (() => {
      const applied = packageUsageByBookingId.get(String((booking as Record<string, unknown>).id ?? ''));
      if (applied) return applied;
      const row = booking as Record<string, unknown>;
      const email = String(row.client_email ?? '').trim().toLowerCase();
      const phone = normalizePhoneForMatch(String(row.client_phone ?? ''));
      const pkg = (phone ? activePackageByPhone.get(phone) : undefined) ?? (email ? activePackageByEmail.get(email) : undefined);
      if (!pkg) return null;
      const totalSessions = Math.max(1, Number(pkg.total_sessions) || 1);
      const usedSessions = Math.min(totalSessions, Math.max(0, Number(pkg.used_sessions) || 0));
      return {
        packageName: String(pkg.package_name ?? ''),
        totalSessions,
        usedSessions,
        remainingSessions: Math.max(0, totalSessions - usedSessions),
        isApplied: false,
      };
    })(),
  }));

  return NextResponse.json({ bookings: bookingsWithPackageUsage, nextCursor });
}

export async function POST(request: NextRequest) {
  try {
    await ensureBookingsSchema();
    await ensureStaffSchema();
  } catch (err) {
    console.error('[bookings POST] schema', err);
    return NextResponse.json(
      { error: 'Резервационната система не е налична. Моля опитайте по-късно.' },
      { status: 503 },
    );
  }

  const resolved = await resolveSalonFromRequest(request);
  if ('error' in resolved) return resolved.error;

  let body: {
    clientName: string;
    clientPhone: string;
    clientEmail?: string;
    serviceName: string;
    servicePrice: number;
    serviceDuration: number;
    date: string;
    time: string;
    notes?: string;
    usePackage?: boolean;
    offerId?: string;
    requiresPayment?: boolean;
    staffMemberId?: string;
    staffMemberName?: string;
    bookingQuantity?: number;
    adminCreate?: boolean;
  };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Невалидни данни' }, { status: 400 });
  }

  const {
    clientName,
    clientPhone,
    clientEmail,
    serviceName,
    servicePrice,
    serviceDuration,
    date,
    time,
    notes,
    usePackage,
    offerId,
    requiresPayment,
    staffMemberId: rawStaffMemberId,
    staffMemberName: rawStaffMemberName,
    bookingQuantity: rawBookingQuantity,
    adminCreate,
  } = body;
  const isAdminCreate = adminCreate === true;
  let staffMemberId = rawStaffMemberId?.trim() || null;
  const staffMemberName = typeof rawStaffMemberName === 'string' ? rawStaffMemberName.trim() : '';
  const normalizedNotes = typeof notes === 'string' ? notes.trim() : '';
  const normalizedOfferId = typeof offerId === 'string' ? offerId.trim() : '';
  const skipNotifications = requiresPayment === true;
  const requestedPackage = usePackage === true;

  if (!clientName || !clientPhone || (!isAdminCreate && !clientEmail) || !serviceName || !date || !time) {
    return NextResponse.json(
      { error: 'Моля попълнете всички задължителни полета' },
      { status: 400 }
    );
  }

  const normalizedClientEmail = normalizeEmail(clientEmail);
  if (normalizedClientEmail) {
    const emailCheck = inspectEmail(normalizedClientEmail);
    if (emailCheck.status === 'invalid') {
      return NextResponse.json({ error: 'Моля, въведете валиден имейл адрес.' }, { status: 400 });
    }
    if (emailCheck.status === 'likely_typo') {
      // Domain is a typo (e.g. gmail.bg) → the confirmation would silently
      // bounce. Reject with the corrected address so it can be fixed on the spot.
      return NextResponse.json(
        {
          error: `Имейл адресът изглежда сгрешен и писмото няма да бъде доставено. Имахте предвид ${emailCheck.suggestion}?`,
          suggestedEmail: emailCheck.suggestion,
        },
        { status: 400 },
      );
    }
  }

  const salonId = String((resolved.salon as Record<string, unknown>).salon_id ?? '');
  if (isAdminCreate) {
    const auth = await requireAdminRequestAccess(request, request.nextUrl.searchParams.get('slug'));
    if (!auth.ok) return auth.response;
    if (auth.salon.salonId !== salonId) {
      return NextResponse.json({ error: 'Нямате достъп до този салон.' }, { status: 401 });
    }
  }
  const bookingId = crypto.randomUUID();
  // The booked service must be resolved before picking a package, so a package
  // is only applied when it actually covers that service. Populated from the
  // class slot / matched service below, then used for package eligibility.
  let bookedServiceId: string | null = null;
  let resolvedServiceName = String(serviceName).trim();
  let priceValue =
    servicePrice != null && Number.isFinite(Number(servicePrice)) ? Number(servicePrice) : null;
  let durationValue =
    serviceDuration != null && Number.isFinite(Number(serviceDuration))
      ? Math.round(Number(serviceDuration))
      : null;
  let bookingOfferId: string | null = null;

  if (normalizedOfferId) {
    await ensureOffersSchema();
    const offerRows = await sql`
      SELECT id, title, description, discount, images, is_active, valid_until,
             campaign_valid_from, campaign_valid_until, max_claims, total_claims, duration_min
      FROM salon_offers
      WHERE id = ${normalizedOfferId}::uuid AND salon_id = ${salonId}
      LIMIT 1
    `;
    if (offerRows.length === 0) {
      return NextResponse.json({ error: 'Офертата не е намерена.' }, { status: 404 });
    }
    const offer = offerRows[0] as SalonOfferRow;
    if (!offerVisibleToClient(offer)) {
      return NextResponse.json(
        { error: 'Тази оферта вече не е налична за резервация.' },
        { status: 400 },
      );
    }
    if (!offerHasSpotsLeft(offer)) {
      return NextResponse.json(
        { error: 'Всички места по тази оферта са заети.' },
        { status: 409 },
      );
    }
    resolvedServiceName = `[Оферта] ${String(offer.title ?? '').trim()}`;
    durationValue = Math.max(15, Number(offer.duration_min ?? 60) || 60);
    if (offer.discount != null && Number.isFinite(Number(offer.discount))) {
      priceValue = null;
    }
    bookingOfferId = normalizedOfferId;
  }

  const bookingBlocks = normalizeBookingBlocks(
    resolved.salon.opening_hours && typeof resolved.salon.opening_hours === 'object'
      ? (resolved.salon.opening_hours as Record<string, unknown>).booking_blocks
      : null
  );
  const classSchedule = normalizeClassSchedule(
    resolved.salon.opening_hours && typeof resolved.salon.opening_hours === 'object'
      ? (resolved.salon.opening_hours as Record<string, unknown>).class_schedule
      : null
  );
  if (isDateBlockedAllDay(bookingBlocks, date)) {
    return NextResponse.json(
      { error: 'Салонът не работи на избраната дата. Моля изберете друга.' },
      { status: 400 }
    );
  }

  const classOverrides = await listClassScheduleOverrides(salonId, date, date).catch(() => []);
  const effectiveClassSchedule = classOverrides.length > 0
    ? { [String(new Date(`${date}T12:00:00`).getDay())]: getClassSlotsForDateWithOverrides(classSchedule, date, classOverrides) }
    : classSchedule;
  const classSlotsForDay = getClassSlotsForDate(effectiveClassSchedule, date);
  let classSlotCapacity: number | null = null;
  let classOccurrence: {
    originalDate: string;
    originalTime: string;
    originalClassName: string;
    originalTrainer: string;
  } | null = null;
  const salonServicesRaw = await sql`SELECT services FROM salons WHERE CAST(id AS text) = ${salonId} LIMIT 1`;
  const salonServices = normalizeServices((salonServicesRaw[0] as Record<string, unknown> | undefined)?.services ?? []);
  if (classSlotsForDay.length > 0) {
    const staffMember = staffMemberId ? await getStaffMemberById(staffMemberId).catch(() => null) : null;
    const requestedTrainerName = staffMember?.name ?? staffMemberName;
    const classSlot = findClassSlotForBooking(effectiveClassSchedule, date, time, requestedTrainerName);
    if (!classSlot || !requestedTrainerName) {
      return NextResponse.json(
        { error: 'Избраният час не е част от активния график. Моля изберете час от графика.' },
        { status: 400 },
      );
    }
    if (!staffMemberId) {
      const staff = await getStaffMembers(salonId).catch(() => []);
      const matchedStaff = staff.find((member) => normalizeTrainerName(member.name) === normalizeTrainerName(requestedTrainerName));
      if (!matchedStaff) {
        return NextResponse.json(
          { error: 'Треньорката от графика не е намерена в екипа. Моля проверете настройките.' },
          { status: 400 },
        );
      }
      staffMemberId = matchedStaff.id;
    }
    classSlotCapacity = classSlot.capacity;
    const matchingOverride = classOverrides.find((override) => (
      override.date === date &&
      override.start === classSlot.start &&
      normalizeTrainerName(override.trainer) === normalizeTrainerName(classSlot.trainer) &&
      normalizeTrainerName(override.className ?? '') === normalizeTrainerName(classSlot.className ?? '')
    ));
    classOccurrence = {
      originalDate: matchingOverride?.originalDate ?? date,
      originalTime: matchingOverride?.originalTime ?? classSlot.start,
      originalClassName: matchingOverride?.originalClassName ?? (classSlot.className ?? ''),
      originalTrainer: matchingOverride?.originalTrainer ?? classSlot.trainer,
    };
    durationValue = Math.max(5, parseTimeToMinutes(classSlot.end)! - parseTimeToMinutes(classSlot.start)!);
    const classSlotService = classSlot.serviceId
      ? salonServices.find((service) => service.id === classSlot.serviceId)
      : null;
    if (classSlotService) {
      resolvedServiceName = classSlotService.name;
      bookedServiceId = classSlotService.id ?? null;
      priceValue = Number.isFinite(Number(classSlotService.price)) ? Number(classSlotService.price) : priceValue;
    } else if (classSlot.className?.trim()) {
      resolvedServiceName = classSlot.className.trim();
      if (classSlot.price != null) priceValue = classSlot.price;
    } else if (isAdminCreate) {
      const likelyClassService = salonServices.find((service) => {
        const capacity = Math.max(1, Number(service.capacity ?? 1) || 1);
        return capacity >= Math.max(1, Number(classSlot.capacity ?? 1) || 1);
      }) ?? salonServices.find((service) => Math.max(1, Number(service.capacity ?? 1) || 1) > 1);
      if (likelyClassService) {
        resolvedServiceName = likelyClassService.name;
        bookedServiceId = likelyClassService.id ?? null;
        priceValue = Number.isFinite(Number(likelyClassService.price)) ? Number(likelyClassService.price) : priceValue;
      }
    }
    // Fall back to the class slot's own service id even when the service is no
    // longer in the salon catalog, so package eligibility still has an id.
    if (!bookedServiceId && classSlot.serviceId) bookedServiceId = classSlot.serviceId;
    if (classSlot.price != null) priceValue = classSlot.price;
  }
  if (isBlockedForStartTime(bookingBlocks, date, time, durationValue ?? 30)) {
    return NextResponse.json(
      { error: 'Избраният час е блокиран. Моля изберете друг свободен час.' },
      { status: 400 }
    );
  }

  const externalEvents = await loadExternalCalendarEventsForRange(salonId, date, date).catch(() => []);
  const bookingDuration = durationValue ?? 30;
  const bookingStart = parseTimeToMinutes(time) ?? 0;
  const bookingEnd = bookingStart + bookingDuration;
  for (const ev of externalEvents) {
    if (ev.allDay) continue;
    const evStart = parseTimeToMinutes(ev.startTime);
    const evEnd = parseTimeToMinutes(ev.endTime);
    if (evStart == null || evEnd == null) continue;
    if (bookingStart < evEnd && bookingEnd > evStart) {
      return NextResponse.json(
        { error: 'Този час е зает от друг ангажимент. Моля изберете друг свободен час.' },
        { status: 409 },
      );
    }
  }

  // Determine booking status: check if the matched service requires manual confirmation
  const matchedService = salonServices.find(
    (s) => s.name.toLowerCase() === resolvedServiceName.toLowerCase() ||
           resolvedServiceName.toLowerCase().includes(s.name.toLowerCase()),
  );
  if (priceValue == null && matchedService?.price != null && Number.isFinite(Number(matchedService.price))) {
    priceValue = Number(matchedService.price);
  }
  if (await isPackageNameUsedAsService(salonId, resolvedServiceName, salonServices)) {
    return NextResponse.json(
      { error: 'Избран е пакет като услуга. Избери клас/услуга; пакетът се прилага отделно като начин на плащане.' },
      { status: 400 },
    );
  }

  // Package selection runs here, once the booked service is fully resolved, so
  // a credit is only drawn from a package that actually covers this service.
  if (!bookedServiceId && matchedService?.id) bookedServiceId = matchedService.id;
  let selectedPackage: Awaited<ReturnType<typeof findActiveClientPackage>> = null;
  // Public bookings cannot bypass an active package: the server, not the
  // browser toggle, is authoritative for whether a credit must be used.
  // Admin-created reservations retain the explicit override for corrections.
  if (!isAdminCreate || requestedPackage) {
    selectedPackage = await findActiveClientPackage({
      salonId,
      clientName,
      clientPhone,
      clientEmail: normalizedClientEmail,
      serviceId: bookedServiceId,
    });
    if (requestedPackage && !selectedPackage) {
      return NextResponse.json(
        { error: 'Не открихме активен пакет, който покрива тази услуга, с това име, телефон или имейл. Проверете данните или изберете друг начин на плащане.' },
        { status: 400 },
      );
    }
  }
  const shouldUsePackage = requestedPackage || (!isAdminCreate && Boolean(selectedPackage));

  const bookingCapacity = classSlotCapacity ?? resolveBookingCapacity(salonServices, resolvedServiceName);
  const bookingQuantity = Math.max(1, Math.round(Number(rawBookingQuantity ?? 1) || 1));
  if (bookingQuantity > bookingCapacity) {
    return NextResponse.json(
      { error: `За този час има максимум ${bookingCapacity} места.` },
      { status: 400 },
    );
  }
  const bookingStatus = isAdminCreate || matchedService?.requires_confirmation !== true ? 'confirmed' : 'pending';

  let insertedBooking: { id: string; manageToken: string } | null = null;
  try {
    insertedBooking = await insertBookingIfNoOverlap({
      id: bookingId,
      salonId,
      staffMemberId,
      clientName,
      clientPhone,
      clientEmail: normalizedClientEmail,
      serviceName: resolvedServiceName,
      servicePrice: priceValue,
      serviceDuration: Math.max(5, durationValue ?? 30),
      capacity: bookingCapacity,
      quantity: bookingQuantity,
      date,
      time,
      notes: normalizedNotes,
      offerId: bookingOfferId,
      status: bookingStatus,
      classOccurrence,
    });
  } catch (err) {
    const dbErr = err as { code?: string } | null;
    if (dbErr?.code === '23505') {
      return NextResponse.json(
        { error: 'Този час току-що беше зает. Моля изберете друг свободен час.' },
        { status: 409 },
      );
    }
    console.error('[bookings POST]', err);
    return NextResponse.json(
      { error: 'Резервацията не можа да бъде записана. Моля опитайте отново.' },
      { status: 500 },
    );
  }

  if (!insertedBooking) {
    const legacyDate = formatLegacyDateDMY(date);
    const conflicting = await sql`
      SELECT id, date, time, service_duration, status, client_name
      FROM bookings
      WHERE salon_id = ${salonId}
        AND date IN (${date}, ${legacyDate ?? date})
        AND lower(trim(coalesce(status, ''))) NOT IN ('cancelled', 'canceled', 'отказана', 'анулирана')
      ORDER BY time
    `;
    console.error('[bookings POST] overlap rejection', {
      requestedDate: date,
      requestedTime: time,
      requestedDuration: durationValue ?? 30,
      salonId,
      conflictingBookings: conflicting.map((r: Record<string, unknown>) => ({
        id: r.id, date: r.date, time: r.time, duration: r.service_duration, status: r.status,
      })),
    });
    return NextResponse.json(
      { error: 'Този час току-що се запълни. Моля изберете друг свободен час.' },
      { status: 409 },
    );
  }

  // A package booking reserves a credit immediately — the reservation may be
  // pending the studio's confirmation, but the client must not be able to use
  // the same final credit for a second booking in the meantime.
  const packageUsage = shouldUsePackage
    ? await consumePackageForCompletedBooking({
        salonId,
        bookingId: insertedBooking.id,
        clientName,
        clientPhone,
        clientEmail: normalizedClientEmail,
        packageId: selectedPackage?.id ?? null,
        // Never let a credit be drawn for a service the package does not cover,
        // even when the caller explicitly asked to use a package.
        serviceId: bookedServiceId,
      }).catch((err) => {
        console.error('[bookings POST] package consume failed', err);
        return null;
      })
    : null;

  if (shouldUsePackage && !packageUsage) {
    await deleteBookingById(insertedBooking.id, salonId).catch((err) => {
      console.error('[bookings POST] rollback unavailable package booking failed', err);
    });
    return NextResponse.json(
      { error: 'Този пакет вече няма свободен кредит. Моля обновете страницата и изберете друг начин на плащане.' },
      { status: 409 },
    );
  }

  if (bookingOfferId) {
    const claimed = await claimOfferSlotAfterBooking(bookingOfferId, salonId);
    if (!claimed) {
      if (packageUsage) {
        await restorePackageCreditForBooking({ salonId, bookingId: insertedBooking.id }).catch((err) => {
          console.error('[bookings POST] package restore after offer rejection failed', err);
        });
      }
      await deleteBookingById(insertedBooking.id, salonId);
      return NextResponse.json(
        { error: 'Всички места по тази оферта са заети.' },
        { status: 409 },
      );
    }
  }

  const bookingDetails = {
    bookingId: insertedBooking.id,
    manageToken: insertedBooking.manageToken,
    salonId,
    salonSlug: resolved.salonSlug,
    clientName,
    clientPhone,
    clientEmail: normalizedClientEmail,
    serviceName: resolvedServiceName,
    servicePrice,
    serviceDuration,
    bookingQuantity,
    date,
    time,
    notes: normalizedNotes || undefined,
    bookingStatus: bookingStatus as 'pending' | 'confirmed',
    packageUsage,
    salonName: resolved.salon.name,
    salonCustomDomain: resolved.salon.custom_domain ? String(resolved.salon.custom_domain) : null,
    salonOwnerName: resolved.salon.owner_name ? String(resolved.salon.owner_name) : undefined,
    salonEmail: resolved.salon.email || undefined,
    salonPhone: resolved.salon.phone || undefined,
    salonAddress:
      [resolved.salon.address, resolved.salon.city]
        .map(value => String(value ?? '').trim())
        .filter(Boolean)
        .join(', ') || undefined,
    language: resolved.salon.language ? String(resolved.salon.language) : undefined,
  };

  const telegramChatId = String((resolved.salon as Record<string, unknown>).telegram_chat_id ?? '').trim();

  if (isAdminCreate) {
    if (normalizedClientEmail) {
      runAfterResponse(sendBookingConfirmation(normalizedClientEmail, bookingDetails));
    }
  } else if (!skipNotifications) {
    // Load staff member contacts so notifications route to the right person.
    const staffMember = staffMemberId ? await getStaffMemberById(staffMemberId).catch(() => null) : null;

    runAfterResponse(
      dispatchBookingNotifications({
        salonId,
        salonEmail: resolved.salon.email ? String(resolved.salon.email) : null,
        clientEmail: normalizedClientEmail,
        telegramChatId,
        bookingDetails,
        telegramDetails: {
          ...bookingDetails,
          clientEmail: normalizedClientEmail,
        },
        staffEmail: staffMember?.email ?? null,
        staffTelegramChatId: staffMember?.telegramChatId ?? null,
        staffName: staffMember?.name ?? null,
      }),
    );
  }

  return NextResponse.json({
    success: true,
    bookingId: insertedBooking.id,
    message: `Резервацията е потвърдена за ${formatBgDateDMY(date)} в ${time}. Очакваме ви!`,
  }, { headers: PUBLIC_CORS });
}

export async function PATCH(request: NextRequest) {
  try {
    await ensureBookingsSchema();
  } catch (err) {
    console.error('[bookings PATCH] schema', err);
    return NextResponse.json(
      { error: 'Резервационната система не е налична. Моля опитайте по-късно.' },
      { status: 503 },
    );
  }

  const { searchParams } = new URL(request.url);
  const auth = await requireAdminRequestAccess(request, searchParams.get('slug'));
  if (!auth.ok) return auth.response;

  const resolved = await resolveSalonFromRequest(request);
  if ('error' in resolved) return resolved.error;

  let body: {
    bookingId?: string;
    status?: BookingStatus;
    clientName?: string;
    clientPhone?: string;
    clientEmail?: string | null;
    serviceName?: string;
    servicePrice?: number | null;
    serviceDuration?: number | null;
    bookingQuantity?: number | null;
    date?: string;
    time?: string;
    notes?: string | null;
    staffMemberId?: string | null;
    staffMemberName?: string | null;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Невалидни данни' }, { status: 400 });
  }

  const bookingId = body.bookingId?.trim();
  const status = body.status;

  if (!bookingId) {
    return NextResponse.json({ error: 'Липсва bookingId' }, { status: 400 });
  }
  if (status && !['pending', 'confirmed', 'cancelled', 'completed'].includes(status)) {
    return NextResponse.json({ error: 'Невалиден статус' }, { status: 400 });
  }

  const salonId = String((resolved.salon as Record<string, unknown>).salon_id ?? '');
  const hasStaffMemberId = body.staffMemberId !== undefined || body.staffMemberName !== undefined;
  let staffMemberId = body.staffMemberId?.trim() || null;
  if (body.staffMemberName !== undefined && !staffMemberId) {
    const staffName = String(body.staffMemberName ?? '').trim();
    if (staffName) {
      const staffRows = await sql`
        SELECT id
        FROM staff_members
        WHERE salon_id = ${salonId}
          AND lower(trim(name)) = lower(trim(${staffName}))
        LIMIT 1
      ` as { id: string }[];
      staffMemberId = staffRows[0]?.id ?? null;
    }
  }
  if (staffMemberId) {
    const staffRows = await sql`
      SELECT id
      FROM staff_members
      WHERE id = ${staffMemberId}::uuid
        AND salon_id = ${salonId}
      LIMIT 1
    ` as { id: string }[];
    if (staffRows.length === 0) {
      return NextResponse.json({ error: 'Избраният треньор не е намерен.' }, { status: 400 });
    }
  }

  const hasClientName = typeof body.clientName === 'string';
  const hasClientPhone = typeof body.clientPhone === 'string';
  const hasClientEmail = body.clientEmail !== undefined;
  const hasServiceName = typeof body.serviceName === 'string';
  const hasServicePrice = body.servicePrice !== undefined;
  const hasServiceDuration = body.serviceDuration !== undefined;
  const hasBookingQuantity = body.bookingQuantity !== undefined;
  const hasDate = typeof body.date === 'string';
  const hasTime = typeof body.time === 'string';
  const hasNotes = body.notes !== undefined;

  if (hasClientEmail) {
    const emailForCheck = normalizeEmail(body.clientEmail);
    if (emailForCheck) {
      const emailCheck = inspectEmail(emailForCheck);
      if (emailCheck.status === 'invalid') {
        return NextResponse.json({ error: 'Моля, въведете валиден имейл адрес.' }, { status: 400 });
      }
      if (emailCheck.status === 'likely_typo') {
        return NextResponse.json(
          {
            error: `Имейл адресът изглежда сгрешен и писмото няма да бъде доставено. Имахте предвид ${emailCheck.suggestion}?`,
            suggestedEmail: emailCheck.suggestion,
          },
          { status: 400 },
        );
      }
    }
  }

  if (hasServiceName) {
    const salonServiceRows = await sql`
      SELECT services
      FROM salons
      WHERE CAST(id AS text) = ${salonId}
      LIMIT 1
    `;
    const salonServices = normalizeServices(
      (salonServiceRows[0] as Record<string, unknown> | undefined)?.services ?? [],
    );
    if (await isPackageNameUsedAsService(salonId, body.serviceName?.trim() ?? '', salonServices)) {
      return NextResponse.json(
        { error: 'Пакетът не може да бъде записан като услуга. Избери „Пилатес Реформър“ (или друг клас); кредитът се прилага отделно.' },
        { status: 400 },
      );
    }
  }

  // A package is tied to a real person by contact details. Do not let an
  // edit save a different name against that person's phone/email: that makes
  // the schedule appear to belong to one client while package credits belong
  // to another.
  if (hasClientName || hasClientPhone || hasClientEmail) {
    const currentRows = await sql`
      SELECT client_name, client_phone, client_email
      FROM bookings
      WHERE CAST(id AS text) = ${bookingId} AND salon_id = ${salonId}
      LIMIT 1
    ` as { client_name: string; client_phone: string | null; client_email: string | null }[];
    const current = currentRows[0];
    if (!current) return NextResponse.json({ error: 'Резервацията не е намерена' }, { status: 404 });
    const nextName = hasClientName ? String(body.clientName ?? '').trim() : String(current.client_name ?? '').trim();
    const nextPhone = hasClientPhone ? String(body.clientPhone ?? '').trim() : String(current.client_phone ?? '').trim();
    const nextEmail = hasClientEmail ? String(body.clientEmail ?? '').trim().toLowerCase() : String(current.client_email ?? '').trim().toLowerCase();
    const phoneDigits = nextPhone.replace(/\D/g, '');
    const packageRows = await sql`
      SELECT client_name
      FROM client_packages
      WHERE salon_id = ${salonId}
        AND (
          (${nextEmail} <> '' AND lower(trim(coalesce(client_email, ''))) = ${nextEmail})
          OR (${phoneDigits} <> '' AND regexp_replace(coalesce(client_phone, ''), '\\D', '', 'g') = ${phoneDigits})
        )
      ORDER BY expires_at DESC, created_at DESC
      LIMIT 1
    ` as { client_name: string }[];
    const packageClient = String(packageRows[0]?.client_name ?? '').trim();
    if (packageClient && packageClient.localeCompare(nextName, 'bg', { sensitivity: 'accent' }) !== 0) {
      return NextResponse.json(
        { error: `Този телефон/имейл е свързан с пакет на „${packageClient}“. Избери правилния клиент или въведи неговите контакти.` },
        { status: 409 },
      );
    }
  }

  const updated = await sql`
    UPDATE bookings
    SET
        status = CASE WHEN ${status ?? null}::text IS NOT NULL THEN ${status ?? null} ELSE status END,
        client_name = CASE WHEN ${hasClientName} THEN ${body.clientName?.trim() ?? ''} ELSE client_name END,
        client_phone = CASE WHEN ${hasClientPhone} THEN ${body.clientPhone?.trim() ?? ''} ELSE client_phone END,
        client_email = CASE WHEN ${hasClientEmail} THEN ${String(body.clientEmail ?? '').trim().toLowerCase() || null} ELSE client_email END,
        service_name = CASE WHEN ${hasServiceName} THEN ${body.serviceName?.trim() ?? ''} ELSE service_name END,
        service_price = CASE WHEN ${hasServicePrice} THEN ${body.servicePrice == null ? null : Math.max(0, Number(body.servicePrice) || 0)} ELSE service_price END,
        service_duration = CASE WHEN ${hasServiceDuration} THEN ${body.serviceDuration == null ? null : Math.max(5, Math.round(Number(body.serviceDuration) || 30))} ELSE service_duration END,
        booking_quantity = CASE WHEN ${hasBookingQuantity} THEN ${body.bookingQuantity == null ? null : Math.max(1, Math.round(Number(body.bookingQuantity) || 1))} ELSE booking_quantity END,
        date = CASE WHEN ${hasDate} THEN ${body.date?.trim() ?? ''} ELSE date END,
        time = CASE WHEN ${hasTime} THEN ${body.time?.trim() ?? ''} ELSE time END,
        notes = CASE WHEN ${hasNotes} THEN ${String(body.notes ?? '').trim()} ELSE notes END,
        staff_member_id = CASE WHEN ${hasStaffMemberId} THEN ${staffMemberId}::uuid ELSE staff_member_id END,
        completed_at = CASE WHEN ${status ?? null} = 'completed' THEN now() ELSE completed_at END
    WHERE CAST(id AS text) = ${bookingId} AND salon_id = ${salonId}
    RETURNING id, client_email, client_name, service_name, client_phone,
              service_duration, date, time, notes, status
  `;

  if (updated.length === 0) {
    return NextResponse.json({ error: 'Резервацията не е намерена' }, { status: 404 });
  }

  // An administrator cancelling a booking explicitly releases a package
  // credit. Customer self-service cancellations keep the salon's own
  // 12-hour policy in app/api/bookings/manage.
  if (status === 'cancelled') {
    await restorePackageCreditForBooking({ salonId, bookingId }).catch((err) => {
      console.error('[bookings PATCH] package restore failed', err);
    });
  }

  const reviewInvite = {
    attempted: false,
    sent: false,
    reason: null as string | null,
  };

  if (status === 'completed') {
    const booking = updated[0] as Record<string, unknown>;
    const clientEmail = String(booking.client_email ?? '').trim();
    const googlePlaceId = String((resolved.salon as Record<string, unknown>).google_place_id ?? '').trim();

    const inviteLock = await sql`
      UPDATE bookings
      SET google_review_invite_sent_at = now()
      WHERE CAST(id AS text) = ${bookingId}
        AND salon_id = ${salonId}
        AND google_review_invite_sent_at IS NULL
      RETURNING id
    `;

    reviewInvite.attempted = true;

    if (inviteLock.length === 0) {
      reviewInvite.reason = 'already_sent';
    } else if (!clientEmail) {
      reviewInvite.reason = 'missing_client_email';
    } else if (!googlePlaceId) {
      reviewInvite.reason = 'missing_google_place_id';
    } else {
      try {
        await sendGoogleReviewInvitation(
          clientEmail,
          String(booking.client_name ?? ''),
          resolved.salon.name,
          googlePlaceId,
          resolved.salon.slug,
          salonId,
        );
        reviewInvite.sent = true;
      } catch (err) {
        console.error('[bookings PATCH] review invite send failed', err);
        reviewInvite.reason = 'send_failed';
      }
    }
  }

  return NextResponse.json({ success: true, reviewInvite });
}

// ── DELETE /api/bookings — permanently remove a booking ─────────────────────
export async function DELETE(request: NextRequest) {
  try {
    await ensureBookingsSchema();
  } catch (err) {
    console.error('[bookings DELETE] schema', err);
    return NextResponse.json(
      { error: 'Резервационната система не е налична. Моля опитайте по-късно.' },
      { status: 503 },
    );
  }

  const { searchParams } = new URL(request.url);
  const auth = await requireAdminRequestAccess(request, searchParams.get('slug'));
  if (!auth.ok) return auth.response;

  const resolved = await resolveSalonFromRequest(request);
  if ('error' in resolved) return resolved.error;

  let body: { bookingId?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Невалидни данни' }, { status: 400 });
  }

  const bookingId = body.bookingId?.trim();
  if (!bookingId) {
    return NextResponse.json({ error: 'Липсва bookingId' }, { status: 400 });
  }

  const salonId = String((resolved.salon as Record<string, unknown>).salon_id ?? '');
  const deleted = await sql`
    DELETE FROM bookings
    WHERE CAST(id AS text) = ${bookingId} AND salon_id = ${salonId}
    RETURNING id
  `;

  if (deleted.length === 0) {
    return NextResponse.json({ error: 'Резервацията не е намерена' }, { status: 404 });
  }

  await restorePackageCreditForBooking({ salonId, bookingId }).catch((err) => {
    console.error('[bookings DELETE] package restore failed', err);
  });

  return NextResponse.json({ success: true });
}

// ── PUT /api/bookings — reschedule (change date/time) ────────────────────────
export async function PUT(request: NextRequest) {
  try {
    await ensureBookingsSchema();
  } catch (err) {
    console.error('[bookings PUT] schema', err);
    return NextResponse.json({ error: 'Резервационната система не е налична.' }, { status: 503 });
  }

  const { searchParams } = new URL(request.url);
  const auth = await requireAdminRequestAccess(request, searchParams.get('slug'));
  if (!auth.ok) return auth.response;

  const resolved = await resolveSalonFromRequest(request);
  if ('error' in resolved) return resolved.error;

  let body: { bookingId?: string; newDate?: string; newTime?: string; oldDate?: string; oldTime?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Невалидни данни' }, { status: 400 });
  }

  const { bookingId, newDate, newTime, oldDate, oldTime } = body;
  if (!bookingId || !newDate || !newTime) {
    return NextResponse.json({ error: 'Липсват bookingId, newDate или newTime' }, { status: 400 });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(newDate) || !/^\d{2}:\d{2}$/.test(newTime)) {
    return NextResponse.json({ error: 'Невалиден формат на дата или час' }, { status: 400 });
  }

  const salonId = String((resolved.salon as Record<string, unknown>).salon_id ?? '');

  const updated = await sql`
    UPDATE bookings
    SET date = ${newDate}, time = ${newTime}
    WHERE CAST(id AS text) = ${bookingId}
      AND salon_id = ${salonId}
      AND status NOT IN ('cancelled', 'completed')
    RETURNING CAST(id AS text) AS id, date, time, client_name, service_name
  ` as { id: string; date: string; time: string; client_name: string; service_name: string }[];

  if (updated.length === 0) {
    return NextResponse.json({ error: 'Резервацията не е намерена или не може да се промени' }, { status: 404 });
  }

  const row = updated[0]!;

  if (oldDate && oldTime) {
    const { onBookingRescheduled } = await import('@/lib/booking-reschedule');
    void onBookingRescheduled({
      bookingId: row.id,
      salonId,
      oldDate,
      oldTime,
      newDate,
      newTime,
    }).catch((err) => console.error('[bookings PUT] onBookingRescheduled', err));
  }

  return NextResponse.json({ success: true, booking: { id: row.id, date: row.date, time: row.time } });
}
