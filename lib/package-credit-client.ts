/**
 * Browser-side call for "apply a package credit to this reservation".
 *
 * The server answers 409 with `code: 'possible_double_count'` when the credit
 * would likely count a class twice (see `findInitialBalanceOverlap`). Every
 * admin screen that applies credits goes through here, so the owner always
 * gets the same question and the same explanation, wherever she clicks.
 *
 * Returns the final response, or `null` when the owner chose not to apply the
 * credit; callers treat `null` as "nothing happened" and show no error.
 */
export async function postPackageCredit(
  slug: string,
  payload: { bookingId: string; packageId?: string | null },
): Promise<Response | null> {
  const send = (confirmDoubleCount: boolean) =>
    fetch(`/api/bookings/package-credit?slug=${encodeURIComponent(slug)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bookingId: payload.bookingId,
        ...(payload.packageId ? { packageId: payload.packageId } : {}),
        ...(confirmDoubleCount ? { confirmDoubleCount: true } : {}),
      }),
    });

  const first = await send(false);
  if (first.status !== 409) return first;

  const data = await first.clone().json().catch(() => null) as { code?: string; error?: string } | null;
  if (data?.code !== 'possible_double_count') return first;

  const proceed = typeof window !== 'undefined'
    && window.confirm(`${data.error ?? ''}\n\nДа приложа ли кредита все пак?`);
  if (!proceed) return null;
  return send(true);
}
