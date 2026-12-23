import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "../db";
import { customer, estimate, estimateLine, invoice, invoiceLine, job, payment, paymentAllocation, vehicle, workOrder } from "@bms-carvolf/database/schema";
import { letterhead } from "../documents/letterhead";
import { getAlertSettings } from "../../features/settings/settings-store";
import type { AlertEvent } from "../../features/settings/settings-schemas";
import { withPanel } from "../../config/body-panels";
import { PAYMENT_METHODS } from "../../features/payments/service";
import { formatQty } from "../../lib/quantity";
import { formatMobile } from "../../lib/validation";
import { sendEmail } from "./send";
import { documentEmail, jobUpdateEmail, ratingRequestEmail, type GarageSender, type JobEvent } from "./templates";
import type { SendResult } from "./send";

/*
 * Emails to car owners: estimate sent, invoice issued, payment received, vehicle checked in and
 * vehicle ready. Each one:
 *   - goes only if the garage has Email ticked for that event (Settings → Alerts; garages
 *     without their own choices use Console Settings → Alerts) and the customer has an email;
 *   - is sent after the change is saved (callers use next/server `after`), so it never slows
 *     or undoes the counter's work;
 *   - never throws: a failure is logged and the work carries on.
 * Every query is scoped by the garage id the caller passes from its own context.
 */

async function allowed(garageId: string, event: AlertEvent) {
  return (await getAlertSettings(garageId)).events[event].email;
}

async function senderFor(garageId: string, branchId: string): Promise<GarageSender> {
  const lh = await letterhead(garageId, branchId);
  const i = lh.issuer;
  // Email apps don't show SVG; without a PNG/JPG icon the garage's name is shown instead.
  const icon = i.logoUrl && !/\.svg(\?|$)/i.test(i.logoUrl) ? i.logoUrl : null;
  return { name: i.name, iconUrl: icon, address: i.address, phone: i.phone ? formatMobile(i.phone) : null, email: i.email };
}

const vehicleLabel = (v: { make: string | null; model: string | null; registrationNo: string | null } | null | undefined) =>
  v?.registrationNo ? `${[v.make, v.model].filter(Boolean).join(" ")} · ${v.registrationNo}`.trim() : "vehicle";

async function guard(tag: string, work: () => Promise<void>) {
  try {
    await work();
  } catch (err) {
    console.error(`[email] ${tag} failed`, err);
  }
}

/** Estimate sent to the customer. */
export function emailEstimate(garageId: string, estimateId: string) {
  return guard("estimate", async () => {
    if (!(await allowed(garageId, "estimate_sent"))) return;
    const [row] = await db
      .select({ e: estimate, branchId: job.branchId, name: customer.name, email: customer.email, make: vehicle.make, model: vehicle.model, registrationNo: vehicle.registrationNo })
      .from(estimate)
      .innerJoin(job, eq(job.id, estimate.jobId))
      .innerJoin(customer, eq(customer.id, job.customerId))
      .leftJoin(vehicle, eq(vehicle.id, job.vehicleId))
      .where(and(eq(estimate.id, estimateId), eq(estimate.garageId, garageId)));
    if (!row?.email) return;
    const lines = await db.select().from(estimateLine).where(eq(estimateLine.estimateId, estimateId)).orderBy(asc(estimateLine.sortOrder));
    const sender = await senderFor(garageId, row.branchId);
    const e = row.e;
    const mail = documentEmail(sender, {
      kind: "estimate",
      customerName: row.name,
      number: e.number,
      vehicle: vehicleLabel(row),
      date: e.sentAt ?? e.createdAt,
      until: e.validUntil,
      lines: lines.map((l) => ({ description: withPanel(l.description, l.panel), quantity: formatQty(l.quantity, l.unit), amountPaise: l.total })),
      totals: [
        { label: "Subtotal", paise: e.subtotal },
        ...(e.discount ? [{ label: "Discount", paise: -e.discount }] : []),
        { label: "GST", paise: e.taxTotal },
        { label: "Total", paise: e.total, strong: true },
      ],
    });
    await sendEmail({ ...mail, to: row.email, fromName: `${sender.name} via CarVolf`, replyTo: sender.email, tag: "estimate" });
  });
}

