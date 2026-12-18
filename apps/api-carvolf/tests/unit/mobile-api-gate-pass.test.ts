import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "@bms-carvolf/authorization/access";

/*
 * Mobile API delivery and gate routes (docs/architecture/mobile-api-v1.md, section 6). The real
 * routes and apiRoute run; the session, rate limit, delivery queries and actions are faked. The
 * release itself is covered by the delivery integration tests.
 */
const state = vi.hoisted(() => ({ access: null as null | Access }));

vi.mock("@bms-carvolf/core/env", () => ({ mobileApiEnabled: () => true }));
vi.mock("@bms-carvolf/core/server/rate-limit", () => ({ limitByUser: async () => ({ allowed: true }), RATE_LIMITS: { mobileApiUser: {} } }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const ctx = () => ({
    user: { id: "u1", name: "Ravi Patil", email: "ravi@example.test" },
    garage: { id: "g1", name: "Pune Motors", code: "PM", status: "active" },
    staff: { id: "s1", name: "Ravi Patil", roleKey: "security", roleName: "Security" },
    branch: { id: "b1", name: "Baner", code: "BN" },
    branches: [],
    memberships: [],
    access: state.access,
  });
  return {
    ForbiddenError,
    getContext: async () => ctx(),
    assertCan: async (module: string, right: string) => {
      if (!(state.access?.permissions as Record<string, readonly string[]> | undefined)?.[module]?.includes(right)) throw new ForbiddenError("You don't have permission to do that.");
      return ctx();
    },
  };
});
const queries = vi.hoisted(() => ({ listDeliveries: vi.fn(), findGatePassByToken: vi.fn(), findGatePassByNumber: vi.fn() }));
vi.mock("@bms-carvolf/core/features/delivery/queries", () => queries);
const actions = vi.hoisted(() => ({ verifyScanAction: vi.fn(), verifyOtpAction: vi.fn() }));
vi.mock("@bms-carvolf/core/features/delivery/actions", () => actions);

const gate: Access = { modules: ["delivery"], permissions: { delivery: ["view", "edit"] } };
const viewer: Access = { modules: ["delivery"], permissions: { delivery: ["view"] } };
const PASS = "0190a3f0-0000-7000-8000-0000000000aa";
const TOKEN = "Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0Z2FyYnk";
const bearer = { authorization: "Bearer t.s", "content-type": "application/json" };
const route = <P>(params: P) => ({ params: Promise.resolve(params) });
const post = (path: string, body: unknown) => new Request(`http://x/api/v1/${path}`, { method: "POST", headers: bearer, body: JSON.stringify(body) });

const lookup = {
  passId: PASS,
  number: "GP-0077",
  jobId: "j1",
  jobNumber: "CVG001_J0214",
  vehicle: "Maruti Swift",
  registrationNo: "MH 12 AB 3456",
  colour: "White",
  customerName: "Priya Kulkarni",
  receiverName: "Amit Kulkarni",
  receiverPhone: "+919822012345",
  relation: "family",
  idProofType: "driving_licence",
  idProofLast4: "4321",
  issuedAt: new Date("2027-01-02T09:00:00Z"),
  otpExpiresAt: new Date("2027-01-02T21:00:00Z"),
  otpAttempts: 2,
  state: "active",
  verifiedAt: null,
};

beforeEach(() => {
  state.access = gate;
  vi.clearAllMocks();
});

describe("GET /api/v1/deliveries", () => {
  it("lists gate passes issued by default and ignores a search in the URL", async () => {
    queries.listDeliveries.mockResolvedValue({ rows: [], total: 0, counts: { ready: 1, gate_pass_issued: 2 } });
    const { GET } = await import("@/app/api/v1/deliveries/route");
    const res = await GET(new Request("http://x/api/v1/deliveries?q=Priya&size=10", { headers: bearer }), route({}));
    expect(res.status).toBe(200);
    const [, params, tab] = queries.listDeliveries.mock.calls[0]!;
    expect(tab).toBe("gate_pass_issued");
    expect(params).toMatchObject({ page: 1, size: 10 });
    expect(params.q).toBeUndefined();
    expect((await res.json()).data).toMatchObject({ total: 0, counts: { ready: 1, gate_pass_issued: 2 }, page: 1, size: 10 });
  });

  it("passes a known tab through and refuses a person without Delivery with 403", async () => {
    queries.listDeliveries.mockResolvedValue({ rows: [], total: 0, counts: { ready: 0, gate_pass_issued: 0 } });
    const { GET } = await import("@/app/api/v1/deliveries/route");
    await GET(new Request("http://x/api/v1/deliveries?tab=all", { headers: bearer }), route({}));
    expect(queries.listDeliveries.mock.calls[0]![2]).toBe("all");
    state.access = { modules: [], permissions: {} };
    expect((await GET(new Request("http://x/api/v1/deliveries", { headers: bearer }), route({}))).status).toBe(403);
  });
});

