import type { Severity } from "./run-protocol.ts";

const severityIcons: Record<Severity, string> = {
  critical: "🔴",
  high: "🟠",
  medium: "🟡",
  low: "🔵",
  nit: "⚪",
};

export const fixedIcon = "🚀";

export const severityIcon = (severity: Severity) => severityIcons[severity];

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** A plain-text title on one line, its Markdown characters escaped to show as written. */
export const findingTitle = (title: string) =>
  oneLine(title).replace(/[\\`*_~[\]<>#|]/g, "\\$&");

/**
 * The first line of a Finding note: severity icon, bold title, severity and
 * category. A fixed Finding gets the rocket in front.
 */
export function findingHeadline(
  finding: { severity: Severity; title: string; category: string },
  fixed: boolean,
) {
  const icon = fixed
    ? `${fixedIcon} ${severityIcon(finding.severity)}`
    : severityIcon(finding.severity);
  const category = oneLine(finding.category).toLowerCase();
  return `${icon} **${findingTitle(finding.title)}** · ${finding.severity} · ${category}`;
}
