import {
  type ForgeConfig,
  type HostConfig,
  providerIdOf,
  trimSlashes,
} from "@crunch-it/core";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { genericOAuth } from "better-auth/plugins";
import { drizzle } from "drizzle-orm/postgres-js";
import { z } from "zod";
import type { Sql } from "../db/client.ts";
import {
  authAccount,
  authRateLimit,
  authSession,
  authUser,
  authVerification,
} from "../db/schema.ts";

export type SignInForge = ForgeConfig & {
  oauth: NonNullable<ForgeConfig["oauth"]>;
};

export const signInForges = (host: Pick<HostConfig, "forges">) =>
  host.forges.filter(
    (forge): forge is SignInForge => forge.oauth !== undefined,
  );

const gitlabUser = z.object({
  id: z.number().int().positive(),
  username: z.string().min(1),
  name: z.string(),
  avatar_url: z.string().nullish(),
});

export type WebAuthOptions = {
  /** A client of its own: drizzle rewrites the JSON serializers of the one it wraps. */
  sql: Sql;
  host: Pick<HostConfig, "forges" | "authSecret" | "publicUrl">;
  env: Record<string, string | undefined>;
};

const week = 7 * 24 * 60 * 60;

/**
 * Better Auth with one OAuth provider per Forge that has an `oauth` client.
 * It asks for `read_user` only and keeps no Forge token after sign-in: the
 * Bot User reads which Projects a user may see.
 */
export function webAuth({ sql, host, env }: WebAuthOptions) {
  const publicUrl = trimSlashes(host.publicUrl ?? "");
  const config = signInForges(host).map((forge) => {
    const base = trimSlashes(forge.baseUrl);
    const providerId = providerIdOf(forge.baseUrl);
    return {
      providerId,
      name: new URL(base).host,
      clientId: forge.oauth.clientId,
      clientSecret: env[forge.oauth.clientSecretEnv] ?? "",
      authorizationUrl: `${base}/oauth/authorize`,
      tokenUrl: `${base}/oauth/token`,
      scopes: ["read_user"],
      pkce: true,
      overrideUserInfo: true,
      async getUserInfo(tokens: { accessToken?: string }) {
        let parsed: ReturnType<typeof gitlabUser.safeParse>;
        try {
          const response = await fetch(`${base}/api/v4/user`, {
            headers: { authorization: `Bearer ${tokens.accessToken ?? ""}` },
            signal: AbortSignal.timeout(10_000),
          });
          if (!response.ok) return null;
          parsed = gitlabUser.safeParse(await response.json());
        } catch {
          return null;
        }
        if (!parsed.success) return null;
        const user = parsed.data;
        return {
          id: String(user.id),
          name: user.name || user.username,
          // Forges may hide the address; one per Forge account keeps users apart.
          email: `${user.id}@${providerId}.invalid`,
          emailVerified: false,
          image: user.avatar_url ?? undefined,
          username: user.username,
        };
      },
      mapProfileToUser: (profile: Record<string, unknown>) => ({
        username: String(profile.username ?? ""),
      }),
    };
  });
  return betterAuth({
    appName: "crunch-it",
    baseURL: publicUrl,
    basePath: "/api/auth",
    secret: host.authSecret,
    trustedOrigins: [publicUrl],
    telemetry: { enabled: false },
    database: drizzleAdapter(drizzle(sql), {
      provider: "pg",
      schema: {
        user: authUser,
        session: authSession,
        account: authAccount,
        verification: authVerification,
        rateLimit: authRateLimit,
      },
    }),
    user: {
      additionalFields: {
        // Better Auth drops fields with `input: false` from the mapped
        // profile too; disabledPaths keeps users from changing it.
        username: { type: "string", required: true },
      },
    },
    session: { expiresIn: week, updateAge: 24 * 60 * 60 },
    account: { accountLinking: { enabled: false } },
    rateLimit: { enabled: true, storage: "database" },
    emailAndPassword: { enabled: false },
    // The Forge owns the profile; admins are matched by username.
    disabledPaths: [
      "/update-user",
      "/change-email",
      "/change-password",
      "/set-password",
      "/delete-user",
      "/link-social",
      "/unlink-account",
    ],
    advanced: { cookiePrefix: "crunch-it" },
    databaseHooks: {
      account: {
        create: {
          before: async (account) => ({ data: withoutTokens(account) }),
        },
        update: {
          before: async (account) => ({ data: withoutTokens(account) }),
        },
      },
      session: {
        create: {
          // A new sign-in reads the user's Projects again and fences out any in-flight refresh.
          after: async (session) => {
            await sql`
              update auth_user
              set access_checked_at = null,
                  access_reads_begun = access_reads_begun + 1,
                  access_read_stored = access_reads_begun + 1
              where id = ${session.userId}`;
          },
        },
      },
    },
    plugins: [genericOAuth({ config })],
  });
}

function withoutTokens<T extends object>(account: T): T {
  return {
    ...account,
    accessToken: null,
    refreshToken: null,
    idToken: null,
  };
}

export type WebAuth = ReturnType<typeof webAuth>;
