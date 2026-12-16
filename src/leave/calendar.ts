import type { LeaveCalendar } from '@hr/hris';

const DAY_MS = 86_400_000;
const toTime = (iso: string): number => Date.parse(`${iso}T00:00:00Z`);
const isoWeekday = (t: number): number => {
  const d = new Date(t).getUTCDay();
  return d === 0 ? 7 : d;
};

/** Whole calendar days from `a` to `b` (negative when b is earlier). */
export function daysBetween(a: string, b: string): number {
  return Math.round((toTime(b) - toTime(a)) / DAY_MS);
}

export function addDays(iso: string, days: number): string {
  return new Date(toTime(iso) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Working days in [start, end] according to the HRIS calendar — never a hard-coded week or
 * holiday list. A half-day holiday counts 0.5; a partial-day request counts at most 0.5.
 */
export function workingDays(
  calendar: Pick<LeaveCalendar, 'workingWeekdays' | 'holidays'>,
  start: string,
  end: string,
  partialDay: 'none' | 'first_half' | 'second_half',
): number {
  const holidays = new Map(calendar.holidays.map((h) => [h.date, h]));
  let total = 0;
  for (let t = toTime(start); t <= toTime(end); t += DAY_MS) {
    if (!calendar.workingWeekdays.includes(isoWeekday(t))) continue;
    const h = holidays.get(new Date(t).toISOString().slice(0, 10));
    total += h === undefined ? 1 : h.halfDay ? 0.5 : 0;
  }
  return partialDay === 'none' ? total : Math.min(total, 0.5);
}

/** Today's date (YYYY-MM-DD) in the business time zone. */
export function businessDate(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
