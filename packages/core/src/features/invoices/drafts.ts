import "server-only";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { branch, customer, garage, garageService, invoice, invoiceLine, part, state, vehicle } from "@bms-carvolf/database/schema";
import type { Tx } from "../../server/db/types";
import { logActivity } from "../../server/audit";
import { adjustStock, ExpiredStockError, lockParts, lockStocks, StockError } from "../../server/inventory/stock";
import { fillWaitingSheets, lockSheetsWaitingFor } from "../job-sheets/service";
import type { GarageContext } from "../../server/auth/session";
import { addJobEvent } from "../jobs/events";
import { lineGross } from "../estimates/schemas";
import { formatINR } from "@bms-carvolf/utils/format";
import { fromMilli, toMilli } from "../../lib/quantity";
import { issueInvoice, lockInvoice, todayIST, voidInvoice } from "./billing";
import { InvoiceError, placeOfSupply } from "./service";
import { priceInvoice, type InvoiceLineDraft } from "./schemas";

/*
 * Draft editing, issue with stock, void with restock, and reissue. Every function runs in the
 * caller's transaction, locks the invoice row first, and writes activity_log (and job_event for
 * job invoices) in the same transaction.
 *
 * Stock: a counter sale (no job) takes its parts out of the branch store when it is issued and
 * puts them back if it is voided. Job invoices never move stock: the job card already issued
 * the parts it fitted.
 */

type Actor = Pick<GarageContext, "user" | "garage" | "staff">;

export type InvoiceDraftInput = {
  customerId: string | null;
  vehicleId: string | null;
  customerGstin: string | null;
  placeOfSupplyStateId: string;
  withGst: boolean;
  lines: InvoiceLineDraft[];
  dueDate: string | null;
  notes: string | null;
  terms: string | null;
};

/** Counter sales leave the store as counter_sale; voiding one brings the parts back as a customer return. */
const COUNTER_SALE_OUT = "counter_sale" as const;
const COUNTER_SALE_BACK = "customer_return" as const;

async function stateIdForGstin(tx: Tx, gstin: string | null | undefined): Promise<string | null> {
  if (!gstin || !/^\d{2}/.test(gstin)) return null;
  const [row] = await tx.select({ id: state.id }).from(state).where(eq(state.gstCode, gstin.slice(0, 2)));
  return row?.id ?? null;
}

/** The branch's GSTIN (else the garage's) and the state it registers in. */
export async function sellerFor(tx: Tx, garageId: string, branchId: string) {
  const [row] = await tx
    .select({ branchGstin: branch.gstin, branchStateId: branch.stateId, garageGstin: garage.gstin })
    .from(branch)
    .innerJoin(garage, eq(garage.id, branch.garageId))
    .where(and(eq(branch.id, branchId), eq(branch.garageId, garageId), isNull(branch.deletedAt)));
  if (!row) throw new InvoiceError("Branch not found.");
  const gstin = row.branchGstin ?? row.garageGstin ?? null;
  return { gstin, stateId: (await stateIdForGstin(tx, gstin)) ?? row.branchStateId ?? null };
}

/** Check parts and catalogue services belong to the garage; fill unit and HSN/SAC from the catalogue. */
async function resolveLines(tx: Tx, garageId: string, branchId: string, lines: InvoiceLineDraft[], counterSale: boolean) {
  if (lines.length === 0) throw new InvoiceError("Add at least one service or part.");
  const partIds = [...new Set(lines.map((l) => l.partId).filter((x): x is string => !!x))];
  const svcIds = [...new Set(lines.map((l) => l.garageServiceId).filter((x): x is string => !!x))];
  const parts = partIds.length
    ? await tx
        .select({ id: part.id, name: part.name, hsnCode: part.hsnCode, unit: part.unit, deletedAt: part.deletedAt })
        .from(part)
        .where(and(eq(part.garageId, garageId), inArray(part.id, partIds)))
        // Held until the lines pointing at them are saved, in id order (see lockParts).
        .orderBy(asc(part.id))
        .for("key share")
    : [];
  const svcs = svcIds.length
    ? await tx
        .select({ id: garageService.id, sacCode: garageService.sacCode })
        .from(garageService)
        .where(and(eq(garageService.garageId, garageId), inArray(garageService.id, svcIds), or(isNull(garageService.branchId), eq(garageService.branchId, branchId))))
    : [];
  const pById = new Map(parts.map((p) => [p.id, p]));
  const sById = new Map(svcs.map((s) => [s.id, s]));
  return lines.map((l) => {
    if (!Number.isInteger(l.unitPrice) || l.unitPrice < 0) throw new InvoiceError(`Price for ${l.description || "a line"} isn't valid.`);
    if (toMilli(l.quantity) <= 0) throw new InvoiceError(`Quantity for ${l.description} must be more than 0.`);
    if (!Number.isInteger(l.discount) || l.discount < 0 || l.discount > lineGross(l)) throw new InvoiceError(`The discount on ${l.description} is more than the line amount.`);
    if (!l.description.trim()) throw new InvoiceError("Every line needs a description.");
    if (l.kind === "part") {
      if (!l.partId) {
        if (counterSale) throw new InvoiceError(`${l.description}: choose the part from inventory so stock can be updated.`);
        return { ...l, garageServiceId: null, description: l.description.trim() };
      }
      const p = pById.get(l.partId);
      if (!p || (counterSale && p.deletedAt)) throw new InvoiceError(`${l.description} isn't in the parts catalogue. Choose the part from inventory.`);
      return { ...l, garageServiceId: null, description: l.description.trim(), hsnSac: l.hsnSac ?? p.hsnCode ?? null, unit: p.unit };
    }
    const s = l.garageServiceId ? sById.get(l.garageServiceId) : undefined;
    if (l.garageServiceId && !s) throw new InvoiceError(`${l.description} isn't in this branch's service catalogue.`);
    return { ...l, partId: null, description: l.description.trim(), hsnSac: l.hsnSac ?? s?.sacCode ?? null };
  });
}

