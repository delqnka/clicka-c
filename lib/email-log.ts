import { sql } from '@/lib/db';
import { ensureEmailLogSchema } from '@/lib/ensure-email-log-schema';

export type EmailLogType = 'confirmation' | 'reminder' | 'cancellation' | 'notification';
export type EmailLogStatus = 'sent' | 'error';

/**
 * Record one outbound email attempt. Best-effort: never throws, so a logging
 * failure can never break (or alter) the actual email send.
 */
export async function logEmailSend(entry: {
  salonId?: string | null;
  bookingId?: string | null;
  toEmail?: string | null;
  type: EmailLogType;
  status: EmailLogStatus;
  providerMessageId?: string | null;
  error?: unknown;
}): Promise<void> {
  const toEmail = String(entry.toEmail ?? '').trim().toLowerCase();
  if (!toEmail) return;
  try {
    await ensureEmailLogSchema();
    const errText =
      entry.error == null
        ? null
        : String((entry.error as { message?: string })?.message ?? entry.error).slice(0, 500);
    await sql`
      INSERT INTO email_log (salon_id, booking_id, to_email, email_type, status, provider_message_id, error_text)
      VALUES (
        ${entry.salonId ?? null},
        ${entry.bookingId ?? null},
        ${toEmail},
        ${entry.type},
        ${entry.status},
        ${entry.providerMessageId ?? null},
        ${errText}
      )
    `;
  } catch (err) {
    console.error('[email-log] failed to record email send', err);
  }
}
