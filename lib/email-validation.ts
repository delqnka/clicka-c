/**
 * Email typo guard — pure, client- and server-safe (no `server-only` import).
 *
 * Catches the common case where a booking email is syntactically valid but
 * undeliverable because the domain is a typo (e.g. `gmail.bg` instead of
 * `gmail.com`). The provider accepts such an address at send time and only
 * bounces it asynchronously, so a confirmation silently never arrives — exactly
 * the "sometimes I don't get the email" complaint. We stop the bad data at the
 * point of entry and offer the corrected address.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * High-confidence wrong domains → their correct form. Kept explicit (not
 * fuzzy) so there are no false positives on legitimate addresses.
 */
const DOMAIN_CORRECTIONS: Record<string, string> = {
  // gmail
  'gmail.con': 'gmail.com',
  'gmail.cpm': 'gmail.com',
  'gmail.vom': 'gmail.com',
  'gmail.xom': 'gmail.com',
  'gmail.ocm': 'gmail.com',
  'gmail.comm': 'gmail.com',
  'gmail.ccom': 'gmail.com',
  'gmial.com': 'gmail.com',
  'gmai.com': 'gmail.com',
  'gmaill.com': 'gmail.com',
  'gmal.com': 'gmail.com',
  'gmil.com': 'gmail.com',
  'gmali.com': 'gmail.com',
  'gnail.com': 'gmail.com',
  'gamil.com': 'gmail.com',
  'ggmail.com': 'gmail.com',
  // hotmail
  'hotmail.con': 'hotmail.com',
  'hotmail.bg': 'hotmail.com',
  'hotmai.com': 'hotmail.com',
  'hotmial.com': 'hotmail.com',
  'hotmil.com': 'hotmail.com',
  'hotmali.com': 'hotmail.com',
  'hotmaill.com': 'hotmail.com',
  'hotmail.co': 'hotmail.com',
  // yahoo
  'yahoo.con': 'yahoo.com',
  'yaho.com': 'yahoo.com',
  'yahooo.com': 'yahoo.com',
  'yhaoo.com': 'yahoo.com',
  'yahoo.bg': 'yahoo.com',
  // outlook
  'outlok.com': 'outlook.com',
  'outllook.com': 'outlook.com',
  'outlook.con': 'outlook.com',
  'outlook.bg': 'outlook.com',
  'outook.com': 'outlook.com',
  // abv.bg (Bulgarian — only valid on .bg)
  'abv.com': 'abv.bg',
  'abv.bgg': 'abv.bg',
  'abv.b': 'abv.bg',
  'avb.bg': 'abv.bg',
  // mail.bg
  'mail.bgg': 'mail.bg',
  'mail.b': 'mail.bg',
};

/** Gmail is only ever served on these domains; any other `gmail.*` is a typo. */
const GMAIL_ALLOWED = new Set(['gmail.com', 'googlemail.com']);

export function normalizeEmail(raw: unknown): string {
  return String(raw ?? '').trim().toLowerCase();
}

export function isValidEmailFormat(email: string): boolean {
  return EMAIL_RE.test(email);
}

export type EmailInspection =
  | { status: 'empty' }
  | { status: 'invalid' }
  | { status: 'ok' }
  | { status: 'likely_typo'; suggestion: string; domain: string };

/**
 * Classify an email address. `likely_typo` carries a concrete corrected
 * address the caller can offer (UI) or reject with (API).
 */
export function inspectEmail(raw: unknown): EmailInspection {
  const email = normalizeEmail(raw);
  if (!email) return { status: 'empty' };
  if (!isValidEmailFormat(email)) return { status: 'invalid' };

  const at = email.lastIndexOf('@');
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);

  const mapped = DOMAIN_CORRECTIONS[domain];
  if (mapped && mapped !== domain) {
    return { status: 'likely_typo', suggestion: `${local}@${mapped}`, domain };
  }

  // Strict gmail rule: the first label is `gmail` but the domain is not one of
  // Google's real domains (catches gmail.bg, gmail.co, gmail.cm, …).
  if (domain.split('.')[0] === 'gmail' && !GMAIL_ALLOWED.has(domain)) {
    return { status: 'likely_typo', suggestion: `${local}@gmail.com`, domain };
  }

  return { status: 'ok' };
}

/** UI convenience: a suggested corrected address, or null when none applies. */
export function suggestEmailCorrection(raw: unknown): string | null {
  const result = inspectEmail(raw);
  return result.status === 'likely_typo' ? result.suggestion : null;
}