describe("POST /api/v1/gate-passes/lookup", () => {
  it("finds a pass by the scanned token and never returns the token", async () => {
    queries.findGatePassByToken.mockResolvedValue(lookup);
    const { POST } = await import("@/app/api/v1/gate-passes/lookup/route");
    const res = await POST(post("gate-passes/lookup", { token: TOKEN }), route({}));
    expect(res.status).toBe(200);
    expect(queries.findGatePassByToken.mock.calls[0]![1]).toBe(TOKEN);
    const { data } = await res.json();
    expect(data).toMatchObject({ id: PASS, number: "GP-0077", state: "active", otpAttemptsLeft: 3, otpLocked: false, issuedAt: "2027-01-02T09:00:00.000Z" });
    expect(JSON.stringify(data)).not.toContain(TOKEN);
  });

  it("finds a pass by number, and answers 404 with the web's message when there is none", async () => {
    queries.findGatePassByNumber.mockResolvedValue(null);
    const { POST } = await import("@/app/api/v1/gate-passes/lookup/route");
    const res = await POST(post("gate-passes/lookup", { number: "gp-0099" }), route({}));
    expect(res.status).toBe(404);
    expect((await res.json()).error.message).toBe("No gate pass GP-0099 at this garage. Check the number on the pass.");
  });

  it("answers 422 for an empty body and 403 for a view-only person", async () => {
    const { POST } = await import("@/app/api/v1/gate-passes/lookup/route");
    expect((await POST(post("gate-passes/lookup", {}), route({}))).status).toBe(422);
    state.access = viewer;
    expect((await POST(post("gate-passes/lookup", { number: "GP-0077" }), route({}))).status).toBe(403);
    expect(queries.findGatePassByNumber).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/gate-passes/verify-scan", () => {
  it("releases through verifyScanAction", async () => {
    actions.verifyScanAction.mockResolvedValue({ ok: true, data: { released: true, number: "GP-0077", jobId: "j1", jobNumber: "CVG001_J0214", method: "scan" } });
    const { POST } = await import("@/app/api/v1/gate-passes/verify-scan/route");
    const res = await POST(post("gate-passes/verify-scan", { token: TOKEN }), route({}));
    expect(res.status).toBe(200);
    expect(actions.verifyScanAction).toHaveBeenCalledWith(TOKEN);
    expect((await res.json()).data).toMatchObject({ released: true, method: "scan" });
  });

  it("refuses a view-only person with 403 before the action runs", async () => {
    state.access = viewer;
    const { POST } = await import("@/app/api/v1/gate-passes/verify-scan/route");
    expect((await POST(post("gate-passes/verify-scan", { token: TOKEN }), route({}))).status).toBe(403);
    expect(actions.verifyScanAction).not.toHaveBeenCalled();
  });

  it("rejects a cookie-only request", async () => {
    const { POST } = await import("@/app/api/v1/gate-passes/verify-scan/route");
    const res = await POST(new Request("http://x/api/v1/gate-passes/verify-scan", { method: "POST", headers: { cookie: "cvbms-local.session_token=x" }, body: JSON.stringify({ token: TOKEN }) }), route({}));
    expect(res.status).toBe(401);
  });
});

describe("POST /api/v1/gate-passes/{id}/verify-otp", () => {
  it("passes the OTP to verifyOtpAction and returns a refusal as data with attempts left", async () => {
    actions.verifyOtpAction.mockResolvedValue({ ok: true, data: { released: false, reason: "mismatch", message: "Wrong OTP. 2 attempts left.", attemptsLeft: 2 } });
    const { POST } = await import("@/app/api/v1/gate-passes/[id]/verify-otp/route");
    const res = await POST(post(`gate-passes/${PASS}/verify-otp`, { otp: "123456" }), route({ id: PASS }));
    expect(res.status).toBe(200);
    expect(actions.verifyOtpAction).toHaveBeenCalledWith(PASS, { otp: "123456" });
    expect((await res.json()).data).toEqual({ released: false, reason: "mismatch", message: "Wrong OTP. 2 attempts left.", attemptsLeft: 2 });
  });

  it("answers 422 for a malformed OTP and 404 for a malformed id", async () => {
    actions.verifyOtpAction.mockResolvedValue({ ok: false, message: "Enter the 6-digit OTP.", fieldErrors: { otp: ["Enter the 6-digit OTP."] } });
    const { POST } = await import("@/app/api/v1/gate-passes/[id]/verify-otp/route");
    expect((await POST(post(`gate-passes/${PASS}/verify-otp`, { otp: "12" }), route({ id: PASS }))).status).toBe(422);
    expect((await POST(post("gate-passes/abc/verify-otp", { otp: "123456" }), route({ id: "abc" }))).status).toBe(404);
  });
});
