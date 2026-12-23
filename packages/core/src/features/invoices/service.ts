import "server-only";
import { withPanel } from "../../config/body-panels";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { branch, customer, garage, invoice, invoiceLine, job, state, workOrder, workOrderLine } from "@bms-carvolf/database/schema";
import { lockParts } from "../../server/inventory/stock";
import type { Tx } from "../../server/db/types";
import { logActivity } from "../../server/audit";
import type { GarageContext } from "../../server/auth/session";
import { documentTotals, lineAmounts } from "../../lib/money";
import { toMilli } from "../../lib/quantity";

/*
 * Invoice drafts. Phase 4 only creates the draft when QC passes; Phase 5 issues it (number from
 * the gap-free series, snapshots, payments). Runs in the caller's transaction.
 *
 * GST: the seller is the job's branch (its GSTIN, else the garage's). Place of supply is the
 * customer's GSTIN state, else the customer's address state, else the seller's state.
 * Inter-state (IGST) when place of supply and the seller's state differ.
 */

type Actor = Pick<GarageContext, "user" | "garage" | "staff">;

export class InvoiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvoiceError";
  }
}

async function stateIdForGstin(tx: Tx, gstin: string | null | undefined): Promise<string | null> {
  if (!gstin || !/^\d{2}/.test(gstin)) return null;
  const [row] = await tx.select({ id: state.id }).from(state).where(eq(state.gstCode, gstin.slice(0, 2)));
  return row?.id ?? null;
}

/** Place of supply and inter-state flag for a job (pure on the inputs; exported for tests). */
export function placeOfSupply(input: {
  sellerStateId: string | null;
  customerGstinStateId: string | null;
  customerStateId: string | null;
}): { placeOfSupplyStateId: string | null; isInterState: boolean } {
  const pos = input.customerGstinStateId ?? input.customerStateId ?? input.sellerStateId;
  return { placeOfSupplyStateId: pos, isInterState: !!pos && !!input.sellerStateId && pos !== input.sellerStateId };
}

/**
 * Create (or refresh) the job's draft invoice from its job card lines. One draft per job:
 * a second call replaces the draft's lines (e.g. QC passed again after a reopen). If the job
 * already has an issued invoice nothing changes and that invoice is returned. This is the customer's
 * invoice; an insurer's is made from its claim.
 */
