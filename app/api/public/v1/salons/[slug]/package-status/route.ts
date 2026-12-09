import { NextRequest, NextResponse } from 'next/server';
import { resolveSalonBySlugOrHost } from '@/lib/admin-auth';
import { findActiveClientPackage, findExhaustedClientPackage } from '@/lib/client-packages';
import { getBrowserHost } from '@/lib/domain-routing';
import { verifyApiKey } from '@/lib/public-api-auth';

const PUBLIC_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-API-Key',
} as const;

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: PUBLIC_CORS });
}

/**
 * Returns only the active-package balance needed by the public booking form.
 * Matching deliberately requires the client's name plus phone or email; a
 * name on its own must never reveal package information.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: { slug: string } },
) {
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body) {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400, headers: PUBLIC_CORS });
  }

  const slug = String(params.slug ?? '').trim();
  const clientName = String(body.clientName ?? '').trim();
  const clientPhone = String(body.clientPhone ?? '').trim();
  const clientEmail = String(body.clientEmail ?? '').trim().toLowerCase();
  // The service being booked. Without it we cannot tell a Reformer package from
  // a Mat class and would promise a credit that the booking endpoint then
  // refuses to spend. Optional, so older embedded widgets keep working.
  const serviceId = String(body.serviceId ?? '').trim();
  const phoneDigits = clientPhone.replace(/\D/g, '');
  const hasValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clientEmail);

  if (!slug || clientName.length < 2 || (phoneDigits.length < 7 && !hasValidEmail)) {
    return NextResponse.json({ error: 'Missing client details' }, { status: 400, headers: PUBLIC_CORS });
  }

  const auth = await verifyApiKey(request, { slug, requiredScope: 'book', corsHeaders: PUBLIC_CORS });
  if (!auth.ok) return auth.response;

  // Never follow a same-slug record to a different tenant. This makes an old
  // API key misconfiguration visible without exposing another salon's data.
  const currentSalon = await resolveSalonBySlugOrHost({
    slug,
    host: getBrowserHost(request.headers),
    includeInactive: false,
  });
  if (!currentSalon || currentSalon.salonId !== auth.salonId) {
    return NextResponse.json(
      { error: 'Booking API key is not linked to this salon.' },
      { status: 409, headers: PUBLIC_CORS },
    );
  }

  const activePackage = await findActiveClientPackage({
    salonId: auth.salonId,
    clientName,
    clientPhone,
    clientEmail,
    serviceId,
  });

  // The client may hold credits that simply do not apply to this class. Saying
  // "no active package" would look wrong to someone who just bought one, so
  // look again without the service filter and name the package instead.
  const uncoveredPackage = activePackage || !serviceId
    ? null
    : await findActiveClientPackage({
        salonId: auth.salonId,
        clientName,
        clientPhone,
        clientEmail,
        // Display only: ask whether any credits exist at all. Nothing is spent
        // on this path, so skipping the coverage rule is safe here.
        ignoreCoverage: true,
      });

  // Only look for a used-up package when there is no credit-bearing one, so the
  // form can warn the client to buy a new one instead of silently charging.
  const exhaustedPackage = activePackage || uncoveredPackage
    ? null
    : await findExhaustedClientPackage({
        salonId: auth.salonId,
        clientName,
        clientPhone,
        clientEmail,
      });

  return NextResponse.json(
    { package: activePackage, exhaustedPackage, uncoveredPackage },
    { headers: PUBLIC_CORS },
  );
}