/**
 * Create a counter-sale draft (`{ branchId }`) or save changes to a draft (`{ invoiceId }`).
 * Totals are always recomputed here; a job draft keeps the job's customer and vehicle.
 */
export async function saveInvoiceDraft(tx: Tx, ctx: Actor, target: { invoiceId: string } | { branchId: string }, input: InvoiceDraftInput): Promise<{ id: string; created: boolean }> {
  const g = ctx.garage.id;
  let existing: Awaited<ReturnType<typeof lockInvoice>> | null = null;
  let branchId: string;
  if ("invoiceId" in target) {
    existing = await lockInvoice(tx, ctx, target.invoiceId);
    if (existing.status !== "draft") throw new InvoiceError(`${existing.number ?? "This invoice"} is ${existing.status}; it can't change. Void it and reissue to correct it.`);
    // Its lines are what the insurer approved; the customer's invoice carries the rest.
    if (existing.payer === "insurer") throw new InvoiceError("An insurer's invoice is changed from its claim, not here.");
    branchId = existing.branchId;
  } else {
    branchId = target.branchId;
  }
  const counterSale = !existing?.jobId;
  const customerId = existing?.jobId ? existing.customerId : input.customerId;
  const vehicleId = existing?.jobId ? existing.vehicleId : input.vehicleId;
  if (!customerId) throw new InvoiceError("Choose the customer.");

  const [c] = await tx
    .select({ id: customer.id, name: customer.name, addressLine1: customer.addressLine1, addressLine2: customer.addressLine2, pincode: customer.pincode })
    .from(customer)
    .where(and(eq(customer.id, customerId), eq(customer.garageId, g), existing?.jobId ? undefined : isNull(customer.deletedAt)));
  if (!c) throw new InvoiceError("Customer not found.");
  if (vehicleId && counterSale) {
    const [v] = await tx
      .select({ id: vehicle.id })
      .from(vehicle)
      .where(and(eq(vehicle.id, vehicleId), eq(vehicle.garageId, g), eq(vehicle.customerId, c.id), isNull(vehicle.deletedAt)));
    if (!v) throw new InvoiceError("That vehicle doesn't belong to this customer.");
  }
  const [pos] = await tx.select({ id: state.id }).from(state).where(eq(state.id, input.placeOfSupplyStateId));
  if (!pos) throw new InvoiceError("Choose the place of supply.");
  if (input.dueDate && input.dueDate < todayIST()) throw new InvoiceError("The due date can't be in the past.");

  const seller = await sellerFor(tx, g, branchId);
  const { isInterState } = placeOfSupply({ sellerStateId: seller.stateId, customerGstinStateId: pos.id, customerStateId: null });
  const resolved = await resolveLines(tx, g, branchId, input.lines, counterSale);
  const priced = priceInvoice(resolved, { withGst: input.withGst, interState: isInterState });
  const t = priced.totals;
  const billingAddress = Object.fromEntries(
    Object.entries({ line1: c.addressLine1, line2: c.addressLine2, pincode: c.pincode }).filter((e): e is [string, string] => !!e[1]),
  );
  const header = {
    kind: input.withGst ? ("tax_invoice" as const) : ("payment_memo" as const),
    customerId: c.id,
    vehicleId: vehicleId ?? null,
    customerName: c.name,
    customerGstin: input.customerGstin,
    sellerGstin: seller.gstin,
    billingAddress: Object.keys(billingAddress).length ? billingAddress : null,
    placeOfSupplyStateId: pos.id,
    isInterState,
    subtotal: t.subtotal,
    discount: t.discount,
    taxableAmount: t.taxableAmount,
    cgst: t.cgst,
    sgst: t.sgst,
    igst: t.igst,
    roundOff: t.roundOff,
    total: t.total,
    dueDate: input.dueDate,
    notes: input.notes,
    terms: input.terms,
  };

  let id: string;
  if (existing) {
    id = existing.id;
    await tx.update(invoice).set({ ...header, updatedAt: sql`now()` }).where(and(eq(invoice.id, id), eq(invoice.garageId, ctx.garage.id)));
    await tx.delete(invoiceLine).where(eq(invoiceLine.invoiceId, id));
  } else {
    const [row] = await tx.insert(invoice).values({ garageId: g, branchId, jobId: null, status: "draft", ...header }).returning({ id: invoice.id });
    id = row!.id;
  }
  await tx.insert(invoiceLine).values(
    resolved.map((l, i) => {
      const a = priced.lines[i]!;
      return {
        invoiceId: id,
        kind: l.kind,
        garageServiceId: l.garageServiceId,
        partId: l.partId,
        description: l.description,
        hsnSac: l.hsnSac,
        quantity: l.quantity,
        unit: l.unit,
        unitPrice: l.unitPrice,
        discount: l.discount,
        taxableAmount: a.taxableAmount,
        taxRate: a.taxRate,
        cgst: a.cgst,
        sgst: a.sgst,
        igst: a.igst,
        total: a.total,
        sortOrder: i,
      };
    }),
  );
  await logActivity(tx, ctx, {
    action: existing ? "update" : "create",
    entityType: "invoice",
    entityId: id,
    summary: existing
      ? `Updated the draft ${header.kind === "payment_memo" ? "payment memo" : "invoice"} for ${c.name} (${formatINR(t.total / 100)})`
      : `Drafted a counter sale for ${c.name} (${formatINR(t.total / 100)})`,
  });
  return { id, created: !existing };
}

