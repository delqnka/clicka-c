import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@/lib/db';
import { requireAdminRequestAccess } from '@/lib/admin-auth';
import { consumePackageForCompletedBooking, findInitialBalanceOverlap } from '@/lib/client-packages';
import { normalizeServices } from '@/lib/salon-services';

/** Apply one package credit to an existing reservation from the admin schedule. */
export async function POST(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get('slug');
  const auth = await requireAdminRequestAccess(request, slug);
  if (!auth.ok) return auth.response;

  let body: { bookingId?: string; packageId?: string; confirmDoubleCount?: boolean };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Невалидни данни.' }, { status: 400 });
  }
  const bookingId = body.bookingId?.trim();
  const packageId = body.packageId?.trim() || null;
  if (!bookingId) return NextResponse.json({ error: 'Липсва резервация.' }, { status: 400 });

  const rows = await sql`
    SELECT id, client_name, client_phone, client_email, service_name, date, time, COALESCE(booking_quantity, 1) AS booking_quantity
    FROM bookings
    WHERE CAST(id AS text) = ${bookingId}
      AND salon_id = ${auth.salon.salonId}
    LIMIT 1
  ` as { id: string; client_name: string; client_phone: string | null; client_email: string | null; service_name: string | null; date: string | null; time: string | null; booking_quantity: number | string }[];
  const booking = rows[0];
  if (!booking) return NextResponse.json({ error: 'Резервацията не е намерена.' }, { status: 404 });

  // Resolve which catalog service this reservation is for, so a package can
  // only pay for a class it actually covers (a Reformer package must never be
  // spent on a Mat class).
  const serviceName = String(booking.service_name ?? '').trim();
  const salonRows = await sql`
    SELECT services FROM salons WHERE CAST(id AS text) = ${auth.salon.salonId} LIMIT 1
  `;
  const salonServices = normalizeServices(
    (salonRows[0] as Record<string, unknown> | undefined)?.services ?? [],
  );
  const matchedService =
    salonServices.find((service) => service.name.toLowerCase() === serviceName.toLowerCase())
    ?? salonServices.find((service) => serviceName.toLowerCase().includes(service.name.toLowerCase()));
  const bookedServiceId = matchedService?.id ?? null;

  // When the admin picked a specific package, explain precisely why it cannot
  // be used instead of returning a vague "no credit found".
  if (packageId && bookedServiceId) {
    const coverageRows = await sql`
      SELECT cp.package_name, d.service_ids
      FROM client_packages cp
      LEFT JOIN client_package_definitions d ON d.id = cp.package_definition_id
      WHERE cp.id = ${packageId}::uuid AND cp.salon_id = ${auth.salon.salonId}
      LIMIT 1
    ` as { package_name: string | null; service_ids: unknown }[];
    const coverage = coverageRows[0];
    const coveredIds = Array.isArray(coverage?.service_ids) ? coverage.service_ids as string[] : null;
    if (coverage && coveredIds && coveredIds.length > 0 && !coveredIds.includes(bookedServiceId)) {
      return NextResponse.json(
        {
          error: `Пакетът „${coverage.package_name ?? ''}“ не покрива услугата „${serviceName}“. Изберете пакет, който я включва, или оставете часа без кредит.`,
        },
        { status: 409 },
      );
    }
  }

  // A package credit belongs to one person. A multi-bed booking (one client
  // holding several spots for friends) must not draw a single credit for the
  // whole group — each attendee needs their own booking and their own package.
  if (Math.max(1, Math.round(Number(booking.booking_quantity) || 1)) > 1) {
    return NextResponse.json(
      { error: 'Тази резервация е за няколко места. Кредит се прилага на отделна резервация за един човек, не за цялата група.' },
      { status: 409 },
    );
  }

  // A package entered with hand-typed "used" credits, applied to a class that
  // was already booked when the package was entered: those typed credits most
  // likely stand for this very class, and applying it would count it twice.
  // Ask the owner to confirm rather than refuse; the typed credits may well be
  // for classes outside the system.
  if (body.confirmDoubleCount !== true) {
    const overlap = await findInitialBalanceOverlap({
      salonId: auth.salon.salonId,
      bookingId: String(booking.id),
      packageId,
      clientName: booking.client_name,
      clientPhone: booking.client_phone,
      clientEmail: booking.client_email,
    });
    if (overlap) {
      const fmt = (value: string) => {
        const date = new Date(value);
        return Number.isNaN(date.getTime())
          ? value
          : date.toLocaleDateString('bg-BG', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Sofia' });
      };
      const classLabel = [booking.date ? fmt(`${booking.date}T12:00:00`) : '', booking.time ?? ''].filter(Boolean).join(' ');
      const credits = overlap.initialUsed === 1 ? '1 използван кредит' : `${overlap.initialUsed} използвани кредита`;
      return NextResponse.json(
        {
          code: 'possible_double_count',
          error: `Пакетът „${overlap.packageName}“ е създаден на ${fmt(overlap.packageCreatedAt)} с ${credits}, въведени на ръка. Часът${classLabel ? ` ${classLabel}` : ''} е резервиран преди това (${fmt(overlap.bookingCreatedAt)}). Ако въведените кредити са били именно за такива часове, сега този час ще се преброи два пъти. Приложи кредита само ако въведените кредити са за часове извън системата.`,
        },
        { status: 409 },
      );
    }
  }

  const packageUsage = await consumePackageForCompletedBooking({
    salonId: auth.salon.salonId,
    bookingId: String(booking.id),
    clientName: booking.client_name,
    clientPhone: booking.client_phone,
    clientEmail: booking.client_email,
    // When the admin applies a credit from a specific package in the client
    // dossier, draw from exactly that package instead of auto-picking.
    packageId,
    serviceId: bookedServiceId,
  });
  if (!packageUsage) {
    return NextResponse.json(
      { error: 'Не открихме свободен активен кредит за този клиент.' },
      { status: 409 },
    );
  }

  return NextResponse.json({ ok: true, packageUsage });
}
