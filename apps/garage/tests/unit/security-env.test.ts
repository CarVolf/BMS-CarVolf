import { afterEach, describe, expect, it, vi } from "vitest";

const base = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://u:p@db.example.in:5432/cv",
  BETTER_AUTH_SECRET: "k3Jx9q2Lw8vRt5yN1bM4cZ7hF0dS6gA2",
  BETTER_AUTH_URL: "https://garage.example.in",
  APP_SURFACE: "garage",
};

async function load(vars: Record<string, string | undefined>) {
  vi.resetModules();
  // The module validates process.env on import; give it a clean production environment
  // (a developer's .env.local may hold development-only flags).
  const clean = { DEV_SKIP_MFA: "", DEV_LOGIN_AUTOFILL: "", SEED_DEMO_USERS: "", GARAGE_APP_URL: "", TRUSTED_IP_HEADERS: "", SENTRY_DSN: "", NEXT_PUBLIC_SENTRY_DSN: "", SENTRY_TRACES_SAMPLE_RATE: "" };
  for (const [k, v] of Object.entries({ ...clean, ...base, ...vars })) vi.stubEnv(k, v as string);
  const { parseEnv } = await import("@bms-carvolf/core/env");
  return (overrides: Record<string, string | undefined> = {}) => parseEnv({ ...base, ...vars, ...overrides });
}

describe("environment hardening", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("accepts a correct production environment", async () => {
    const parse = await load({});
    expect(parse()).toMatchObject({ NODE_ENV: "production", BETTER_AUTH_URL: "https://garage.example.in" });
  });

  it("refuses an http auth URL, a short or example secret and a missing database in production", async () => {
    const parse = await load({});
    expect(() => parse({ BETTER_AUTH_URL: "http://garage.example.in" })).toThrow(/BETTER_AUTH_URL: Must be an https/);
    expect(() => parse({ BETTER_AUTH_SECRET: "short" })).toThrow(/BETTER_AUTH_SECRET/);
    expect(() => parse({ BETTER_AUTH_SECRET: "replace-me-with-a-32+-char-random-string" })).toThrow(/example value/);
    expect(() => parse({ DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
  });

  it("takes an optional least-privilege runtime database URL, and refuses a malformed one", async () => {
    const parse = await load({});
    expect(parse().DATABASE_APP_URL).toBeUndefined();
    expect(parse({ DATABASE_APP_URL: "  " }).DATABASE_APP_URL).toBeUndefined();
    expect(parse({ DATABASE_APP_URL: "postgres://carvolf_app:p@db.example.in:5432/cv" }).DATABASE_APP_URL).toBe("postgres://carvolf_app:p@db.example.in:5432/cv");
    expect(() => parse({ DATABASE_APP_URL: "not a url" })).toThrow(/DATABASE_APP_URL/);
  });

  it("requires production to say which app it is, and the console to know the garage app's address", async () => {
    const parse = await load({});
    expect(() => parse({ APP_SURFACE: undefined })).toThrow(/APP_SURFACE/);
    expect(() => parse({ APP_SURFACE: "all" })).toThrow(/APP_SURFACE/);
    expect(() => parse({ APP_SURFACE: "console", BETTER_AUTH_URL: "https://console.example.in" })).toThrow(/GARAGE_APP_URL/);
    expect(parse({ APP_SURFACE: "console", BETTER_AUTH_URL: "https://console.example.in", GARAGE_APP_URL: "https://garage.example.in" })).toMatchObject({ APP_SURFACE: "console" });
    expect(parse({ NODE_ENV: "development", APP_SURFACE: undefined })).toMatchObject({ NODE_ENV: "development" });
  });

  it("refuses development helpers in production but allows them locally", async () => {
    const parse = await load({});
    expect(() => parse({ DEV_LOGIN_AUTOFILL: "true" })).toThrow(/DEV_LOGIN_AUTOFILL: Development only/);
    expect(() => parse({ DEV_SKIP_MFA: "true" })).toThrow(/DEV_SKIP_MFA: Development only/);
    expect(() => parse({ SEED_DEMO_USERS: "true" })).toThrow(/SEED_DEMO_USERS/);
    expect(parse({ NODE_ENV: "development", DEV_LOGIN_AUTOFILL: "true", SEED_DEMO_USERS: "true", BETTER_AUTH_URL: "http://localhost:3000" })).toMatchObject({ NODE_ENV: "development" });
  });

  it("allows a local production smoke test on http://localhost", async () => {
    const parse = await load({});
    expect(parse({ BETTER_AUTH_URL: "http://localhost:3000" }).BETTER_AUTH_URL).toBe("http://localhost:3000");
  });

  it("imports without runtime secrets (next build) and fails loudly on first use", async () => {
    vi.resetModules();
    for (const k of ["DATABASE_URL", "BETTER_AUTH_SECRET", "BETTER_AUTH_URL"]) vi.stubEnv(k, undefined);
    const { env } = await import("@bms-carvolf/core/env");
    expect(() => env.DATABASE_URL).toThrow(/Invalid environment variables:[\s\S]*DATABASE_URL[\s\S]*BETTER_AUTH_SECRET[\s\S]*BETTER_AUTH_URL/);
    // Not cached as broken: once the variables exist, the next use validates and succeeds.
    for (const [k, v] of Object.entries(base)) vi.stubEnv(k, v);
    expect(env.BETTER_AUTH_URL).toBe(base.BETTER_AUTH_URL);
  });

  it("never echoes secret values in the error", async () => {
    const parse = await load({});
    try {
      parse({ BETTER_AUTH_SECRET: "tooshort-secret", BETTER_AUTH_URL: "http://garage.example.in" });
      expect.unreachable();
    } catch (err) {
      expect(String(err)).not.toContain("tooshort-secret");
    }
  });
});
