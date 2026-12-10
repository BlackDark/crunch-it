/**
 * The HTTP status a provider error starts with: `400: {...}`, `400 {...}`,
 * or pi's prefixed form `OpenAI API error (400): ...`.
 */
export function providerStatus(error: string): number | undefined {
  const match = /^(?:(\d{3})\b|[^():\n]*\((\d{3})\):)/.exec(error);
  const status = match?.[1] ?? match?.[2];
  return status === undefined ? undefined : Number(status);
}
