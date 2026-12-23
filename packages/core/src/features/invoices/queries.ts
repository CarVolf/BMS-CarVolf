import "server-only";
import { fitOf, partFitIndex, vehicleFit, vehicleFits } from "../inventory/parts/fit-queries";
import type { CarFit } from "../job-sheets/fitment";
import { getInventorySettings } from "../settings/settings-store";
import { stockOption } from "../inventory/parts/stock-helpers";
import { letterhead } from "../../server/documents/letterhead";
import { and, asc, count, desc, eq, ilike, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "../../server/db";
import { cachedServiceCatalogue } from "../../server/reference-cache";
import {
  activityLog,
  branch,
  customer,
  garage,
  invoice,
  invoiceLine,
  job,
  part,
  payment,
  paymentAllocation,
  state,
  stockLevel,
  user,
  vehicle,
} from "@bms-carvolf/database/schema";
import { requireModule, type GarageContext } from "../../server/auth/session";
import { offsetOf, type ListParams } from "../../lib/list-params";

import type { PayableInvoice } from "../payments/schemas";
import { periodRange } from "../payments/periods";
import { balanceOf, isOverdue, todayIST } from "./billing";
import { balanceSum, owedBy, type Payer } from "./dues";
import { INVOICE_FILTERS, INVOICE_KINDS, invoiceDisplay, type InvoiceDisplay, type InvoiceFilter, type InvoiceKind } from "./schemas";

/*
 * Invoice reads. Every query is scoped to the signed-in garage, and lists to the active branch;
 * pages pass requireModule("invoices") first. "Overdue" and "this month" use India-time dates.
 */

export const INVOICE_SORT = ["number", "date", "total", "due"] as const;

/** IST midnight of a "YYYY-MM-DD" date as a timestamptz; comparing the raw column keeps its index usable. */
const istStart = (d: string) => sql`(${d}::date::timestamp at time zone 'Asia/Kolkata')`;
const istNextDay = (d: string) => sql`((${d}::date + 1)::timestamp at time zone 'Asia/Kolkata')`;
const docDate = () => sql`coalesce(${invoice.issuedAt}, ${invoice.createdAt})`;
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const isDate = (v: string | undefined): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);

export type InvoiceListRow = {
  id: string;
  number: string | null;
  kind: InvoiceKind;
  payer: Payer;
  display: InvoiceDisplay;
  overdue: boolean;
  payLater: boolean;
  jobId: string | null;
  jobNumber: string | null;
  customerName: string;
  vehicle: string | null;
  registrationNo: string | null;
  date: string;
  dueDate: string | null;
  total: number;
  amountPaid: number;
};

function statusFilter(status: string | undefined, today: string): SQL | undefined {
  if (!status || !(INVOICE_FILTERS as readonly string[]).includes(status)) return undefined;
  const s = status as InvoiceFilter;
  if (s === "draft" || s === "void") return eq(invoice.status, s);
  if (s === "overdue") return and(eq(invoice.status, "issued"), ne(invoice.paymentStatus, "paid"), sql`${invoice.dueDate} < ${today}::date`);
  return and(eq(invoice.status, "issued"), eq(invoice.paymentStatus, s));
}

export type InvoiceListFilters = { status?: string; kind?: string; payer?: string; from?: string; to?: string };