async function counterSaleParts(tx: Tx, invoiceId: string) {
  return tx
    .select({ partId: invoiceLine.partId, quantity: invoiceLine.quantity, description: invoiceLine.description })
    .from(invoiceLine)
    .where(and(eq(invoiceLine.invoiceId, invoiceId), eq(invoiceLine.kind, "part")))
    .orderBy(asc(invoiceLine.sortOrder));
}

/**
 * Issue a draft (number from the series, see billing.issueInvoice). A counter sale's parts
 * leave the branch store in the same transaction; not enough stock blocks the issue.
 */
export async function issueDraftInvoice(tx: Tx, ctx: Actor, id: string, opts: { dueDate?: string | null } = {}): Promise<{ number: string }> {
  const g = ctx.garage.id;
  const inv = await lockInvoice(tx, ctx, id);
  const r = await issueInvoice(tx, ctx, id, opts);
  if (!inv.jobId) {
    const parts = await counterSaleParts(tx, id);
    await lockStocks(tx, { garageId: g, branchId: inv.branchId }, parts.map((l) => l.partId));
    for (const l of parts) {
      if (!l.partId) throw new InvoiceError(`${l.description}: choose the part from inventory so stock can be updated.`);
      try {
        await adjustStock(
          tx,
          { garageId: g, branchId: inv.branchId, partId: l.partId, userId: ctx.user.id },
          { quantity: fromMilli(-toMilli(l.quantity)), reason: COUNTER_SALE_OUT, refType: "invoice", refId: id, note: `Counter sale ${r.number}` },
        );
      } catch (err) {
        // This one already names the part.
        if (err instanceof ExpiredStockError) throw new InvoiceError(`${err.message} Receive fresh stock to sell it.`);
        if (err instanceof StockError) throw new InvoiceError(`${l.description}: ${err.message}`);
        throw err;
      }
    }
  }
  return r;
}

