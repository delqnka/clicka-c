import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { sql } from '@/lib/db';
import {
  ROOT_DOMAIN,
  extractHostname,
  getBrowserHost,
  getPlatformSubdomain,
  getHostAwareSalonPath,
  getCustomDomainAdminUrl,
  isPlatformApexHost,
  isAdminSubdomainHost,
  stripAdminSubdomain,
} from '@/lib/domain-routing';
import { BRAND } from '@/lib/brand';

export const ADMIN_COOKIE_NAME = BRAND.adminCookieName;

type MaybeHost = string | null | undefined;

export type AdminGateResult =
  | { kind: 'missing-salon' }
  | { kind: 'claim'; salon: SalonLookupRow }
  | { kind: 'sign-in'; salon: SalonLookupRow }
  | { kind: 'authorized'; salon: SalonLookupRow; session: AdminSessionRow };

export type SalonLookupRow = {
  salonId: string;
  slug: string;
  name: string;
  email: string;
  isActive: boolean;
  customDomain: string | null;
};

export type OwnerRow = {
  ownerId: string;
  email: string;
  displayName?: string | null;
};

export type AdminSessionRow = {
  ownerId: string;
  ownerEmail: string;
  salonId: string;
  salonSlug: string;
  salonName: string;
  role: string;
};

let ensureSchemaPromise: Promise<void> | null = null;

export function sha256(input: string) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

export function isPlatformHost(hostname: string) {
  return isPlatformApexHost(hostname);
}

export function normalizeDomainCandidate(raw: string) {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/\.$/, '');
}

export function isValidDomain(domain: string) {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(domain);
}

