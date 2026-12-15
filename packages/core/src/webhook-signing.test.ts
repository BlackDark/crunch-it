import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  deriveSigningToken,
  signWebhook,
  verifyWebhook,
  type WebhookKeyring,
} from "./index.ts";

const scope = { forgeInstanceId: 7, projectId: 42 };
const previousKey = { secret: "master-secret-one", version: 3 };
const keyring: WebhookKeyring = {
  current: { secret: "master-secret-two", version: 4 },
  previous: previousKey,
};

describe("deriveSigningToken", () => {
  it("is an HMAC-SHA256 of the master secret over instance, project and key version", () => {
    expect(
      deriveSigningToken({ secret: "master-secret-one", version: 3 }, scope),
    ).toBe("whsec_yCidy8WJEGtBFuTwJMxa2KXWWBWQqIF32pmUVF5tNU4=");
  });

  it("encodes a 32-byte key in GitLab's whsec_ format", () => {
    const token = deriveSigningToken(keyring.current, scope);
    expect(token).toMatch(/^whsec_[A-Za-z0-9+/]+=*$/);
    expect(Buffer.from(token.slice("whsec_".length), "base64")).toHaveLength(
      32,
    );
  });

  it("differs per project, forge instance and key version", () => {
    const tokens = new Set([
      deriveSigningToken(keyring.current, scope),
      deriveSigningToken(keyring.current, { ...scope, projectId: 43 }),
      deriveSigningToken(keyring.current, { ...scope, forgeInstanceId: 8 }),
      deriveSigningToken({ ...keyring.current, version: 5 }, scope),
    ]);
    expect(tokens.size).toBe(4);
  });

  it("gives a group a token no Project with the same row id shares", () => {
    const group = { forgeInstanceId: 7, groupId: 42 };
    expect(deriveSigningToken(keyring.current, group)).not.toBe(
      deriveSigningToken(keyring.current, scope),
    );
    expect(
      deriveSigningToken({ secret: "master-secret-one", version: 3 }, group),
    ).toBe(
      `whsec_${createHmac("sha256", "master-secret-one").update("group:7:42:3").digest("base64")}`,
    );
  });
});

describe("signWebhook", () => {
  it("matches the Standard Webhooks reference vector", () => {
    expect(
      signWebhook("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", {
        id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
        timestamp: 1614265330,
        body: '{"test": 2432232314}',
      }),
    ).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });
});

const now = new Date("2026-12-07T12:00:00Z");
const nowSeconds = now.getTime() / 1000;
const body = '{"object_kind":"merge_request"}';

function delivery(token: string, timestamp = nowSeconds, id = "msg_1") {
  return {
    headers: {
      "webhook-id": id,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": signWebhook(token, { id, timestamp, body }),
    },
    body,
  };
}

describe("verifyWebhook", () => {
  it("accepts a delivery signed with the current key and names its version", () => {
    const token = deriveSigningToken(keyring.current, scope);
    expect(verifyWebhook(keyring, scope, delivery(token), now)).toEqual({
      ok: true,
      value: { keyVersion: 4 },
    });
  });

  it("accepts a delivery signed with the previous key during rotation", () => {
    const token = deriveSigningToken(previousKey, scope);
    expect(verifyWebhook(keyring, scope, delivery(token), now)).toEqual({
      ok: true,
      value: { keyVersion: 3 },
    });
  });

  it("rejects the previous key once no previous secret is configured", () => {
    const token = deriveSigningToken(previousKey, scope);
    const result = verifyWebhook(
      { current: keyring.current },
      scope,
      delivery(token),
      now,
    );
    expect(result).toEqual({ ok: false, error: "signature mismatch" });
  });

  it("rejects a token derived for another project", () => {
    const token = deriveSigningToken(keyring.current, {
      ...scope,
      projectId: 43,
    });
    expect(verifyWebhook(keyring, scope, delivery(token), now)).toEqual({
      ok: false,
      error: "signature mismatch",
    });
  });

  it("rejects a body changed after signing", () => {
    const token = deriveSigningToken(keyring.current, scope);
    const signed = delivery(token);
    expect(
      verifyWebhook(keyring, scope, { ...signed, body: `${body} ` }, now),
    ).toEqual({ ok: false, error: "signature mismatch" });
  });

  it("finds a valid signature among several", () => {
    const token = deriveSigningToken(keyring.current, scope);
    const signed = delivery(token);
    signed.headers["webhook-signature"] =
      `v1,bm90IGEgc2lnbmF0dXJl ${signed.headers["webhook-signature"]}`;
    expect(verifyWebhook(keyring, scope, signed, now)).toMatchObject({
      ok: true,
    });
  });

  it.each([
    ["5 minutes old", -300, true],
    ["5 minutes ahead", 300, true],
    ["older than 5 minutes", -301, false],
    ["more than 5 minutes ahead", 301, false],
  ])("a timestamp %s is accepted: %s", (_, offset, accepted) => {
    const token = deriveSigningToken(keyring.current, scope);
    const result = verifyWebhook(
      keyring,
      scope,
      delivery(token, nowSeconds + offset),
      now,
    );
    expect(result).toEqual(
      accepted
        ? { ok: true, value: { keyVersion: 4 } }
        : { ok: false, error: "timestamp outside tolerance" },
    );
  });

  it.each(["webhook-id", "webhook-timestamp", "webhook-signature"])(
    "rejects a delivery without %s",
    (header) => {
      const signed = delivery(deriveSigningToken(keyring.current, scope));
      const headers: Record<string, string> = { ...signed.headers };
      delete headers[header];
      expect(verifyWebhook(keyring, scope, { headers, body }, now)).toEqual({
        ok: false,
        error: `missing ${header} header`,
      });
    },
  );
});
