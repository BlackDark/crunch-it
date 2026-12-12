import { m } from "../paraglide/messages.js";
import { getLocale } from "../paraglide/runtime.js";

type CachedFormatter =
  | Intl.NumberFormat
  | Intl.DateTimeFormat
  | Intl.RelativeTimeFormat;

const cache = new Map<string, CachedFormatter>();
function formatter<T extends CachedFormatter>(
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
 * A cost that may miss unpriced model calls: "≥ $1.20". Nothing but unpriced
 * calls leaves the cost unknown: "No price". A known zero stays "$0.00".
 */
export function cost(
  value: number,
  lowerBound: boolean,
  format: (value: number) => string = usd,
) {
  if (!lowerBound) return format(value);
  return value === 0 ? m.no_price() : `≥ ${format(value)}`;
}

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

/** "Dec 11, 2026". */
export const date = (value: string | Date) =>
  formatter(
    "date",
    (locale) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }),
  ).format(new Date(value));

/** "6:58 AM": a time on a day the reader already knows. */
export const time = (value: string | Date) =>
  formatter(
    "time",
    (locale) => new Intl.DateTimeFormat(locale, { timeStyle: "short" }),
  ).format(new Date(value));

/** Whether two moments fall on the same local day. */
export const sameDay = (a: string | Date, b: string | Date) =>
  new Date(a).toDateString() === new Date(b).toDateString();

/** "Dec 11, 6:58 AM", with the year only when it is not this one. */
export const dateTime = (value: string | Date, now = new Date()) => {
  const moment = new Date(value);
  const thisYear = moment.getFullYear() === now.getFullYear();
  return formatter(thisYear ? "dateTimeThisYear" : "dateTime", (locale) =>
    thisYear
      ? new Intl.DateTimeFormat(locale, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })
      : new Intl.DateTimeFormat(locale, {
          dateStyle: "medium",
          timeStyle: "short",
        }),
  ).format(moment);
};

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 86_400],
  ["month", 30 * 86_400],
  ["week", 7 * 86_400],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

/**
 * "3 days ago"; "just now" under a minute, and for a moment ahead of this
 * clock, which only a skewed clock can give.
 */
export function relative(value: string | Date, now = new Date()) {
  const seconds = (now.getTime() - new Date(value).getTime()) / 1000;
  const rtf = formatter(
    "relative",
    (locale) => new Intl.RelativeTimeFormat(locale, { numeric: "auto" }),
  );
  for (const [unit, size] of units)
    if (seconds >= size) return rtf.format(-Math.round(seconds / size), unit);
  return m.relative_just_now();
}

/** "42 s", "3 min 5 s", "1 h 4 min". */
export function duration(ms: number) {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
