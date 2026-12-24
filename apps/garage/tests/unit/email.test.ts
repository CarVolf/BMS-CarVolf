import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMAIL_ART, esc, renderEmail } from "@bms-carvolf/core/server/email/layout";
import { documentEmail, inviteEmail } from "@bms-carvolf/core/server/email/templates";
import { sendEmail } from "@bms-carvolf/core/server/email/send";

/*
 * Email layout, templates and the Resend call. Nothing here reaches the network: fetch is mocked.
 */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("email layout", () => {
  it("escapes what garages and customers type, in HTML and keeps it readable in text", () => {
    const m = renderEmail(
      { name: "Shree <Auto>", logoUrl: null, footer: ['12 "Tonk" Road'], poweredBy: true },
      { subject: "Hi", preheader: "p", heading: "Invoice <b>1</b>", blocks: [{ kind: "text", text: "<script>alert(1)</script>" }] },
    );
    expect(m.html).not.toContain("<script>");
    expect(m.html).toContain("&lt;script&gt;");
    expect(m.html).toContain("Shree &lt;Auto&gt;");
    expect(m.text).toContain("<script>alert(1)</script>"); // plain text is plain
    expect(m.text).toContain("Powered by CarVolf");
    expect(esc(`a&"'`)).toBe("a&amp;&quot;&#39;");
  });

  it("invite and invoice carry the facts that matter", () => {
    // Templates build absolute art and logo URLs from the app's address, which reads the env.
    vi.stubEnv("DATABASE_URL", "postgres://localhost:5432/unused");
    vi.stubEnv("BETTER_AUTH_SECRET", "unit-test-secret-unit-test-secret-1234");
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    const inv = inviteEmail({ name: "Neha", garageName: "Shree Auto Care", roleName: "Service Advisor", url: "https://garage.carvolf.com/set-password?token=t", validForMs: 72 * 3_600_000 });
    expect(inv.subject).toBe("You're invited to Shree Auto Care on CarVolf Garage");
    expect(inv.html).toContain("Set My Password");
    expect(inv.text).toContain("https://garage.carvolf.com/set-password?token=t");
    expect(inv.text).toContain("expires in 3 days");

    const bill = documentEmail(
      { name: "Shree Auto Care", iconUrl: null, phone: "98290 12345" },
      { kind: "invoice", customerName: "Ritu", number: "INV-2026-0215", vehicle: "Kia Seltos · RJ-14-LN-1352", date: "2026-11-24", lines: [{ description: "Brake pads", quantity: "1 set", amountPaise: 2350_00 }], totals: [{ label: "Total", paise: 2773_00, strong: true }], balancePaise: 2773_00 },
    );
    expect(bill.subject).toBe("Invoice INV-2026-0215 from Shree Auto Care · ₹2,773.00");
    expect(bill.text).toContain("Balance Due: ₹2,773.00");
    expect(bill.text).toContain("Brake pads");
  });
});

describe("email illustrations", () => {
  it("has a drawn 1200 × 480 picture for every scene, small enough for a phone", () => {
    for (const name of Object.keys(EMAIL_ART)) {
      const png = readFileSync(path.resolve(import.meta.dirname, `../../public/email/${name}.png`));
      expect([name, png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([name, 1200, 480]);
      expect(png.length, name).toBeLessThan(40_000);
    }
  });

  it("gives each kind of email its own scene, and uses every scene", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://localhost:5432/unused");
    vi.stubEnv("BETTER_AUTH_SECRET", "unit-test-secret-unit-test-secret-1234");
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    const { sampleEmails } = await import("@bms-carvolf/core/server/email/samples");
    const scenes = sampleEmails().map((s) => s.email.html.match(/\/email\/(?!line-)([a-z]+)\.png/)?.[1]);
    expect(new Set(scenes).size).toBe(scenes.length);
    expect([...scenes].sort()).toEqual(Object.keys(EMAIL_ART).sort());
  });
});

describe("sendEmail", () => {
  it("posts to Resend with the garage's display name and reply-to", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "CarVolf <no-reply@carvolf.com>");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "em_1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await sendEmail({ subject: "S", html: "<p>h</p>", text: "h", to: "ritu@example.in", fromName: "Shree Auto Care via CarVolf", replyTo: "service@shree.in", tag: "invoice" });
    expect(r).toEqual({ sent: true, id: "em_1" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ from: "Shree Auto Care via CarVolf <no-reply@carvolf.com>", to: ["ritu@example.in"], reply_to: "service@shree.in" });
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer re_test");
  });

  it("reports a refusal instead of throwing, and skips bad addresses", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "no-reply@carvolf.com");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "domain not verified" }), { status: 403 })));
    expect((await sendEmail({ subject: "S", html: "h", text: "h", to: "a@b.in", tag: "t" })).sent).toBe(false);
    expect((await sendEmail({ subject: "S", html: "h", text: "h", to: "not-an-email", tag: "t" })).sent).toBe(false);
  });
});
