import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "@bms-carvolf/authorization/access";

/*
 * Mobile API read-only dashboards (docs/architecture/mobile-api-v1.md, section 6): Overview,
 * Payments, Outstanding and Parts. The real routes and apiRoute run; the session, rate limit and
 * queries are faked. The numbers themselves are covered by the overview, payments and inventory
 * integration tests.
 */
const state = vi.hoisted(() => ({ access: null as null | Access, seesAllBranches: true }));

vi.mock("@bms-carvolf/core/env", () => ({ mobileApiEnabled: () => true }));
vi.mock("@bms-carvolf/core/server/rate-limit", () => ({ limitByUser: async () => ({ allowed: true }), RATE_LIMITS: { mobileApiUser: {} } }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const ctx = () => ({
    user: { id: "u1", name: "Neha Joshi", email: "neha@example.test" },
    garage: { id: "g1", name: "Pune Motors", code: "PM", status: "active" },
    staff: { id: "s1", name: "Neha Joshi", roleKey: "manager", roleName: "Manager" },
    branch: { id: "b1", name: "Baner", code: "BN" },
    branches: [],
    memberships: [],
    seesAllBranches: state.seesAllBranches,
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
vi.mock("@bms-carvolf/core/features/invoices/billing", () => ({ todayIST: () => "2027-01-15" }));
const overview = vi.hoisted(() => ({
  headline: vi.fn(),
  ratingSummary: vi.fn(),
  revenueSeries: vi.fn(),
  engineerPerformance: vi.fn(),
  pendingQueue: vi.fn(),
  recentActivity: vi.fn(),
}));
vi.mock("@bms-carvolf/core/features/overview/queries", () => overview);
const payments = vi.hoisted(() => ({ collectionsOverview: vi.fn(), listOutstanding: vi.fn() }));
vi.mock("@bms-carvolf/core/features/payments/queries", () => payments);
const parts = vi.hoisted(() => ({ listParts: vi.fn(), partFilterOptions: vi.fn(), STOCK_FILTERS: ["in_stock", "low_stock", "out_of_stock"] }));
vi.mock("@bms-carvolf/core/features/inventory/parts/queries", () => parts);
const partActions = vi.hoisted(() => ({ createPart: vi.fn() }));
vi.mock("@bms-carvolf/core/features/inventory/parts/actions", () => partActions);

const manager: Access = {
  modules: ["dashboard", "payments", "inventory"],
  permissions: { dashboard: ["view"], payments: ["view"], inventory: ["view"] },
};
const bearer = { authorization: "Bearer t.s" };
const get = (path: string) => new Request(`http://x/api/v1/${path}`, { headers: bearer });
const none = { params: Promise.resolve({}) };

beforeEach(() => {
  state.access = manager;
  state.seesAllBranches = true;
  vi.clearAllMocks();
  overview.headline.mockResolvedValue({
    revenue: { value: 1245000, invoices: 3 },
    activeJobs: { value: 0, awaitingParts: 0 },
    workshop: { value: 0, ready: 0, byStage: [] },
    pending: { value: 0, invoices: 0, overdue: 0 },
  });
  overview.ratingSummary.mockResolvedValue({ garage: 4.5, service: 4.2, count: 8 });
  overview.revenueSeries.mockResolvedValue([]);
  overview.engineerPerformance.mockResolvedValue([]);
  overview.pendingQueue.mockResolvedValue([]);
  overview.recentActivity.mockResolvedValue([]);
});

describe("GET /api/v1/overview", () => {
  it("reads the chosen branch for the asked period", async () => {
    const { GET } = await import("@/app/api/v1/overview/route");
    const res = await GET(get("overview?period=7d"), none);
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data).toMatchObject({ period: "7d", branch: { id: "b1", name: "Baner" }, headline: { revenue: { value: 1245000 } } });
    expect(overview.headline.mock.calls[0]![0]).toEqual({ garageId: "g1", branchIds: ["b1"] });
  });

  it("sends every amount and count as a number even when the driver returns strings", async () => {
    overview.headline.mockResolvedValue({
      revenue: { value: "124500000", invoices: "86" },
      activeJobs: { value: "24", awaitingParts: "3" },
      workshop: { value: "16", ready: "4", byStage: [{ stage: "checked_in", n: "5" }] },
      pending: { value: "42500000", invoices: "21", overdue: "6" },
    });
    overview.ratingSummary.mockResolvedValue({ garage: "4.3", service: null, count: "38" });
    overview.revenueSeries.mockResolvedValue([{ month: "2027-01", invoiced: "124500000", collected: "82000000" }]);
    overview.engineerPerformance.mockResolvedValue([{ staffId: "s1", name: "Imran", completed: "18", active: "3", turnaroundMinutes: "320", qcAttempts: "18", qcFails: "1" }]);
    overview.pendingQueue.mockResolvedValue([{ id: "i1", number: "INV-1", customerName: "Priya", dueDate: null, daysOverdue: "4", due: "200000" }]);
    const { GET } = await import("@/app/api/v1/overview/route");
    const { data } = await (await GET(get("overview"), none)).json();
    expect(data.headline).toEqual({
      revenue: { value: 124500000, invoices: 86 },
      activeJobs: { value: 24, awaitingParts: 3 },
      workshop: { value: 16, ready: 4, byStage: [{ stage: "checked_in", n: 5 }] },
      pending: { value: 42500000, invoices: 21, overdue: 6 },
    });
    expect(data.rating).toEqual({ garage: 4.3, service: null, count: 38 });
    expect(data.revenue[0]).toEqual({ month: "2027-01", invoiced: 124500000, collected: 82000000 });
    expect(data.engineers[0]).toMatchObject({ completed: 18, turnaroundMinutes: 320 });
    expect(data.pending[0]).toMatchObject({ daysOverdue: 4, due: 200000 });
  });

  it("falls back to This Month for an unknown period", async () => {
    const { GET } = await import("@/app/api/v1/overview/route");
    expect((await (await GET(get("overview?period=forever"), none)).json()).data.period).toBe("month");
  });

  it("leaves out Pending Payments without Payments view and Recent Activity without every branch, as the web does", async () => {
    state.access = { modules: ["dashboard"], permissions: { dashboard: ["view"] } };
    state.seesAllBranches = false;
    const { GET } = await import("@/app/api/v1/overview/route");
    const { data } = await (await GET(get("overview"), none)).json();
    expect(data.pending).toBeNull();
    expect(data.activity).toBeNull();
    expect(overview.pendingQueue).not.toHaveBeenCalled();
    expect(overview.recentActivity).not.toHaveBeenCalled();
  });

  it("refuses a person without the Dashboard module with 403", async () => {
    state.access = { modules: [], permissions: {} };
    const { GET } = await import("@/app/api/v1/overview/route");
    expect((await GET(get("overview"), none)).status).toBe(403);
    expect(overview.headline).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/payments", () => {
  it("returns the collections overview for the asked period", async () => {
    payments.collectionsOverview.mockResolvedValue({
      range: { from: "2026-04-01", to: "2027-04-01" },
      collected: { value: 500000, n: 2 },
      today: { value: 0, n: 0 },
      rate: 80,
      issuedValue: 625000,
      pending: { value: 125000, n: 1 },
      trend: [],
      methods: [],
      recent: [{ id: "p1", receiptNumber: "RCPT-1", method: "upi", reference: "UTR123", amount: "250000", receivedAt: new Date("2027-01-10T05:00:00Z"), customerName: "Priya Kulkarni", invoices: ["INV-1"] }],
    });
    const { GET } = await import("@/app/api/v1/payments/route");
    const { data } = await (await GET(get("payments?period=fy"), none)).json();
    expect(payments.collectionsOverview).toHaveBeenCalledWith("fy");
    expect(data).toMatchObject({ period: "fy", rate: 80, collected: { value: 500000 } });
    expect(data.recent[0]).toEqual({ id: "p1", receiptNumber: "RCPT-1", method: "upi", amount: 250000, receivedAt: "2027-01-10T05:00:00.000Z", customerName: "Priya Kulkarni", invoices: ["INV-1"] });
  });

  it("refuses a person without Payments with 403", async () => {
    state.access = { modules: ["dashboard"], permissions: { dashboard: ["view"] } };
    const { GET } = await import("@/app/api/v1/payments/route");
    expect((await GET(get("payments"), none)).status).toBe(403);
  });
});

describe("GET /api/v1/payments/outstanding", () => {
  it("passes a known age bucket, ignores a search, and sends no phone numbers", async () => {
    payments.listOutstanding.mockResolvedValue({
      rows: [{ id: "i1", number: "INV-7", customerId: "c1", customerName: "Priya Kulkarni", customerPhone: "+919822012345", vehicle: "Maruti Swift", registrationNo: "MH 12 AB 3456", dueDate: "2026-12-01", daysOverdue: 45, bucket: "31-60", total: 300000, amountPaid: 100000, due: 200000, payLater: false }],
      total: 1,
      ageing: [{ bucket: "31-60", value: 200000, n: 1 }],
      payables: {},
    });
    const { GET } = await import("@/app/api/v1/payments/outstanding/route");
    const res = await GET(get("payments/outstanding?age=31-60&q=Priya&size=20"), none);
    expect(res.status).toBe(200);
    expect(payments.listOutstanding.mock.calls[0]![0]).not.toHaveProperty("q");
    expect(payments.listOutstanding.mock.calls[0]![1]).toEqual({ age: "31-60" });
    const body = await res.text();
    expect(body).not.toContain("+919822012345");
    expect(JSON.parse(body).data).toMatchObject({ total: 1, rows: [{ number: "INV-7", due: 200000 }] });
  });

  it("drops an unknown age bucket", async () => {
    payments.listOutstanding.mockResolvedValue({ rows: [], total: 0, ageing: [], payables: {} });
    const { GET } = await import("@/app/api/v1/payments/outstanding/route");
    await GET(get("payments/outstanding?age=999"), none);
    expect(payments.listOutstanding.mock.calls[0]![1]).toEqual({ age: undefined });
  });
});

describe("GET /api/v1/parts", () => {
  it("lists parts with the stock filter and categories, and no purchase prices", async () => {
    parts.listParts.mockResolvedValue({
      rows: [{ id: "pt1", name: "Brake pads — front", partNumber: "BP-SW-1", category: "Brakes", brand: "Bosch", unit: "set", sellingPrice: 145000, purchasePrice: 98000, hsnCode: "8708", taxRate: 18, onHand: "4", reserved: "1", available: "3", reorderLevel: "2", isUniversal: false, models: ["Swift"] }],
      total: 1,
    });
    parts.partFilterOptions.mockResolvedValue({ categories: ["Brakes"], brands: [], makes: [], models: [] });
    const { GET } = await import("@/app/api/v1/parts/route");
    const res = await GET(get("parts?stock=low_stock&category=Brakes&q=brake"), none);
    expect(parts.listParts.mock.calls[0]![0]).toMatchObject({ q: "brake" });
    expect(parts.listParts.mock.calls[0]![1]).toEqual({ stock: "low_stock", category: "Brakes" });
    const body = await res.text();
    expect(body).not.toContain("98000");
    expect(JSON.parse(body).data).toMatchObject({ total: 1, categories: ["Brakes"], rows: [{ partNumber: "BP-SW-1", available: "3" }] });
  });

  it("refuses a person without Inventory with 403", async () => {
    state.access = { modules: ["dashboard"], permissions: { dashboard: ["view"] } };
    const { GET } = await import("@/app/api/v1/parts/route");
    expect((await GET(get("parts"), none)).status).toBe(403);
    expect(parts.listParts).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/parts", () => {
  const post = (body: unknown) => new Request("http://x/api/v1/parts", { method: "POST", headers: { ...bearer, "content-type": "application/json" }, body: JSON.stringify(body) });
  const form = { name: "Cabin filter", partNumber: "", type: "part", isUniversal: true, modelIds: [], unit: "nos", taxRate: "1800", sellingPrice: "450", openingStock: "4" };

  it("adds the part through the web's action and answers 201 with its id", async () => {
    partActions.createPart.mockResolvedValue({ ok: true, data: { id: "pt9" }, message: "Cabin filter added as CF-001." });
    const { POST } = await import("@/app/api/v1/parts/route");
    const res = await POST(post(form), none);
    expect(res.status).toBe(201);
    expect(partActions.createPart).toHaveBeenCalledWith(form);
    expect((await res.json()).data).toEqual({ id: "pt9" });
  });

  it("passes the form's field errors back as 422", async () => {
    partActions.createPart.mockResolvedValue({ ok: false, message: "Check the highlighted fields.", fieldErrors: { sellingPrice: ["Enter the selling price."] } });
    const { POST } = await import("@/app/api/v1/parts/route");
    const res = await POST(post({ ...form, sellingPrice: "" }), none);
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain("Enter the selling price.");
  });
});
