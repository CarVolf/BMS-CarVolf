import { describe, expect, it } from "vitest";
import type { ErrorEvent } from "@sentry/nextjs";
import { scrubBreadcrumb, scrubEvent, scrubText, scrubUrl, sentryEnabled, sentryOrigin } from "@bms-carvolf/core/server/observability/scrub";
import { garageIdFromHeaders } from "@bms-carvolf/core/server/observability/sentry";

describe("Sentry PII scrubbing", () => {
  it("strips credentials from URLs", () => {
    expect(scrubUrl("https://app.example.in/set-password?token=abc&uid=u1")).toBe("https://app.example.in/set-password");
    expect(scrubUrl("/delivery/gate?token=xyz")).toBe("/delivery/gate");
    expect(scrubUrl("/v/Qa1b2c3d4e5f6g7h8")).toBe("/v/[token]");
    expect(scrubUrl("/pay/RXy0NUzoweMcrFk0i6PAtLRTF")).toBe("/pay/[token]");
    expect(scrubUrl("/jobs?q=MH12&otp=123456")).toBe("/jobs?q=MH12&otp=[filtered]");
    expect(scrubUrl("/invoices?page=2")).toBe("/invoices?page=2");
  });

  it("redacts emails and Indian mobile numbers in messages", () => {
    expect(scrubText("No user ravi.sharma@example.in with +91 98290 12345 or 9829012345")).toBe("No user [email] with [phone] or [phone]");
    expect(scrubText("INV/2026-27/0001 total 2500")).toBe("INV/2026-27/0001 total 2500");
  });

  it("removes cookies, auth and IP headers, bodies, query strings and user details", () => {
    const event = {
      type: undefined,
      message: "Failed for owner@carvolf.test",
      user: { id: "u-1", email: "owner@carvolf.test", username: "Owner", ip_address: "203.0.113.9" },
      request: {
        url: "https://app.example.in/set-password?token=t0k3n&uid=u-1",
        query_string: "token=t0k3n&uid=u-1",
        cookies: { "better-auth.session_token": "secret" },
        data: { password: "hunter22" },
        headers: { cookie: "a=b", authorization: "Bearer x", "x-forwarded-for": "203.0.113.9", "user-agent": "Chrome", referer: "https://app.example.in/v/abcdef123" },
      },
      exception: { values: [{ type: "Error", value: "Customer 9829012345 not found" }] },
      breadcrumbs: [{ category: "navigation", data: { from: "/set-password?token=a&uid=b", to: "/v/zzzzzzzzzz" } }],
    } as unknown as ErrorEvent;
    const out = scrubEvent(event);
    expect(out.user).toEqual({ id: "u-1" });
    expect(out.request).toEqual({ url: "https://app.example.in/set-password", headers: { "user-agent": "Chrome", referer: "https://app.example.in/v/[token]" } });
    expect(out.message).toBe("Failed for [email]");
    expect(out.exception!.values![0]!.value).toBe("Customer [phone] not found");
    expect(out.breadcrumbs![0]!.data).toEqual({ from: "/set-password", to: "/v/[token]" });
    expect(JSON.stringify(out)).not.toMatch(/t0k3n|secret|hunter22|Bearer|203\.0\.113/);
  });

  it("drops breadcrumb bodies", () => {
    expect(scrubBreadcrumb({ category: "fetch", data: { url: "/api/auth/sign-in/email?x=1", body: "{}" } })).toEqual({ category: "fetch", data: { url: "/api/auth/sign-in/email" }, message: undefined });
  });

  it("is enabled only in production with a DSN", () => {
    expect(sentryEnabled("https://k@o1.ingest.sentry.io/1", "production")).toBe(true);
    expect(sentryEnabled("https://k@o1.ingest.sentry.io/1", "development")).toBe(false);
    expect(sentryEnabled("", "production")).toBe(false);
    expect(sentryEnabled(undefined, "production")).toBe(false);
    expect(sentryOrigin("https://k@o1.ingest.sentry.io/1")).toBe("https://o1.ingest.sentry.io");
    expect(sentryOrigin("not a url")).toBeNull();
  });

  it("tags events with the garage id from the cookie, never anything else", () => {
    expect(garageIdFromHeaders({ cookie: "x=1; cv_garage=01a1d90d-54c8-7953-8bcd-4cd2f179da78; y=2" })).toBe("01a1d90d-54c8-7953-8bcd-4cd2f179da78");
    expect(garageIdFromHeaders({ cookie: "cv_garage=Acme%20Motors" })).toBeNull();
    expect(garageIdFromHeaders({})).toBeNull();
  });
});
