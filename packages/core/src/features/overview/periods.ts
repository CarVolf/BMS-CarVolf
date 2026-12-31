import { addMonths } from "../payments/periods";

/*
 * Overview filters: period and branch, read from the URL. Pure and client-safe; callers pass
 * today's India-time date (billing.todayIST) so the maths is testable.
 */

export const OVERVIEW_PERIODS = ["today", "yesterday", "7d", "month", "last_month", "quarter", "year"] as const;
export type OverviewPeriod = (typeof OVERVIEW_PERIODS)[number];
export const DEFAULT_PERIOD: OverviewPeriod = "month";

export const OVERVIEW_PERIOD_LABELS: Record<OverviewPeriod, string> = {
  today: "Today",
  yesterday: "Yesterday",
  "7d": "Last 7 Days",
  month: "This Month",
  last_month: "Last Month",
  quarter: "This Quarter",
  year: "This Financial Year",
};

/** "2026-11-14" + n days → "2026-11-15" (calendar maths in UTC on IST dates). */
export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
}

/**
 * Half-open IST date range [from, to) for a period. Quarters are Indian financial-year
 * quarters (Apr–Jun, Jul–Sep, Oct–Dec, Jan–Mar), which line up with calendar quarters; the
 * year is the financial year from 1 April.
 */
export function overviewRange(period: OverviewPeriod, today: string): { from: string; to: string } {
  const ym = today.slice(0, 7);
  switch (period) {
    case "today":
      return { from: today, to: addDays(today, 1) };
    case "yesterday":
      return { from: addDays(today, -1), to: today };
    case "7d":
      return { from: addDays(today, -6), to: addDays(today, 1) };
    case "month":
      return { from: `${ym}-01`, to: `${addMonths(ym, 1)}-01` };
    case "last_month":
      return { from: `${addMonths(ym, -1)}-01`, to: `${ym}-01` };
    case "quarter": {
      const m = Number(today.slice(5, 7));
      const start = `${today.slice(0, 4)}-${String(m - ((m - 1) % 3)).padStart(2, "0")}`;
      return { from: `${start}-01`, to: `${addMonths(start, 3)}-01` };
    }
    case "year": {
      const y = Number(today.slice(0, 4));
      const start = Number(today.slice(5, 7)) >= 4 ? y : y - 1;
      return { from: `${start}-04-01`, to: `${start + 1}-04-01` };
    }
  }
}

export const ALL_BRANCHES = "all";

export type OverviewFilters = {
  period: OverviewPeriod;
  /** A branch id, or "all" (only offered to people who see more than one branch). */
  branch: string;
  /** The branches the numbers cover; always a subset of the person's visible branches. */
  branchIds: string[];
};

type SP = Record<string, string | string[] | undefined> | URLSearchParams;
const read = (sp: SP, key: string) => {
  const v = sp instanceof URLSearchParams ? sp.get(key) : sp[key];
  return typeof v === "string" ? v : undefined;
};

/**
 * Period and branch from the URL. The branch must be one the person can see; anything else
 * (another garage's branch, a typo) falls back to the active branch.
 */
export function parseOverviewFilters(sp: SP, visible: { id: string }[], activeBranchId: string): OverviewFilters {
  const p = read(sp, "period");
  const period = (OVERVIEW_PERIODS as readonly string[]).includes(p ?? "") ? (p as OverviewPeriod) : DEFAULT_PERIOD;
  const b = read(sp, "branch");
  if (b === ALL_BRANCHES && visible.length > 1) return { period, branch: ALL_BRANCHES, branchIds: visible.map((v) => v.id) };
  const chosen = visible.find((v) => v.id === b) ?? visible.find((v) => v.id === activeBranchId) ?? visible[0];
  return { period, branch: chosen?.id ?? activeBranchId, branchIds: [chosen?.id ?? activeBranchId] };
}

