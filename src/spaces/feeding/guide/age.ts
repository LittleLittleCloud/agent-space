import { formatSpaceTime } from "../../../lib/time";

/** Calendar-date helpers on "YYYY-MM-DD" strings; no time zones involved. */
type Ymd = { y: number; m: number; d: number };

const parse = (date: string): Ymd => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return { y, m, d };
};
const format = ({ y, m, d }: Ymd) => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const dayNumber = (date: string) => {
  const { y, m, d } = parse(date);
  return Date.UTC(y, m - 1, d) / 86_400_000;
};

export function daysBetween(from: string, to: string): number {
  return Math.round(dayNumber(to) - dayNumber(from));
}

export function addDays(date: string, days: number): string {
  const t = new Date((dayNumber(date) + days) * 86_400_000);
  return format({ y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() });
}

/** The date the baby turns `months` months old; a 31st birthday falls on the last day of shorter months. */
export function monthAnniversary(birth: string, months: number): string {
  const b = parse(birth);
  const index = b.m - 1 + months;
  const y = b.y + Math.floor(index / 12);
  const m = (((index % 12) + 12) % 12) + 1;
  return format({ y, m, d: Math.min(b.d, daysInMonth(y, m)) });
}

/** Completed months between birth and `today` (both calendar dates). */
export function monthsOld(birth: string, today: string): number {
  const b = parse(birth);
  const t = parse(today);
  let months = (t.y - b.y) * 12 + (t.m - b.m);
  if (today < monthAnniversary(birth, months)) months -= 1;
  return months;
}

/** Babies born this many days or more before the due date use corrected age. */
export const CORRECTED_AGE_DAYS = 21;

export type BabyAge = {
  /** The date ages are counted from: the birth date, or the due date for corrected age. */
  from: string;
  corrected: boolean;
  today: string;
  days: number;
  months: number;
};

/** The baby's age in the space time zone, or null without a birth date (or before the counting date). */
export function babyAge(settings: { birthDate?: string | undefined; dueDate?: string | undefined }, now: Date, timeZone: string): BabyAge | null {
  if (!settings.birthDate) return null;
  const corrected = !!settings.dueDate && daysBetween(settings.birthDate, settings.dueDate) >= CORRECTED_AGE_DAYS;
  const from = corrected ? settings.dueDate! : settings.birthDate;
  const today = localDate(now, timeZone);
  const days = daysBetween(from, today);
  // A preterm baby before the due date has negative corrected age: the newborn band applies.
  if (days < 0) return corrected && daysBetween(settings.birthDate, today) >= 0 ? { from, corrected, today, days, months: 0 } : null;
  return { from, corrected, today, days, months: monthsOld(from, today) };
}

export function localDate(now: Date, timeZone: string): string {
  return formatSpaceTime(now, timeZone).slice(0, 10);
}
