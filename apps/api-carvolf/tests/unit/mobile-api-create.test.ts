import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "@bms-carvolf/authorization/access";

/*
 * Mobile API create routes: POST /job-cards, /estimates, /invoices and their pickers. The real
 * routes and apiRoute run; the session, rate limit and the web's actions and queries are faked.
 * The create rules themselves are covered by create-service-order, estimates and invoices
 * integration tests.
 */
const state = vi.hoisted(() => ({ access: null as null | Access }));

vi.mock("@bms-carvolf/core/env", () => ({ mobileApiEnabled: () => true }));
vi.mock("@bms-carvolf/core/server/rate-limit", () => ({ limitByUser: async () => ({ allowed: true }), RATE_LIMITS: { mobileApiUser: {} } }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const ctx = () => ({
    user: { id: "u1", name: "Asha Rao", email: "asha@example.test" },
    garage: { id: "g1", name: "Pune Motors", code: "PM", status: "active" },
    staff: { id: "s1", name: "Asha Rao", roleKey: "garage_admin", roleName: "Garage Admin" },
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
const jobActions = vi.hoisted(() => ({ createServiceOrder: vi.fn() }));
vi.mock("@bms-carvolf/core/features/job-sheets/actions", () => jobActions);
const checkIn = vi.hoisted(() => ({ searchCheckInVehicles: vi.fn() }));
vi.mock("@bms-carvolf/core/features/check-in/actions", () => checkIn);
vi.mock("@bms-carvolf/core/features/inspections/queries", () => ({ staffOptions: async () => [{ id: "s1", name: "Asha Rao" }, { id: "s2", name: "Imran Shaikh" }] }));
const estimates = vi.hoisted(() => ({ saveEstimate: vi.fn() }));
vi.mock("@bms-carvolf/core/features/estimates/actions", () => estimates);
const invoices = vi.hoisted(() => ({ saveInvoice: vi.fn(), searchBillingCustomers: vi.fn(), getBillingCustomer: vi.fn() }));
vi.mock("@bms-carvolf/core/features/invoices/actions", () => invoices);

const admin: Access = {
  modules: ["job_sheets", "estimates", "invoices"],
  permissions: { job_sheets: ["view", "create", "edit"], estimates: ["view", "create", "edit"], invoices: ["view", "create", "edit"] },
};
const viewer: Access = { modules: ["job_sheets", "estimates", "invoices"], permissions: { job_sheets: ["view"], estimates: ["view"], invoices: ["view"] } };
const JOB = "0190a3f0-0000-7000-8000-000000000001";
const bearer = { authorization: "Bearer t.s", "content-type": "application/json" };
const route = <P>(params: P) => ({ params: Promise.resolve(params) });
const post = (path: string, body: unknown) => new Request(`http://x/api/v1/${path}`, { method: "POST", headers: bearer, body: JSON.stringify(body) });

beforeEach(() => {
  state.access = admin;
  vi.clearAllMocks();
});

describe("POST /api/v1/job-cards", () => {
  it("creates through createServiceOrder with the app's fields over the web defaults, and answers 201", async () => {
    jobActions.createServiceOrder.mockResolvedValue({ ok: true, data: { id: "w1", number: "CVG001_0215", jobNumber: "CVG001_J0215" }, message: "Created." });
    const { POST } = await import("@/app/api/v1/job-cards/route");
    const res = await POST(post("job-cards", { vehicleId: JOB, odometerIn: "45210", source: "appointment", complaint: "Brake noise", engineerStaffId: "s2", garageId: "other" }), route({}));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { id: "w1", number: "CVG001_0215", jobNumber: "CVG001_J0215" }, message: "Created." });
    const input = jobActions.createServiceOrder.mock.calls[0]![0];
    expect(input).toMatchObject({ vehicleId: JOB, odometerIn: "45210", source: "appointment", complaint: "Brake noise", engineerStaffId: "s2", withGst: true, allowSecondOpenJob: false });
    expect(input).not.toHaveProperty("garageId");
  });

  it("passes the app's services, parts and charges on to createServiceOrder", async () => {
    jobActions.createServiceOrder.mockResolvedValue({ ok: true, data: { id: "w1", number: "N", jobNumber: "J" } });
    const { POST } = await import("@/app/api/v1/job-cards/route");
    const lines = {
      services: [{ custom: false, garageServiceId: JOB, description: "Brake service", minutes: "45", unitPrice: "1200", taxRate: "1800" }],
      parts: [{ partId: JOB, description: "Brake pads", quantity: "2", unitPrice: "1450", taxRate: "2800" }],
      charges: [{ kind: "other", description: "Towing", unitPrice: "1500", taxRate: "0" }],
      discountMode: "percent",
      discountValue: "5",
      withGst: false,
      notes: "Customer waits",
    };
    await POST(post("job-cards", { vehicleId: JOB, ...lines }), route({}));
    expect(jobActions.createServiceOrder.mock.calls[0]![0]).toMatchObject(lines);
  });

  it("answers 200 with the open job and creates nothing when the vehicle already has one", async () => {
    jobActions.createServiceOrder.mockResolvedValue({ ok: true, data: { openJob: { jobNumber: "CVG001_J0200" } } });
    const { POST } = await import("@/app/api/v1/job-cards/route");
    const res = await POST(post("job-cards", { vehicleId: JOB }), route({}));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ openJob: { jobNumber: "CVG001_J0200" } });
  });

  it("passes field errors on as 422", async () => {
    jobActions.createServiceOrder.mockResolvedValue({ ok: false, message: "Check the highlighted fields.", fieldErrors: { odometerIn: ["Enter the odometer reading in km."] } });
    const { POST } = await import("@/app/api/v1/job-cards/route");
    const res = await POST(post("job-cards", { vehicleId: JOB }), route({}));
    expect(res.status).toBe(422);
    expect((await res.json()).error.fieldErrors).toEqual({ odometerIn: ["Enter the odometer reading in km."] });
  });

  it("refuses a person without Job Cards create with 403 before the action runs", async () => {
    state.access = viewer;
    const { POST } = await import("@/app/api/v1/job-cards/route");
    expect((await POST(post("job-cards", { vehicleId: JOB }), route({}))).status).toBe(403);
    expect(jobActions.createServiceOrder).not.toHaveBeenCalled();
  });
});