/** The active branch's invoices, newest first. Date range filters on the issue date (drafts: created). */
export async function listInvoices(params: ListParams, filters: InvoiceListFilters = {}, scope?: GarageContext) {
  const ctx = scope ?? (await requireModule("invoices"));
  const g = ctx.garage.id;
  const today = todayIST();
  const q = params.q?.trim();
  const digits = q?.replace(/\D/g, "") ?? "";
  const search = q
    ? or(
        ilike(invoice.number, `%${q}%`),
        ilike(job.jobNumber, `%${q}%`),
        ilike(invoice.customerName, `%${q}%`),
        digits.length >= 3 ? ilike(customer.phone, `%${digits}%`) : undefined,
        ilike(vehicle.registrationNo, `%${q}%`),
      )
    : undefined;
  const kind = filters.kind && (INVOICE_KINDS as readonly string[]).includes(filters.kind) ? eq(invoice.kind, filters.kind as InvoiceKind) : undefined;
  const where = and(
    eq(invoice.garageId, g),
    eq(invoice.branchId, ctx.branch.id),
    search,
    statusFilter(filters.status, today),
    kind,
    filters.payer === "customer" || filters.payer === "insurer" ? eq(invoice.payer, filters.payer) : undefined,
    isDate(filters.from) ? sql`${docDate()} >= ${istStart(filters.from)}` : undefined,
    isDate(filters.to) ? sql`${docDate()} < ${istNextDay(filters.to)}` : undefined,
  );
  const sortCol = { number: invoice.number, date: docDate(), total: invoice.total, due: invoice.dueDate }[params.sort?.field ?? "date"] ?? docDate();
  const order = params.sort ? (params.sort.dir === "desc" ? sql`${sortCol} desc nulls last` : sql`${sortCol} asc nulls last`) : sql`${docDate()} desc`;

  const base = () =>
    db
      .select({
        id: invoice.id,
        number: invoice.number,
        kind: invoice.kind,
        payer: invoice.payer,
        status: invoice.status,
        paymentStatus: invoice.paymentStatus,
        payLater: invoice.payLater,
        dueDate: invoice.dueDate,
        jobId: invoice.jobId,
        jobNumber: job.jobNumber,
        customerName: invoice.customerName,
        make: vehicle.make,
        model: vehicle.model,
        registrationNo: vehicle.registrationNo,
        date: docDate().mapWith((v) => new Date(v as string)),
        total: invoice.total,
        amountPaid: invoice.amountPaid,
      })
      .from(invoice)
      .innerJoin(customer, eq(customer.id, invoice.customerId))
      .leftJoin(job, eq(job.id, invoice.jobId))
      .leftJoin(vehicle, eq(vehicle.id, invoice.vehicleId));

  const [rows, [{ total }]] = await Promise.all([
    base().where(where).orderBy(order, desc(invoice.id)).limit(params.size).offset(offsetOf(params)),
    // invoice.customer_id is a NOT NULL foreign key and the other joins are left joins on keys, so
    // none of them changes the count: they only matter to the search.
    search
      ? db
          .select({ total: count() })
          .from(invoice)
          .innerJoin(customer, eq(customer.id, invoice.customerId))
          .leftJoin(job, eq(job.id, invoice.jobId))
          .leftJoin(vehicle, eq(vehicle.id, invoice.vehicleId))
          .where(where)
      : db.select({ total: count() }).from(invoice).where(where),
  ]);
  return {
    rows: rows.map(
      (r): InvoiceListRow => ({
        id: r.id,
        number: r.number,
        kind: r.kind,
        payer: r.payer,
        display: invoiceDisplay(r),
        overdue: isOverdue(r, today),
        payLater: r.payLater,
        jobId: r.jobId,
        jobNumber: r.jobNumber,
        customerName: r.customerName,
        vehicle: r.make ? `${r.make} ${r.model}` : null,
        registrationNo: r.registrationNo,
        date: r.date.toISOString(),
        dueDate: r.dueDate,
        total: r.total,
        amountPaid: r.amountPaid,
      }),
    ),
    total,
  };
}

/** Issued This Month · Collected This Month · Outstanding · Overdue, for the active branch (India-time months). */
export async function invoiceStats() {
  const ctx = await requireModule("invoices");
  const g = ctx.garage.id;
  const today = todayIST();
  const { from, to } = periodRange("month", today);
  const scope = and(eq(invoice.garageId, g), eq(invoice.branchId, ctx.branch.id), eq(invoice.status, "issued"));
  // What customers owe; an insurer's dues are its own list.
  const open = and(scope, owedBy("customer"));
  const [[issued], [collected], [outstanding], [overdue]] = await Promise.all([
    db
      .select({ n: count(), value: sql<string>`coalesce(sum(${invoice.total}), 0)` })
      .from(invoice)
      .where(and(scope, sql`${invoice.issuedAt} >= ${istStart(from)} and ${invoice.issuedAt} < ${istStart(to)}`)),
    db
      .select({ value: sql<string>`coalesce(sum(${payment.amount}), 0)` })
      .from(payment)
      .where(
        and(
          eq(payment.garageId, g),
          eq(payment.branchId, ctx.branch.id),
          eq(payment.status, "received"),
          sql`${payment.receivedAt} >= ${istStart(from)} and ${payment.receivedAt} < ${istStart(to)}`,
        ),
      ),
    db.select({ n: count(), value: balanceSum }).from(invoice).where(open),
    db
      .select({ n: count(), value: balanceSum })
      .from(invoice)
      .where(and(open, sql`${invoice.dueDate} < ${today}::date`)),
  ]);
  return {
    issued: { n: issued!.n, value: Number(issued!.value) },
    collected: Number(collected!.value),
    outstanding: { n: outstanding!.n, value: Number(outstanding!.value) },
    overdue: { n: overdue!.n, value: Number(overdue!.value) },
  };
}

