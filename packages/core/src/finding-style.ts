import type { Severity } from "./run-protocol.ts";

const severityIcons: Record<Severity, string> = {
  critical: "🔴",
  high: "🟠",
  medium: "🟡",
  low: "🔵",
  nit: "⚪",
};

const categoryIcons: Record<string, string> = {
  security: "🔒",
  bug: "🐛",
  correctness: "🐛",
  performance: "⚡",
  maintainability: "🧹",
  style: "🎨",
  "error-handling": "🛟",
  "resource-leak": "💧",
  concurrency: "🔀",
  tests: "🧪",
  docs: "📝",
};

const otherCategoryIcon = "🏷️";

export const severityIcon = (severity: Severity) => severityIcons[severity];

export const severityLabel = (severity: Severity) =>
  severity.charAt(0).toUpperCase() + severity.slice(1);

/** The badge line under a Finding's heading: severity, then category. */
export function findingBadges(severity: Severity, category: string) {
  const name = category.trim().toLowerCase();
  const icon = categoryIcons[name] ?? otherCategoryIcon;
  return `${severityIcon(severity)} ${severityLabel(severity)} · ${icon} ${name}`;
}
