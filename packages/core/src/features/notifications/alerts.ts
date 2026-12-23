import "server-only";
import { getInventorySettings } from "../settings/settings-store";
import { notGarageAdmin } from "../staff/plan-count";
import { and, asc, desc, eq, gt, lt, sql } from "drizzle-orm";
import { db } from "../../server/db";
import { branch, garage, garageSubscription, invoice, job, part, plan, staff, stockBatch, stockLevel, supplier, supplierBill, workOrder } from "@bms-carvolf/database/schema";
import { BATCHES_ENABLED } from "@bms-carvolf/config/inventory";
import { EXPIRY_ALERT_DAYS } from "../inventory/batches/schemas";
import { liveInGarage } from "@bms-carvolf/database/scope";
import type { DbOrTx } from "../../server/db/types";
import { can, type Access } from "@bms-carvolf/authorization/access";
import { formatINR } from "@bms-carvolf/utils/format";
import { formatQty } from "../../lib/quantity";
import { todayIST } from "../invoices/billing";
import type { Severity } from "./rules";

/*
 * Business alerts, derived live from the data (never stored), so each one clears itself when
 * the condition does. Scoped like the screens they link to: stock, overdue invoices and job
 * sheets cover the active branch; plan limits cover the garage. Every query filters by garage.
 */

export type AlertKey = "low_stock" | "expiring_stock" | "overdue_invoices" | "supplier_bills_overdue" | "awaiting_parts" | "branch_limit" | "staff_limit";

export type BusinessAlert = {
  key: AlertKey;
  severity: Severity;
  title: string;
  body: string;
  href: string;
  /** Up to three examples, most urgent first. */
  items: { id: string; label: string; detail: string; href: string }[];
};

export type AlertScope = { garageId: string; branchId: string; access: Access };

const OVERDUE_DAYS = 30;
const TOP = 3;
const LIVE_SUBSCRIPTION = sql`('trialing', 'active', 'past_due')`;

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Parts at or below their reorder level at the branch (same rule as Inventory: none set = 0). */
async function lowStock(conn: DbOrTx, s: AlertScope): Promise<BusinessAlert | null> {
  // Garages that don't count stock: the parts the store has marked Out of Stock, never a quantity.
  if (!(await getInventorySettings(s.garageId, conn)).trackQuantity) return markedOutOfStock(conn, s);
  const levelJoin = and(eq(stockLevel.partId, part.id), eq(stockLevel.branchId, s.branchId), eq(stockLevel.garageId, s.garageId));
  const available = sql`coalesce(${stockLevel.onHand} - ${stockLevel.reserved}, 0)`;
  const reorder = sql`coalesce(${part.reorderLevel}, 0)`;
  const rows = await conn
    .select({
      id: part.id,
      name: part.name,
      partNumber: part.partNumber,
      unit: part.unit,
      available: sql<string>`(${available})::text`,
      total: sql<number>`count(*) over ()::int`,
      out: sql<number>`(count(*) filter (where ${available} <= 0) over ())::int`,
    })
    .from(part)
    .leftJoin(stockLevel, levelJoin)
    .where(liveInGarage(part, s.garageId, sql`${available} <= ${reorder}`))
    .orderBy(sql`${available} - ${reorder}`, asc(part.name))
    .limit(TOP);
  if (rows.length === 0) return null;
  const { total, out } = rows[0]!;
  return {
    key: "low_stock",
    severity: out > 0 ? "critical" : "warning",
    title: `${plural(total, "part")} at or below reorder level`,
    body: out > 0 ? `${out} out of stock at this branch.` : "Raise a purchase order before they run out.",
    href: "/inventory/parts?stock=low_stock",
    items: rows.map((r) => ({
      id: r.id,
      label: r.name,
      detail: `${r.partNumber} · ${formatQty(r.available, r.unit)} available`,
      href: `/inventory/parts/${r.id}`,
    })),
  };
}

async function markedOutOfStock(conn: DbOrTx, s: AlertScope): Promise<BusinessAlert | null> {
  const rows = await conn
    .select({ id: part.id, name: part.name, partNumber: part.partNumber, total: sql<number>`count(*) over ()::int` })
    .from(part)
    .where(liveInGarage(part, s.garageId, eq(part.isAvailable, false)))
    .orderBy(asc(part.name))
    .limit(TOP);
  if (rows.length === 0) return null;
  const { total } = rows[0]!;
  return {
    key: "low_stock",
    severity: "warning",
    title: `${plural(total, "part")} marked out of stock`,
    body: "Raise a purchase order, or mark them In Stock when they arrive.",
    href: "/inventory/parts?stock=out_of_stock",
    items: rows.map((r) => ({ id: r.id, label: r.name, detail: r.partNumber, href: `/inventory/parts/${r.id}` })),
  };
}

