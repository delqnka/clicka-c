import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@/lib/db';
import { requireAdminRequestAccess } from '@/lib/admin-auth';
import { ensureSalonClientsSchema } from '@/lib/ensure-salon-clients-schema';
import { ensureClientPackagesSchema } from '@/lib/client-packages';

export async function DELETE(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get('slug');
  const id = request.nextUrl.searchParams.get('id');
  const auth = await requireAdminRequestAccess(request, slug);
  if (!auth.ok) return auth.response;

  if (!id) return NextResponse.json({ error: 'Липсва id.' }, { status: 400 });

  const salonId = auth.salon.salonId;

  await ensureSalonClientsSchema();
  await sql`
    DELETE FROM salon_clients
    WHERE id = ${id} AND salon_id = ${salonId}
  `;

  return NextResponse.json({ ok: true });
}

export async function GET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get('slug');
  const auth = await requireAdminRequestAccess(request, slug);
  if (!auth.ok) return auth.response;

  const salonId = auth.salon.salonId;

  try {
    await ensureClientPackagesSchema();
    const rows = await sql`
      SELECT
        sc.id,
        sc.name,
        sc.phone,
        sc.email,
        sc.created_at,
        COUNT(b.id) FILTER (
          WHERE lower(trim(coalesce(b.status, ''))) = 'completed'
            OR (b.date ~ '^\\d{4}-\\d{2}-\\d{2}$' AND (b.date::date < CURRENT_DATE OR (b.date::date = CURRENT_DATE AND substring(b.time from '^\\d{1,2}:\\d{2}')::time <= LOCALTIME)))
        )::int AS visits,
        (
          COALESCE(SUM(b.service_price) FILTER (
            WHERE lower(trim(coalesce(b.status, ''))) = 'completed'
              OR (b.date ~ '^\\d{4}-\\d{2}-\\d{2}$' AND (b.date::date < CURRENT_DATE OR (b.date::date = CURRENT_DATE AND substring(b.time from '^\\d{1,2}:\\d{2}')::time <= LOCALTIME)))
          ), 0)
          + COALESCE(package_spend.total_package_spent, 0)
        )::numeric AS total_spent,
        MAX(
          CASE
            WHEN b.id IS NULL THEN NULL
            ELSE CONCAT(b.date, 'T', COALESCE(NULLIF(b.time, ''), '00:00'), ':00')
          END
        ) AS last_visit,
        (
          ARRAY_AGG(GREATEST(1, COALESCE(b.booking_quantity, 1)) ORDER BY b.date DESC, b.time DESC)
          FILTER (WHERE b.id IS NOT NULL)
        )[1] AS last_booking_quantity,
        pkg.active_package,
        package_history.package_history
      FROM salon_clients sc
      LEFT JOIN bookings b
        ON b.salon_id = sc.salon_id
       AND lower(trim(coalesce(b.status, ''))) NOT IN ('cancelled', 'canceled', 'отказана', 'анулирана')
       AND (
         (sc.email IS NOT NULL AND sc.email <> '' AND lower(trim(b.client_email)) = lower(trim(sc.email)))
         OR (sc.phone IS NOT NULL AND sc.phone <> '' AND regexp_replace(regexp_replace(coalesce(b.client_phone, ''), '\\D', '', 'g'), '^(?:00359|359)?0*', '') = regexp_replace(regexp_replace(sc.phone, '\\D', '', 'g'), '^(?:00359|359)?0*', ''))
         OR lower(trim(b.client_name)) = lower(trim(sc.name))
       )
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(cp.price), 0)::numeric AS total_package_spent
        FROM client_packages cp
        WHERE cp.salon_id = sc.salon_id
          AND (
            (sc.email IS NOT NULL AND sc.email <> '' AND lower(trim(cp.client_email)) = lower(trim(sc.email)))
            OR (sc.phone IS NOT NULL AND sc.phone <> '' AND regexp_replace(regexp_replace(coalesce(cp.client_phone, ''), '\\D', '', 'g'), '^(?:00359|359)?0*', '') = regexp_replace(regexp_replace(sc.phone, '\\D', '', 'g'), '^(?:00359|359)?0*', ''))
          )
      ) package_spend ON true
      LEFT JOIN LATERAL (
        SELECT jsonb_build_object(
          'id', cp.id,
          -- Which classes the package pays for, so a client holding several
          -- packages (Reformer + Mat) can tell them apart. Empty = every class.
          'packageDefinitionId', cp.package_definition_id,
          'serviceIds', COALESCE(d.service_ids, '[]'::jsonb),
          'clientName', cp.client_name,
          'clientEmail', cp.client_email,
          'packageName', cp.package_name,
          'totalSessions', cp.total_sessions,
          'usedSessions', cp.used_sessions,
          'remainingSessions', GREATEST(0, cp.total_sessions - cp.used_sessions),
          'price', cp.price,
          'purchasedAt', cp.purchased_at,
          'expiresAt', to_char(cp.expires_at, 'YYYY-MM-DD'),
          'status',
            CASE
              WHEN cp.expires_at < CURRENT_DATE THEN 'expired'
              WHEN cp.used_sessions >= cp.total_sessions THEN 'used'
              ELSE 'active'
            END
        ) AS active_package
        FROM client_packages cp
        LEFT JOIN client_package_definitions d ON d.id = cp.package_definition_id
        WHERE cp.salon_id = sc.salon_id
          AND (
            (sc.email IS NOT NULL AND sc.email <> '' AND lower(trim(cp.client_email)) = lower(trim(sc.email)))
            OR (sc.phone IS NOT NULL AND sc.phone <> '' AND regexp_replace(regexp_replace(coalesce(cp.client_phone, ''), '\\D', '', 'g'), '^(?:00359|359)?0*', '') = regexp_replace(regexp_replace(sc.phone, '\\D', '', 'g'), '^(?:00359|359)?0*', ''))
            OR lower(trim(cp.client_name)) = lower(trim(sc.name))
          )
          AND cp.expires_at >= CURRENT_DATE
          AND cp.used_sessions < cp.total_sessions
        ORDER BY cp.expires_at ASC, cp.created_at ASC
        LIMIT 1
      ) pkg ON true
      LEFT JOIN LATERAL (
        SELECT COALESCE(jsonb_agg(package_row ORDER BY purchased_at DESC, created_at DESC), '[]'::jsonb) AS package_history
        FROM (
          SELECT
            cp.purchased_at,
            cp.created_at,
            jsonb_build_object(
              'id', cp.id,
              'packageDefinitionId', cp.package_definition_id,
              'serviceIds', COALESCE(d.service_ids, '[]'::jsonb),
              'clientName', cp.client_name,
              'clientEmail', cp.client_email,
              'packageName', cp.package_name,
              'totalSessions', cp.total_sessions,
              'usedSessions', cp.used_sessions,
              'remainingSessions', GREATEST(0, cp.total_sessions - cp.used_sessions),
              'price', cp.price,
              'purchasedAt', cp.purchased_at,
              'expiresAt', to_char(cp.expires_at, 'YYYY-MM-DD'),
              'status', CASE
                WHEN cp.expires_at < CURRENT_DATE THEN 'expired'
                WHEN cp.used_sessions >= cp.total_sessions THEN 'used'
                ELSE 'active'
              END
            ) AS package_row
          FROM client_packages cp
          LEFT JOIN client_package_definitions d ON d.id = cp.package_definition_id
          WHERE cp.salon_id = sc.salon_id
            AND (
              (sc.email IS NOT NULL AND sc.email <> '' AND lower(trim(cp.client_email)) = lower(trim(sc.email)))
              OR (sc.phone IS NOT NULL AND sc.phone <> '' AND regexp_replace(regexp_replace(coalesce(cp.client_phone, ''), '\\D', '', 'g'), '^(?:00359|359)?0*', '') = regexp_replace(regexp_replace(sc.phone, '\\D', '', 'g'), '^(?:00359|359)?0*', ''))
              OR lower(trim(cp.client_name)) = lower(trim(sc.name))
            )
        ) history
      ) package_history ON true
      WHERE sc.salon_id = ${salonId}
      GROUP BY sc.id, sc.name, sc.phone, sc.email, sc.created_at, pkg.active_package, package_history.package_history, package_spend.total_package_spent
      ORDER BY sc.name ASC
    ` as { id: string; name: string; phone: string | null; email: string | null; created_at: string; visits: number; total_spent: string; last_visit: string | null; last_booking_quantity: number | null; active_package: unknown }[];
    return NextResponse.json({ clients: rows });
  } catch {
    return NextResponse.json({ clients: [] });
  }
}

