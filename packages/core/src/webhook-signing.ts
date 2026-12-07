import { createHmac, timingSafeEqual } from "node:crypto";
import type { Result } from "./result.ts";

export type MasterKey = { secret: string; version: number };
export type WebhookKeyring = { current: MasterKey; previous?: MasterKey };
export type SigningScope = { forgeInstanceId: number; projectId: number };
export type WebhookDelivery = {
  headers: Record<string, string | undefined>;
  body: string | Uint8Array;
};

const tokenPrefix = "whsec_";
const toleranceSeconds = 5 * 60;

export function deriveSigningToken(key: MasterKey, scope: SigningScope) {
  const derivedKey = createHmac("sha256", key.secret)
    .update(`${scope.forgeInstanceId}:${scope.projectId}:${key.version}`)
    .digest();
  return `${tokenPrefix}${derivedKey.toString("base64")}`;
}

function signatureBytes(
  token: string,
  message: {
    id: string;
    timestamp: number | string;
    body: string | Uint8Array;
  },
) {
  const key = Buffer.from(token.slice(tokenPrefix.length), "base64");
  return createHmac("sha256", key)
    .update(`${message.id}.${message.timestamp}.`)
    .update(message.body)
    .digest();
}

export function signWebhook(
  token: string,
  message: { id: string; timestamp: number; body: string | Uint8Array },
) {
  return `v1,${signatureBytes(token, message).toString("base64")}`;
}

function header(delivery: WebhookDelivery, name: string) {
  const entry = Object.entries(delivery.headers).find(
    ([key]) => key.toLowerCase() === name,
  );
  return entry?.[1];
}

function presentedSignatures(headerValue: string) {
  return headerValue
    .split(" ")
    .filter((part) => part.startsWith("v1,"))
    .map((part) => Buffer.from(part.slice(3), "base64"));
}

export function verifyWebhook(
  keyring: WebhookKeyring,
  scope: SigningScope,
  delivery: WebhookDelivery,
  now: Date,
): Result<{ keyVersion: number }> {
  const id = header(delivery, "webhook-id");
  const timestamp = header(delivery, "webhook-timestamp");
  const signature = header(delivery, "webhook-signature");
  if (id === undefined)
    return { ok: false, error: "missing webhook-id header" };
  if (timestamp === undefined)
    return { ok: false, error: "missing webhook-timestamp header" };
  if (signature === undefined)
    return { ok: false, error: "missing webhook-signature header" };

  const seconds = Number(timestamp);
  if (
    !/^\d+$/.test(timestamp) ||
    Math.abs(now.getTime() / 1000 - seconds) > toleranceSeconds
  ) {
    return { ok: false, error: "timestamp outside tolerance" };
  }

  const presented = presentedSignatures(signature);
  const keys = [keyring.current, keyring.previous].filter(
    (key): key is MasterKey => key !== undefined,
  );
  for (const key of keys) {
    const expected = signatureBytes(deriveSigningToken(key, scope), {
      id,
      timestamp,
      body: delivery.body,
    });
    const matches = presented.some(
      (candidate) =>
        candidate.length === expected.length &&
        timingSafeEqual(candidate, expected),
    );
    if (matches) return { ok: true, value: { keyVersion: key.version } };
  }
  return { ok: false, error: "signature mismatch" };
}
