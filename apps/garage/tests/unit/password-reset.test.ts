import { afterEach, describe, expect, it, vi } from "vitest";
import { RESET_TTL_MS, resetEmailKey, resetHelpText, resetIdentifier, resetPasswordUrl, selfServiceResetAvailable } from "@bms-carvolf/core/features/account/password-reset";
import { forgotPasswordSchema } from "@bms-carvolf/core/features/account/schemas";
import { inviteIdentifier } from "@bms-carvolf/core/features/staff/invite-token";
import { passwordResetEmail } from "@bms-carvolf/core/server/email/templates";

/* Self-service password reset: the on/off gate, the link and the email. No database. */

afterEach(() => vi.unstubAllEnvs());

describe("self-service reset gate", () => {
  it("is on outside production, where emails are written to .emails/", () => {
    expect(selfServiceResetAvailable({ NODE_ENV: "development" })).toBe(true);
    expect(selfServiceResetAvailable({ NODE_ENV: "test" })).toBe(true);
  });

  it("is on in production only when both email settings hold a value", () => {
    expect(selfServiceResetAvailable({ NODE_ENV: "production" })).toBe(false);
    expect(selfServiceResetAvailable({ NODE_ENV: "production", RESEND_API_KEY: "re_x" })).toBe(false);
    expect(selfServiceResetAvailable({ NODE_ENV: "production", EMAIL_FROM: "CarVolf <no-reply@carvolf.com>" })).toBe(false);
    // Blank values (as the deployments hold today) count as missing.
    expect(selfServiceResetAvailable({ NODE_ENV: "production", RESEND_API_KEY: "", EMAIL_FROM: " " })).toBe(false);
    expect(selfServiceResetAvailable({ NODE_ENV: "production", RESEND_API_KEY: "re_x", EMAIL_FROM: "CarVolf <no-reply@carvolf.com>" })).toBe(true);
  });

  it("names who to ask while it is off", () => {
    expect(resetHelpText("garage")).toBe("Ask your Garage Admin to reset access.");
    expect(resetHelpText("console")).toBe("Ask a CarVolf Super Admin to reset access.");
  });
});

describe("reset link", () => {
  it("has its own identifier, apart from invite links, and a short life", () => {
    expect(resetIdentifier("u1")).toBe("password-reset:u1");
    expect(resetIdentifier("u1")).not.toBe(inviteIdentifier("u1"));
    expect(RESET_TTL_MS).toBe(30 * 60 * 1000);
  });

  it("points at the configured origin's /reset-password page", () => {
    const url = new URL(resetPasswordUrl("https://garage.carvolf.com", "tok_123", "u1"));
    expect(url.origin).toBe("https://garage.carvolf.com");
    expect(url.pathname).toBe("/reset-password");
    expect(url.searchParams.get("token")).toBe("tok_123");
    expect(url.searchParams.get("uid")).toBe("u1");
  });

  it("limits per address by a hash, never the address", () => {
    const key = resetEmailKey(" Neha@Shreeauto.in ");
    expect(key).toBe(resetEmailKey("neha@shreeauto.in"));
    expect(key).not.toContain("@");
    expect(key).toHaveLength(40);
  });

  it("accepts only an email", () => {
    expect(forgotPasswordSchema.safeParse({ email: "neha@shreeauto.in" }).success).toBe(true);
    expect(forgotPasswordSchema.safeParse({ email: "" }).success).toBe(false);
    expect(forgotPasswordSchema.safeParse({ email: "neha" }).success).toBe(false);
  });
});

describe("reset email", () => {
  it("says who asked, how long it lasts and which app it is for", () => {
    vi.stubEnv("DATABASE_URL", "postgres://localhost:5432/unused");
    vi.stubEnv("BETTER_AUTH_SECRET", "unit-test-secret-unit-test-secret-1234");
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    const garage = passwordResetEmail({ name: "Neha", url: "https://garage.carvolf.com/reset-password?token=t", validForMs: RESET_TTL_MS, selfService: true, app: "garage" });
    expect(garage.subject).toBe("Reset your CarVolf Garage password");
    expect(garage.text).toContain("from the Forgot Password page");
    expect(garage.text).toContain("expires in 30 minutes");
    expect(garage.text).toContain("If you didn't ask for it, ignore this email");

    const consoleMail = passwordResetEmail({ name: "Amit", url: "https://volfconsole.carvolf.com/reset-password?token=t", validForMs: RESET_TTL_MS, selfService: true, app: "console" });
    expect(consoleMail.subject).toBe("Reset your CarVolf Console password");
    expect(consoleMail.text).toContain("a CarVolf Super Admin");

    // The admin-issued reset reads as before.
    const admin = passwordResetEmail({ name: "Neha", url: "https://garage.carvolf.com/set-password?token=t", validForMs: 72 * 3_600_000, requestedBy: "Rakesh Agarwal" });
    expect(admin.subject).toBe("Reset your CarVolf Garage password");
    expect(admin.text).toContain("Rakesh Agarwal asked for a password reset for you.");
    expect(admin.text).toContain("expires in 3 days");
  });
});