export async function PATCH(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get('slug');
  const auth = await requireAdminRequestAccess(request, slug);
  if (!auth.ok) return auth.response;

  const salonId = auth.salon.salonId;

  let body: { id?: string; name?: string; phone?: string; email?: string };
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: 'Невалидни данни.' }, { status: 400 });
  }

  const { id, name, phone, email } = body;
  if (!id || !name?.trim()) return NextResponse.json({ error: 'Липсва id или иМЕ.' }, { status: 400 });

  await ensureSalonClientsSchema();

  const rows = await sql`
    UPDATE salon_clients
    SET
      name  = ${name.trim()},
      phone = ${phone?.trim() || null},
      email = ${email?.trim() || null}
    WHERE id = ${id} AND salon_id = ${salonId}
    RETURNING id, name, phone, email
  `;

  return NextResponse.json({ client: rows[0] ?? null });
}

export async function POST(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get('slug');
  const auth = await requireAdminRequestAccess(request, slug);
  if (!auth.ok) return auth.response;

  const salonId = auth.salon.salonId;

  let body: { name?: string; phone?: string; email?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Невалидни данни.' }, { status: 400 });
  }

  const name = body.name?.trim();
  const phone = body.phone?.trim() || null;
  const email = body.email?.trim().toLowerCase() || null;
  if (!name) {
    return NextResponse.json({ error: 'Името е задължително.' }, { status: 400 });
  }

  await ensureSalonClientsSchema();

  const rows = await sql`
    INSERT INTO salon_clients (salon_id, name, phone, email)
    VALUES (${salonId}, ${name}, ${phone}, ${email})
    ON CONFLICT (salon_id, name) DO UPDATE SET
      phone = COALESCE(EXCLUDED.phone, salon_clients.phone),
      email = COALESCE(EXCLUDED.email, salon_clients.email)
    RETURNING id, name, phone, email
  `;

  return NextResponse.json({ client: rows[0] });
}