/** Query string for links that keep the filters (export, tabs). Defaults are left out. */
export function overviewQuery(f: Pick<OverviewFilters, "period" | "branch">, activeBranchId: string): string {
  const q = new URLSearchParams();
  if (f.period !== DEFAULT_PERIOD) q.set("period", f.period);
  if (f.branch !== activeBranchId) q.set("branch", f.branch);
  return q.toString();
}

// ---------- Engineer table sorting ----------

export const ENGINEER_SORT = ["name", "completed", "active", "turnaround", "rework"] as const;
export type EngineerSortKey = (typeof ENGINEER_SORT)[number];
export type EngineerSort = { key: EngineerSortKey; dir: "asc" | "desc" };
export const DEFAULT_ENGINEER_SORT: EngineerSort = { key: "completed", dir: "desc" };

export function parseEngineerSort(v: string | undefined): EngineerSort {
  const [key, dir] = (v ?? "").split(".");
  if (!(ENGINEER_SORT as readonly string[]).includes(key ?? "")) return DEFAULT_ENGINEER_SORT;
  return { key: key as EngineerSortKey, dir: dir === "asc" ? "asc" : "desc" };
}

export type EngineerRow = {
  staffId: string;
  name: string;
  completed: number;
  active: number;
  /** Mean minutes from start to work complete, over sheets completed in the period; null when none were timed. */
  turnaroundMinutes: number | null;
  qcAttempts: number;
  qcFails: number;
};

/** Failed QC attempts ÷ QC attempts, as a fraction; null with no attempts. */
export const reworkRate = (r: Pick<EngineerRow, "qcAttempts" | "qcFails">) => (r.qcAttempts > 0 ? r.qcFails / r.qcAttempts : null);

/** Sorts a copy. Missing values (no turnaround, no QC) always sink to the bottom; ties go by name. */
export function sortEngineers(rows: EngineerRow[], sort: EngineerSort): EngineerRow[] {
  const value = (r: EngineerRow): number | string | null =>
    ({ name: r.name.toLowerCase(), completed: r.completed, active: r.active, turnaround: r.turnaroundMinutes, rework: reworkRate(r) })[sort.key];
  const sign = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va === null && vb !== null) return 1;
    if (vb === null && va !== null) return -1;
    if (va !== null && vb !== null && va !== vb) return (va < vb ? -1 : 1) * sign;
    return a.name.localeCompare(b.name);
  });
}

// ---------- Tabs ----------

export type OverviewTab = "overview" | "detailing" | "engineers" | "inventory";

/**
 * The dashboard's tabs, one view per product line at the active branch. `garage`, `detailing`: the
 * branch runs that line. `inventory`: it runs Inventory Management and this person can open it. The
 * first tab is the default, and one tab alone shows no tab bar. A single job line is the "overview"
 * tab whichever it is; with two, "overview" is Garage. Empty: no line, only shared figures.
 */
export function overviewTabs(has: { garage: boolean; detailing?: boolean; inventory: boolean }): { value: OverviewTab; label: string }[] {
  const inventory = has.inventory ? [{ value: "inventory", label: "Inventory" } as const] : [];
  if (!has.garage && !has.detailing) return inventory;
  const both = has.garage && has.detailing;
  const first = both || has.inventory ? (has.garage ? "Garage" : "Detailing") : "Overview";
  return [{ value: "overview", label: first }, ...(both ? [{ value: "detailing", label: "Detailing" } as const] : []), { value: "engineers", label: "Engineer Performance" }, ...inventory];
}

/** The line a tab's figures are limited to: only where the branch has two job lines. */
export function overviewLine(tabs: readonly { value: OverviewTab }[], tab: OverviewTab | null): "garage" | "detailing" | undefined {
  if (!tabs.some((t) => t.value === "detailing")) return undefined;
  return tab === "detailing" ? "detailing" : tab === "overview" ? "garage" : undefined;
}

/** The open tab from ?tab=; one this person doesn't have falls back to their first. */
export function openOverviewTab(tabs: readonly { value: OverviewTab }[], asked: unknown): OverviewTab | null {
  return (tabs.find((t) => t.value === asked) ?? tabs[0])?.value ?? null;
}