/** Tax invoice issued. */
export function emailInvoice(garageId: string, invoiceId: string) {
  return guard("invoice", async () => {
    if (!(await allowed(garageId, "invoice_raised"))) return;
    const [row] = await db
      .select({ inv: invoice, name: customer.name, email: customer.email, make: vehicle.make, model: vehicle.model, registrationNo: vehicle.registrationNo })
      .from(invoice)
      .innerJoin(customer, eq(customer.id, invoice.customerId))
      .leftJoin(vehicle, eq(vehicle.id, invoice.vehicleId))
      .where(and(eq(invoice.id, invoiceId), eq(invoice.garageId, garageId)));
    // An insurer's invoice is about this customer's car but isn't theirs to pay or to see.
    if (!row?.email || !row.inv.number || row.inv.status !== "issued" || row.inv.payer !== "customer") return;
    const lines = await db.select().from(invoiceLine).where(eq(invoiceLine.invoiceId, invoiceId)).orderBy(asc(invoiceLine.sortOrder));
    const sender = await senderFor(garageId, row.inv.branchId);
    const i = row.inv;
    const gst = i.cgst + i.sgst + i.igst;
    const mail = documentEmail(sender, {
      kind: "invoice",
      customerName: row.name,
      number: i.number!,
      vehicle: vehicleLabel(row),
      date: i.issuedAt ?? i.createdAt,
      until: i.dueDate,
      balancePaise: i.total - i.amountPaid,
      lines: lines.map((l) => ({ description: l.description, quantity: formatQty(l.quantity, l.unit), amountPaise: l.total })),
      totals: [
        { label: "Subtotal", paise: i.subtotal },
        ...(i.discount ? [{ label: "Discount", paise: -i.discount }] : []),
        ...(gst ? [{ label: "GST", paise: gst }] : []),
        ...(i.roundOff ? [{ label: "Round Off", paise: i.roundOff }] : []),
        { label: "Total", paise: i.total, strong: true },
      ],
    });
    await sendEmail({ ...mail, to: row.email, fromName: `${sender.name} via CarVolf`, replyTo: sender.email, tag: "invoice" });
  });
}

/** Payment received: the receipt, listing the invoices it paid. */
export function emailReceipt(garageId: string, paymentId: string) {
  return guard("receipt", async () => {
    if (!(await allowed(garageId, "payment_received"))) return;
    const [row] = await db
      .select({ p: payment, name: customer.name, email: customer.email })
      .from(payment)
      .innerJoin(customer, eq(customer.id, payment.customerId))
      .where(and(eq(payment.id, paymentId), eq(payment.garageId, garageId)));
    if (!row?.email) return;
    const paid = await db
      .select({ amount: paymentAllocation.amount, number: invoice.number, total: invoice.total, amountPaid: invoice.amountPaid, vehicleId: invoice.vehicleId })
      .from(paymentAllocation)
      .innerJoin(invoice, and(eq(invoice.id, paymentAllocation.invoiceId), eq(invoice.garageId, garageId)))
      .where(eq(paymentAllocation.paymentId, paymentId));
    const vehicleIds = [...new Set(paid.map((x) => x.vehicleId).filter((v): v is string => Boolean(v)))];
    const vehicles = vehicleIds.length
      ? await db.select({ make: vehicle.make, model: vehicle.model, registrationNo: vehicle.registrationNo }).from(vehicle).where(and(inArray(vehicle.id, vehicleIds), eq(vehicle.garageId, garageId)))
      : [];
    const sender = await senderFor(garageId, row.p.branchId);
    const p = row.p;
    const mail = documentEmail(sender, {
      kind: "receipt",
      customerName: row.name,
      number: p.receiptNumber,
      vehicle: vehicles.length === 1 ? vehicleLabel(vehicles[0]) : "vehicle",
      date: p.receivedAt,
      method: PAYMENT_METHODS[p.method],
      balancePaise: paid.reduce((s, x) => s + (x.total - x.amountPaid), 0),
      lines: paid.map((x) => ({ description: `Invoice ${x.number ?? ""}`.trim(), quantity: "", amountPaise: x.amount })),
      totals: [{ label: "Amount Received", paise: p.amount, strong: true }],
    });
    await sendEmail({ ...mail, to: row.email, fromName: `${sender.name} via CarVolf`, replyTo: sender.email, tag: "receipt" });
  });
}

