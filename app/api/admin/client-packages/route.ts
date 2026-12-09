import { NextRequest, NextResponse } from 'next/server';
import { requireAdminRequestAccess } from '@/lib/admin-auth';
import { createClientPackage, deactivateClientPackage, updateClientPackage } from '@/lib/client-packages';
import { getClientPackageDefinition } from '@/lib/client-package-definitions';
import { runAfterResponse } from '@/lib/run-after-response';
import { sendClientPackageActivatedEmail, sendClientPackageCreditAdjustmentEmail } from '@/lib/resend';

export async function POST(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get('slug');
  const auth = await requireAdminRequestAccess(request, slug);
  if (!auth.ok) return auth.response;

  let body: {
    clientName?: string;
    clientPhone?: string | null;
    clientEmail?: string | null;
    packageName?: string | null;
    totalSessions?: number;
    usedSessions?: number | null;
    price?: number | null;
    validFrom?: string | null;
    validTo?: string | null;
    validityDays?: number | null;
    packageDefinitionId?: string | null;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Невалидни данни.' }, { status: 400 });
  }

  const clientName = body.clientName?.trim();
  const packageDefinitionId = body.packageDefinitionId?.trim() || null;
  const definition = packageDefinitionId
    ? await getClientPackageDefinition({ salonId: auth.salon.salonId, id: packageDefinitionId })
    : null;
  if (packageDefinitionId && !definition) {
    return NextResponse.json({ error: 'Избраният пакет не съществува.' }, { status: 400 });
  }
  // The catalog entry is what says which services a package covers. A package
  // created without one counts as covering everything, so a Reformer package
  // would spend a credit on a Mat class. Enforced here, not only in the form,
  // so an older open tab cannot create one either.
  if (!definition) {
    return NextResponse.json(
      {
        error: 'Изберете пакет от каталога. Пакет без каталожен запис важи за всички услуги и би отнел кредит за клас, който не покрива. Ако пакетът е нов, създайте го първо в „Пакети“.',
      },
      { status: 400 },
    );
  }
  // Credits and price come from the catalog entry, never from the form: the
  // two must not be able to drift apart.
  const totalSessions = definition.totalSessions;
  const usedSessions = Math.max(0, Math.round(Number(body.usedSessions ?? 0) || 0));
  const price = definition.price;
  if (!clientName || totalSessions < 1) {
    return NextResponse.json({ error: 'Изберете клиент и въведете поне 1 кредит.' }, { status: 400 });
  }
  if (price == null) {
    return NextResponse.json(
      { error: `Пакетът „${definition.name}“ няма цена в каталога. Допълнете я в „Пакети“ и опитайте отново.` },
      { status: 400 },
    );
  }
  if (usedSessions > totalSessions) {
    return NextResponse.json({ error: 'Използваните кредити не могат да са повече от общите.' }, { status: 400 });
  }

  const pkg = await createClientPackage({
    salonId: auth.salon.salonId,
    clientName,
    clientPhone: body.clientPhone,
    clientEmail: body.clientEmail,
    packageName: definition.name,
    totalSessions,
    usedSessions,
    price,
    validFrom: body.validFrom,
    validTo: body.validTo,
    validityDays: definition.validityDays,
    source: 'admin',
    packageDefinitionId: definition.id,
  });

  const clientEmail = body.clientEmail?.trim().toLowerCase() || '';
  if (clientEmail) {
    runAfterResponse(sendClientPackageActivatedEmail(clientEmail, {
      salonId: auth.salon.salonId,
      salonName: auth.salon.name,
      clientName,
      packageName: pkg.packageName,
      totalSessions: pkg.totalSessions,
      usedSessions: pkg.usedSessions,
      remainingSessions: pkg.remainingSessions,
      validFrom: body.validFrom ?? pkg.purchasedAt,
      validTo: pkg.expiresAt,
    }));
  }

  return NextResponse.json({ ok: true, packageId: pkg.id, package: pkg, emailSent: Boolean(clientEmail) });
}

export async function PATCH(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get('slug');
  const auth = await requireAdminRequestAccess(request, slug);
  if (!auth.ok) return auth.response;

  let body: {
    packageId?: string;
    packageName?: string | null;
    totalSessions?: number;
    usedSessions?: number;
    price?: number | null;
    validTo?: string | null;
    clientName?: string | null;
    clientEmail?: string | null;
    changeLabel?: string | null;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Невалидни данни.' }, { status: 400 });
  }

  const packageId = body.packageId?.trim();
  const totalSessions = Math.round(Number(body.totalSessions) || 0);
  const usedSessions = Math.max(0, Math.round(Number(body.usedSessions ?? 0) || 0));
  if (!packageId || totalSessions < 1) {
    return NextResponse.json({ error: 'Липсва пакет или кредити.' }, { status: 400 });
  }
  if (usedSessions > totalSessions) {
    return NextResponse.json({ error: 'Използваните кредити не могат да са повече от общите.' }, { status: 400 });
  }

  const pkg = await updateClientPackage({
    salonId: auth.salon.salonId,
    packageId,
    packageName: body.packageName,
    totalSessions,
    usedSessions,
    price: body.price ?? null,
    validTo: body.validTo,
  });

  const clientEmail = body.clientEmail?.trim().toLowerCase() || pkg.clientEmail?.trim().toLowerCase() || '';
  const clientName = body.clientName?.trim() || pkg.clientName?.trim() || 'Клиент';
  if (clientEmail) {
    runAfterResponse(sendClientPackageCreditAdjustmentEmail(clientEmail, {
      salonId: auth.salon.salonId,
      salonName: auth.salon.name,
      clientName,
      packageName: pkg.packageName,
      totalSessions: pkg.totalSessions,
      usedSessions: pkg.usedSessions,
      remainingSessions: pkg.remainingSessions,
      validTo: pkg.expiresAt,
      changeLabel: body.changeLabel?.trim() || `Кредитите по пакета „${pkg.packageName}“ са обновени.`,
    }));
  }

  return NextResponse.json({ ok: true, package: pkg });
}

export async function DELETE(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get('slug');
  const packageId = request.nextUrl.searchParams.get('packageId')?.trim();
  const auth = await requireAdminRequestAccess(request, slug);
  if (!auth.ok) return auth.response;
  if (!packageId) return NextResponse.json({ error: 'Липсва пакет.' }, { status: 400 });

  await deactivateClientPackage({ salonId: auth.salon.salonId, packageId });
  return NextResponse.json({ ok: true });
}
