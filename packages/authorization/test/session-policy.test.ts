import { afterEach, describe, expect, it, vi } from "vitest";
import { authSecret } from "../src/auth-secret";
import { sessionPolicy, sessionUsable } from "../src/session-policy";

const BASE = "a-test-secret-that-is-at-least-32-characters-long";
const now = new Date("2026-12-01T12:00:00Z");
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);
const minutesAhead = (m: number) => new Date(now.getTime() + m * 60_000);

describe("session policy per app", () => {
  it("gives each app its own cookie name", () => {
    const names = new Set(["garage", "console", "all"].map((s) => sessionPolicy(s as never).cookiePrefix));
    expect(names.size).toBe(3);
  });

  it("keeps console sessions short: 30 minutes idle, 12 hours at most, no cookie cache", () => {
    const p = sessionPolicy("console");
    expect(p.expiresIn).toBe(30 * 60);
    expect(p.absoluteMaxAge).toBe(12 * 60 * 60);
    expect(p.cookieCacheMaxAge).toBeNull();
  });

  it("requires two-step sign-in on the console only", () => {
    expect(sessionPolicy("console").mfa).toBe("required");
    expect(sessionPolicy("garage").mfa).toBe("optional");
    expect(sessionPolicy("all").mfa).toBe("optional");
  });

  describe("DEV_SKIP_MFA", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("skips the console's code under next dev, and changes nothing else", () => {
      const normal = sessionPolicy("console");
      vi.stubEnv("NODE_ENV", "development");
      expect(sessionPolicy("console").mfa).toBe("required");
      vi.stubEnv("DEV_SKIP_MFA", "true");
      expect(sessionPolicy("console")).toEqual({ ...normal, mfa: "off" });
      expect(sessionPolicy("garage").mfa).toBe("optional");
    });

    it.each(["production", "test"])("is ignored when NODE_ENV is %s", (nodeEnv) => {
      vi.stubEnv("NODE_ENV", nodeEnv);
      vi.stubEnv("DEV_SKIP_MFA", "true");
      expect(sessionPolicy("console").mfa).toBe("required");
    });
  });
});

describe("sessionUsable", () => {
  const garage = sessionPolicy("garage");
  const console_ = sessionPolicy("console");
  const local = sessionPolicy("all");

  it("accepts a live session made by the same app", () => {
    expect(sessionUsable(garage, { app: "garage", createdAt: minutesAgo(10), expiresAt: minutesAhead(10) }, now)).toBe(true);
  });

  it("refuses a session made by the other app", () => {
    expect(sessionUsable(console_, { app: "garage", createdAt: minutesAgo(1), expiresAt: minutesAhead(10) }, now)).toBe(false);
    expect(sessionUsable(garage, { app: "console", createdAt: minutesAgo(1), expiresAt: minutesAhead(10) }, now)).toBe(false);
  });

  it("refuses untagged, missing and expired sessions", () => {
    expect(sessionUsable(garage, { app: null, createdAt: minutesAgo(1), expiresAt: minutesAhead(10) }, now)).toBe(false);
    expect(sessionUsable(garage, null, now)).toBe(false);
    expect(sessionUsable(garage, { app: "garage", createdAt: minutesAgo(10), expiresAt: minutesAgo(1) }, now)).toBe(false);
  });

  it("ends a console session after 12 hours however active it is", () => {
    const busy = { app: "console", expiresAt: minutesAhead(25) };
    expect(sessionUsable(console_, { ...busy, createdAt: minutesAgo(11 * 60 + 59) }, now)).toBe(true);
    expect(sessionUsable(console_, { ...busy, createdAt: minutesAgo(12 * 60) }, now)).toBe(false);
  });

  it("lets local development use either app's sessions", () => {
    expect(sessionUsable(local, { app: "console", createdAt: minutesAgo(1), expiresAt: minutesAhead(10) }, now)).toBe(true);
  });
});

describe("authSecret", () => {
  it("derives a different, stable key per app", () => {
    expect(authSecret(BASE, "garage")).not.toBe(authSecret(BASE, "console"));
    expect(authSecret(BASE, "garage")).toBe(authSecret(BASE, "garage"));
    expect(authSecret(BASE, "garage")).not.toContain(BASE);
  });

  it("refuses a short base secret", () => {
    expect(() => authSecret("short", "garage")).toThrow();
  });
});
