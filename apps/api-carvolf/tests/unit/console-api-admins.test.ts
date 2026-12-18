import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Console API, Console Users writes: PATCH /admins/{id}, POST /admins/{id}/status and /reset-two-factor, GET
 * /admins/options, and what /admins/search now adds. The real routes and consoleRoute run; the session, surface,
 * audit and rate limit are faked, and so are the web's admin actions and queries (their rules are covered by the
 * admins integration tests and rules.test.ts).
 */
const state = vi.hoisted(() => ({ superAdmin: true }));

vi.mock("@bms-carvolf/core/env", () => ({ consoleApiEnabled: () => true, mobileApiEnabled: () => true }));
vi.mock("@bms-carvolf/core/server/surface", () => ({
  currentSurface: () => "console",
  surfaceRoute: (handler: (...args: unknown[]) => Promise<Response>) => handler,
}));
vi.mock("@bms-carvolf/core/server/rate-limit", () => ({ limitByUser: async () => ({ allowed: true }), RATE_LIMITS: { consoleApiUser: {} } }));
const audit = vi.hoisted(() => ({ recordSecurityEventSafely: vi.fn(), withAuditClient: (_c: string, run: () => Promise<Response>) => run() }));
vi.mock("@bms-carvolf/core/server/auth/security-events", () => audit);
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const ctx = () => ({ user: { id: "u1", name: "Asha Rao", email: "asha@example.test" }, platform: { role: state.superAdmin ? "super_admin" : "admin", areas: ["admins"] } });
  return {
    ForbiddenError,
    getContext: async () => ctx(),
    assertPlatform: async (_area: string, opts: { superAdmin?: boolean } = {}) => {
      if (opts.superAdmin && !state.superAdmin) throw new ForbiddenError("Only a Super Admin can do that.");
      return ctx();
    },
  };
});
const actions = vi.hoisted(() => ({ updateAdminAccess: vi.fn(), setAdminStatus: vi.fn(), resetAdminMfa: vi.fn() }));
vi.mock("@bms-carvolf/core/features/platform/admins/actions", () => actions);
const queries = vi.hoisted(() => ({ adminFormOptions: vi.fn(), listAdmins: vi.fn(), adminStats: vi.fn(), ADMIN_SORT: ["name", "role", "status", "added"] }));
vi.mock("@bms-carvolf/core/features/platform/admins/queries", () => queries);

