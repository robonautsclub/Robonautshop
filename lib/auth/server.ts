import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { dash, sentinel } from "@better-auth/infra";
import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { twoFactor } from "better-auth/plugins";

import { getAuthBaseUrl } from "@/lib/auth/base-url";
import type { Database } from "@/lib/db";
import { getRequestDb } from "@/lib/db/request";
import * as schema from "@/lib/db/schema";
import { sendPasswordResetEmail, sendVerificationEmail, sendWelcomeEmail } from "@/lib/email/send";

/**
 * Social providers are registered only when their env vars are actually
 * set, so a dev environment without real Google/Microsoft OAuth app
 * credentials doesn't break auth construction — email/password still works.
 * See .env.example for the placeholders and
 * tasks/phase-12-wire-up/77b-customer-social-oauth.md for scope: these are
 * for customer sign-in only. Admins use email/password only (enforced in
 * tasks/phase-12-wire-up/79a-admin-route-protection.md, not here) — no
 * admin UI or flow for these is added until task 77d.
 *
 * Callback URLs to register with each provider, once per domain in
 * lib/auth/base-url.ts:
 *   {BETTER_AUTH_URL}/api/auth/callback/google
 *   {BETTER_AUTH_URL}/api/auth/callback/microsoft
 */
function getSocialProviders() {
  const providers: {
    google?: { clientId: string; clientSecret: string };
    microsoft?: { clientId: string; clientSecret: string };
  } = {};

  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    providers.google = {
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    };
  }

  if (process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET) {
    providers.microsoft = {
      clientId: process.env.MICROSOFT_CLIENT_ID,
      clientSecret: process.env.MICROSOFT_CLIENT_SECRET,
    };
  }

  return providers;
}

/**
 * Builds a Better Auth instance for a given `db`. Separated from `getAuth()`
 * so the admin bootstrap script (tasks/phase-12-wire-up/79b-admin-
 * bootstrap.md, scripts/bootstrap-admin.ts) can build one too, from a
 * wrangler-proxied `db` instead of a request-bound one — the `nextCookies()`
 * plugin needs an actual Next.js request context, so the script omits it.
 *
 * Table names: the users/sessions/accounts/verifications tables are plural
 * (see lib/db/schema/users.ts), so `usePlural: true`. Table/column *names*
 * are otherwise irrelevant to Better Auth — the adapter matches fields by
 * the schema object's JS property names (id, email, emailVerified, ...),
 * which already match what Better Auth expects.
 *
 * `role` (CUSTOMER | ADMIN) is this project's addition. `input: false` means
 * it can never be set by a signup/update request body — only server-side
 * code (e.g. the task 79b admin bootstrap) can promote a user to ADMIN.
 * Never trust a client-supplied role (AGENTS.md "Authentication").
 */
export function buildAuth(db: Database, options: { withNextCookies: boolean }) {
  return betterAuth({
    secret: process.env.BETTER_AUTH_SECRET,
    baseURL: getAuthBaseUrl(process.env.BETTER_AUTH_URL),
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema,
      usePlural: true,
    }),
    emailAndPassword: {
      enabled: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      // Better Auth already hides whether the email exists and the token is
      // single-use. Mail is best-effort and not awaited (timing side channel).
      sendResetPassword: async ({ user, url }) => {
        void sendPasswordResetEmail({ to: user.email, name: user.name, url });
      },
    },
    // Social sign-ins arrive already verified by the provider. Unverified
    // users cannot place orders — enforced in lib/server-cart/actions.ts.
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        void sendVerificationEmail({ to: user.email, name: user.name, url });
      },
    },
    user: {
      additionalFields: {
        // Read-only to clients (input: false); edited via lib/account/profile-actions.ts.
        phone: { type: "string", required: false, input: false },
        role: {
          type: "string",
          required: false,
          input: false,
          defaultValue: "CUSTOMER",
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            // Welcome mail is best-effort — never block signup on Resend.
            void sendWelcomeEmail({ to: user.email, name: user.name });
          },
        },
      },
    },
    socialProviders: getSocialProviders(),
    // Better Auth's built-in limiter covers sign-in/sign-up (tasks/phase-18-
    // hardening/113) — keyed by Cloudflare's real client IP. In-memory per
    // Worker isolate, like lib/rate-limit/memory.ts: best-effort only.
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"] },
    },
    rateLimit: {
      enabled: process.env.NODE_ENV === "production",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 3 },
        "/request-password-reset": { window: 60, max: 3 },
        "/send-verification-email": { window: 60, max: 3 },
        "/two-factor/verify-totp": { window: 60, max: 5 },
        "/two-factor/verify-backup-code": { window: 60, max: 5 },
      },
    },
    plugins: [dash(), sentinel(), twoFactor({ issuer: "Robonautsshop" }), ...(options.withNextCookies ? [nextCookies()] : [])],
  });
}

/**
 * The one authoritative Better Auth server instance for use inside Next.js
 * (Server Components, Route Handlers, Server Actions).
 *
 * This is a factory, not a module-level singleton, because the D1 binding
 * (`env.DB`) is only available per request (see lib/db/request.ts) — there
 * is no database connection to build an adapter from at module load time.
 * Call this inside a route handler / server action, once per request.
 */
export async function getAuth() {
  const db = await getRequestDb();
  return buildAuth(db, { withNextCookies: true });
}