/** Void (billing.voidInvoice) and, for a counter sale, put its parts back in the branch store. */
export async function voidAndRestock(tx: Tx, ctx: Actor, id: string, reason: string): Promise<{ number: string; restocked: number }> {
  const g = ctx.garage.id;
  const inv = await lockInvoice(tx, ctx, id);
  await voidInvoice(tx, ctx, id, reason);
  let restocked = 0;
  if (!inv.jobId) {
    const parts = await counterSaleParts(tx, id);
    // Job cards waiting on these parts get them back, locked before the stock rows.
    const waiting = await lockSheetsWaitingFor(tx, g, inv.branchId, parts.map((l) => l.partId));
    for (const l of parts) {
      if (!l.partId) continue;
      await adjustStock(
        tx,
        { garageId: g, branchId: inv.branchId, partId: l.partId, userId: ctx.user.id },
        { quantity: fromMilli(toMilli(l.quantity)), reason: COUNTER_SALE_BACK, refType: "invoice", refId: id, note: `Voided ${inv.number}` },
      );
      restocked++;
    }
    await fillWaitingSheets(tx, ctx, waiting, `${inv.number ?? "a counter sale"} was voided`);
  }
  return { number: inv.number ?? "", restocked };
}

/**
 * After a job invoice is voided: a new draft with the voided invoice's lines, so the job can be
 * billed again. One open invoice per job and payer, so an existing draft or issued one blocks it.
 */
export async function reissueInvoice(tx: Tx, ctx: Actor, voidedId: string): Promise<{ id: string }> {
  const g = ctx.garage.id;
  const old = await lockInvoice(tx, ctx, voidedId);
  if (old.status !== "void") throw new InvoiceError("Only a voided invoice can be reissued.");
  if (!old.jobId) throw new InvoiceError("Counter sales aren't reissued. Create a new counter sale instead.");
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`invoice:${old.jobId}`}))`);
  const [open] = await tx
    .select({ id: invoice.id, status: invoice.status, number: invoice.number })
    .from(invoice)
    .where(and(eq(invoice.garageId, g), eq(invoice.jobId, old.jobId), eq(invoice.payer, old.payer), inArray(invoice.status, ["draft", "issued"])))
    .limit(1);
  if (open) throw new InvoiceError(open.status === "draft" ? "This job already has a draft invoice. Open it from the invoice list." : `This job is already billed on ${open.number}.`);

  const [c] = await tx.select({ name: customer.name }).from(customer).where(and(eq(customer.id, old.customerId), eq(customer.garageId, g)));
  const [row] = await tx
    .insert(invoice)
    .values({
      garageId: g,
      branchId: old.branchId,
      jobId: old.jobId,
      customerId: old.customerId,
      vehicleId: old.vehicleId,
      kind: old.kind,
      status: "draft",
      payer: old.payer,
      insurerId: old.insurerId,
      insurerOfficeId: old.insurerOfficeId,
      // The buyer's name on the invoice: the insurer's stays as it was billed.
      customerName: old.payer === "insurer" ? old.customerName : (c?.name ?? old.customerName),
      customerGstin: old.customerGstin,
      sellerGstin: old.sellerGstin,
      billingAddress: old.billingAddress,
      placeOfSupplyStateId: old.placeOfSupplyStateId,
      isInterState: old.isInterState,
      reverseCharge: old.reverseCharge,
      subtotal: old.subtotal,
      discount: old.discount,
      taxableAmount: old.taxableAmount,
      cgst: old.cgst,
      sgst: old.sgst,
      igst: old.igst,
      roundOff: old.roundOff,
      total: old.total,
      notes: old.notes,
      terms: old.terms,
    })
    .returning({ id: invoice.id });
  const id = row!.id;
  const lines = await tx.select().from(invoiceLine).where(eq(invoiceLine.invoiceId, old.id)).orderBy(asc(invoiceLine.sortOrder));
  if (lines.length) {
    await lockParts(tx, g, lines.map((l) => l.partId));
    await tx.insert(invoiceLine).values(
      lines.map((l) => ({
        invoiceId: id,
        kind: l.kind,
        garageServiceId: l.garageServiceId,
        partId: l.partId,
        description: l.description,
        hsnSac: l.hsnSac,
        quantity: l.quantity,
        unit: l.unit,
        unitPrice: l.unitPrice,
        discount: l.discount,
        taxableAmount: l.taxableAmount,
        taxRate: l.taxRate,
        cgst: l.cgst,
        sgst: l.sgst,
        igst: l.igst,
        total: l.total,
        sortOrder: l.sortOrder,
      })),
    );
  }
  await addJobEvent(tx, ctx, old.jobId, "invoice_redrafted", `New draft invoice from voided ${old.number}`, { invoiceId: id, voidedInvoiceId: old.id });
  await logActivity(tx, ctx, { action: "create", entityType: "invoice", entityId: id, summary: `Reissued ${old.number} as a new draft for ${old.payer === "insurer" ? old.customerName : (c?.name ?? old.customerName)}` });
  return { id };
}