export type InvoiceDetail = NonNullable<Awaited<ReturnType<typeof getInvoice>>>;
export type InvoiceLineRow = InvoiceDetail["lines"][number];

export async function getInvoice(id: string) {
  const ctx = await requireModule("invoices");
  const g = ctx.garage.id;
  if (!isUuid(id)) return null;
  const [row] = await db
    .select({
      invoice,
      jobNumber: job.jobNumber,
      jobStage: job.stage,
      odometerIn: job.odometerIn,
      customerCode: customer.code,
      customerPhone: customer.phone,
      customerEmail: customer.email,
      customerCurrentGstin: customer.gstin,
      customerStateId: customer.stateId,
      customerDob: customer.dateOfBirth,
      customerType: customer.type,
      customerGender: customer.gender,
      vehicleRegistration: vehicle.registrationNo,
      vehicleVin: vehicle.vin,
      // Names from the Vehicle Master (fuel_master, transmission_master); outer columns fully qualified.
      vehicleFuel: sql<string | null>`coalesce((select f.name from fuel_master f where f.code = "vehicle"."fuel"), "vehicle"."fuel")`,
      vehicleTransmission: sql<string | null>`coalesce((select t.name from transmission_master t where t.code = "vehicle"."transmission"), "vehicle"."transmission")`,
      vehicleColour: vehicle.colour,
      vehicleYear: vehicle.year,
      vehicleMake: vehicle.make,
      vehicleModel: vehicle.model,
      vehicleVariant: vehicle.variant,
      posName: state.name,
      posGstCode: state.gstCode,
      issuedByName: user.name,
    })
    .from(invoice)
    .innerJoin(customer, eq(customer.id, invoice.customerId))
    .leftJoin(job, eq(job.id, invoice.jobId))
    .leftJoin(vehicle, eq(vehicle.id, invoice.vehicleId))
    .leftJoin(state, eq(state.id, invoice.placeOfSupplyStateId))
    .leftJoin(user, eq(user.id, invoice.issuedBy))
    .where(and(eq(invoice.id, id), eq(invoice.garageId, g)));
  if (!row) return null;
  const inv = row.invoice;

  const [lines, payments, activity, reissued] = await Promise.all([
    db
      .select({
        id: invoiceLine.id,
        kind: invoiceLine.kind,
        garageServiceId: invoiceLine.garageServiceId,
        partId: invoiceLine.partId,
        partNumber: part.partNumber,
        description: invoiceLine.description,
        hsnSac: invoiceLine.hsnSac,
        quantity: invoiceLine.quantity,
        unit: invoiceLine.unit,
        unitPrice: invoiceLine.unitPrice,
        discount: invoiceLine.discount,
        taxRate: invoiceLine.taxRate,
        taxableAmount: invoiceLine.taxableAmount,
        cgst: invoiceLine.cgst,
        sgst: invoiceLine.sgst,
        igst: invoiceLine.igst,
        total: invoiceLine.total,
      })
      .from(invoiceLine)
      .leftJoin(part, eq(part.id, invoiceLine.partId))
      .where(eq(invoiceLine.invoiceId, inv.id))
      .orderBy(asc(invoiceLine.sortOrder), asc(invoiceLine.id)),
    db
      .select({
        id: payment.id,
        receiptNumber: payment.receiptNumber,
        method: payment.method,
        reference: payment.reference,
        receivedAt: payment.receivedAt,
        status: payment.status,
        amount: paymentAllocation.amount,
        paymentAmount: payment.amount,
      })
      .from(paymentAllocation)
      .innerJoin(payment, eq(payment.id, paymentAllocation.paymentId))
      .where(and(eq(paymentAllocation.invoiceId, inv.id), eq(payment.garageId, g)))
      .orderBy(desc(payment.receivedAt)),
    db
      .select({ id: activityLog.id, summary: activityLog.summary, actor: activityLog.actorLabel, at: activityLog.createdAt })
      .from(activityLog)
      .where(and(eq(activityLog.garageId, g), eq(activityLog.entityType, "invoice"), eq(activityLog.entityId, inv.id)))
      .orderBy(desc(activityLog.createdAt))
      .limit(50),
    // After a void: the same payer's current draft or issued invoice, if it was billed again.
    inv.status === "void" && inv.jobId
      ? db
          .select({ id: invoice.id, number: invoice.number, status: invoice.status })
          .from(invoice)
          .where(and(eq(invoice.garageId, g), eq(invoice.jobId, inv.jobId), eq(invoice.payer, inv.payer), inArray(invoice.status, ["draft", "issued"])))
          .limit(1)
      : Promise.resolve([]),
  ]);

  return {
    invoice: inv,
    job: inv.jobId ? { id: inv.jobId, jobNumber: row.jobNumber!, stage: row.jobStage!, odometerIn: row.odometerIn } : null,
    customer: { id: inv.customerId, code: row.customerCode, phone: row.customerPhone, email: row.customerEmail, gstin: row.customerCurrentGstin, stateId: row.customerStateId, dateOfBirth: row.customerDob, gender: row.customerGender, type: row.customerType },
    vehicle: row.vehicleRegistration
      ? {
          registrationNo: row.vehicleRegistration,
          title: [row.vehicleMake, row.vehicleModel, row.vehicleVariant].filter(Boolean).join(" "),
          vin: row.vehicleVin,
          fuel: row.vehicleFuel,
          transmission: row.vehicleTransmission,
          colour: row.vehicleColour,
          year: row.vehicleYear,
        }
      : null,
    placeOfSupply: row.posName ? { name: row.posName, gstCode: row.posGstCode! } : null,
    issuedByName: row.issuedByName,
    lines,
    payments,
    activity,
    rebilled: reissued[0] ?? null,
  };
}

