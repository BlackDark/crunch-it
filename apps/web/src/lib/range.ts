export const ranges = ["7", "30", "90", "month"] as const;
export type Range = (typeof ranges)[number];

export const dayMs = 86_400_000;
export const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** The UTC days a range covers, both ends included. */
export function window(range: Range, now = new Date()) {
  const today = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const since =
    range === "month"
      ? new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))
      : new Date(today.getTime() - (Number(range) - 1) * dayMs);
  return { since: isoDay(since), until: isoDay(today) };
}