export async function createDraftInvoiceFromWorkOrder(tx: Tx, ctx: Actor, workOrderId: string): Promise<{ id: string; created: boolean; total: number }> {
  const g = ctx.garage.id;
  const [wo] = await tx
    .select({ id: workOrder.id, number: workOrder.number, jobId: workOrder.jobId })
    .from(workOrder)
    .where(and(eq(workOrder.id, workOrderId), eq(workOrder.garageId, g)));
  if (!wo) throw new InvoiceError("This job card no longer exists.");

  const [j] = await tx
    .select({
      id: job.id,
      jobNumber: job.jobNumber,
      branchId: job.branchId,
      vehicleId: job.vehicleId,
      customerId: customer.id,
      customerName: customer.name,
      customerGstin: customer.gstin,
      customerStateId: customer.stateId,
      addressLine1: customer.addressLine1,
      addressLine2: customer.addressLine2,
      pincode: customer.pincode,
      branchGstin: branch.gstin,
      branchStateId: branch.stateId,
      garageGstin: garage.gstin,
    })
    .from(job)
    .innerJoin(customer, eq(customer.id, job.customerId))
    .innerJoin(branch, eq(branch.id, job.branchId))
    .innerJoin(garage, eq(garage.id, job.garageId))
    .where(and(eq(job.id, wo.jobId), eq(job.garageId, g)));
  if (!j) throw new InvoiceError("Job not found.");

  // One invoice per visit and payer: serialise on the job so two QC submissions can't both insert.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`invoice:${j.id}`}))`);
  const existing = await tx
    .select({ id: invoice.id, status: invoice.status, total: invoice.total })
    .from(invoice)
    .where(and(eq(invoice.garageId, g), eq(invoice.jobId, j.id), eq(invoice.payer, "customer"), inArray(invoice.status, ["draft", "issued"])));
  const issued = existing.find((i) => i.status === "issued");
  if (issued) return { id: issued.id, created: false, total: issued.total };
  const draft = existing.find((i) => i.status === "draft");

  const sellerGstin = j.branchGstin ?? j.garageGstin ?? null;
  const sellerStateId = (await stateIdForGstin(tx, sellerGstin)) ?? j.branchStateId ?? null;
  const { placeOfSupplyStateId, isInterState } = placeOfSupply({
    sellerStateId,
    customerGstinStateId: await stateIdForGstin(tx, j.customerGstin),
    customerStateId: j.customerStateId,
  });

  const lines = await tx.select().from(workOrderLine).where(eq(workOrderLine.workOrderId, wo.id)).orderBy(asc(workOrderLine.sortOrder));
  const asInput = (l: (typeof lines)[number]) => ({ quantity: toMilli(l.quantity) / 1000, unitPrice: l.unitPrice, discount: l.discount, taxRate: l.taxRate });
  const totals = documentTotals(lines.map(asInput), isInterState);
  const billingAddress = Object.fromEntries(
    Object.entries({ line1: j.addressLine1, line2: j.addressLine2, pincode: j.pincode }).filter((e): e is [string, string] => !!e[1]),
  );
  const header = {
    branchId: j.branchId,
    customerId: j.customerId,
    vehicleId: j.vehicleId,
    customerName: j.customerName,
    customerGstin: j.customerGstin,
    sellerGstin,
    billingAddress: Object.keys(billingAddress).length ? billingAddress : null,
    placeOfSupplyStateId,
    isInterState,
    subtotal: totals.subtotal,
    discount: totals.discount,
    taxableAmount: totals.taxableAmount,
    cgst: totals.cgst,
    sgst: totals.sgst,
    igst: totals.igst,
    roundOff: totals.roundOff,
    total: totals.total,
  };

  let invoiceId: string;
  if (draft) {
    invoiceId = draft.id;
    await tx.update(invoice).set({ ...header, updatedAt: sql`now()` }).where(eq(invoice.id, draft.id));
    await tx.delete(invoiceLine).where(eq(invoiceLine.invoiceId, draft.id));
  } else {
    const [row] = await tx
      .insert(invoice)
      .values({ garageId: g, jobId: j.id, kind: "tax_invoice", status: "draft", ...header })
      .returning({ id: invoice.id });
    invoiceId = row!.id;
  }
  if (lines.length) {
    await lockParts(tx, g, lines.map((l) => l.partId));
    await tx.insert(invoiceLine).values(
      lines.map((l, i) => {
        const a = lineAmounts(asInput(l), isInterState);
        return {
          invoiceId,
          kind: l.kind,
          garageServiceId: l.garageServiceId,
          partId: l.partId,
          // The customer sees why the part is ₹0. Kept inside the invoice form's 200 characters.
          description: l.underWarranty ? `${l.description.slice(0, 189)} (Warranty)` : withPanel(l.description, l.panel),
          hsnSac: l.hsnSac,
          quantity: l.quantity,
          unit: l.unit,
          unitPrice: l.unitPrice,
          discount: l.discount,
          taxableAmount: a.taxableAmount,
          taxRate: l.taxRate,
          cgst: a.cgst,
          sgst: a.sgst,
          igst: a.igst,
          total: a.total,
          sortOrder: i,
        };
      }),
    );
  }
  await logActivity(tx, ctx, {
    action: draft ? "update" : "create",
    entityType: "invoice",
    entityId: invoiceId,
    summary: draft ? `Refreshed the draft invoice for ${j.jobNumber} from ${wo.number}` : `Drafted an invoice for ${j.jobNumber} from ${wo.number}`,
  });
  return { id: invoiceId, created: !draft, total: totals.total };
}