/** The customer's issued invoices with money due, garage-wide, oldest due first (Record Payment dialog). */
export async function payableInvoicesFor(customerId: string): Promise<PayableInvoice[]> {
  const ctx = await requireModule("invoices");
  if (!isUuid(customerId)) return [];
  const rows = await db
    .select({ id: invoice.id, number: invoice.number, total: invoice.total, amountPaid: invoice.amountPaid, dueDate: invoice.dueDate, payLater: invoice.payLater })
    .from(invoice)
    .where(and(eq(invoice.garageId, ctx.garage.id), eq(invoice.customerId, customerId), owedBy("customer")))
    .orderBy(sql`${invoice.dueDate} asc nulls last`, asc(invoice.number));
  return rows.filter((r) => balanceOf(r) > 0).map((r) => ({ ...r, number: r.number ?? "" }));
}

/** Most invoices listed on a customer's profile; the Invoices list has the full history. */
export const CUSTOMER_INVOICE_LIMIT = 100;

/**
 * The customer's invoices across every branch, newest first, for the Invoices tab on the
 * customer's profile. What an insurer was billed for their car isn't listed. Voided ones stay in the list so the history reads the same as the numbers.
 */
export async function invoicesForCustomer(customerId: string) {
  const ctx = await requireModule("invoices");
  if (!isUuid(customerId)) return [];
  const today = todayIST();
  const rows = await db
    .select({
      id: invoice.id,
      number: invoice.number,
      kind: invoice.kind,
      status: invoice.status,
      paymentStatus: invoice.paymentStatus,
      payLater: invoice.payLater,
      dueDate: invoice.dueDate,
      jobNumber: job.jobNumber,
      registrationNo: vehicle.registrationNo,
      date: docDate().mapWith((v) => new Date(v as string)),
      total: invoice.total,
      amountPaid: invoice.amountPaid,
    })
    .from(invoice)
    .leftJoin(job, eq(job.id, invoice.jobId))
    .leftJoin(vehicle, eq(vehicle.id, invoice.vehicleId))
    .where(and(eq(invoice.garageId, ctx.garage.id), eq(invoice.customerId, customerId), eq(invoice.payer, "customer")))
    .orderBy(sql`${docDate()} desc`, desc(invoice.id))
    .limit(CUSTOMER_INVOICE_LIMIT);
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    kind: r.kind,
    display: invoiceDisplay(r),
    overdue: isOverdue(r, today),
    payLater: r.payLater,
    jobNumber: r.jobNumber,
    registrationNo: r.registrationNo,
    date: r.date.toISOString(),
    total: r.total,
    amountPaid: r.amountPaid,
    balance: r.status === "issued" ? balanceOf(r) : 0,
  }));
}

/** Letterhead, UPI ID and document settings for the invoice's branch. */
export async function invoicePrintContext(branchId: string) {
  const ctx = await requireModule("invoices");
  return letterhead(ctx.garage.id, branchId);
}

