import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildAuth } from "@/lib/auth/server";
import type { Database } from "@/lib/db";
import { createTestDb } from "@/lib/test/d1";

let db: Database;
let dispose: () => Promise<void>;

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-test-secret-test-secret-1234");
  vi.stubEnv("BETTER_AUTH_URL", "https://robonautsshop.com");
  vi.stubEnv("GOOGLE_CLIENT_ID", "test-client");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-secret");
  ({ db, dispose } = await createTestDb());
});

afterAll(async () => {
  await dispose();
  vi.unstubAllEnvs();
});

async function post(host: string, origin: string, path: string, body: object) {
  const auth = buildAuth(db, { withNextCookies: false });
  // Better Auth skips origin checks under test; enforce them as in production.
  const context = await auth.$context;
  context.skipOriginCheck = false;

  return auth.handler(
    new Request(`https://${host}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: "x=1", host, origin },
      body: JSON.stringify(body),
    }),
  );
}

describe("auth on multiple domains", () => {
  it.each(["robonautsshop.com", "shop.robonautsltd.com"])("signs in on %s", async (host) => {
    const response = await post(host, `https://${host}`, "/sign-up/email", {
      name: "Test",
      email: `test@${host}`,
      password: "correct-horse-battery",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain("__Secure-better-auth.session_token");
  });

  it("sends OAuth back to the domain it started on", async () => {
    const host = "shop.robonautsltd.com";
    const response = await post(host, `https://${host}`, "/sign-in/social", { provider: "google" });
    const { url } = (await response.json()) as { url: string };
    expect(new URL(url).searchParams.get("redirect_uri")).toBe(
      `https://${host}/api/auth/callback/google`,
    );
  });

  it("still rejects unknown origins", async () => {
    const response = await post("robonautsshop.com", "https://evil.example", "/sign-out", {});
    expect(response.status).toBe(403);
  });
});