const ID = "0190a3f0-0000-7000-8000-000000000001";
const bearer = { authorization: "Bearer t.s", "content-type": "application/json" };
const route = <P>(params: P) => ({ params: Promise.resolve(params) });
const call = (method: string, path: string, body?: unknown) =>
  new Request(`http://x/api/console/v1/${path}`, { method, headers: bearer, body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => {
  state.superAdmin = true;
  vi.clearAllMocks();
});

describe("PATCH /admins/{id}", () => {
  it("changes access through updateAdminAccess, which keeps personal details, and records the write", async () => {
    actions.updateAdminAccess.mockResolvedValue({ ok: true, data: undefined, message: "Admin updated." });
    const { PATCH } = await import("@/app/api/console/v1/admins/[id]/route");
    const res = await PATCH(call("PATCH", `admins/${ID}`, { role: "admin", areas: ["garages", "plans"], platformRoleId: "" }), route({ id: ID }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: null, message: "Admin updated." });
    expect(actions.updateAdminAccess).toHaveBeenCalledWith(ID, { role: "admin", areas: ["garages", "plans"], platformRoleId: "" });
    expect(audit.recordSecurityEventSafely).toHaveBeenCalledWith(expect.objectContaining({ event: "console_api_write", detail: expect.objectContaining({ method: "PATCH", route: "/admins/[id]", status: 200, entityId: ID }) }));
  });

  it("refuses an Admin who isn't a Super Admin before the action runs", async () => {
    state.superAdmin = false;
    const { PATCH } = await import("@/app/api/console/v1/admins/[id]/route");
    const res = await PATCH(call("PATCH", `admins/${ID}`, { role: "super_admin", areas: [] }), route({ id: ID }));
    expect(res.status).toBe(403);
    expect(actions.updateAdminAccess).not.toHaveBeenCalled();
  });

  it("answers 404 for an id that isn't a UUID", async () => {
    const { PATCH } = await import("@/app/api/console/v1/admins/[id]/route");
    const res = await PATCH(call("PATCH", "admins/nope", { role: "admin", areas: ["garages"] }), route({ id: "nope" }));
    expect(res.status).toBe(404);
    expect(actions.updateAdminAccess).not.toHaveBeenCalled();
  });

  it("passes the action's refusal on as a 409", async () => {
    actions.updateAdminAccess.mockResolvedValue({ ok: false, message: "You can't change your own role. Ask another Super Admin." });
    const { PATCH } = await import("@/app/api/console/v1/admins/[id]/route");
    const res = await PATCH(call("PATCH", `admins/${ID}`, { role: "admin", areas: ["garages"] }), route({ id: ID }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe("You can't change your own role. Ask another Super Admin.");
  });
});

describe("POST /admins/{id}/status", () => {
  it("disables through setAdminStatus", async () => {
    actions.setAdminStatus.mockResolvedValue({ ok: true, data: undefined, message: "Access disabled." });
    const { POST } = await import("@/app/api/console/v1/admins/[id]/status/route");
    const res = await POST(call("POST", `admins/${ID}/status`, { status: "disabled" }), route({ id: ID }));
    expect(res.status).toBe(200);
    expect(actions.setAdminStatus).toHaveBeenCalledWith(ID, "disabled");
  });

  it("refuses any other status with a 422 and never calls the action", async () => {
    const { POST } = await import("@/app/api/console/v1/admins/[id]/status/route");
    const res = await POST(call("POST", `admins/${ID}/status`, { status: "invited" }), route({ id: ID }));
    expect(res.status).toBe(422);
    expect(actions.setAdminStatus).not.toHaveBeenCalled();
  });
});

describe("POST /admins/{id}/reset-two-factor", () => {
  it("sends the reason to resetAdminMfa", async () => {
    actions.resetAdminMfa.mockResolvedValue({ ok: true, data: undefined, message: "Two-step sign-in reset for Imran. They set it up again at their next sign-in." });
    const { POST } = await import("@/app/api/console/v1/admins/[id]/reset-two-factor/route");
    const res = await POST(call("POST", `admins/${ID}/reset-two-factor`, { reason: "Lost phone, confirmed on a call" }), route({ id: ID }));
    expect(res.status).toBe(200);
    expect(actions.resetAdminMfa).toHaveBeenCalledWith(ID, { reason: "Lost phone, confirmed on a call" });
  });

  it("sends an empty reason when none is given, so the action's own check answers", async () => {
    actions.resetAdminMfa.mockResolvedValue({ ok: false, message: "Check the highlighted fields.", fieldErrors: { reason: ["Say why."] } });
    const { POST } = await import("@/app/api/console/v1/admins/[id]/reset-two-factor/route");
    const res = await POST(call("POST", `admins/${ID}/reset-two-factor`, { reason: 42 }), route({ id: ID }));
    expect(res.status).toBe(422);
    expect(actions.resetAdminMfa).toHaveBeenCalledWith(ID, { reason: "" });
  });
});

describe("GET /admins/options", () => {
  it("returns the console roles only", async () => {
    queries.adminFormOptions.mockResolvedValue({ roles: [{ id: ID, name: "Support", areas: ["garages"] }], departments: ["Operations"] });
    const { GET } = await import("@/app/api/console/v1/admins/options/route");
    const res = await GET(call("GET", "admins/options"), route({}));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { roles: [{ id: ID, name: "Support", areas: ["garages"] }] } });
  });
});

describe("POST /admins/search", () => {
  it("adds the console role and whether the row is the caller, and still leaves out contact details and sign-in set-up", async () => {
    queries.listAdmins.mockResolvedValue({
      total: 1,
      rows: [{
        id: ID, userId: "u1", name: "Asha Rao", email: "asha@example.test", phone: "9876543210", recoveryEmail: null, image: null,
        dateOfBirth: null, gender: null, department: "Operations", bio: null, role: "super_admin", areas: [], platformRoleId: null,
        status: "active", hasPassword: true, twoFactorEnabled: true, invitedByName: null, createdAt: new Date("2026-12-01T00:00:00Z"),
      }],
    });
    const { POST } = await import("@/app/api/console/v1/admins/search/route");
    const res = await POST(call("POST", "admins/search", {}), route({}));
    const item = (await res.json()).data.items[0];
    expect(item).toMatchObject({ id: ID, platformRoleId: null, isSelf: true });
    for (const key of ["email", "phone", "recoveryEmail", "userId", "hasPassword", "twoFactorEnabled", "dateOfBirth"]) expect(item).not.toHaveProperty(key);
  });
});
