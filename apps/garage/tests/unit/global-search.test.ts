import { describe, expect, it } from "vitest";
import type { Access } from "@bms-carvolf/authorization/access";
import type { ModuleKey } from "@bms-carvolf/config/modules";
import { jobHref, parseQuery } from "@bms-carvolf/core/features/search/match";

const access = (...modules: ModuleKey[]): Access => ({
  modules,
  permissions: Object.fromEntries(modules.map((m) => [m, ["view"]])),
});

describe("parseQuery", () => {
  it("keeps letters and digits only, upper-cased", () => {
    expect(parseQuery("mh 12-ab 3456")).toEqual({ key: "MH12AB3456", phone: null });
    expect(parseQuery("cvg001_0142")?.key).toBe("CVG0010142");
    expect(parseQuery("INV-2026-0418")?.key).toBe("INV20260418");
  });

  it("never passes LIKE wildcards through", () => {
    expect(parseQuery("%_%ab")?.key).toBe("AB");
    expect(parseQuery("%_%")).toBeNull();
  });

  it("waits for two letters or digits", () => {
    expect(parseQuery("")).toBeNull();
    expect(parseQuery(" m ")).toBeNull();
    expect(parseQuery("mh")?.key).toBe("MH");
  });

  it("treats a query with no letters and 4+ digits as a mobile", () => {
    expect(parseQuery("98290 12345")?.phone).toBe("9829012345");
    expect(parseQuery("+91 98290 12345")?.phone).toBe("9829012345");
    expect(parseQuery("098290 12345")?.phone).toBe("9829012345");
    expect(parseQuery("0142")?.phone).toBe("0142");
    expect(parseQuery("014")?.phone).toBeNull();
    expect(parseQuery("RJ14 7781")?.phone).toBeNull();
  });

  it("cuts very long input", () => {
    expect(parseQuery("A".repeat(500))?.key).toHaveLength(64);
  });
});

describe("jobHref", () => {
  const job = { id: "j1", workOrderId: "w1" };

  it("opens the page for the job's stage", () => {
    const all = access("check_in", "job_sheets", "qc", "delivery", "completed");
    expect(jobHref(all, { ...job, stage: "checked_in", workOrderId: null })).toBe("/check-in?job=j1");
    expect(jobHref(all, { ...job, stage: "in_service" })).toBe("/job-sheets/w1");
    expect(jobHref(all, { ...job, stage: "quality_check" })).toBe("/qc/w1");
    expect(jobHref(all, { ...job, stage: "ready_for_delivery" })).toBe("/delivery/j1");
    expect(jobHref(all, { ...job, stage: "delivered" })).toBe("/completed/j1");
  });

  it("falls back to the job card when the stage's page is closed to the person", () => {
    expect(jobHref(access("job_sheets"), { ...job, stage: "quality_check" })).toBe("/job-sheets/w1");
    expect(jobHref(access("job_sheets"), { ...job, stage: "delivered" })).toBe("/job-sheets/w1");
  });

  it("returns null when no page that shows the job is open", () => {
    expect(jobHref(access("invoices"), { ...job, stage: "in_service" })).toBeNull();
    expect(jobHref(access("job_sheets"), { ...job, stage: "checked_in", workOrderId: null })).toBeNull();
  });

  it("needs the view right, not just the module", () => {
    const noView: Access = { modules: ["job_sheets"], permissions: { job_sheets: ["create"] } };
    expect(jobHref(noView, { ...job, stage: "in_service" })).toBeNull();
  });
});
