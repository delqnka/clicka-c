export type CancelPolicyAction = 'full_refund' | 'keep_deposit' | 'keep_full';

export type CancellationPolicyResult = {
  isFreeCancel: boolean;
  refundCents: number;
  keepCents: number;
  policyMessage: string;
};

export type ResetBodyCancellationPolicyResult = {
  kind: 'full' | 'late';
  /** Which window applied: Reformer classes 24h, Mat classes 12h. */
  classType: ResetBodyClassType;
  windowHours: number;
  creditShouldBeRestored: boolean;
  refundCents: number;
  keepCents: number;
  policyMessage: string;
  creditMessage: (details?: {
    packageName?: string;
    remainingSessions?: number;
    expiresAt?: string;
  }) => string;
};

export type ResetBodyClassType = 'reformer' | 'mat';

function formatEuros(cents: number) {
  return `€${(cents / 100).toFixed(2)}`;
}

export function shouldUseResetBodyCancellationPolicy(opts: {
  salonName?: string | null;
  salonSlug?: string | null;
}) {
  const haystack = `${opts.salonName ?? ''} ${opts.salonSlug ?? ''}`.toLowerCase();
  return haystack.includes('reset body') || haystack.includes('resetbody');
}

/**
 * Reset Body Lab cancellation windows (owner's rules, Dec 2026):
 *  - Reformer classes: cancel at least 24 hours before the class.
 *  - Mat classes (Mat Pilates, Strong Mat, Stretch Mat): at least 12 hours.
 * Inside the window the package credit comes back (or a card payment is
 * refunded in full). After it nothing is returned, and a no-show counts as a
 * late cancellation. There is no partial refund and no morning/afternoon split.
 *
 * The type is read from the service name. Every RBL Reformer service carries
 * "Реформър" in its name ("Пилатес Реформър", "Пилатес Реформър - Начинаещи");
 * the rest are Mat classes.
 */
export function resetBodyClassType(serviceName: string | null | undefined): ResetBodyClassType {
  return /реформър|reformer/i.test(String(serviceName ?? '')) ? 'reformer' : 'mat';
}

export const RESET_BODY_CANCEL_WINDOW_HOURS: Record<ResetBodyClassType, number> = {
  reformer: 24,
  mat: 12,
};

export function evaluateResetBodyCancellationPolicy(opts: {
  bookingDatetime: Date;
  amountPaidCents: number;
  serviceName: string | null | undefined;
  now?: Date;
}): ResetBodyCancellationPolicyResult {
  const { bookingDatetime, amountPaidCents } = opts;
  const now = opts.now ?? new Date();
  const hoursUntil = (bookingDatetime.getTime() - now.getTime()) / (1000 * 60 * 60);
  const classType = resetBodyClassType(opts.serviceName);
  const windowHours = RESET_BODY_CANCEL_WINDOW_HOURS[classType];
  const classLabel = classType === 'reformer' ? 'реформър клас' : 'мат клас';

  if (hoursUntil >= windowHours) {
    const inTime = `Отказът е направен ${windowHours} или повече часа преди класа (срокът за ${classLabel} е ${windowHours} часа).`;
    return {
      kind: 'full',
      classType,
      windowHours,
      creditShouldBeRestored: true,
      refundCents: amountPaidCents,
      keepCents: 0,
      policyMessage:
        amountPaidCents > 0
          ? `${inTime} Ще получите пълно възстановяване на сумата ${formatEuros(amountPaidCents)}.`
          : `${inTime} Няма санкция.`,
      creditMessage: (details) => details?.packageName
        ? `${inTime} Кредитът е върнат към пакета „${details.packageName}“. Остават ${details.remainingSessions} кредита, валидни до ${details.expiresAt}.`
        : `${inTime} Ако резервацията е била покрита от пакет, кредитът се връща към плана.`,
    };
  }

  const late = `Късна отмяна: ${classLabel} е отказан по-малко от ${windowHours} часа преди началото.`;
  return {
    kind: 'late',
    classType,
    windowHours,
    creditShouldBeRestored: false,
    refundCents: 0,
    keepCents: amountPaidCents,
    policyMessage:
      amountPaidCents > 0
        ? `${late} Платената сума ${formatEuros(amountPaidCents)} не се възстановява.`
        : late,
    creditMessage: () =>
      `${late} Ако резервацията е била покрита от пакет, кредитът не се връща. Неявяването се третира като късна отмяна.`,
  };
}