const JOB_EVENT_ALERT: Record<Extract<JobEvent, "checked_in" | "ready_for_delivery">, AlertEvent> = {
  checked_in: "vehicle_checked_in",
  ready_for_delivery: "vehicle_ready",
};

/**
 * Vehicle checked in, or ready for pickup. Pass the job, or a job card (`workOrderId`) after
 * work-complete and QC: "ready" goes only once the visit really is ready for delivery.
 */
export function emailJobUpdate(garageId: string, event: "checked_in" | "ready_for_delivery", ref: { jobId: string } | { workOrderId: string }) {
  return guard(`job_${event}`, async () => {
    if (!(await allowed(garageId, JOB_EVENT_ALERT[event]))) return;
    let jobId = "jobId" in ref ? ref.jobId : null;
    let expected: Date | null = null;
    if ("workOrderId" in ref) {
      const [wo] = await db.select({ jobId: workOrder.jobId, expected: workOrder.expectedDeliveryAt }).from(workOrder).where(and(eq(workOrder.id, ref.workOrderId), eq(workOrder.garageId, garageId)));
      jobId = wo?.jobId ?? null;
      expected = wo?.expected ?? null;
    }
    if (!jobId) return;
    const [row] = await db
      .select({ j: job, name: customer.name, email: customer.email, make: vehicle.make, model: vehicle.model, registrationNo: vehicle.registrationNo })
      .from(job)
      .innerJoin(customer, eq(customer.id, job.customerId))
      .leftJoin(vehicle, eq(vehicle.id, job.vehicleId))
      .where(and(eq(job.id, jobId), eq(job.garageId, garageId)));
    if (!row?.email) return;
    if (event === "ready_for_delivery" && row.j.stage !== "ready_for_delivery") return;
    if (event === "checked_in" && !expected) {
      const [wo] = await db.select({ expected: workOrder.expectedDeliveryAt }).from(workOrder).where(and(eq(workOrder.jobId, jobId), eq(workOrder.garageId, garageId)));
      expected = wo?.expected ?? null;
    }
    const sender = await senderFor(garageId, row.j.branchId);
    const when = (d: Date) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(d);
    const mail = jobUpdateEmail(sender, {
      event,
      customerName: row.name,
      vehicle: vehicleLabel(row),
      jobNumber: row.j.jobNumber,
      rows: [
        ...(event === "checked_in" && row.j.odometerIn != null ? ([["Odometer", `${row.j.odometerIn.toLocaleString("en-IN")} km`]] as [string, string][]) : []),
        ...(event === "checked_in" && expected ? ([["Expected By", when(expected)]] as [string, string][]) : []),
      ],
      note: event === "checked_in" && row.j.complaint ? `Work requested:\n${row.j.complaint}` : null,
    });
    await sendEmail({ ...mail, to: row.email, fromName: `${sender.name} via CarVolf`, replyTo: sender.email, tag: `job_${event}` });
  });
}

/**
 * Completed Jobs → Email: the thank-you with the rating link, sent when the counter asks (not
 * gated by Alerts). Sent now, not after the response, so the person sees whether it went.
 */
export async function emailRatingRequest(
  garageId: string,
  p: { branchId: string; to: string; customerName: string; vehicle: { make: string | null; model: string | null; registrationNo: string | null }; jobNumber: string; url: string },
): Promise<SendResult> {
  const sender = await senderFor(garageId, p.branchId);
  const mail = ratingRequestEmail(sender, { customerName: p.customerName, vehicle: vehicleLabel(p.vehicle), jobNumber: p.jobNumber, url: p.url });
  return sendEmail({ ...mail, to: p.to, fromName: `${sender.name} via CarVolf`, replyTo: sender.email, tag: "rating_request" });
}