export async function ensureAdminAuthSchema() {
  if (!ensureSchemaPromise) {
    const run = (async () => {
      const [{ exists }] = await sql`
        SELECT to_regclass('owner_sessions') IS NOT NULL AS exists
      ` as [{ exists: boolean }];

      // CREATE statements only run on a fresh DB. The ALTER block below
      // runs every cold start because new columns get added over time and
      // older deployments may have created the tables before we knew we
      // needed those columns — skipping ALTERs left them with the wrong
      // schema and queries failed with "column does not exist".
      if (!exists) {
        await sql`CREATE EXTENSION IF NOT EXISTS pgcrypto`;
        await sql`
          CREATE TABLE IF NOT EXISTS admin_login_tokens (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            salon_id text NOT NULL,
            token_hash text NOT NULL,
            expires_at timestamptz NOT NULL,
            used_at timestamptz NULL,
            created_at timestamptz NOT NULL DEFAULT now()
          )
        `;
        await sql`CREATE INDEX IF NOT EXISTS admin_login_tokens_salon_id_idx ON admin_login_tokens(salon_id)`;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS admin_login_tokens_token_hash_uniq ON admin_login_tokens(token_hash)`;
        await sql`
          CREATE TABLE IF NOT EXISTS site_owners (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            email text NOT NULL,
            email_norm text NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
          )
        `;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS site_owners_email_norm_uniq ON site_owners(email_norm)`;
        await sql`
          CREATE TABLE IF NOT EXISTS salon_owner_memberships (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            salon_id text NOT NULL,
            owner_id uuid NOT NULL REFERENCES site_owners(id) ON DELETE CASCADE,
            role text NOT NULL DEFAULT 'owner',
            created_at timestamptz NOT NULL DEFAULT now()
          )
        `;
        await sql`
          CREATE UNIQUE INDEX IF NOT EXISTS salon_owner_memberships_salon_owner_uniq
          ON salon_owner_memberships(salon_id, owner_id)
        `;
        await sql`
          CREATE TABLE IF NOT EXISTS salon_claim_otp (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            salon_id text NOT NULL,
            email_norm text NOT NULL,
            code_hash text NOT NULL,
            expires_at timestamptz NOT NULL,
            attempts integer NOT NULL DEFAULT 0,
            created_at timestamptz NOT NULL DEFAULT now()
          )
        `;
        await sql`
          CREATE UNIQUE INDEX IF NOT EXISTS salon_claim_otp_salon_email_uniq
          ON salon_claim_otp(salon_id, email_norm)
        `;
        await sql`
          CREATE TABLE IF NOT EXISTS owner_sessions (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            salon_id text NOT NULL,
            owner_id uuid NOT NULL REFERENCES site_owners(id) ON DELETE CASCADE,
            session_hash text NOT NULL,
            expires_at timestamptz NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now()
          )
        `;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS owner_sessions_session_hash_uniq ON owner_sessions(session_hash)`;
        await sql`CREATE INDEX IF NOT EXISTS owner_sessions_owner_id_idx ON owner_sessions(owner_id)`;
        await sql`CREATE INDEX IF NOT EXISTS owner_sessions_expires_at_idx ON owner_sessions(expires_at)`;
      }

      // Idempotent column adds — always run. Append new columns here rather
      // than relying on a separate migration step.
      await sql`ALTER TABLE admin_login_tokens ADD COLUMN IF NOT EXISTS email_norm text`;
      await sql`ALTER TABLE site_owners ADD COLUMN IF NOT EXISTS password_hash text`;
      await sql`ALTER TABLE site_owners ADD COLUMN IF NOT EXISTS display_name text`;
      await sql`ALTER TABLE site_owners ADD COLUMN IF NOT EXISTS pending_email text`;
      await sql`ALTER TABLE site_owners ADD COLUMN IF NOT EXISTS pending_email_token_hash text`;
      await sql`ALTER TABLE site_owners ADD COLUMN IF NOT EXISTS pending_email_expires_at timestamptz`;
      await sql`ALTER TABLE salons ADD COLUMN IF NOT EXISTS category text`;
      await sql`ALTER TABLE salons ADD COLUMN IF NOT EXISTS owner_name text`;
      await sql`ALTER TABLE salons ADD COLUMN IF NOT EXISTS owner_public_role text`;
      await sql`ALTER TABLE salons ADD COLUMN IF NOT EXISTS owner_public_photo_url text`;
      await sql`ALTER TABLE salons ADD COLUMN IF NOT EXISTS tiktok_username text`;
      await sql`ALTER TABLE salons ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now()`;
      await sql`ALTER TABLE salons ADD COLUMN IF NOT EXISTS custom_domain text`;
      await sql`ALTER TABLE salons ADD COLUMN IF NOT EXISTS owner_public_bio text`;
      await sql`ALTER TABLE salons ADD COLUMN IF NOT EXISTS venue_extras jsonb`;
      // Per-salon Resend (db/migration-salon-resend.sql) — fold into auto-schema
      // so existing deploys don't need a manual migration step.
      await sql`ALTER TABLE salons ADD COLUMN IF NOT EXISTS resend_api_key_encrypted text`;
      await sql`ALTER TABLE salons ADD COLUMN IF NOT EXISTS email_from text`;
      await sql`ALTER TABLE salons ADD COLUMN IF NOT EXISTS email_from_name text`;
      await sql`ALTER TABLE salons ADD COLUMN IF NOT EXISTS resend_domain text`;
      await sql`ALTER TABLE salons ADD COLUMN IF NOT EXISTS resend_verified_at timestamptz`;
      await sql`
        CREATE UNIQUE INDEX IF NOT EXISTS salons_custom_domain_uniq
        ON salons ((lower(custom_domain)))
        WHERE custom_domain IS NOT NULL
      `;
    })();
    ensureSchemaPromise = run.catch((err) => {
      // Don't cache a rejected promise — otherwise a single transient DB
      // failure on cold start permanently breaks every admin route on this
      // instance until it's redeployed.
      ensureSchemaPromise = null;
      throw err;
    });
  }

  await ensureSchemaPromise;
}

export async function resolveSalonBySlugOrHost({
  slug,
  host,
  includeInactive = false,
}: {
  slug?: string | null;
  host?: MaybeHost;
  includeInactive?: boolean;
}): Promise<SalonLookupRow | null> {
  await ensureAdminAuthSchema();

  const hostname = extractHostname(host);
  if (hostname && !isPlatformHost(hostname)) {
    const candidateHostname = isAdminSubdomainHost(hostname)
      ? stripAdminSubdomain(hostname)
      : hostname;

    // On branded client domains, the browser-facing host is the durable
    // source of truth. This avoids stale x-salon-slug headers or old query
    // params breaking admin after a slug rename.
    const customRows = includeInactive
      ? await sql`
          SELECT
            CAST(id AS text) AS salon_id,
            slug,
            name,
            email,
            is_active,
            custom_domain
          FROM salons
          WHERE lower(custom_domain) = lower(${candidateHostname})
          LIMIT 1
        `
      : await sql`
          SELECT
            CAST(id AS text) AS salon_id,
            slug,
            name,
            email,
            is_active,
            custom_domain
          FROM salons
          WHERE lower(custom_domain) = lower(${candidateHostname})
            AND is_active = true
          LIMIT 1
        `;

    if (customRows.length > 0) {
      const row = customRows[0] as Record<string, unknown>;
      return {
        salonId: String(row.salon_id ?? ''),
        slug: String(row.slug ?? ''),
        name: String(row.name ?? 'Салон'),
        email: String(row.email ?? ''),
        isActive: row.is_active === true,
        customDomain: typeof row.custom_domain === 'string' ? row.custom_domain : null,
      };
    }

    if (candidateHostname.startsWith('www.')) {
      const bareMatch = await resolveSalonBySlugOrHost({
        slug,
        host: candidateHostname.slice(4),
        includeInactive,
      });
      if (bareMatch) return bareMatch;
    }
  }

  const safeSlug = String(slug ?? '').trim();
  if (safeSlug) {
    const rows = includeInactive
      ? await sql`
          SELECT
            CAST(id AS text) AS salon_id,
            slug,
            name,
            email,
            is_active,
            custom_domain
          FROM salons
          WHERE slug = ${safeSlug}
          LIMIT 1
        `
      : await sql`
          SELECT
            CAST(id AS text) AS salon_id,
            slug,
            name,
            email,
            is_active,
            custom_domain
          FROM salons
          WHERE slug = ${safeSlug} AND is_active = true
          LIMIT 1
        `;

    if (rows.length > 0) {
      const row = rows[0] as Record<string, unknown>;
      return {
        salonId: String(row.salon_id ?? ''),
        slug: String(row.slug ?? ''),
        name: String(row.name ?? 'Салон'),
        email: String(row.email ?? ''),
        isActive: row.is_active === true,
        customDomain: typeof row.custom_domain === 'string' ? row.custom_domain : null,
      };
    }
  }

  const subdomain = getPlatformSubdomain(hostname);
  if (subdomain) {
    return resolveSalonBySlugOrHost({ slug: subdomain, includeInactive });
  }
  if (!hostname || isPlatformHost(hostname)) return null;
  return null;
}

export async function getPrimaryOwnerForSalon(salonId: string): Promise<OwnerRow | null> {
  await ensureAdminAuthSchema();
  const rows = await sql`
    SELECT o.id AS owner_id, o.email, o.display_name
    FROM salon_owner_memberships m
    JOIN site_owners o ON o.id = m.owner_id
    WHERE m.salon_id = ${salonId}
    ORDER BY CASE WHEN m.role = 'owner' THEN 0 ELSE 1 END, m.created_at ASC
    LIMIT 1
  `;
  if (rows.length === 0) return null;
  const row = rows[0] as Record<string, unknown>;
  return {
    ownerId: String(row.owner_id ?? ''),
    email: String(row.email ?? ''),
    displayName: row.display_name ? String(row.display_name) : null,
  };
}

export async function getOwnerForSalonByEmail({
  salonId,
  email,
}: {
  salonId: string;
  email: string;
}): Promise<(OwnerRow & { role: string }) | null> {
  await ensureAdminAuthSchema();
  const emailNorm = normalizeEmail(email);
  if (!emailNorm) return null;

  const rows = await sql`
    SELECT o.id AS owner_id, o.email, o.display_name, m.role
    FROM salon_owner_memberships m
    JOIN site_owners o ON o.id = m.owner_id
    WHERE m.salon_id = ${salonId}
      AND o.email_norm = ${emailNorm}
    LIMIT 1
  `;
  if (rows.length === 0) return null;
  const row = rows[0] as Record<string, unknown>;
  return {
    ownerId: String(row.owner_id ?? ''),
    email: String(row.email ?? ''),
    displayName: row.display_name ? String(row.display_name) : null,
    role: String(row.role ?? 'owner'),
  };
}

export async function ensureOwnerForSalon({
  salonId,
  email,
}: {
  salonId: string;
  email: string;
}) {
  await ensureAdminAuthSchema();
  const emailNorm = normalizeEmail(email);
  if (!emailNorm) {
    throw new Error('Липсва имейл за собственик');
  }

  const ownerRows = await sql`
    INSERT INTO site_owners (email, email_norm, created_at, updated_at)
    VALUES (${email.trim()}, ${emailNorm}, now(), now())
    ON CONFLICT (email_norm)
    DO UPDATE SET email = EXCLUDED.email, updated_at = now()
    RETURNING id
  `;
  const ownerId = String(ownerRows[0].id ?? '');

  await sql`
    INSERT INTO salon_owner_memberships (salon_id, owner_id, role, created_at)
    VALUES (${salonId}, ${ownerId}, 'owner', now())
    ON CONFLICT (salon_id, owner_id) DO NOTHING
  `;

  return { ownerId, email: email.trim() };
}

export async function transferSalonOwnerToEmail({
  salonId,
  email,
}: {
  salonId: string;
  email: string;
}) {
  const previousRows = await sql`
    SELECT email
    FROM salons
    WHERE CAST(id AS text) = ${salonId}
    LIMIT 1
  `;
  const previousEmail = normalizeEmail(String((previousRows[0] as Record<string, unknown> | undefined)?.email ?? ''));
  const nextEmail = normalizeEmail(email);
  if (previousEmail && previousEmail !== nextEmail) {
    await ensureOwnerForSalon({ salonId, email: previousEmail });
  }

  const owner = await ensureOwnerForSalon({ salonId, email });

  await sql`
    UPDATE salon_owner_memberships
    SET role = 'admin'
    WHERE salon_id = ${salonId}
      AND owner_id <> CAST(${owner.ownerId} AS uuid)
  `;

  await sql`
    UPDATE salon_owner_memberships
    SET role = 'owner'
    WHERE salon_id = ${salonId}
      AND owner_id = CAST(${owner.ownerId} AS uuid)
  `;

  await sql`
    UPDATE salons
    SET email = ${owner.email},
        updated_at = now()
    WHERE CAST(id AS text) = ${salonId}
  `;

  return owner;
}

export async function createOwnerSession({
  salonId,
  ownerId,
}: {
  salonId: string;
  ownerId: string;
}) {
  await ensureAdminAuthSchema();
  const sessionId = crypto.randomBytes(32).toString('hex');
  const sessionHash = sha256(sessionId);
  const sessionExpires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  await sql`
    INSERT INTO owner_sessions (salon_id, owner_id, session_hash, expires_at, created_at)
    VALUES (${salonId}, ${ownerId}, ${sessionHash}, ${sessionExpires.toISOString()}, now())
  `;

  return { sessionId, sessionExpires };
}

export async function getAdminSessionByCookieValue(sessionId: string, salonSlug: string): Promise<AdminSessionRow | null> {
  await ensureAdminAuthSchema();
  if (!sessionId || !salonSlug) return null;

  const sessionHash = sha256(sessionId);
  const rows = await sql`
    SELECT
      os.owner_id,
      o.email AS owner_email,
      os.salon_id,
      s.slug AS salon_slug,
      s.name AS salon_name,
      m.role
    FROM owner_sessions os
    JOIN site_owners o ON o.id = os.owner_id
    JOIN salon_owner_memberships m ON m.owner_id = os.owner_id AND m.salon_id = os.salon_id
    JOIN salons s ON CAST(s.id AS text) = os.salon_id
    WHERE os.session_hash = ${sessionHash}
      AND os.expires_at > now()
      AND s.slug = ${salonSlug}
    LIMIT 1
  `;

  if (rows.length === 0) return null;
  const row = rows[0] as Record<string, unknown>;
  return {
    ownerId: String(row.owner_id ?? ''),
    ownerEmail: String(row.owner_email ?? ''),
    salonId: String(row.salon_id ?? ''),
    salonSlug: String(row.salon_slug ?? ''),
    salonName: String(row.salon_name ?? ''),
    role: String(row.role ?? 'owner'),
  };
}

export async function resolveAdminGate({
  slug,
  host,
  sessionId,
}: {
  slug?: string | null;
  host?: MaybeHost;
  sessionId?: string | null;
}): Promise<AdminGateResult> {
  const salon = await resolveSalonBySlugOrHost({ slug, host, includeInactive: true });
  if (!salon) return { kind: 'missing-salon' };

  if (sessionId) {
    const session = await getAdminSessionByCookieValue(sessionId, salon.slug);
    if (session) {
      return { kind: 'authorized', salon, session };
    }
  }

  // Always land on sign-in. There is no self-service /claim flow — the agency
  // provisions every salon and sends the owner a magic link via PA dashboard
  // (lands on /admin/set-password). Showing /claim would invite the SaaS-style
  // "claim your business" UX the vision doc rules out.
  return { kind: 'sign-in', salon };
}

export async function requireAdminRequestAccess(
  request: NextRequest,
  slug?: string | null
) {
  const sessionId = request.cookies.get(ADMIN_COOKIE_NAME)?.value ?? null;
  const browserHost = getBrowserHost(request.headers);
  const gate = await resolveAdminGate({
    slug,
    host: browserHost,
    sessionId,
  });

  if (gate.kind === 'authorized') {
    return { ok: true as const, salon: gate.salon, session: gate.session };
  }

  const redirectTo =
    gate.kind === 'claim'
      ? getHostAwareSalonPath({
          host: browserHost,
          slug: gate.salon.slug,
          path: 'claim',
        })
      : gate.kind === 'sign-in'
        ? getHostAwareSalonPath({
            host: browserHost,
            slug: gate.salon.slug,
            path: 'admin/sign-in',
          })
        : '/';

  return {
    ok: false as const,
    response: NextResponse.json(
      {
        // "No access to this salon" sent owners hunting for a permissions
        // problem when the real cause was a session that ended (signed out in
        // another tab, cookie cleared). Say what happened and what to do.
        error: gate.kind === 'sign-in'
          ? 'Сесията ви е изтекла. Презаредете страницата и влезте отново.'
          : 'Нямате достъп до този салон.',
        redirectTo,
      },
      { status: 401 }
    ),
  };
}

export async function destroyOwnerSession(sessionId: string) {
  await ensureAdminAuthSchema();
  if (!sessionId) return;
  const sessionHash = sha256(sessionId);
  await sql`DELETE FROM owner_sessions WHERE session_hash = ${sessionHash}`;
}

/** Invalidate ALL sessions for this owner except the current one (used on password change). */
export async function destroyAllOtherOwnerSessions(ownerId: string, currentSessionId: string) {
  await ensureAdminAuthSchema();
  const currentHash = sha256(currentSessionId);
  await sql`
    DELETE FROM owner_sessions
    WHERE owner_id = ${ownerId}
      AND session_hash <> ${currentHash}
  `;
}

export function setAdminSessionCookie(response: NextResponse, request: NextRequest, sessionId: string, expiresAt: Date) {
  // When a client site (e.g. salonurban.online) proxies /admin/* to the
  // engine, the engine sees its own host but the browser is still at the
  // salon's custom domain. Use the browser-facing host to decide cookie Domain
  // so the Set-Cookie lands on a host the browser will actually send back.
  const browserHost = getBrowserHost(request.headers) || request.nextUrl.hostname;
  const isPlatformHost =
    browserHost === ROOT_DOMAIN || browserHost.endsWith(`.${ROOT_DOMAIN}`);

  response.cookies.set({
    name: ADMIN_COOKIE_NAME,
    value: sessionId,
    httpOnly: true,
    sameSite: 'lax',
    secure: request.nextUrl.protocol === 'https:',
    path: '/',
    expires: expiresAt,
    // Root-domain paths share the platform cookie scope. For custom domains
    // (incl. proxied via X-Forwarded-Host) omit Domain so the cookie binds
    // to the exact host the browser sees — otherwise the Set-Cookie is rejected.
    domain: isPlatformHost ? `.${ROOT_DOMAIN}` : undefined,
  });
}

/**
 * Returns the salon's custom domain if set. Use as the `customDomain` hint
 * for generateAdminMagicLink so login links land on the branded host.
 */
export async function getActiveCustomDomain(salonId: string): Promise<string | null> {
  const rows = await sql`
    SELECT custom_domain
    FROM salons
    WHERE CAST(id AS text) = ${salonId}
    LIMIT 1
  `;
  if (rows.length === 0) return null;
  const row = rows[0] as { custom_domain: string | null };
  return row.custom_domain || null;
}

export async function generateAdminMagicLink({
  salonId,
  slug,
  email,
  customDomain,
  expiresMs = 72 * 60 * 60 * 1000,
}: {
  salonId: string;
  slug: string;
  email: string;
  /**
   * Optional. When set to the salon's verified custom domain, the magic link
   * points to https://<customDomain>/admin/... instead of the platform
   * subdomain. Lets the salon owner click an email that lands on their own
   * branded host — the engine apex never appears.
   */
  customDomain?: string | null;
  expiresMs?: number;
}): Promise<string> {
  await ensureAdminAuthSchema();

  const cleanCustom = (customDomain ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!cleanCustom) {
    throw new Error(`generateAdminMagicLink: salon ${slug} has no active custom domain — refusing to mint fallback root-domain admin link.`);
  }
  const base = getCustomDomainAdminUrl(cleanCustom);

  // If the owner already has a password, send them to sign-in instead of
  // making them set a new one — a login token would be wasted on them anyway.
  const owner = await getPrimaryOwnerForSalon(salonId);
  if (owner) {
    const ownerRows = await sql`
      SELECT password_hash FROM site_owners WHERE id = ${owner.ownerId} LIMIT 1
    `;
    const passwordHash = String((ownerRows[0] as Record<string, unknown>)?.password_hash ?? '');
    if (passwordHash) {
      return `${base}/admin/sign-in?email=${encodeURIComponent(normalizeEmail(email))}`;
    }
  }

  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256(token);
  const expiresAt = new Date(Date.now() + expiresMs);

  await sql`DELETE FROM admin_login_tokens WHERE salon_id = ${salonId}`;
  await sql`
    INSERT INTO admin_login_tokens (salon_id, token_hash, email_norm, expires_at, created_at)
    VALUES (${salonId}, ${tokenHash}, ${normalizeEmail(email)}, ${expiresAt.toISOString()}, now())
  `;

  // Points to set-password page on the salon's own branded admin path.
  return `${base}/admin/set-password?token=${encodeURIComponent(token)}&slug=${encodeURIComponent(slug)}`;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, buf) => {
      if (err) reject(err);
      else resolve(`${salt}:${buf.toString('hex')}`);
    });
  });
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const colonIndex = stored.indexOf(':');
  if (colonIndex === -1) return false;
  const salt = stored.slice(0, colonIndex);
  const hash = stored.slice(colonIndex + 1);
  return new Promise((resolve) => {
    crypto.scrypt(password, salt, 64, (err, buf) => {
      if (err) { resolve(false); return; }
      try {
        resolve(crypto.timingSafeEqual(buf, Buffer.from(hash, 'hex')));
      } catch {
        resolve(false);
      }
    });
  });
}

export function generateOtpCode() {
  // 6-digit code via crypto — range 100000–999999
  const n = crypto.randomInt(100_000, 1_000_000);
  return String(n);
}

export function hashOtpCode(emailNorm: string, code: string) {
  const pepper = process.env.BUSINESS_REGISTRATION_OTP_PEPPER || 'clicka-claim-otp-v1';
  return sha256(`${emailNorm}:${code}:${pepper}`);
}
