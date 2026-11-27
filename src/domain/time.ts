import type { OpeningWindow } from "./types";

/** Gulf Standard Time is UTC+4 all year (no daylight saving). */
export const GST_OFFSET_MINUTES = 4 * 60;

export function toGst(now: Date): Date {
  return new Date(now.getTime() + GST_OFFSET_MINUTES * 60_000);
}

/** Minutes after local midnight in Gulf Standard Time. */
export function gstMinuteOfDay(now: Date): number {
  const g = toGst(now);
  return g.getUTCHours() * 60 + g.getUTCMinutes();
}

export function gstHour(now: Date): number {
  return toGst(now).getUTCHours();
}

/** 0 = Sunday ... 6 = Saturday, in local time. */
export function gstDayOfWeek(now: Date): number {
  return toGst(now).getUTCDay();
}

/** Local calendar date as YYYY-MM-DD. */
export function gstDateKey(now: Date): string {
  return toGst(now).toISOString().slice(0, 10);
}

export function isOpen(hours: OpeningWindow, now: Date): boolean {
  const m = gstMinuteOfDay(now);
  if (hours.openMinute === hours.closeMinute) return true; // 24 hours
  if (hours.openMinute < hours.closeMinute) return m >= hours.openMinute && m < hours.closeMinute;
  return m >= hours.openMinute || m < hours.closeMinute; // crosses midnight
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}
