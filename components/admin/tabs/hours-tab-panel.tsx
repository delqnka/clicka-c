'use client';

import { Plus, Trash2 } from 'lucide-react';
import { useState, type CSSProperties, type Dispatch, type SetStateAction } from 'react';
import { ADMIN_DAYS, getAdminDays } from '@/components/admin/admin-constants';
import { ADMIN_COMPACT_SAVE_BTN, ADMIN_T } from '@/components/admin/admin-theme';
import { AdminSection } from '@/components/admin/admin-ui';
import type { AdminSitePayload } from '@/lib/admin-site';
import { type Locale } from '@/lib/i18n';

type DayKey = (typeof ADMIN_DAYS)[number]['key'];
type ClassDayKey = '0' | '1' | '2' | '3' | '4' | '5' | '6';

const DAY_KEY_TO_CLASS_DAY: Record<DayKey, ClassDayKey> = {
  sunday: '0',
  monday: '1',
  tuesday: '2',
  wednesday: '3',
  thursday: '4',
  friday: '5',
  saturday: '6',
};

function todayInputValue() {
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
}

export function HoursTabPanel({
  site,
  setSite,
  isMobile,
  inp,
  btn,
  busyKey,
  saveHours,
  locale,
}: {
  site: AdminSitePayload;
  setSite: Dispatch<SetStateAction<AdminSitePayload>>;
  isMobile: boolean;
  inp: CSSProperties;
  btn: (variant: 'primary' | 'ghost' | 'danger' | 'sm-ghost') => CSSProperties;
  busyKey: string;
  saveHours: () => void;
  locale: Locale;
}) {
  const isEn = locale === 'en';
  const dayDefs = getAdminDays(locale);
  const [activeDayKey, setActiveDayKey] = useState<DayKey>('monday');
  const [blockDayPickerOpen, setBlockDayPickerOpen] = useState(false);
  const [blockDayDraft, setBlockDayDraft] = useState(() => todayInputValue());
  const classServiceOptions = site.services
    .map((service) => ({
      id: service.id || service.name,
      name: service.name,
      label: (isEn ? service.nameEn : service.name) || service.name,
      duration: service.duration_min,
      capacity: service.capacity,
    }))
    .filter((service) => service.label.trim());

  /** Which service a class slot points at, by the same rule the picker uses. */
  function slotServiceId(slot: AdminSitePayload['classSchedule'][string][number]): string {
    if (slot.serviceId && classServiceOptions.some((item) => item.id === slot.serviceId)) return slot.serviceId;
    return classServiceOptions.find((item) => item.label === slot.className || item.name === slot.className)?.id ?? '';
  }

  // A class with no service cannot be matched to a package, so the booking
  // cannot tell which credits may pay for it — and the class shows up nameless
  // in the schedule. Saving is blocked until every slot names its service.
  const classSlotsWithoutService = dayDefs.flatMap((day) => {
    const slots = (site.classSchedule ?? {})[DAY_KEY_TO_CLASS_DAY[day.key]] ?? [];
    return slots
      .filter((slot) => !slotServiceId(slot))
      .map((slot) => `${day.label} ${slot.start || '--:--'}`);
  });
  const hoursSaveBlocked = classSlotsWithoutService.length > 0;

  const timeInp = (extra?: CSSProperties): CSSProperties => ({
    ...inp,
    minWidth: 0,
    minHeight: isMobile ? 34 : undefined,
    padding: isMobile ? '6px 4px' : '6px 8px',
    fontSize: isMobile ? 13 : 14,
    textAlign: 'center',
    background: '#fff',
    ...extra,
  });

  const blockInp = (extra?: CSSProperties): CSSProperties => ({
    ...inp,
    minWidth: 0,
    minHeight: isMobile ? 32 : 34,
    padding: isMobile ? '5px 6px' : '5px 8px',
    fontSize: isMobile ? 12 : 13,
    background: '#fff',
    ...extra,
  });

  function addBookingBlock(date: string) {
    setSite((p) => ({
      ...p,
      bookingBlocks: [...p.bookingBlocks, { date, allDay: true }],
    }));
  }

  function confirmAddBlockedDay() {
    if (!blockDayDraft) return;
    const formattedDate = new Date(`${blockDayDraft}T12:00:00`).toLocaleDateString(isEn ? 'en-US' : 'bg-BG');
    const ok = window.confirm(
      isEn
        ? `Block the whole day ${formattedDate}?`
        : `Да блокирам ли целия ден ${formattedDate}?`,
    );
    if (!ok) return;
    addBookingBlock(blockDayDraft);
    setBlockDayPickerOpen(false);
  }

  function addClassSlot(dayKey: DayKey = activeDayKey) {
    const classDay = DAY_KEY_TO_CLASS_DAY[dayKey];
    setSite((p) => ({
      ...p,
      classSchedule: {
        ...(p.classSchedule ?? {}),
        [classDay]: [
          ...((p.classSchedule ?? {})[classDay] ?? []),
          { start: '09:00', end: '09:50', serviceId: '', className: '', trainer: '', capacity: 5 },
        ],
      },
    }));
  }

  function updateClassSlot(dayKey: DayKey, index: number, patch: Partial<AdminSitePayload['classSchedule'][string][number]>) {
    const classDay = DAY_KEY_TO_CLASS_DAY[dayKey];
    setSite((p) => ({
      ...p,
      classSchedule: {
        ...(p.classSchedule ?? {}),
        [classDay]: ((p.classSchedule ?? {})[classDay] ?? []).map((slot, i) =>
          i === index ? { ...slot, ...patch } : slot
        ),
      },
    }));
  }

  function removeClassSlot(dayKey: DayKey, index: number) {
    const classDay = DAY_KEY_TO_CLASS_DAY[dayKey];
    setSite((p) => {
      const nextDay = ((p.classSchedule ?? {})[classDay] ?? []).filter((_, i) => i !== index);
      const nextSchedule = { ...(p.classSchedule ?? {}) };
      if (nextDay.length > 0) nextSchedule[classDay] = nextDay;
      else delete nextSchedule[classDay];
      return { ...p, classSchedule: nextSchedule };
    });
  }

  function renderDayEditor(dayKey: DayKey, compact?: boolean) {
    const day = dayDefs.find((d) => d.key === dayKey) ?? ADMIN_DAYS.find((d) => d.key === dayKey)!;
    const d = site.workingHours[dayKey];

    if (compact) {
      return (
        <div
          style={{
            padding: '8px 10px',
            border: `1px solid ${ADMIN_T.border}`,
            borderRadius: 10,
            background: '#fff',
            opacity: d.closed ? 0.6 : 1,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {d.closed ? (
              <span style={{ flex: 1, fontSize: 13, color: ADMIN_T.muted }}>{isEn ? 'Day off' : 'Почивен ден'}</span>
            ) : (
              <>
                <input
                  type="time"
                  value={d.open}
                  onChange={(e) =>
                    setSite((p) => ({
                      ...p,
                      workingHours: {
                        ...p.workingHours,
                        [dayKey]: { ...p.workingHours[dayKey], open: e.target.value },
                      },
                    }))
                  }
                  style={timeInp({ flex: 1 })}
                />
                <span style={{ color: ADMIN_T.muted, fontSize: 12, flexShrink: 0 }}>–</span>
                <input
                  type="time"
                  value={d.close}
                  onChange={(e) =>
                    setSite((p) => ({
                      ...p,
                      workingHours: {
                        ...p.workingHours,
                        [dayKey]: { ...p.workingHours[dayKey], close: e.target.value },
                      },
                    }))
                  }
                  style={timeInp({ flex: 1 })}
                />
              </>
            )}
            <button
              type="button"
              aria-label={d.closed ? (isEn ? 'Open' : 'Отвори') : (isEn ? 'Close' : 'Затвори')}
              onClick={() =>
                setSite((p) => ({
                  ...p,
                  workingHours: {
                    ...p.workingHours,
                    [dayKey]: { ...p.workingHours[dayKey], closed: !d.closed },
                  },
                }))
              }
              style={{
                width: 36,
                height: 20,
                borderRadius: 10,
                border: d.closed ? `1px solid ${ADMIN_T.border}` : 'none',
                background: d.closed ? '#fff' : ADMIN_T.accent,
                position: 'relative',
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <div
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 8,
                  background: '#fff',
                  boxShadow: d.closed ? 'none' : '0 1px 2px rgba(0,0,0,0.2)',
                  position: 'absolute',
                  top: d.closed ? 1 : 2,
                  left: d.closed ? 1 : 18,
                  transition: 'left 200ms ease',
                }}
              />
            </button>
          </div>
        </div>
      );
    }

    return (
      <div
        key={dayKey}
        style={{
          padding: '8px 12px',
          border: `1px solid ${ADMIN_T.border}`,
          borderRadius: ADMIN_T.radiusSm,
          background: '#fff',
          opacity: d.closed ? 0.5 : 1,
        }}
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: isMobile ? '1fr' : '120px 1fr auto',
            gap: 8,
            alignItems: isMobile ? 'stretch' : 'center',
            minWidth: 0,
          }}
        >
          <span style={{ fontSize: 13, fontWeight: 500 }}>{day.label}</span>
          {!d.closed ? (
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', minWidth: 0 }}>
              <input
                type="time"
                value={d.open}
                onChange={(e) =>
                  setSite((p) => ({
                    ...p,
                    workingHours: {
                      ...p.workingHours,
                      [dayKey]: { ...p.workingHours[dayKey], open: e.target.value },
                    },
                  }))
                }
                style={timeInp({ width: isMobile ? undefined : 108, flex: isMobile ? 1 : 'none' })}
              />
              <span style={{ color: ADMIN_T.muted, fontSize: 12 }}>–</span>
              <input
                type="time"
                value={d.close}
                onChange={(e) =>
                  setSite((p) => ({
                    ...p,
                    workingHours: {
                      ...p.workingHours,
                      [dayKey]: { ...p.workingHours[dayKey], close: e.target.value },
                    },
                  }))
                }
                style={timeInp({ width: isMobile ? undefined : 108, flex: isMobile ? 1 : 'none' })}
              />
            </div>
          ) : (
            <span style={{ fontSize: 12, color: ADMIN_T.subtle }}>{isEn ? 'Day off' : 'Почивен ден'}</span>
          )}
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 12,
              color: ADMIN_T.muted,
              whiteSpace: 'nowrap',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={d.closed}
              onChange={(e) =>
                setSite((p) => ({
                  ...p,
                  workingHours: {
                    ...p.workingHours,
                    [dayKey]: { ...p.workingHours[dayKey], closed: e.target.checked },
                  },
                }))
              }
            />
            {isEn ? 'Off' : 'Почивен'}
          </label>
        </div>
      </div>
    );
  }

  function renderClassDay(dayKey: DayKey, compact?: boolean) {
    const day = dayDefs.find((d) => d.key === dayKey) ?? ADMIN_DAYS.find((d) => d.key === dayKey)!;
    const classDay = DAY_KEY_TO_CLASS_DAY[dayKey];
    const slots = (site.classSchedule ?? {})[classDay] ?? [];

    if (slots.length === 0 && !compact) {
      return (
        <div
          key={`classes-${dayKey}`}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            border: `1px solid ${ADMIN_T.border}`,
            borderRadius: 10,
            background: '#fff',
            padding: '8px 10px',
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 650, color: ADMIN_T.muted }}>{day.label}</span>
          <button
            type="button"
            onClick={() => addClassSlot(dayKey)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              borderRadius: 8,
              border: `1px solid ${ADMIN_T.border}`,
              background: '#fff',
              color: ADMIN_T.text,
              padding: '5px 9px',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <Plus size={12} strokeWidth={2.25} />
            {isEn ? 'Add class' : 'Добави клас'}
          </button>
        </div>
      );
    }

    return (
      <div
        key={`classes-${dayKey}`}
        style={{
          border: `1px solid ${ADMIN_T.border}`,
          borderRadius: 10,
          background: '#fff',
          padding: isMobile ? '8px' : '10px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: slots.length > 0 ? 8 : 0 }}>
          <strong style={{ fontSize: 13, color: ADMIN_T.text }}>{compact ? day.label : day.label}</strong>
          <button
            type="button"
            onClick={() => addClassSlot(dayKey)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              borderRadius: 8,
              border: `1px solid ${ADMIN_T.border}`,
              background: '#fff',
              color: ADMIN_T.text,
              padding: '5px 9px',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <Plus size={12} strokeWidth={2.25} />
            {isEn ? 'Class' : 'Клас'}
          </button>
        </div>

        {slots.length === 0 ? (
          <p style={{ margin: 0, fontSize: 12, color: ADMIN_T.subtle }}>
            {isEn ? 'No active classes for this day.' : 'Няма активни класове за този ден.'}
          </p>
        ) : (
          <div style={{ display: 'grid', gap: 6 }}>
            {slots.map((slot, i) => (
              <div
                key={`${dayKey}-${slot.start}-${i}`}
                style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile ? '1fr 1fr' : '96px 96px minmax(150px, 1fr) minmax(140px, 1fr) 82px 32px',
                  gap: 6,
                  alignItems: 'center',
                }}
              >
                <input
                  type="time"
                  value={slot.start}
                  onChange={(e) => updateClassSlot(dayKey, i, { start: e.target.value })}
                  style={blockInp({ width: '100%' })}
                  aria-label={isEn ? 'Class start' : 'Начало на клас'}
                />
                <input
                  type="time"
                  value={slot.end}
                  onChange={(e) => updateClassSlot(dayKey, i, { end: e.target.value })}
                  style={blockInp({ width: '100%' })}
                  aria-label={isEn ? 'Class end' : 'Край на клас'}
                />
                <select
                  value={slotServiceId(slot)}
                  onChange={(e) => {
                    const service = classServiceOptions.find((item) => item.id === e.target.value);
                    const patch: Partial<AdminSitePayload['classSchedule'][string][number]> = {
                      serviceId: service?.id ?? '',
                      className: service?.name ?? '',
                    };
                    if (service?.capacity) patch.capacity = Math.max(1, Math.round(Number(service.capacity) || 1));
                    updateClassSlot(dayKey, i, patch);
                  }}
                  style={blockInp({ width: '100%', gridColumn: isMobile ? '1 / -1' : undefined, textAlign: 'left' })}
                  aria-label={isEn ? 'Class service' : 'Услуга за клас'}
                >
                  <option value="">{isEn ? 'Choose service' : 'Избери услуга'}</option>
                  {classServiceOptions.map((service) => (
                    <option key={service.id} value={service.id}>
                      {service.label}
                    </option>
                  ))}
                </select>
                <input
                  value={slot.trainer}
                  onChange={(e) => updateClassSlot(dayKey, i, { trainer: e.target.value })}
                  placeholder={isEn ? 'Trainer' : 'Треньорка'}
                  style={blockInp({ width: '100%', gridColumn: isMobile ? '1 / -1' : undefined, textAlign: 'left' })}
                />
                <input
                  type="number"
                  min={1}
                  max={99}
                  value={slot.capacity}
                  onChange={(e) => updateClassSlot(dayKey, i, { capacity: Math.max(1, Math.round(Number(e.target.value) || 1)) })}
                  style={blockInp({ width: '100%' })}
                  aria-label={isEn ? 'Capacity' : 'Капацитет'}
                />
                <button
                  type="button"
                  onClick={() => removeClassSlot(dayKey, i)}
                  aria-label={isEn ? 'Delete class' : 'Изтрий клас'}
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    border: `1px solid ${ADMIN_T.border}`,
                    background: '#fff',
                    color: '#EF4444',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    gridColumn: isMobile ? '2 / 3' : undefined,
                    justifySelf: isMobile ? 'end' : undefined,
                  }}
                >
                  <Trash2 size={14} strokeWidth={2.1} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <>
    <AdminSection
      title={isEn ? 'Hours & classes' : 'Раб.време и класове'}
      compact={isMobile}
      action={
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: isMobile ? 'wrap' : 'nowrap' }}>
          <button
            type="button"
            onClick={() => {
              setBlockDayDraft(todayInputValue());
              setBlockDayPickerOpen(true);
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              borderRadius: 8,
              border: `1px solid ${ADMIN_T.border}`,
              background: '#fff',
              color: ADMIN_T.text,
              padding: '6px 10px',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <Plus size={13} strokeWidth={2.25} />
            {isEn ? 'Blocked day' : 'Блокиран ден'}
          </button>
          <button
            type="button"
            onClick={saveHours}
            disabled={busyKey === 'hours' || hoursSaveBlocked}
            title={hoursSaveBlocked
              ? (isEn
                ? `Choose a service for: ${classSlotsWithoutService.join(', ')}`
                : `Изберете услуга за: ${classSlotsWithoutService.join(', ')}`)
              : undefined}
            style={{
              ...ADMIN_COMPACT_SAVE_BTN,
              opacity: busyKey === 'hours' || hoursSaveBlocked ? 0.7 : 1,
              cursor: busyKey === 'hours' ? 'wait' : hoursSaveBlocked ? 'not-allowed' : 'pointer',
            }}
          >
            {busyKey === 'hours' ? (isEn ? 'Saving…' : 'Запазване…') : (isEn ? 'Save' : 'Запази')}
          </button>
        </div>
      }
    >
      {hoursSaveBlocked ? (
        <p
          role="alert"
          style={{
            margin: '0 0 10px',
            borderRadius: 10,
            background: '#FFFBEB',
            border: '1px solid #FDE68A',
            color: '#92400E',
            padding: '10px 11px',
            fontSize: 12.5,
            fontWeight: 700,
            lineHeight: 1.45,
          }}
        >
          {isEn
            ? `Choose a service for every class before saving — missing: ${classSlotsWithoutService.join(', ')}. A class without a service shows up nameless and no package can be matched to it.`
            : `Изберете услуга за всеки клас, преди да запазите — липсва при: ${classSlotsWithoutService.join(', ')}. Клас без услуга остава без име и никой пакет не може да се свърже с него.`}
        </p>
      ) : null}
      {isMobile ? (
        <div style={{ display: 'grid', gap: 8 }}>
          <div
            style={{
              display: 'flex',
              gap: 4,
              overflowX: 'auto',
              paddingBottom: 2,
              WebkitOverflowScrolling: 'touch',
              scrollbarWidth: 'none',
            }}
          >
            {dayDefs.map((day) => {
              const selected = activeDayKey === day.key;
              const closed = site.workingHours[day.key].closed;
              return (
                <button
                  key={day.key}
                  type="button"
                  onClick={() => setActiveDayKey(day.key)}
                  style={{
                    flexShrink: 0,
                    borderRadius: 8,
                    border: selected ? `1.5px solid ${ADMIN_T.accent}` : `1px solid ${ADMIN_T.border}`,
                    background: '#fff',
                    padding: '6px 12px',
                    fontSize: 12,
                    fontWeight: selected ? 600 : 500,
                    color: closed ? ADMIN_T.subtle : ADMIN_T.text,
                    cursor: 'pointer',
                    lineHeight: 1.2,
                  }}
                >
                  {day.shortLabel}
                </button>
              );
            })}
          </div>
          {renderDayEditor(activeDayKey, true)}
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 6 }}>
          {dayDefs.map((day) => renderDayEditor(day.key))}
        </div>
      )}

      <div style={{ marginTop: isMobile ? 12 : 16, borderTop: `1px solid ${ADMIN_T.border}`, paddingTop: isMobile ? 10 : 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
          <div>
            <p style={{ margin: '0 0 4px', fontSize: 11, fontWeight: 600, color: ADMIN_T.muted }}>
              {isEn ? 'Class schedule' : 'График на класове'}
            </p>
            <p style={{ margin: 0, fontSize: 12, color: ADMIN_T.subtle }}>
              {isEn
                ? 'Only these class starts are shown in online booking when this schedule has rows.'
                : 'Само тези начални часове се показват в онлайн резервацията, когато има попълнен график.'}
            </p>
          </div>
          {isMobile ? (
            <button
              type="button"
              onClick={() => addClassSlot(activeDayKey)}
              style={{
                ...btn('ghost'),
                padding: '6px 10px',
                fontSize: 11,
                whiteSpace: 'nowrap',
              }}
            >
              + {isEn ? 'Class' : 'Клас'}
            </button>
          ) : null}
        </div>
        {isMobile ? (
          renderClassDay(activeDayKey, true)
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            {dayDefs.map((day) => renderClassDay(day.key))}
          </div>
        )}
      </div>

      <div style={{ marginTop: isMobile ? 10 : 12 }}>
        <p style={{ margin: '0 0 6px', fontSize: 11, fontWeight: 600, color: ADMIN_T.muted }}>
          {isEn ? 'Blocked days and time slots' : 'Блокирани дни и часове'}
        </p>
        <div style={{ display: 'grid', gap: 6 }}>
          {site.bookingBlocks.length === 0 ? (
            <p style={{ margin: 0, fontSize: 12, color: ADMIN_T.subtle }}>{isEn ? 'There are no blocked days.' : 'Няма блокирани дни.'}</p>
          ) : null}
          {site.bookingBlocks.map((block, i) => (
            <div
              key={`${block.date}-${block.start ?? 'allday'}-${i}`}
              style={{
                border: `1px solid ${ADMIN_T.border}`,
                borderRadius: 8,
                padding: isMobile ? '6px 8px' : '6px 10px',
                background: '#fff',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'nowrap',
                  alignItems: 'center',
                  gap: 5,
                  overflowX: isMobile ? 'auto' : undefined,
                  WebkitOverflowScrolling: 'touch',
                }}
              >
                <input
                  type="date"
                  value={block.date}
                  onChange={(e) =>
                    setSite((p) => ({
                      ...p,
                      bookingBlocks: p.bookingBlocks.map((b, j) => (j === i ? { ...b, date: e.target.value } : b)),
                    }))
                  }
                  style={blockInp({ flex: '0 0 auto', width: isMobile ? 118 : 130 })}
                />
                {!block.allDay ? (
                  <>
                    <input
                      type="time"
                      value={block.start ?? ''}
                      onChange={(e) =>
                        setSite((p) => ({
                          ...p,
                          bookingBlocks: p.bookingBlocks.map((b, j) =>
                            j === i ? { ...b, allDay: false, start: e.target.value || '00:00' } : b
                          ),
                        }))
                      }
                      style={blockInp({ flex: '1 1 72px', maxWidth: 96 })}
                    />
                    <span style={{ color: ADMIN_T.subtle, fontSize: 11, flexShrink: 0 }}>–</span>
                    <input
                      type="time"
                      value={block.end ?? ''}
                      onChange={(e) =>
                        setSite((p) => ({
                          ...p,
                          bookingBlocks: p.bookingBlocks.map((b, j) =>
                            j === i ? { ...b, allDay: false, end: e.target.value || '23:59' } : b
                          ),
                        }))
                      }
                      style={blockInp({ flex: '1 1 72px', maxWidth: 96 })}
                    />
                  </>
                ) : null}
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 11,
                    color: ADMIN_T.muted,
                    whiteSpace: 'nowrap',
                    marginLeft: 'auto',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={block.allDay}
                    onChange={(e) =>
                      setSite((p) => ({
                        ...p,
                        bookingBlocks: p.bookingBlocks.map((b, j) =>
                          j === i
                            ? e.target.checked
                              ? { ...b, allDay: true, start: undefined, end: undefined }
                              : { ...b, allDay: false, start: b.start || '09:00', end: b.end || '10:00' }
                            : b
                        ),
                      }))
                    }
                  />
                  {isEn ? 'All day' : 'Цял ден'}
                </label>
                <button
                  type="button"
                  style={{
                    border: 'none',
                    background: 'none',
                    color: '#EF4444',
                    padding: 0,
                    fontSize: 11,
                    fontWeight: 500,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                  onClick={() =>
                    setSite((p) => ({
                      ...p,
                      bookingBlocks: p.bookingBlocks.filter((_, j) => j !== i),
                    }))
                  }
                >
                  ×
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div style={{ marginTop: isMobile ? 10 : 14, borderTop: `1px solid ${ADMIN_T.border}`, paddingTop: isMobile ? 10 : 14 }}>
        <p style={{ margin: '0 0 6px', fontSize: 11, fontWeight: 600, color: ADMIN_T.muted }}>
          {isEn ? 'Time slot interval' : 'Интервал между часовете'}
        </p>
        <p style={{ margin: '0 0 8px', fontSize: 12, color: ADMIN_T.subtle }}>
          {isEn ? 'How often available time slots are shown to clients.' : 'На какъв интервал се показват свободните часове на клиентите.'}
        </p>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {[15, 20, 30, 45, 60].map((min) => (
            <button
              key={min}
              type="button"
              onClick={() => setSite((p) => ({ ...p, slotIntervalMin: min }))}
              style={{
                borderRadius: 8,
                border: (site.slotIntervalMin ?? 30) === min
                  ? `1.5px solid ${ADMIN_T.accent}`
                  : `1px solid ${ADMIN_T.border}`,
                background: (site.slotIntervalMin ?? 30) === min ? ADMIN_T.accent : '#fff',
                color: (site.slotIntervalMin ?? 30) === min ? '#fff' : ADMIN_T.text,
                padding: '5px 12px',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {min} {isEn ? 'min' : 'мин'}
            </button>
          ))}
        </div>
      </div>

      <div style={{ marginTop: isMobile ? 10 : 14, borderTop: `1px solid ${ADMIN_T.border}`, paddingTop: isMobile ? 10 : 14 }}>
        <p style={{ margin: '0 0 6px', fontSize: 11, fontWeight: 600, color: ADMIN_T.muted }}>
          {isEn ? 'Booking window' : 'Прозорец за резервации'}
        </p>
        <p style={{ margin: '0 0 8px', fontSize: 12, color: ADMIN_T.subtle }}>
          {isEn ? 'How many days ahead clients can book online.' : 'Колко дни напред могат клиентите да резервират онлайн.'}
        </p>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {[14, 30, 60, 90, 180, 365].map((days) => (
            <button
              key={days}
              type="button"
              onClick={() => setSite((p) => ({ ...p, bookingAdvanceDays: days }))}
              style={{
                borderRadius: 8,
                border: site.bookingAdvanceDays === days
                  ? `1.5px solid ${ADMIN_T.accent}`
                  : `1px solid ${ADMIN_T.border}`,
                background: site.bookingAdvanceDays === days ? ADMIN_T.accent : '#fff',
                color: site.bookingAdvanceDays === days ? '#fff' : ADMIN_T.text,
                padding: '5px 12px',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {days === 365 ? (isEn ? '1 year' : '1 година') : days === 180 ? (isEn ? '6 months' : '6 месеца') : days === 90 ? (isEn ? '3 months' : '3 месеца') : `${days} ${isEn ? 'days' : 'дни'}`}
            </button>
          ))}
        </div>
      </div>
    </AdminSection>
    {blockDayPickerOpen ? (
      <div
        role="dialog"
        aria-modal="true"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 95,
          background: 'rgba(15,23,42,0.32)',
          display: 'grid',
          placeItems: 'center',
          padding: 18,
        }}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) setBlockDayPickerOpen(false);
        }}
      >
        <div
          style={{
            width: 'min(390px, 100%)',
            borderRadius: 16,
            background: '#fff',
            border: `1px solid ${ADMIN_T.border}`,
            boxShadow: '0 24px 70px rgba(15,23,42,0.22)',
            padding: 18,
            display: 'grid',
            gap: 12,
          }}
        >
          <div>
            <p style={{ margin: 0, fontSize: 16, fontWeight: 750, color: ADMIN_T.text }}>
              {isEn ? 'Block a day' : 'Блокирай ден'}
            </p>
            <p style={{ margin: '5px 0 0', fontSize: 13, lineHeight: 1.45, color: ADMIN_T.muted }}>
              {isEn ? 'Choose which date should be unavailable for bookings.' : 'Избери коя дата да бъде недостъпна за резервации.'}
            </p>
          </div>
          <label style={{ display: 'grid', gap: 6, fontSize: 12, fontWeight: 650, color: ADMIN_T.text }}>
            {isEn ? 'Date' : 'Дата'}
            <input
              type="date"
              value={blockDayDraft}
              onChange={(event) => setBlockDayDraft(event.target.value)}
              style={blockInp({ width: '100%', minHeight: 40 })}
            />
          </label>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setBlockDayPickerOpen(false)}
              style={{ ...btn('ghost'), padding: '8px 12px' }}
            >
              {isEn ? 'Cancel' : 'Отказ'}
            </button>
            <button
              type="button"
              disabled={!blockDayDraft}
              onClick={confirmAddBlockedDay}
              style={{
                border: 'none',
                borderRadius: 8,
                background: '#111827',
                color: '#fff',
                padding: '8px 12px',
                fontSize: 12,
                fontWeight: 750,
                cursor: blockDayDraft ? 'pointer' : 'not-allowed',
                opacity: blockDayDraft ? 1 : 0.5,
              }}
            >
              {isEn ? 'Block day' : 'Блокирай деня'}
            </button>
          </div>
        </div>
      </div>
    ) : null}
    </>
  );
}