describe("job card pickers", () => {
  it("searches vehicles with the text from the body, never the URL", async () => {
    checkIn.searchCheckInVehicles.mockResolvedValue({ ok: true, data: [] });
    const { POST } = await import("@/app/api/v1/check-ins/vehicle-search/route");
    expect((await POST(post("check-ins/vehicle-search", { q: "  MH12 " }), route({}))).status).toBe(200);
    expect(checkIn.searchCheckInVehicles).toHaveBeenCalledWith("MH12");
  });

  it("offers sources, fuel levels and staff, with the person as default advisor", async () => {
    const { GET } = await import("@/app/api/v1/options/job-card/route");
    const { data } = await (await GET(new Request("http://x/api/v1/options/job-card", { headers: bearer }), route({}))).json();
    expect(data.sources).toContainEqual({ key: "walk_in", label: "Walk-in" });
    expect(data.fuelLevels).toContainEqual({ key: "half", label: "½" });
    expect(data.defaultAdvisorId).toBe("s1");
  });

  it("refuses the options to a person without Job Cards create", async () => {
    state.access = viewer;
    const { GET } = await import("@/app/api/v1/options/job-card/route");
    expect((await GET(new Request("http://x/api/v1/options/job-card", { headers: bearer }), route({}))).status).toBe(403);
  });
});

describe("POST /api/v1/estimates", () => {
  it("saves a new estimate for the job and answers 201", async () => {
    estimates.saveEstimate.mockResolvedValue({ ok: true, data: { id: "e1", number: "EST-0012", revised: false }, message: "EST-0012 saved as a draft." });
    const { POST } = await import("@/app/api/v1/estimates/route");
    const lines = { services: [{ custom: true, garageServiceId: "", description: "Brake service", minutes: "", unitPrice: "1200", taxRate: "1800" }], intent: "send" };
    const res = await POST(post("estimates", { jobId: JOB, ...lines }), route({}));
    expect(res.status).toBe(201);
    expect(estimates.saveEstimate).toHaveBeenCalledWith({ jobId: JOB }, expect.objectContaining({ ...lines, parts: [], charges: [], discountMode: "amount", withGst: true }));
  });

  it("asks for a job when the id is missing or malformed", async () => {
    const { POST } = await import("@/app/api/v1/estimates/route");
    const res = await POST(post("estimates", { jobId: "abc" }), route({}));
    expect(res.status).toBe(422);
    expect(estimates.saveEstimate).not.toHaveBeenCalled();
  });

  it("turns the action's refusal (sending without edit, a second estimate) into 409", async () => {
    estimates.saveEstimate.mockResolvedValue({ ok: false, message: "You don't have permission to send estimates. Save it as a draft." });
    const { POST } = await import("@/app/api/v1/estimates/route");
    const res = await POST(post("estimates", { jobId: JOB, intent: "send" }), route({}));
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toContain("Save it as a draft");
  });

  it("refuses a person without Estimates create with 403", async () => {
    state.access = viewer;
    const { POST } = await import("@/app/api/v1/estimates/route");
    expect((await POST(post("estimates", { jobId: JOB }), route({}))).status).toBe(403);
    expect(estimates.saveEstimate).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/invoices", () => {
  it("saves a counter sale, never a job invoice, and answers 201", async () => {
    invoices.saveInvoice.mockResolvedValue({ ok: true, data: { id: "i1", number: null }, message: "Draft saved." });
    const { POST } = await import("@/app/api/v1/invoices/route");
    const res = await POST(post("invoices", { customerId: JOB, jobInvoice: true, placeOfSupplyStateId: JOB, lines: [], intent: "draft" }), route({}));
    expect(res.status).toBe(201);
    expect(invoices.saveInvoice).toHaveBeenCalledWith(null, expect.objectContaining({ customerId: JOB, jobInvoice: false, withGst: true }));
  });

  it("refuses a person without Invoices create with 403", async () => {
    state.access = viewer;
    const { POST } = await import("@/app/api/v1/invoices/route");
    expect((await POST(post("invoices", { customerId: JOB }), route({}))).status).toBe(403);
    expect(invoices.saveInvoice).not.toHaveBeenCalled();
  });

  it("searches customers with the text from the body", async () => {
    invoices.searchBillingCustomers.mockResolvedValue({ ok: true, data: [] });
    const { POST } = await import("@/app/api/v1/invoices/customer-search/route");
    expect((await POST(post("invoices/customer-search", { q: "98220" }), route({}))).status).toBe(200);
    expect(invoices.searchBillingCustomers).toHaveBeenCalledWith("98220");
  });

  it("answers 404 for an unknown customer", async () => {
    invoices.getBillingCustomer.mockResolvedValue({ ok: false, message: "Customer not found." });
    const { GET } = await import("@/app/api/v1/invoices/customers/[id]/route");
    expect((await GET(new Request(`http://x/api/v1/invoices/customers/${JOB}`, { headers: bearer }), route({ id: JOB }))).status).toBe(404);
  });
});