/** Batches at the branch that have expired or are about to. */
async function expiringStock(conn: DbOrTx, s: AlertScope): Promise<BusinessAlert | null> {
  if (!BATCHES_ENABLED) return null;
  const days = sql<number>`(${stockBatch.expiresOn} - (now() at time zone 'Asia/Kolkata')::date)::int`;
  const rows = await conn
    .select({
      id: stockBatch.id,
      partId: part.id,
      name: part.name,
      unit: part.unit,
      batchNo: stockBatch.batchNo,
      onHand: stockBatch.onHand,
      days,
      total: sql<number>`count(*) over ()::int`,
      expired: sql<number>`(count(*) filter (where ${days} < 0) over ())::int`,
    })
    .from(stockBatch)
    .innerJoin(part, eq(part.id, stockBatch.partId))
    .where(and(eq(stockBatch.garageId, s.garageId), eq(stockBatch.branchId, s.branchId), gt(stockBatch.onHand, "0"), sql`${days} <= ${sql.raw(String(EXPIRY_ALERT_DAYS))}`, liveInGarage(part, s.garageId, eq(part.trackBatches, true))))
    .orderBy(asc(stockBatch.expiresOn), asc(part.name))
    .limit(TOP);
  if (rows.length === 0) return null;
  const { total, expired } = rows[0]!;
  const when = (d: number) => (d < 0 ? `expired ${plural(-d, "day")} ago` : d === 0 ? "last day today" : `${plural(d, "day")} left`);
  return {
    key: "expiring_stock",
    severity: expired > 0 ? "critical" : "warning",
    title: expired === total ? `${plural(total, "batch", "batches")} expired` : `${plural(total, "batch", "batches")} expiring within ${EXPIRY_ALERT_DAYS} days`,
    body: expired > 0 && expired < total ? `${expired} already expired.` : expired ? "Write off what can't be used." : "Use these first.",
    href: "/inventory/parts?stock=expiring",
    items: rows.map((r) => ({ id: r.id, label: r.name, detail: `${r.batchNo ? `Batch ${r.batchNo} · ` : ""}${formatQty(r.onHand, r.unit)} · ${when(r.days)}`, href: `/inventory/parts/${r.partId}` })),
  };
}

/** Issued invoices with money due, more than 30 days past their due date. */
async function overdueInvoices(conn: DbOrTx, s: AlertScope): Promise<BusinessAlert | null> {
  const today = todayIST();
  const days = sql<number>`(${today}::date - ${invoice.dueDate})`;
  const rows = await conn
    .select({
      id: invoice.id,
      number: invoice.number,
      customerName: invoice.customerName,
      due: sql<number>`(${invoice.total} - ${invoice.amountPaid})::bigint`,
      days: sql<number>`${days}::int`,
      total: sql<number>`count(*) over ()::int`,
      amount: sql<string>`sum(${invoice.total} - ${invoice.amountPaid}) over ()`,
    })
    .from(invoice)
    .where(
      and(
        eq(invoice.garageId, s.garageId),
        eq(invoice.branchId, s.branchId),
        eq(invoice.status, "issued"),
        gt(sql`${invoice.total} - ${invoice.amountPaid}`, 0),
        sql`${days} > ${sql.raw(String(OVERDUE_DAYS))}`,
      ),
    )
    .orderBy(asc(invoice.dueDate), asc(invoice.number))
    .limit(TOP);
  if (rows.length === 0) return null;
  const { total, amount } = rows[0]!;
  return {
    key: "overdue_invoices",
    severity: rows[0]!.days > 90 ? "critical" : "warning",
    title: `${plural(total, "invoice")} overdue ${OVERDUE_DAYS}+ days`,
    body: `${formatINR(Number(amount) / 100)} to collect.`,
    href: "/payments/outstanding",
    items: rows.map((r) => ({
      id: r.id,
      label: r.number ?? "Invoice",
      detail: `${r.customerName} · ${formatINR(Number(r.due) / 100)} · ${r.days} days overdue`,
      href: `/invoices/${r.id}`,
    })),
  };
}

/** Posted supplier bills at the branch, past their due date and not settled. */
async function overdueSupplierBills(conn: DbOrTx, s: AlertScope): Promise<BusinessAlert | null> {
  const today = todayIST();
  const owed = sql`(${supplierBill.total} - ${supplierBill.amountPaid} - ${supplierBill.amountCredited})`;
  const rows = await conn
    .select({
      id: supplierBill.id,
      number: supplierBill.number,
      supplierName: supplier.name,
      owed: sql<string>`${owed}`,
      days: sql<number>`(${today}::date - ${supplierBill.dueDate})::int`,
      total: sql<number>`count(*) over ()::int`,
      amount: sql<string>`sum(${owed}) over ()`,
    })
    .from(supplierBill)
    .innerJoin(supplier, eq(supplier.id, supplierBill.supplierId))
    .where(and(eq(supplierBill.garageId, s.garageId), eq(supplierBill.branchId, s.branchId), eq(supplierBill.status, "posted"), lt(supplierBill.dueDate, today), gt(owed, 0)))
    .orderBy(asc(supplierBill.dueDate), asc(supplierBill.number))
    .limit(TOP);
  if (rows.length === 0) return null;
  const { total, amount } = rows[0]!;
  return {
    key: "supplier_bills_overdue",
    severity: rows[0]!.days > OVERDUE_DAYS ? "critical" : "warning",
    title: `${plural(total, "supplier bill")} overdue`,
    body: `${formatINR(Number(amount) / 100)} to pay.`,
    href: "/supplier-bills?status=overdue",
    items: rows.map((r) => ({ id: r.id, label: r.supplierName, detail: `${r.number} · ${formatINR(Number(r.owed) / 100)} · ${plural(r.days, "day")} overdue`, href: `/supplier-bills/${r.id}` })),
  };
}