export type InvoiceFormOptions = Awaited<ReturnType<typeof invoiceFormOptions>>;

/**
 * Service catalogue, parts with available stock at the branch and the cars each fits, states, and
 * the seller's state. `car` places a job invoice's vehicle for the parts filter; a counter sale
 * takes it from the chosen vehicle (BillingCustomer).
 */
export async function invoiceFormOptions(branchId: string, vehicleId?: string | null) {
  const ctx = await requireModule("invoices");
  const g = ctx.garage.id;
  const [services, parts, levels, states, [seller], inventory, fits, car] = await Promise.all([
    cachedServiceCatalogue(g, branchId),
    db
      .select({ id: part.id, partNumber: part.partNumber, name: part.name, category: part.category, brand: part.brand, unit: part.unit, hsnCode: part.hsnCode, taxRate: part.taxRate, sellingPrice: part.sellingPrice, isActive: part.isActive, isAvailable: part.isAvailable, isUniversal: part.isUniversal })
      .from(part)
      .where(and(eq(part.garageId, g), isNull(part.deletedAt)))
      .orderBy(asc(part.name)),
    db
      .select({ partId: stockLevel.partId, available: sql<string>`(${stockLevel.onHand} - ${stockLevel.reserved})::text` })
      .from(stockLevel)
      .where(and(eq(stockLevel.garageId, g), eq(stockLevel.branchId, branchId))),
    db.select({ id: state.id, name: state.name, gstCode: state.gstCode }).from(state).orderBy(asc(state.name)),
    db
      .select({ branchGstin: branch.gstin, branchStateId: branch.stateId, garageGstin: garage.gstin })
      .from(branch)
      .innerJoin(garage, eq(garage.id, branch.garageId))
      .where(and(eq(branch.id, branchId), eq(branch.garageId, g))),
    getInventorySettings(g),
    partFitIndex(g),
    vehicleFit(g, vehicleId),
  ]);
  const track = inventory.trackQuantity;
  const available = new Map(levels.map((l) => [l.partId, l.available]));
  const sellerGstin = seller?.branchGstin ?? seller?.garageGstin ?? null;
  const sellerStateId = (sellerGstin && states.find((s) => s.gstCode === sellerGstin.slice(0, 2))?.id) || seller?.branchStateId || null;
  return {
    services: services.map((s) => ({
      id: s.id,
      name: s.name,
      category: s.category,
      sacCode: s.sacCode,
      taxRate: s.taxRate,
      isActive: s.isActive,
      // Catalogue prices can include GST; the invoice always works in pre-tax prices.
      unitPrice: s.priceIncludesTax ? Math.round((s.price * 10_000) / (10_000 + s.taxRate)) : s.price,
    })),
    parts: parts.map(({ isAvailable, ...p }) => ({ ...p, ...stockOption(available.get(p.id), isAvailable, track), ...fitOf(fits, p) })),
    car,
    states,
    sellerStateId,
    sellerGstin,
  };
}

export type BillingCustomer = {
  id: string;
  name: string;
  code: string;
  phone: string;
  gstin: string | null;
  stateId: string | null;
  /** `car`: where the vehicle sits in the Vehicle Master, for the parts filter. */
  vehicles: { id: string; label: string; car: CarFit }[];
};

/** A customer with their vehicles, for the counter-sale builder. Caller has passed an invoices guard. */
export async function billingCustomer(garageId: string, customerId: string): Promise<BillingCustomer | null> {
  if (!isUuid(customerId)) return null;
  const [c] = await db
    .select({ id: customer.id, name: customer.name, code: customer.code, phone: customer.phone, gstin: customer.gstin, stateId: customer.stateId })
    .from(customer)
    .where(and(eq(customer.id, customerId), eq(customer.garageId, garageId), isNull(customer.deletedAt)));
  if (!c) return null;
  const vehicles = await db
    .select({ id: vehicle.id, registrationNo: vehicle.registrationNo, make: vehicle.make, model: vehicle.model })
    .from(vehicle)
    .where(and(eq(vehicle.garageId, garageId), eq(vehicle.customerId, c.id), isNull(vehicle.deletedAt)))
    .orderBy(asc(vehicle.registrationNo));
  const cars = await vehicleFits(garageId, vehicles.map((v) => v.id));
  return { ...c, vehicles: vehicles.map((v) => ({ id: v.id, label: `${v.registrationNo} · ${v.make} ${v.model}`, car: cars.get(v.id) ?? { modelId: null, makeId: null } })) };
}
