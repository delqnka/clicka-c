import { sql } from '@/lib/db';

/**
 * Append-only record of outbound client emails (confirmations, reminders, …).
 * Purely observational — it never affects whether or what we send. Lets the
 * studio see in the client dossier whether a confirmation actually went out,
 * instead of the error being swallowed silently.
 */
let ensured = false;

export async function ensureEmailLogSchema(): Promise<void> {
  if (ensured) return;
  await sql`
    CREATE TABLE IF NOT EXISTS email_log (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      salon_id text,
      booking_id text,
      to_email text NOT NULL,
      email_type text NOT NULL,
      status text NOT NULL,
      provider_message_id text,
      error_text text,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS email_log_salon_email_idx ON email_log (salon_id, lower(to_email))`;
  await sql`CREATE INDEX IF NOT EXISTS email_log_booking_idx ON email_log (booking_id)`;
  ensured = true;
}
