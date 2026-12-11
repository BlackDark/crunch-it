import { getLocale } from "../paraglide/runtime.js";

const cache = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();
function formatter<T extends Intl.NumberFormat | Intl.DateTimeFormat>(
  key: string,
  make: (locale: string) => T,
): T {
  const id = `${getLocale()}:${key}`;
  let found = cache.get(id) as T | undefined;
  if (!found) {
    found = make(getLocale());
    cache.set(id, found);
  }
  return found;
}

/** Dollars with cents, so a column of amounts lines up. */
export const usd = (value: number) =>
  formatter(
    "usd2",
    (locale) =>
      new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
  ).format(value);

/** A headline amount: whole dollars from $100, where cents are noise. */
export function usdHeadline(value: number) {
  if (Math.abs(value) < 100) return usd(value);
  return formatter(
    "usd0",
    (locale) =>
      new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 0,
      }),
  ).format(value);
}

/**
 * A cost that may miss unpriced model calls: "≥ $1.20". Zero stays plain,
 * since nothing priced was spent.
 */
export const cost = (
  value: number,
  lowerBound: boolean,
  format: (value: number) => string = usd,
) => `${lowerBound && value > 0 ? "≥ " : ""}${format(value)}`;

/** Axis ticks: "$40", "$1.5K"; cents only below a dollar. */
export const usdAxis = (value: number) =>
  formatter(
    value !== 0 && Math.abs(value) < 1 ? "usdAxisSmall" : "usdAxis",
    (locale) =>
      new Intl.NumberFormat(locale, {
        style: "currency",
        currency: "USD",
        notation: "compact",
        maximumFractionDigits: value !== 0 && Math.abs(value) < 1 ? 2 : 1,
      }),
  ).format(value);

export const count = (value: number) =>
  formatter("count", (locale) => new Intl.NumberFormat(locale)).format(value);

/** "751", "751.2K", "1.0M": one decimal once abbreviated, so columns align. */
export const compact = (value: number) =>
  Math.abs(value) < 1000
    ? count(Math.round(value))
    : formatter(
        "compact",
        (locale) =>
          new Intl.NumberFormat(locale, {
            notation: "compact",
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          }),
      ).format(value);

export const percent = (value: number) =>
  formatter(
    "percent",
    (locale) =>
      new Intl.NumberFormat(locale, {
        style: "percent",
        maximumFractionDigits: 0,
      }),
  ).format(value);

/** A UTC calendar day such as 2026-12-09, as "Dec 9". */
export const shortDay = (day: string) =>
  formatter(
    "shortDay",
    (locale) =>
      new Intl.DateTimeFormat(locale, {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }),
  ).format(new Date(`${day}T00:00:00Z`));

/** A UTC month such as 2026-12, as "December 2026". */
export const monthName = (month: string) =>
  formatter(
    "month",
    (locale) =>
      new Intl.DateTimeFormat(locale, {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      }),
  ).format(new Date(`${month}-01T00:00:00Z`));

export const dateTime = (value: string | Date) =>
  formatter(
    "dateTime",
    (locale) =>
      new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
      }),
  ).format(new Date(value));

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 86_400],
  ["month", 30 * 86_400],
  ["week", 7 * 86_400],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

/** "3 days ago", or undefined under a minute. */
export function relative(value: string | Date, now = new Date()) {
  const seconds = (new Date(value).getTime() - now.getTime()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(getLocale(), { numeric: "auto" });
  for (const [unit, size] of units)
    if (Math.abs(seconds) >= size)
      return rtf.format(Math.round(seconds / size), unit);
  return undefined;
}

/** "42 s", "3 min 5 s", "1 h 4 min". */
export function duration(ms: number) {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
