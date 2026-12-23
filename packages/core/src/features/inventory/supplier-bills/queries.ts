import "server-only";
import { and, asc, count, desc, eq, gt, ilike, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { branch, part, supplier, supplierBill, supplierBillLine, supplierCreditAllocation, supplierPayment, supplierPaymentAllocation, supplierReturn, user } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { branchAllows } from "@bms-carvolf/authorization/access";
import { db } from "../../../server/db";
import { requireModule, type GarageContext } from "../../../server/auth/session";
import { offsetOf, type ListParams } from "../../../lib/list-params";
import { isUuid } from "../../../lib/validation";
import { todayIST } from "../../invoices/billing";
import { owedOn } from "./money";
import { billState, type BillState } from "./schemas";
import { billDifferences, creditsLeft, supplierBalances, unbilledReceipts, type SupplierBalance } from "./statement";

/* Supplier bill reads, limited to the branches the person works at. Amounts need the Supplier Bills module. */

export const BILL_SORT = ["billed", "due", "total"] as const;

const branchIds = (ctx: GarageContext) => ctx.branches.map((b) => b.id);
const owed = sql<string>`(${supplierBill.total} - ${supplierBill.amountPaid} - ${supplierBill.amountCredited})`;
const like = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;

/** The same rule as `billState`, for the list's filter. */
function inState(state: BillState, today: string): SQL | undefined {
  if (state === "draft" || state === "void") return eq(supplierBill.status, state);
  const posted = eq(supplierBill.status, "posted");
  if (state === "paid") return and(posted, sql`${owed} <= 0`);
  if (state === "overdue") return and(posted, gt(owed, "0"), lt(supplierBill.dueDate, today));
  const open = and(posted, gt(owed, "0"), sql`${supplierBill.dueDate} >= ${today}`);
  const settled = sql`${supplierBill.amountPaid} + ${supplierBill.amountCredited}`;
  return state === "partial" ? and(open, sql`${settled} > 0`) : and(open, sql`${settled} = 0`);
}

export type BillRow = { id: string; number: string | null; supplierBillNo: string; supplierName: string; branchName: string; billDate: string; dueDate: string; total: number; owed: number; state: BillState };

export async function listSupplierBills(params: ListParams, f: { status?: BillState; supplier?: string } = {}, scope?: GarageContext): Promise<{ rows: BillRow[]; total: number }> {
  const ctx = scope ?? (await requireModule("supplier_bills"));
  const today = todayIST();
  const where = and(
    eq(supplierBill.garageId, ctx.garage.id),
    inArray(supplierBill.branchId, branchIds(ctx)),
    f.status ? inState(f.status, today) : undefined,
    f.supplier && isUuid(f.supplier) ? eq(supplierBill.supplierId, f.supplier) : undefined,
    params.q ? or(ilike(supplierBill.number, like(params.q)), ilike(supplierBill.supplierBillNo, like(params.q)), ilike(supplier.name, like(params.q))) : undefined,
  );
  const col = { billed: supplierBill.billDate, due: supplierBill.dueDate, total: supplierBill.total }[params.sort?.field ?? "billed"] ?? supplierBill.billDate;
  const [rows, [t]] = await Promise.all([
    db
      .select({ bill: supplierBill, supplierName: supplier.name, branchName: branch.name })
      .from(supplierBill)
      .innerJoin(supplier, eq(supplier.id, supplierBill.supplierId))
      .innerJoin(branch, eq(branch.id, supplierBill.branchId))
      .where(where)
      .orderBy(params.sort?.dir === "asc" ? asc(col) : desc(col), desc(supplierBill.createdAt), desc(supplierBill.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    db.select({ n: count() }).from(supplierBill).innerJoin(supplier, eq(supplier.id, supplierBill.supplierId)).where(where),
  ]);
  return {
    rows: rows.map(({ bill: b, supplierName, branchName }) => ({ id: b.id, number: b.number, supplierBillNo: b.supplierBillNo, supplierName, branchName, billDate: b.billDate, dueDate: b.dueDate, total: b.total, owed: b.status === "posted" ? owedOn(b) : 0, state: billState(b, today) })),
    total: t!.n,
  };
}

/** Suppliers for the list filters. */
export async function billSupplierOptions() {
  const ctx = await requireModule("supplier_bills");
  return db.select({ value: supplier.id, label: supplier.name }).from(supplier).where(liveInGarage(supplier, ctx.garage.id)).orderBy(asc(supplier.name));
}

export type BillFormOptions = Awaited<ReturnType<typeof billFormOptions>>;

export async function billFormOptions() {
  const ctx = await requireModule("supplier_bills");
  const ids = ctx.branches.filter((b) => branchAllows(b, "inventory")).map((b) => b.id);
  const [suppliers, branches] = await Promise.all([
    db
      .select({ id: supplier.id, name: supplier.name, gstin: supplier.gstin, paymentTermsDays: supplier.paymentTermsDays })
      .from(supplier)
      .where(liveInGarage(supplier, ctx.garage.id))
      .orderBy(asc(supplier.name)),
    ids.length ? db.select({ id: branch.id, name: branch.name, gstin: branch.gstin }).from(branch).where(and(eq(branch.garageId, ctx.garage.id), inArray(branch.id, ids))).orderBy(asc(branch.name)) : Promise.resolve([]),
  ]);
  return { suppliers, branches, defaultBranchId: ids.includes(ctx.branch.id) ? ctx.branch.id : (ids[0] ?? "") };
}

/** What came from a supplier at a branch and isn't billed yet. */
export async function unbilledFor(supplierId: string, branchId: string, exceptBillId?: string, scope?: GarageContext) {
  const ctx = scope ?? (await requireModule("supplier_bills"));
  if (!isUuid(supplierId) || !ctx.branches.some((b) => b.id === branchId)) return [];
  return unbilledReceipts(db, ctx.garage.id, supplierId, branchId, exceptBillId);
}

const poster = alias(user, "bill_poster");
const voider = alias(user, "bill_voider");

export async function getSupplierBill(id: string) {
  const ctx = await requireModule("supplier_bills");
  const g = ctx.garage.id;
  if (!isUuid(id)) return null;
  const [row] = await db
    .select({ bill: supplierBill, supplier: { id: supplier.id, name: supplier.name }, branch: { id: branch.id, name: branch.name }, createdBy: user.name, postedBy: poster.name, voidedBy: voider.name })
    .from(supplierBill)
    .innerJoin(supplier, eq(supplier.id, supplierBill.supplierId))
    .innerJoin(branch, eq(branch.id, supplierBill.branchId))
    .leftJoin(user, eq(user.id, supplierBill.createdBy))
    .leftJoin(poster, eq(poster.id, supplierBill.postedBy))
    .leftJoin(voider, eq(voider.id, supplierBill.voidedBy))
    .where(and(eq(supplierBill.id, id), eq(supplierBill.garageId, g)));
  if (!row || !ctx.branches.some((b) => b.id === row.branch.id)) return null;
  const today = todayIST();
  const [lines, differences, payments, credits, free] = await Promise.all([
    db
      .select({ line: supplierBillLine, partNumber: part.partNumber, unit: part.unit })
      .from(supplierBillLine)
      .leftJoin(part, eq(part.id, supplierBillLine.partId))
      .where(and(eq(supplierBillLine.billId, id), eq(supplierBillLine.garageId, g)))
      .orderBy(asc(supplierBillLine.sortOrder)),
    billDifferences(db, g, id),
    db
      .select({ id: supplierPayment.id, number: supplierPayment.number, method: supplierPayment.method, reference: supplierPayment.reference, paidOn: supplierPayment.paidOn, amount: supplierPaymentAllocation.amount, cancelled: sql<boolean>`${supplierPayment.cancelledAt} is not null` })
      .from(supplierPaymentAllocation)
      .innerJoin(supplierPayment, eq(supplierPayment.id, supplierPaymentAllocation.paymentId))
      .where(and(eq(supplierPaymentAllocation.billId, id), eq(supplierPaymentAllocation.garageId, g)))
      .orderBy(asc(supplierPayment.paidOn), asc(supplierPayment.number)),
    db
      .select({ returnId: supplierReturn.id, number: supplierReturn.number, amount: supplierCreditAllocation.amount })
      .from(supplierCreditAllocation)
      .innerJoin(supplierReturn, eq(supplierReturn.id, supplierCreditAllocation.returnId))
      .where(and(eq(supplierCreditAllocation.billId, id), eq(supplierCreditAllocation.garageId, g)))
      .orderBy(asc(supplierReturn.number)),
    creditsLeft(db, g, branchIds(ctx), row.supplier.id),
  ]);
  const by = new Map(differences.map((d) => [d.lineId, d]));
  return { ...row, today, state: billState(row.bill, today), owed: row.bill.status === "posted" ? owedOn(row.bill) : 0, lines: lines.map((l) => ({ ...l, difference: by.get(l.line.id) ?? null })), payments, credits, creditsLeft: free };
}

export type PaymentRow = { id: string; number: string; paidOn: string; supplierName: string; method: string; reference: string | null; amount: number; bills: { id: string; number: string }[]; cancelReason: string | null; cancelled: boolean };

export async function listSupplierPayments(params: ListParams, f: { supplier?: string } = {}): Promise<{ rows: PaymentRow[]; total: number }> {
  const ctx = await requireModule("supplier_bills");
  const g = ctx.garage.id;
  const where = and(
    eq(supplierPayment.garageId, g),
    inArray(supplierPayment.branchId, branchIds(ctx)),
    f.supplier && isUuid(f.supplier) ? eq(supplierPayment.supplierId, f.supplier) : undefined,
    params.q ? or(ilike(supplierPayment.number, like(params.q)), ilike(supplierPayment.reference, like(params.q)), ilike(supplier.name, like(params.q))) : undefined,
  );
  const [rows, [t]] = await Promise.all([
    db
      .select({ p: supplierPayment, supplierName: supplier.name })
      .from(supplierPayment)
      .innerJoin(supplier, eq(supplier.id, supplierPayment.supplierId))
      .where(where)
      .orderBy(desc(supplierPayment.paidOn), desc(supplierPayment.createdAt), desc(supplierPayment.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    db.select({ n: count() }).from(supplierPayment).innerJoin(supplier, eq(supplier.id, supplierPayment.supplierId)).where(where),
  ]);
  const ids = rows.map((r) => r.p.id);
  const bills = ids.length
    ? await db
        .select({ paymentId: supplierPaymentAllocation.paymentId, id: supplierBill.id, number: supplierBill.number })
        .from(supplierPaymentAllocation)
        .innerJoin(supplierBill, eq(supplierBill.id, supplierPaymentAllocation.billId))
        .where(and(eq(supplierPaymentAllocation.garageId, g), inArray(supplierPaymentAllocation.paymentId, ids)))
        .orderBy(asc(supplierBill.number))
    : [];
  return {
    rows: rows.map(({ p, supplierName }) => ({ id: p.id, number: p.number, paidOn: p.paidOn, supplierName, method: p.method, reference: p.reference, amount: p.amount, bills: bills.filter((b) => b.paymentId === p.id).map((b) => ({ id: b.id, number: b.number! })), cancelReason: p.cancelReason, cancelled: p.cancelledAt !== null })),
    total: t!.n,
  };
}

/** What each supplier is owed, by how overdue it is. */
export async function owedToSuppliers(scope?: GarageContext): Promise<SupplierBalance[]> {
  const ctx = scope ?? (await requireModule("supplier_bills"));
  return (await supplierBalances(db, ctx.garage.id, branchIds(ctx), todayIST())).filter((b) => b.owed > 0 || b.creditLeft > 0);
}

/** One supplier's balance, for its own page: null for someone who can't see Supplier Bills. */
export async function supplierOwed(ctx: GarageContext, supplierId: string) {
  const all = await supplierBalances(db, ctx.garage.id, branchIds(ctx), todayIST());
  return all.find((b) => b.supplierId === supplierId) ?? null;
}

/** One supplier's unsettled bills, oldest due first, to pay. Archived suppliers can still be owed. */
export async function payableTo(supplierId: string) {
  const ctx = await requireModule("supplier_bills", "edit");
  const g = ctx.garage.id;
  if (!isUuid(supplierId)) return null;
  const [s] = await db.select({ id: supplier.id, name: supplier.name }).from(supplier).where(and(eq(supplier.id, supplierId), eq(supplier.garageId, g)));
  if (!s) return null;
  const at = ctx.branches.filter((b) => branchAllows(b, "inventory")).map((b) => b.id);
  const today = todayIST();
  const bills = at.length
    ? await db
        .select()
        .from(supplierBill)
        .where(and(eq(supplierBill.garageId, g), eq(supplierBill.supplierId, supplierId), eq(supplierBill.status, "posted"), inArray(supplierBill.branchId, at), gt(owed, "0"), isNull(supplierBill.voidedAt)))
        .orderBy(asc(supplierBill.dueDate), asc(supplierBill.number))
    : [];
  return { supplier: s, today, bills: bills.map((b) => ({ id: b.id, number: b.number!, supplierBillNo: b.supplierBillNo, dueDate: b.dueDate, total: b.total, owed: owedOn(b), overdue: b.dueDate < today })) };
}
export type Payable = NonNullable<Awaited<ReturnType<typeof payableTo>>>;
