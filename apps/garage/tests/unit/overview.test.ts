import { describe, expect, it } from "vitest";
import { overviewCsv } from "@bms-carvolf/core/features/overview/export";
import {
  addDays,
  DEFAULT_ENGINEER_SORT,
  openOverviewTab,
  overviewLine,
  overviewQuery,
  overviewRange,
  overviewTabs,
  parseEngineerSort,
  parseOverviewFilters,
  reworkRate,
  sortEngineers,
  type EngineerRow,
} from "@bms-carvolf/core/features/overview/periods";
import { todayIST } from "@bms-carvolf/core/features/invoices/billing";

describe("overview periods (India time)", () => {
  const today = "2026-11-14";
  it("builds half-open IST date ranges", () => {
    expect(overviewRange("today", today)).toEqual({ from: "2026-11-14", to: "2026-11-15" });
    expect(overviewRange("yesterday", today)).toEqual({ from: "2026-11-13", to: "2026-11-14" });
    expect(overviewRange("7d", today)).toEqual({ from: "2026-11-08", to: "2026-11-15" });
    expect(overviewRange("month", today)).toEqual({ from: "2026-11-01", to: "2026-12-01" });
    expect(overviewRange("last_month", today)).toEqual({ from: "2026-10-01", to: "2026-11-01" });
    expect(overviewRange("quarter", today)).toEqual({ from: "2026-10-01", to: "2027-01-01" });
    expect(overviewRange("year", today)).toEqual({ from: "2026-04-01", to: "2027-04-01" });
  });

  it("crosses month, quarter and financial-year edges", () => {
    expect(overviewRange("yesterday", "2027-01-01")).toEqual({ from: "2026-12-31", to: "2027-01-01" });
    expect(overviewRange("7d", "2027-03-03")).toEqual({ from: "2027-02-25", to: "2027-03-04" });
    expect(overviewRange("last_month", "2027-01-15")).toEqual({ from: "2026-12-01", to: "2027-01-01" });
    expect(overviewRange("quarter", "2027-03-31")).toEqual({ from: "2027-01-01", to: "2027-04-01" });
    expect(overviewRange("quarter", "2027-04-01")).toEqual({ from: "2027-04-01", to: "2027-07-01" });
    expect(overviewRange("year", "2027-03-31")).toEqual({ from: "2026-04-01", to: "2027-04-01" });
    expect(overviewRange("year", "2027-04-01")).toEqual({ from: "2027-04-01", to: "2028-04-01" });
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("takes 'today' from the India calendar, not UTC", () => {
    expect(todayIST(new Date("2026-11-30T18:29:00Z"))).toBe("2026-11-30"); // 11:59 pm IST
    expect(todayIST(new Date("2026-11-30T18:31:00Z"))).toBe("2026-12-01"); // 12:01 am IST
    expect(overviewRange("month", todayIST(new Date("2026-11-30T18:31:00Z")))).toEqual({ from: "2026-12-01", to: "2027-01-01" });
  });
});

describe("overview filters", () => {
  const b1 = { id: "01960000-0000-7000-8000-0000000000b1" };
  const b2 = { id: "01960000-0000-7000-8000-0000000000b2" };
  it("defaults to this month at the active branch", () => {
    expect(parseOverviewFilters({}, [b1, b2], b2.id)).toEqual({ period: "month", branch: b2.id, branchIds: [b2.id] });
  });
  it("accepts only visible branches, and All Branches only with more than one", () => {
    expect(parseOverviewFilters({ branch: b1.id, period: "7d" }, [b1, b2], b2.id)).toEqual({ period: "7d", branch: b1.id, branchIds: [b1.id] });
    expect(parseOverviewFilters({ branch: "all" }, [b1, b2], b2.id).branchIds).toEqual([b1.id, b2.id]);
    expect(parseOverviewFilters({ branch: "all" }, [b1], b1.id)).toMatchObject({ branch: b1.id, branchIds: [b1.id] });
    const foreign = "01960000-0000-7000-8000-00000000dead";
    expect(parseOverviewFilters({ branch: foreign, period: "bogus" }, [b1, b2], b1.id)).toEqual({ period: "month", branch: b1.id, branchIds: [b1.id] });
    expect(parseOverviewFilters(new URLSearchParams("period=year&branch=all"), [b1, b2], b1.id)).toMatchObject({ period: "year", branch: "all" });
  });
  it("leaves defaults out of the query string", () => {
    expect(overviewQuery({ period: "month", branch: b1.id }, b1.id)).toBe("");
    expect(overviewQuery({ period: "quarter", branch: "all" }, b1.id)).toBe("period=quarter&branch=all");
  });
});

describe("engineer sorting", () => {
  const row = (name: string, o: Partial<EngineerRow>): EngineerRow => ({ staffId: name, name, completed: 0, active: 0, turnaroundMinutes: null, qcAttempts: 0, qcFails: 0, ...o });
  const rows = [
    row("Imran Shaikh", { completed: 4, active: 1, turnaroundMinutes: 300, qcAttempts: 5, qcFails: 1 }),
    row("Suresh Patil", { completed: 4, active: 3, turnaroundMinutes: 180, qcAttempts: 4, qcFails: 2 }),
    row("Anil Jadhav", { completed: 0, active: 2 }),
  ];
  it("parses ?sort= with a safe default", () => {
    expect(parseEngineerSort("rework.asc")).toEqual({ key: "rework", dir: "asc" });
    expect(parseEngineerSort("drop table")).toEqual(DEFAULT_ENGINEER_SORT);
  });
  it("sorts by the chosen column, ties by name, missing values last either way", () => {
    expect(sortEngineers(rows, DEFAULT_ENGINEER_SORT).map((r) => r.name)).toEqual(["Imran Shaikh", "Suresh Patil", "Anil Jadhav"]);
    expect(sortEngineers(rows, { key: "turnaround", dir: "asc" }).map((r) => r.name)).toEqual(["Suresh Patil", "Imran Shaikh", "Anil Jadhav"]);
    expect(sortEngineers(rows, { key: "turnaround", dir: "desc" }).map((r) => r.name)).toEqual(["Imran Shaikh", "Suresh Patil", "Anil Jadhav"]);
    expect(sortEngineers(rows, { key: "rework", dir: "desc" }).map((r) => r.name)).toEqual(["Suresh Patil", "Imran Shaikh", "Anil Jadhav"]);
    expect(sortEngineers(rows, { key: "name", dir: "asc" }).map((r) => r.name)).toEqual(["Anil Jadhav", "Imran Shaikh", "Suresh Patil"]);
  });
  it("computes rework as failed ÷ attempts", () => {
    expect(reworkRate(rows[1]!)).toBe(0.5);
    expect(reworkRate(rows[2]!)).toBeNull();
  });
});

describe("overview CSV", () => {
  it("writes headline numbers then the monthly series, money in rupees", () => {
    const csv = overviewCsv({
      garage: "Shree Auto Works",
      branch: "=Baner",
      period: "This Month",
      range: { from: "2026-11-01", to: "2026-12-01" },
      headline: {
        revenue: { value: 16000_00, invoices: 3 },
        activeJobs: { value: 3, awaitingParts: 1 },
        workshop: { value: 5, ready: 1, byStage: [] },
        pending: { value: 15000_50, invoices: 3, overdue: 1 },
      },
      series: [{ month: "2026-11", invoiced: 16000_00, collected: 9000_00 }],
    });
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe("Metric,Value");
    expect(lines).toContain("Branch,'=Baner");
    expect(lines).toContain("To,2026-11-30");
    expect(lines).toContain("Total Revenue (issued in period),16000.00");
    expect(lines).toContain("Pending Payments (now),15000.50");
    expect(lines.slice(-2)).toEqual(["Month,Invoiced,Collected", "Nov 2026,16000.00,9000.00"]);
  });
});

describe("overview tabs by product line", () => {
  const labels = (garage: boolean, inventory: boolean) => overviewTabs({ garage, inventory }).map((t) => t.label);
  it("keeps today's tabs for a Garage-only branch and adds Inventory beside them when it has both", () => {
    expect(labels(true, false)).toEqual(["Overview", "Engineer Performance"]);
    expect(labels(true, true)).toEqual(["Garage", "Engineer Performance", "Inventory"]);
    expect(labels(false, true)).toEqual(["Inventory"]);
    expect(labels(false, false)).toEqual([]);
  });
  it("opens the first tab when the URL names none, or one this person doesn't have", () => {
    const both = overviewTabs({ garage: true, inventory: true });
    expect(openOverviewTab(both, undefined)).toBe("overview");
    expect(openOverviewTab(both, "inventory")).toBe("inventory");
    expect(openOverviewTab(overviewTabs({ garage: true, inventory: false }), "inventory")).toBe("overview");
    expect(openOverviewTab([], "inventory")).toBeNull();
  });
  it("gives Detailing its own tab beside Garage, and the whole dashboard when it is the only job line", () => {
    const both = overviewTabs({ garage: true, detailing: true, inventory: true });
    expect(both.map((t) => t.label)).toEqual(["Garage", "Detailing", "Engineer Performance", "Inventory"]);
    expect(overviewTabs({ garage: false, detailing: true, inventory: false }).map((t) => t.label)).toEqual(["Overview", "Engineer Performance"]);
    // Figures are split only where there are two job lines.
    expect((["overview", "detailing", "engineers", "inventory"] as const).map((t) => overviewLine(both, t))).toEqual(["garage", "detailing", undefined, undefined]);
    expect(overviewLine(overviewTabs({ garage: false, detailing: true, inventory: true }), "overview")).toBeUndefined();
  });
});
