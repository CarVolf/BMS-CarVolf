import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "@bms-carvolf/authorization/access";

/*
 * Mobile API job card routes (docs/architecture/mobile-api-v1.md, section 6). The real routes and
 * apiRoute run; the session, rate limit and the job card queries and actions are faked. The
 * workflow itself is covered by tests/integration/job-sheets.test.ts.
 */
const state = vi.hoisted(() => ({ access: null as null | Access }));

vi.mock("@bms-carvolf/core/env", () => ({ mobileApiEnabled: () => true }));
vi.mock("@bms-carvolf/core/server/rate-limit", () => ({ limitByUser: async () => ({ allowed: true }), RATE_LIMITS: { mobileApiUser: {} } }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  const ctx = () => ({
    user: { id: "u1", name: "Imran Shaikh", email: "imran@example.test" },
    garage: { id: "g1", name: "Pune Motors", code: "PM", status: "active" },
    staff: { id: "s1", name: "Imran Shaikh", roleKey: "technician", roleName: "Technician" },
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
const queries = vi.hoisted(() => ({ listJobSheets: vi.fn(), getJobSheet: vi.fn() }));
vi.mock("@bms-carvolf/core/features/job-sheets/queries", () => queries);
const actions = vi.hoisted(() => ({
  startWork: vi.fn(),
  pauseWork: vi.fn(),
  resumeWork: vi.fn(),
  markWorkComplete: vi.fn(),
  updateTask: vi.fn(),
  addRequestToSheet: vi.fn(),
  addLine: vi.fn(),
  removeLine: vi.fn(),
  addInspectionPointToSheet: vi.fn(),
  removeInspectionPoint: vi.fn(),
}));
vi.mock("@bms-carvolf/core/features/job-sheets/actions", () => actions);
const options = vi.hoisted(() => ({ lineOptions: vi.fn(), vehicleModelId: vi.fn() }));
vi.mock("@bms-carvolf/core/features/job-sheets/api-options", () => options);

const technician: Access = { modules: ["job_sheets"], permissions: { job_sheets: ["view", "edit"] } };
const advisor: Access = { modules: ["job_sheets"], permissions: { job_sheets: ["view", "create"] } };
const viewer: Access = { modules: ["job_sheets"], permissions: { job_sheets: ["view"] } };
const WO = "0190a3f0-0000-7000-8000-000000000001";
const TASK = "0190a3f0-0000-7000-8000-000000000002";
const LINE = "0190a3f0-0000-7000-8000-000000000003";
const POINT = "0190a3f0-0000-7000-8000-000000000004";
const VEHICLE = "0190a3f0-0000-7000-8000-000000000005";
const bearer = { authorization: "Bearer t.s" };
const route = <P>(params: P) => ({ params: Promise.resolve(params) });

function sheet(status: string, isLocked = false) {
  return {
    wo: { id: WO, number: "CVG001_0214", status, isLocked, instructions: null, startedAt: null, expectedDeliveryAt: new Date("2027-01-02T10:00:00Z"), completedAt: null, estimatedTotal: 1245000 },
    engineer: "Imran Shaikh",
    bayName: "Bay 2",
    job: {
      id: "j1",
      jobNumber: "CVG001_J0214",
      complaint: "Brake noise",
      odometerIn: 45210,
      fuelIn: "half",
      checkedInAt: new Date("2027-01-01T04:30:00Z"),
      advisor: { id: "a1", name: "Neha Joshi" },
      customer: { id: "c1", name: "Priya Kulkarni", phone: "+919822012345", gstin: "27ABCDE1234F1Z5", email: "priya@example.test" },
      vehicle: { id: "v1", registrationNo: "MH 12 AB 3456", make: "Maruti", model: "Swift", variant: "VXi", fuelType: "petrol", vin: "MA3XXXX", colour: "White", year: 2021 },
    },
    tasks: [{ id: TASK, title: "Replace · Front brake pads", action: "replace", status: "pending", estimatedMinutes: 45, completedAt: null, sortOrder: 0 }],
    lines: [{ id: "l1", kind: "part", description: "Brake pads — front", partNumber: "BP-SW-1", quantity: "1", unit: "nos", availability: "reserved", unitPrice: 145000, total: 171100 }],
    inspectionPoints: [],
  };
}

beforeEach(() => {
  state.access = technician;
  vi.clearAllMocks();
});

describe("GET /api/v1/job-cards", () => {
  it("lists the person's own open job cards when asked for assigned=me", async () => {
    queries.listJobSheets.mockResolvedValue({ rows: [], total: 0, tabCounts: { in_progress: 0, awaiting_parts: 0, awaiting_qc: 0, all: 0 } });
    const { GET } = await import("@/app/api/v1/job-cards/route");
    const res = await GET(new Request("http://x/api/v1/job-cards?tab=in_progress&assigned=me&size=10&page=2", { headers: bearer }), route({}));
    expect(res.status).toBe(200);
    expect(queries.listJobSheets.mock.calls[0]![0]).toMatchObject({ page: 2, size: 10 });
    expect(queries.listJobSheets.mock.calls[0]![1]).toEqual({ tab: "in_progress", engineer: "me" });
    expect((await res.json()).data).toMatchObject({ total: 0, page: 2, size: 10 });
  });

  it("falls back to the All tab for an unknown tab", async () => {
    queries.listJobSheets.mockResolvedValue({ rows: [], total: 0, tabCounts: {} });
    const { GET } = await import("@/app/api/v1/job-cards/route");
    await GET(new Request("http://x/api/v1/job-cards?tab=everything", { headers: bearer }), route({}));
    expect(queries.listJobSheets.mock.calls[0]![1]).toEqual({ tab: "all", engineer: undefined });
  });

  it("refuses a person without the Job Cards module with 403", async () => {
    state.access = { modules: [], permissions: {} };
    const { GET } = await import("@/app/api/v1/job-cards/route");
    const res = await GET(new Request("http://x/api/v1/job-cards", { headers: bearer }), route({}));
    expect(res.status).toBe(403);
    expect(queries.listJobSheets).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/job-cards/{id}", () => {
  it("returns the workshop view without prices or customer details beyond name and phone", async () => {
    queries.getJobSheet.mockResolvedValue(sheet("in_progress"));
    const { GET } = await import("@/app/api/v1/job-cards/[id]/route");
    const res = await GET(new Request(`http://x/api/v1/job-cards/${WO}`, { headers: bearer }), route({ id: WO }));
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data).toMatchObject({ number: "CVG001_0214", customer: { name: "Priya Kulkarni", phone: "+919822012345" }, vehicle: { registrationNo: "MH 12 AB 3456" } });
    expect(data.actions).toEqual({ start: false, pause: true, resume: false, complete: true, updateTasks: true, editLines: true, inspect: true });
    const body = JSON.stringify(data);
    for (const hidden of ["estimatedTotal", "unitPrice", "1245000", "171100", "27ABCDE1234F1Z5", "priya@example.test", "MA3XXXX"]) expect(body).not.toContain(hidden);
  });

  it("offers no workflow buttons to a person who can only view", async () => {
    state.access = viewer;
    queries.getJobSheet.mockResolvedValue(sheet("received"));
    const { GET } = await import("@/app/api/v1/job-cards/[id]/route");
    const { data } = await (await GET(new Request(`http://x/api/v1/job-cards/${WO}`, { headers: bearer }), route({ id: WO }))).json();
    expect(data.actions).toEqual({ start: false, pause: false, resume: false, complete: false, updateTasks: false, editLines: false, inspect: false });
  });

  it("allows lines on a paused sheet, and inspection points but no lines once it waits for QC", async () => {
    const { GET } = await import("@/app/api/v1/job-cards/[id]/route");
    const actionsFor = async (status: string, isLocked = false) => {
      queries.getJobSheet.mockResolvedValue(sheet(status, isLocked));
      return (await (await GET(new Request(`http://x/api/v1/job-cards/${WO}`, { headers: bearer }), route({ id: WO }))).json()).data.actions;
    };
    expect(await actionsFor("paused")).toMatchObject({ editLines: true, inspect: true, updateTasks: false });
    expect(await actionsFor("awaiting_qc")).toMatchObject({ editLines: false, inspect: true });
    expect(await actionsFor("completed", true)).toMatchObject({ editLines: false, inspect: false });
    expect(await actionsFor("delivered")).toMatchObject({ editLines: false, inspect: false });
  });

  it("answers 404 for a malformed id or a sheet the person can't see", async () => {
    const { GET } = await import("@/app/api/v1/job-cards/[id]/route");
    expect((await GET(new Request("http://x/api/v1/job-cards/abc", { headers: bearer }), route({ id: "abc" }))).status).toBe(404);
    expect(queries.getJobSheet).not.toHaveBeenCalled();
    queries.getJobSheet.mockResolvedValue(null);
    expect((await GET(new Request(`http://x/api/v1/job-cards/${WO}`, { headers: bearer }), route({ id: WO }))).status).toBe(404);
  });
});

describe("job card workflow steps", () => {
  const steps = {
    start: () => import("@/app/api/v1/job-cards/[id]/start/route"),
    pause: () => import("@/app/api/v1/job-cards/[id]/pause/route"),
    resume: () => import("@/app/api/v1/job-cards/[id]/resume/route"),
    complete: () => import("@/app/api/v1/job-cards/[id]/complete/route"),
  };
  it.each([
    ["start", "startWork"],
    ["pause", "pauseWork"],
    ["resume", "resumeWork"],
    ["complete", "markWorkComplete"],
  ] as const)("POST %s calls %s and passes its message on", async (step, action) => {
    actions[action].mockResolvedValue({ ok: true, data: undefined, message: "Done." });
    const { POST } = await steps[step]();
    const res = await POST(new Request(`http://x/api/v1/job-cards/${WO}/${step}`, { method: "POST", headers: bearer }), route({ id: WO }));
    expect(res.status).toBe(200);
    expect(actions[action]).toHaveBeenCalledWith(WO);
    expect(await res.json()).toEqual({ data: null, message: "Done." });
  });

  it("turns a refused step into 409 with the workflow's reason", async () => {
    actions.startWork.mockResolvedValue({ ok: false, message: "CVG001_0214 is already in progress." });
    const { POST } = await import("@/app/api/v1/job-cards/[id]/start/route");
    const res = await POST(new Request(`http://x/api/v1/job-cards/${WO}/start`, { method: "POST", headers: bearer }), route({ id: WO }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toEqual({ code: "rejected", message: "CVG001_0214 is already in progress." });
  });

  it("refuses a view-only person with 403 before the action runs", async () => {
    state.access = viewer;
    const { POST } = await import("@/app/api/v1/job-cards/[id]/complete/route");
    const res = await POST(new Request(`http://x/api/v1/job-cards/${WO}/complete`, { method: "POST", headers: bearer }), route({ id: WO }));
    expect(res.status).toBe(403);
    expect(actions.markWorkComplete).not.toHaveBeenCalled();
  });

  it("rejects a request that has no bearer token", async () => {
    const { POST } = await import("@/app/api/v1/job-cards/[id]/start/route");
    const res = await POST(new Request(`http://x/api/v1/job-cards/${WO}/start`, { method: "POST", headers: { cookie: "cvbms-local.session_token=x" } }), route({ id: WO }));
    expect(res.status).toBe(401);
    expect(actions.startWork).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/v1/job-cards/{id}/tasks/{taskId}", () => {
  const patch = (body: unknown) => new Request(`http://x/api/v1/job-cards/${WO}/tasks/${TASK}`, { method: "PATCH", headers: { ...bearer, "content-type": "application/json" }, body: JSON.stringify(body) });

  it("sets the task status through updateTask", async () => {
    actions.updateTask.mockResolvedValue({ ok: true, data: undefined, message: "Replace · Front brake pads: done." });
    const { PATCH } = await import("@/app/api/v1/job-cards/[id]/tasks/[taskId]/route");
    const res = await PATCH(patch({ status: "done" }), route({ id: WO, taskId: TASK }));
    expect(res.status).toBe(200);
    expect(actions.updateTask).toHaveBeenCalledWith(WO, TASK, "done");
  });

  it("answers 422 for an unknown status and 404 for a malformed task id", async () => {
    const { PATCH } = await import("@/app/api/v1/job-cards/[id]/tasks/[taskId]/route");
    const bad = await PATCH(patch({ status: "finished" }), route({ id: WO, taskId: TASK }));
    expect(bad.status).toBe(422);
    expect((await bad.json()).error.fieldErrors.status).toEqual(["Choose a task status."]);
    expect((await PATCH(patch({ status: "done" }), route({ id: WO, taskId: "nope" }))).status).toBe(404);
    expect(actions.updateTask).not.toHaveBeenCalled();
  });
});

const json = (method: string, path: string, body: unknown) =>
  new Request(`http://x/api/v1/job-cards/${WO}/${path}`, { method, headers: { ...bearer, "content-type": "application/json" }, body: JSON.stringify(body) });

describe("POST /api/v1/job-cards/{id}/requests", () => {
  it("adds a requested service through addRequestToSheet", async () => {
    actions.addRequestToSheet.mockResolvedValue({ ok: true, data: undefined, message: "AC not cooling added to CVG001_0214." });
    const { POST } = await import("@/app/api/v1/job-cards/[id]/requests/route");
    const res = await POST(json("POST", "requests", { text: "AC not cooling" }), route({ id: WO }));
    expect(res.status).toBe(200);
    expect(actions.addRequestToSheet).toHaveBeenCalledWith(WO, { text: "AC not cooling" });
  });

  it("passes the action's field error on as 422, and refuses a view-only person with 403 first", async () => {
    actions.addRequestToSheet.mockResolvedValue({ ok: false, message: "Describe the requested service (2 to 160 characters).", fieldErrors: { text: ["Describe the requested service."] } });
    const { POST } = await import("@/app/api/v1/job-cards/[id]/requests/route");
    const bad = await POST(json("POST", "requests", { text: 7 }), route({ id: WO }));
    expect(bad.status).toBe(422);
    expect(actions.addRequestToSheet).toHaveBeenCalledWith(WO, { text: "" });
    state.access = viewer;
    vi.clearAllMocks();
    expect((await POST(json("POST", "requests", { text: "x" }), route({ id: WO }))).status).toBe(403);
    expect(actions.addRequestToSheet).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/job-cards/{id}/lines and DELETE /lines/{lineId}", () => {
  it.each([
    ["service", { kind: "service", garageServiceId: TASK, quantity: "1", unitPrice: "1200", parts: [{ partId: LINE, quantity: "2" }] }],
    ["inventory part", { kind: "part", partId: LINE, quantity: "2", unitPrice: "1450" }],
    ["outside part", { kind: "part", partId: "", description: "Wiper blade", quantity: "1", unitPrice: "300", taxRate: "1800" }],
    ["labour", { kind: "labour", description: "Fitting", unitPrice: "500", taxRate: "1800" }],
    ["other charge", { kind: "other", description: "Towing", unitPrice: "1500", taxRate: "0" }],
  ])("adds a %s line through addLine", async (_name, body) => {
    actions.addLine.mockResolvedValue({ ok: true, data: undefined, message: "Added to CVG001_0214." });
    const { POST } = await import("@/app/api/v1/job-cards/[id]/lines/route");
    const res = await POST(json("POST", "lines", body), route({ id: WO }));
    expect(res.status).toBe(200);
    expect(actions.addLine).toHaveBeenCalledWith(WO, body);
  });

  it("answers 409 when the workflow refuses, 400 for a non-object body, 403 for a view-only person", async () => {
    const { POST } = await import("@/app/api/v1/job-cards/[id]/lines/route");
    actions.addLine.mockResolvedValue({ ok: false, message: "CVG001_0214 is completed and locked. Reopen it to make changes." });
    expect((await POST(json("POST", "lines", { kind: "labour" }), route({ id: WO }))).status).toBe(409);
    expect((await POST(json("POST", "lines", [1]), route({ id: WO }))).status).toBe(400);
    state.access = viewer;
    vi.clearAllMocks();
    expect((await POST(json("POST", "lines", { kind: "labour" }), route({ id: WO }))).status).toBe(403);
    expect(actions.addLine).not.toHaveBeenCalled();
  });

  it("removes a line through removeLine, and answers 404 for a malformed line id", async () => {
    actions.removeLine.mockResolvedValue({ ok: true, data: undefined, message: "Brake pads removed." });
    const { DELETE } = await import("@/app/api/v1/job-cards/[id]/lines/[lineId]/route");
    const del = (lineId: string) => new Request(`http://x/api/v1/job-cards/${WO}/lines/${lineId}`, { method: "DELETE", headers: bearer });
    expect((await DELETE(del(LINE), route({ id: WO, lineId: LINE }))).status).toBe(200);
    expect(actions.removeLine).toHaveBeenCalledWith(WO, LINE);
    expect((await DELETE(del("l1"), route({ id: WO, lineId: "l1" }))).status).toBe(404);
    expect(actions.removeLine).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/v1/job-cards/{id}/inspection-points and DELETE /inspection-points/{pointId}", () => {
  const multipart = (fields: Record<string, string | Blob>) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    return new Request(`http://x/api/v1/job-cards/${WO}/inspection-points`, { method: "POST", headers: bearer, body: form });
  };

  it("passes the form and its photo to addInspectionPointToSheet and answers 201", async () => {
    actions.addInspectionPointToSheet.mockResolvedValue({ ok: true, data: { id: POINT }, message: "Added to CVG001_0214." });
    const { POST } = await import("@/app/api/v1/job-cards/[id]/inspection-points/route");
    const photo = new File([new Uint8Array([0xff, 0xd8, 0xff])], "pad.jpg", { type: "image/jpeg" });
    const res = await POST(multipart({ title: "Front brake pads", result: "issue", note: "2 mm left", photo }), route({ id: WO }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { id: POINT }, message: "Added to CVG001_0214." });
    const [id, form] = actions.addInspectionPointToSheet.mock.calls[0]!;
    expect(id).toBe(WO);
    expect(form.get("title")).toBe("Front brake pads");
    expect((form.get("photo") as File).name).toBe("pad.jpg");
  });

  it("answers 400 for a JSON body and 422 for the action's field errors", async () => {
    const { POST } = await import("@/app/api/v1/job-cards/[id]/inspection-points/route");
    expect((await POST(json("POST", "inspection-points", { title: "x" }), route({ id: WO }))).status).toBe(400);
    expect(actions.addInspectionPointToSheet).not.toHaveBeenCalled();
    actions.addInspectionPointToSheet.mockResolvedValue({ ok: false, message: "Check the highlighted fields.", fieldErrors: { result: ["Choose the condition."] } });
    const res = await POST(multipart({ title: "Tyres" }), route({ id: WO }));
    expect(res.status).toBe(422);
    expect((await res.json()).error.fieldErrors).toEqual({ result: ["Choose the condition."] });
  });

  it("refuses a view-only person with 403 before reading the upload", async () => {
    state.access = viewer;
    const { POST } = await import("@/app/api/v1/job-cards/[id]/inspection-points/route");
    expect((await POST(multipart({ title: "Tyres", result: "ok" }), route({ id: WO }))).status).toBe(403);
    expect(actions.addInspectionPointToSheet).not.toHaveBeenCalled();
  });

  it("removes a point through removeInspectionPoint, and answers 404 for a malformed point id", async () => {
    actions.removeInspectionPoint.mockResolvedValue({ ok: true, data: undefined, message: "Tyres removed." });
    const { DELETE } = await import("@/app/api/v1/job-cards/[id]/inspection-points/[pointId]/route");
    const del = (pointId: string) => new Request(`http://x/api/v1/job-cards/${WO}/inspection-points/${pointId}`, { method: "DELETE", headers: bearer });
    expect((await DELETE(del(POINT), route({ id: WO, pointId: POINT }))).status).toBe(200);
    expect(actions.removeInspectionPoint).toHaveBeenCalledWith(WO, POINT);
    expect((await DELETE(del("p1"), route({ id: WO, pointId: "p1" }))).status).toBe(404);
  });
});

describe("GET /api/v1/options/job-card-lines", () => {
  const get = (query: string) => new Request(`http://x/api/v1/options/job-card-lines${query}`, { headers: bearer });
  const catalogue = { servicesEnabled: true, services: [], parts: [], chargeKinds: [], gstRates: [] };

  it("for a job card: needs edit and uses the sheet's branch and its car's model", async () => {
    queries.getJobSheet.mockResolvedValue({ ...sheet("in_progress"), job: { ...sheet("in_progress").job, branchId: "b2" } });
    options.vehicleModelId.mockResolvedValue("m1");
    options.lineOptions.mockResolvedValue(catalogue);
    const { GET } = await import("@/app/api/v1/options/job-card-lines/route");
    const res = await GET(get(`?jobCardId=${WO}`), route({}));
    expect(res.status).toBe(200);
    expect(options.vehicleModelId).toHaveBeenCalledWith("g1", "v1");
    expect(options.lineOptions).toHaveBeenCalledWith(expect.objectContaining({ garage: expect.objectContaining({ id: "g1" }) }), "b2", "m1");
    expect((await res.json()).data).toMatchObject({ jobCard: { id: WO, number: "CVG001_0214" }, servicesEnabled: true });
  });

  it("for a job card: 404 when the person can't see it, 403 for a view-only person", async () => {
    const { GET } = await import("@/app/api/v1/options/job-card-lines/route");
    queries.getJobSheet.mockResolvedValue(null);
    expect((await GET(get(`?jobCardId=${WO}`), route({}))).status).toBe(404);
    state.access = viewer;
    expect((await GET(get(`?jobCardId=${WO}`), route({}))).status).toBe(403);
    expect(options.lineOptions).not.toHaveBeenCalled();
  });

  it("for Create Job Card: needs create and uses the chosen branch and the vehicle's model", async () => {
    state.access = advisor;
    options.vehicleModelId.mockResolvedValue("m2");
    options.lineOptions.mockResolvedValue(catalogue);
    const { GET } = await import("@/app/api/v1/options/job-card-lines/route");
    expect((await GET(get(`?vehicleId=${VEHICLE}`), route({}))).status).toBe(200);
    expect(options.vehicleModelId).toHaveBeenCalledWith("g1", VEHICLE);
    expect(options.lineOptions).toHaveBeenCalledWith(expect.anything(), "b1", "m2");
    expect((await GET(get(""), route({}))).status).toBe(200);
    expect(options.lineOptions).toHaveBeenLastCalledWith(expect.anything(), "b1", null);
    expect((await GET(get("?vehicleId=nope"), route({}))).status).toBe(404);
    state.access = technician;
    expect((await GET(get(""), route({}))).status).toBe(403);
  });
});