export function formatResetBodyCancellationPolicySummary(locale: 'bg' | 'en' = 'bg') {
  if (locale === 'en') {
    return [
      'Reformer classes: cancel at least 24 hours before the class.',
      'Mat classes: cancel at least 12 hours before the class.',
      'Cancelling in time restores your package credit or refunds a card payment in full.',
      'Late cancellations and no-shows are not credited or refunded.',
    ].join(' ');
  }

  return [
    'Реформър класове: отмяна най-малко 24 часа преди класа.',
    'Мат класове: отмяна най-малко 12 часа преди класа.',
    'При отмяна в срок кредитът се връща към пакета, а платена сума се възстановява изцяло.',
    'Късна отмяна и неявяване не се възстановяват — кредитът или сумата се губят.',
  ].join(' ');
}

export function shortResetBodyCancellationPolicySummary(locale: 'bg' | 'en' = 'bg') {
  return locale === 'en'
    ? 'Cancellation policy: Reformer classes 24 hours, Mat classes 12 hours before the class. In time, your credit is restored or your payment refunded in full; late cancellations and no-shows are not credited or refunded.'
    : 'Политика при отказ: реформър класове — 24 часа, мат класове — 12 часа преди класа. В срок кредитът се връща или сумата се възстановява изцяло; късна отмяна и неявяване не се възстановяват.';
}

export function evaluateCancellationPolicy(opts: {
  bookingDatetime: Date;
  amountPaidCents: number;
  depositAmountEuros?: number;
  cancelPolicyHours: number;
  cancelPolicyAction: CancelPolicyAction;
}): CancellationPolicyResult {
  const { bookingDatetime, amountPaidCents, depositAmountEuros, cancelPolicyHours, cancelPolicyAction } = opts;

  const hoursUntil = (bookingDatetime.getTime() - Date.now()) / (1000 * 60 * 60);
  const isFreeCancel = hoursUntil >= cancelPolicyHours;

  if (isFreeCancel || amountPaidCents === 0 || cancelPolicyAction === 'full_refund') {
    return {
      isFreeCancel,
      refundCents: amountPaidCents,
      keepCents: 0,
      policyMessage:
        amountPaidCents > 0
          ? `Ще получите пълно възстановяване на сумата ${formatEuros(amountPaidCents)}.`
          : 'Резервацията ще бъде отказана.',
    };
  }

  if (cancelPolicyAction === 'keep_full') {
    return {
      isFreeCancel: false,
      refundCents: 0,
      keepCents: amountPaidCents,
      policyMessage: `Тъй като отказвате по-малко от ${cancelPolicyHours} ч. преди часа, платената сума (€${(amountPaidCents / 100).toFixed(2)}) не се връща.`,
    };
  }

  // keep_deposit
  const depositCents = depositAmountEuros ? Math.round(depositAmountEuros * 100) : 0;
  const keepCents = Math.min(depositCents, amountPaidCents);
  const refundCents = Math.max(0, amountPaidCents - keepCents);

  return {
    isFreeCancel: false,
    refundCents,
    keepCents,
    policyMessage:
      refundCents > 0
        ? `Депозитът от €${(keepCents / 100).toFixed(2)} се задържа. Ще получите възстановяване на сумата €${(refundCents / 100).toFixed(2)}.`
        : `Депозитът от €${(keepCents / 100).toFixed(2)} се задържа при отказване.`,
  };
}

/** Human-readable summary shown to client before they cancel. */
export function formatPolicySummary(opts: {
  cancelPolicyHours: number;
  cancelPolicyAction: CancelPolicyAction;
  depositAmountEuros?: number;
}): string {
  const { cancelPolicyHours, cancelPolicyAction, depositAmountEuros } = opts;

  const window =
    cancelPolicyHours >= 48
      ? `${Math.round(cancelPolicyHours / 24)} дни`
      : `${cancelPolicyHours} часа`;

  if (cancelPolicyAction === 'full_refund') {
    return `Безплатно отказване до ${window} преди часа. След срока — пълно възстановяване.`;
  }
  if (cancelPolicyAction === 'keep_full') {
    return `Безплатно отказване до ${window} преди часа. След срока платената сума не се връща.`;
  }
  const depositStr = depositAmountEuros ? ` (€${depositAmountEuros})` : '';
  return `Безплатно отказване до ${window} преди часа. След срока депозитът${depositStr} се задържа.`;
}
