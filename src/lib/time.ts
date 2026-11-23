/** Offset of `timeZone` from UTC at `instant`, in milliseconds (positive east of Greenwich). */
export function timeZoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(instant / 1000) * 1000;
}

const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const OFFSET_PATTERN = /(Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Parses an agent-supplied time. An ISO string with an offset or Z is taken as
 * is; a bare local "YYYY-MM-DDTHH:mm" is wall time in the space's zone.
 */
export function parseSpaceTime(value: string, timeZone: string): Date | null {
  const trimmed = value.trim();
  if (OFFSET_PATTERN.test(trimmed)) {
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : new Date(parsed);
  }
  const m = LOCAL_PATTERN.exec(trimmed);
  if (!m) return null;
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
  // Two passes settle the offset across DST transitions.
  let utc = wall - timeZoneOffsetMs(wall, timeZone);
  utc = wall - timeZoneOffsetMs(utc, timeZone);
  return new Date(utc);
}

/** "2026-11-23 03:00" in the space's zone. */
export function formatSpaceTime(date: Date, timeZone: string): string {
  const local = new Date(date.getTime() + timeZoneOffsetMs(date.getTime(), timeZone));
  return local.toISOString().slice(0, 16).replace("T", " ");
}

/** "03:00" in the space's zone. */
export function formatSpaceClock(date: Date, timeZone: string): string {
  return formatSpaceTime(date, timeZone).slice(11);
}

/** Start of the local calendar day containing `date`, as a UTC instant. */
export function startOfSpaceDay(date: Date, timeZone: string): Date {
  const day = formatSpaceTime(date, timeZone).slice(0, 10);
  return parseSpaceTime(`${day}T00:00`, timeZone)!;
}

/** Minutes after local midnight. */
export function spaceMinuteOfDay(date: Date, timeZone: string): number {
  const clock = formatSpaceClock(date, timeZone);
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
}

export function inQuietHours(minute: number, start: number | null, end: number | null): boolean {
  if (start === null || end === null || start === end) return false;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

/** "1 h 30 min" (tool results default to this neutral form) or "1小时30分钟" for zh-CN text. */
export function humanizeDuration(ms: number, locale: "en" | "zh-CN" = "en"): string {
  const minutes = Math.max(0, Math.round(ms / 60000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (locale === "zh-CN") {
    if (minutes < 60) return `${minutes}分钟`;
    return rest ? `${hours}小时${rest}分钟` : `${hours}小时`;
  }
  if (minutes < 60) return `${minutes} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}