/** Job cards at the branch waiting for parts. */
async function awaitingParts(conn: DbOrTx, s: AlertScope): Promise<BusinessAlert | null> {
  const rows = await conn
    .select({
      id: workOrder.id,
      number: workOrder.number,
      jobNumber: job.jobNumber,
      total: sql<number>`count(*) over ()::int`,
    })
    .from(workOrder)
    .innerJoin(job, and(eq(job.id, workOrder.jobId), eq(job.garageId, s.garageId)))
    .where(and(eq(workOrder.garageId, s.garageId), eq(job.branchId, s.branchId), eq(workOrder.status, "awaiting_parts")))
    .orderBy(asc(workOrder.updatedAt))
    .limit(TOP);
  if (rows.length === 0) return null;
  const { total } = rows[0]!;
  return {
    key: "awaiting_parts",
    severity: "warning",
    title: `${plural(total, "job card")} awaiting parts`,
    body: "Receive the parts or follow up the purchase orders.",
    href: "/job-sheets?tab=awaiting_parts",
    items: rows.map((r) => ({ id: r.id, label: r.number, detail: r.jobNumber, href: `/job-sheets/${r.id}` })),
  };
}

/**
 * Branches and active staff against the live plan's maxBranches / maxStaff (null = unlimited),
 * counted as the Branches and Staff screens count them. At the limit = info (adding one is
 * blocked), over it (e.g. after a downgrade) = critical.
 */
async function planLimits(conn: DbOrTx, s: AlertScope): Promise<BusinessAlert[]> {
  const [row] = await conn
    .select({
      hasPlan: sql<boolean>`${plan.id} is not null`,
      planName: plan.name,
      maxBranches: plan.maxBranches,
      maxStaff: plan.maxStaff,
      branches: sql<number>`(select count(*) from ${branch} where ${liveInGarage(branch, s.garageId)})::int`,
      staff: sql<number>`(select count(*) from ${staff} where ${liveInGarage(staff, s.garageId, and(eq(staff.status, "active"), notGarageAdmin))})::int`,
    })
    .from(garage)
    .leftJoin(
      garageSubscription,
      and(eq(garageSubscription.garageId, s.garageId), sql`${garageSubscription.status} in ${LIVE_SUBSCRIPTION}`),
    )
    .leftJoin(plan, eq(plan.id, garageSubscription.planId))
    .where(eq(garage.id, s.garageId))
    .orderBy(desc(garageSubscription.currentPeriodEnd))
    .limit(1);
  if (!row) return [];
  const out: BusinessAlert[] = [];
  const planLabel = row.planName ? `${row.planName} plan` : "current plan";
  // Without a live subscription there is no plan to compare against (Subscription handles that).
  const maxBranches = row.hasPlan ? row.maxBranches : null;
  if (maxBranches != null && row.branches >= maxBranches) {
    out.push({
      key: "branch_limit",
      severity: row.branches > maxBranches ? "critical" : "info",
      title: `${row.branches} of ${plural(maxBranches, "branch", "branches")} used`,
      body: `Your ${planLabel} allows ${plural(maxBranches, "branch", "branches")}. Upgrade to add another.`,
      href: "/subscription",
      items: [],
    });
  }
  if (row.maxStaff != null && row.staff >= row.maxStaff) {
    out.push({
      key: "staff_limit",
      severity: row.staff > row.maxStaff ? "critical" : "info",
      title: `${row.staff} of ${row.maxStaff} active staff`,
      body: `Your ${planLabel} allows ${row.maxStaff} active staff. Upgrade or deactivate someone to add more.`,
      href: "/subscription",
      items: [],
    });
  }
  return out;
}

const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

/** Alerts this person may see (module "view" on the screen each links to), most severe first. */
export async function loadBusinessAlerts(s: AlertScope, conn: DbOrTx = db): Promise<BusinessAlert[]> {
  const jobs: Promise<BusinessAlert | BusinessAlert[] | null>[] = [];
  if (can(s.access, "inventory")) jobs.push(lowStock(conn, s), expiringStock(conn, s));
  if (can(s.access, "payments")) jobs.push(overdueInvoices(conn, s));
  if (can(s.access, "supplier_bills")) jobs.push(overdueSupplierBills(conn, s));
  if (can(s.access, "job_sheets")) jobs.push(awaitingParts(conn, s));
  if (can(s.access, "subscription")) jobs.push(planLimits(conn, s));
  const results = (await Promise.all(jobs)).flat().filter((a): a is BusinessAlert => a !== null);
  return results.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}
