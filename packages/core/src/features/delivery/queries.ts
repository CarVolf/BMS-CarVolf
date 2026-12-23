import "server-only";
import { and, asc, count, desc, eq, ilike, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { byLastActivity } from "../jobs/last-activity";
import { db } from "../../server/db";
import { customer, delivery, gatePass, invoice, job, jobEvent, payment, paymentAllocation, staff, user, vehicle, workOrder, workOrderLine } from "@bms-carvolf/database/schema";
import { PAYMENT_METHODS } from "../payments/service";
import type { GarageContext } from "../../server/auth/session";
import { offsetOf, type ListParams } from "../../lib/list-params";
import { billClearedSql, mainInvoice } from "./release";
import { getJobSummary, getJobTimeline } from "../jobs/queries";
import { billStateOf, type BillState, type DeliveryStatus, type DeliveryTab } from "./schemas";
import { letterhead } from "../../server/documents/letterhead";

/*
 * Delivery reads. The caller has already passed requireModule("delivery"); every query filters
 * by the garage from that context. Lists cover the active branch; a delivery opens only when
 * its branch is one the person can see. Scan tokens and OTP hashes never leave this module
 * except the token for the server-rendered QR on the printed pass.
 */

type Ctx = Pick<GarageContext, "garage" | "branch" | "branches">;

export const DELIVERY_SORT = ["job", "ready"] as const;

/** When the visit last reached Ready for Delivery (from the timeline). */
const readyAtSql = sql<Date | null>`(select max(${jobEvent.createdAt}) from ${jobEvent} where ${jobEvent.jobId} = ${job.id} and ${jobEvent.type} = 'stage_changed' and ${jobEvent.data}->>'to' = 'ready_for_delivery')`;

/**
 * At Ready for Delivery with the bill cleared: the vehicles Delivery works on. Until then a
 * completed vehicle is held under Payments (Awaiting Payment).
 */
const releasable = and(eq(job.stage, "ready_for_delivery"), billClearedSql);

function tabWhere(tab: DeliveryTab): SQL | undefined {
  switch (tab) {
    case "ready":
      return and(releasable, or(isNull(delivery.id), eq(delivery.status, "ready")));
    case "gate_pass_issued":
      return and(releasable, eq(delivery.status, "gate_pass_issued"));
    default:
      // All = everything this page works on: ready and gate pass issued (delivered is under Completed Jobs).
      return releasable;
  }
}

export type DeliveryRow = {
  jobId: string;
  jobNumber: string;
  customerName: string;
  vehicle: string;
  registrationNo: string;
  woNumber: string | null;
  bill: BillState;
  balance: number | null;
  status: DeliveryStatus;
  gatePassNumber: string | null;
  readyAt: string | null;
  deliveredAt: string | null;
};

export async function listDeliveries(ctx: Ctx, params: ListParams, tab: DeliveryTab) {
  const g = ctx.garage.id;
  const q = params.q?.trim();
  const like = q ? `%${q}%` : null;
  const search = like
    ? or(
        ilike(job.jobNumber, like),
        ilike(customer.name, like),
        ilike(vehicle.registrationNo, like),
        ilike(vehicle.registrationKey, `%${q!.replace(/[^a-z0-9]/gi, "").toUpperCase()}%`),
        ilike(sql`${vehicle.make} || ' ' || ${vehicle.model}`, like),
        sql`exists (select 1 from ${workOrder} where ${workOrder.jobId} = ${job.id} and ${workOrder.garageId} = ${g} and ${workOrder.number} ilike ${like})`,
        sql`exists (select 1 from ${gatePass} where ${gatePass.deliveryId} = ${delivery.id} and ${gatePass.garageId} = ${g} and ${gatePass.number} ilike ${like})`,
      )
    : undefined;
  const scope = and(eq(job.garageId, g), eq(job.branchId, ctx.branch.id));
  const where = and(scope, tabWhere(tab), search);
  const sortCol = params.sort?.field === "job" ? job.jobNumber : readyAtSql;
  const order = params.sort ? (params.sort.dir === "desc" ? sql`${sortCol} desc nulls last` : sql`${sortCol} asc nulls last`) : byLastActivity(sql`coalesce(${delivery.updatedAt}, "job"."updated_at")`);

  const from = () =>
    db
      .select({
        jobId: job.id,
        jobNumber: job.jobNumber,
        customerName: customer.name,
        make: vehicle.make,
        model: vehicle.model,
        registrationNo: vehicle.registrationNo,
        deliveryId: delivery.id,
        status: delivery.status,
        deliveredAt: delivery.deliveredAt,
        readyAt: readyAtSql,
      })
      .from(job)
      .innerJoin(customer, eq(customer.id, job.customerId))
      .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
      .leftJoin(delivery, and(eq(delivery.jobId, job.id), eq(delivery.garageId, g)));

  const [rows, [{ total }], counts] = await Promise.all([
    from().where(where).orderBy(order, desc(job.id)).limit(params.size).offset(offsetOf(params)),
    // job.customer_id / vehicle_id are NOT NULL foreign keys: those joins only matter to the search.
    search
      ? db
          .select({ total: count() })
          .from(job)
          .innerJoin(customer, eq(customer.id, job.customerId))
          .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
          .leftJoin(delivery, and(eq(delivery.jobId, job.id), eq(delivery.garageId, g)))
          .where(where)
      : db.select({ total: count() }).from(job).leftJoin(delivery, and(eq(delivery.jobId, job.id), eq(delivery.garageId, g))).where(where),
    db
      .select({
        ready: sql<number>`count(*) filter (where ${job.stage} = 'ready_for_delivery' and (${delivery.id} is null or ${delivery.status} = 'ready'))::int`,
        issued: sql<number>`count(*) filter (where ${job.stage} = 'ready_for_delivery' and ${delivery.status} = 'gate_pass_issued')::int`,
      })
      .from(job)
      .leftJoin(delivery, and(eq(delivery.jobId, job.id), eq(delivery.garageId, g)))
      .where(and(scope, releasable)),
  ]);

  const jobIds = rows.map((r) => r.jobId);
  const deliveryIds = rows.map((r) => r.deliveryId).filter((v): v is string => !!v);
  const [invoices, sheets, passes] = jobIds.length
    ? await Promise.all([
        db
          .select({ jobId: invoice.jobId, payer: invoice.payer, status: invoice.status, paymentStatus: invoice.paymentStatus, payLater: invoice.payLater, total: invoice.total, amountPaid: invoice.amountPaid, createdAt: invoice.createdAt })
          .from(invoice)
          .where(and(eq(invoice.garageId, g), inArray(invoice.jobId, jobIds), ne(invoice.status, "void")))
          .orderBy(sql`(${invoice.status} = 'issued') desc`, desc(invoice.createdAt)),
        db
          .select({ jobId: workOrder.jobId, number: workOrder.number })
          .from(workOrder)
          .where(and(eq(workOrder.garageId, g), inArray(workOrder.jobId, jobIds)))
          .orderBy(desc(workOrder.createdAt)),
        deliveryIds.length
          ? db
              .select({ deliveryId: gatePass.deliveryId, number: gatePass.number })
              .from(gatePass)
              .where(and(eq(gatePass.garageId, g), inArray(gatePass.deliveryId, deliveryIds), isNull(gatePass.revokedAt)))
              .orderBy(desc(gatePass.createdAt))
          : Promise.resolve([] as { deliveryId: string; number: string }[]),
      ])
    : [[], [], []];
  const firstBy = <T, K>(list: T[], key: (t: T) => K) => {
    const m = new Map<K, T>();
    for (const item of list) if (!m.has(key(item))) m.set(key(item), item);
    return m;
  };
  const woByJob = firstBy(sheets, (w) => w.jobId);
  const gpByDelivery = firstBy(passes, (p) => p.deliveryId);

  return {
    total,
    counts: { ready: counts[0]?.ready ?? 0, gate_pass_issued: counts[0]?.issued ?? 0 },
    rows: rows.map((r): DeliveryRow => {
      const inv = mainInvoice(invoices.filter((i) => i.jobId === r.jobId));
      return {
        jobId: r.jobId,
        jobNumber: r.jobNumber,
        customerName: r.customerName,
        vehicle: `${r.make} ${r.model}`,
        registrationNo: r.registrationNo,
        woNumber: woByJob.get(r.jobId)?.number ?? null,
        bill: billStateOf(inv),
        balance: inv && inv.status === "issued" ? inv.total - inv.amountPaid : null,
        status: r.status ?? "ready",
        gatePassNumber: r.deliveryId ? (gpByDelivery.get(r.deliveryId)?.number ?? null) : null,
        readyAt: r.readyAt ? new Date(r.readyAt).toISOString() : null,
        deliveredAt: r.deliveredAt ? new Date(r.deliveredAt).toISOString() : null,
      };
    }),
  };
}

export type GatePassView = {
  id: string;
  number: string;
  receiverName: string;
  receiverPhone: string;
  relation: (typeof gatePass.relation.enumValues)[number];
  /** Null when no ID was recorded (it's optional). */
  idProofType: (typeof gatePass.idProofType.enumValues)[number] | null;
  idProofLast4: string | null;
  odometerOut: number | null;
  remarks: string | null;
  otpExpiresAt: Date;
  otpAttempts: number;
  verifiedAt: Date | null;
  verifiedMethod: "scan" | "otp" | null;
  revokedAt: Date | null;
  createdAt: Date;
  issuedBy: string | null;
};

const passColumns = {
  id: gatePass.id,
  number: gatePass.number,
  receiverName: gatePass.receiverName,
  receiverPhone: gatePass.receiverPhone,
  relation: gatePass.relation,
  idProofType: gatePass.idProofType,
  idProofLast4: gatePass.idProofLast4,
  odometerOut: gatePass.odometerOut,
  remarks: gatePass.remarks,
  otpExpiresAt: gatePass.otpExpiresAt,
  otpAttempts: gatePass.otpAttempts,
  verifiedAt: gatePass.verifiedAt,
  verifiedMethod: gatePass.verifiedMethod,
  revokedAt: gatePass.revokedAt,
  createdAt: gatePass.createdAt,
  issuedBy: user.name,
};

/** Everything the delivery detail page shows. Null when missing or on a branch the person can't see. */
export async function getDeliveryDetail(ctx: Ctx, jobId: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobId)) return null;
  const g = ctx.garage.id;
  const summary = await getJobSummary(g, jobId);
  if (!summary || !ctx.branches.some((b) => b.id === summary.branchId)) return null;

  const [[d], invRows, [wo], timeline, [ready]] = await Promise.all([
    db.select().from(delivery).where(and(eq(delivery.jobId, jobId), eq(delivery.garageId, g))),
    db
      .select()
      .from(invoice)
      .where(and(eq(invoice.garageId, g), eq(invoice.jobId, jobId), ne(invoice.status, "void")))
      .orderBy(sql`(${invoice.status} = 'issued') desc`, desc(invoice.createdAt)),
    db
      .select({ id: workOrder.id, number: workOrder.number, status: workOrder.status, completedAt: workOrder.completedAt, engineer: staff.name })
      .from(workOrder)
      .leftJoin(staff, eq(staff.id, workOrder.engineerStaffId))
      .where(and(eq(workOrder.garageId, g), eq(workOrder.jobId, jobId)))
      .orderBy(desc(workOrder.createdAt))
      .limit(1),
    getJobTimeline(g, jobId),
    db
      .select({ at: sql<Date | null>`max(${jobEvent.createdAt})` })
      .from(jobEvent)
      .where(and(eq(jobEvent.garageId, g), eq(jobEvent.jobId, jobId), eq(jobEvent.type, "stage_changed"), sql`${jobEvent.data}->>'to' = 'ready_for_delivery'`)),
  ]);
  const passes: GatePassView[] = d
    ? await db
        .select(passColumns)
        .from(gatePass)
        .leftJoin(user, eq(user.id, gatePass.issuedBy))
        .where(and(eq(gatePass.garageId, g), eq(gatePass.deliveryId, d.id)))
        .orderBy(desc(gatePass.createdAt))
    : [];
  const current = passes.find((p) => !p.revokedAt) ?? null;
  const inv = mainInvoice(invRows);
  const [services, payments] = await Promise.all([
    wo
      ? db
          .select({ description: workOrderLine.description })
          .from(workOrderLine)
          .where(and(eq(workOrderLine.workOrderId, wo.id), eq(workOrderLine.kind, "service")))
          .orderBy(asc(workOrderLine.sortOrder))
      : [],
    inv
      ? db
          .select({ id: payment.id, receiptNumber: payment.receiptNumber, method: payment.method, receivedAt: payment.receivedAt, amount: paymentAllocation.amount })
          .from(paymentAllocation)
          .innerJoin(payment, eq(payment.id, paymentAllocation.paymentId))
          .where(and(eq(paymentAllocation.invoiceId, inv.id), eq(payment.garageId, g), eq(payment.status, "received")))
          .orderBy(asc(payment.receivedAt))
      : [],
  ]);

  return {
    job: summary,
    delivery: d ?? null,
    invoice: inv,
    workOrder: wo ?? null,
    services: services.map((r) => r.description),
    payments: payments.map((p) => ({ ...p, methodLabel: PAYMENT_METHODS[p.method] })),
    passes,
    current,
    timeline,
    readyAt: ready?.at ? new Date(ready.at) : null,
  };
}
export type DeliveryDetail = NonNullable<Awaited<ReturnType<typeof getDeliveryDetail>>>;

export type GateLookup = {
  passId: string;
  number: string;
  jobId: string;
  jobNumber: string;
  vehicle: string;
  registrationNo: string;
  colour: string | null;
  customerName: string;
  receiverName: string;
  receiverPhone: string;
  relation: GatePassView["relation"];
  idProofType: GatePassView["idProofType"];
  idProofLast4: string | null;
  issuedAt: Date;
  otpExpiresAt: Date;
  otpAttempts: number;
  state: "active" | "used" | "revoked" | "not_ready";
  verifiedAt: Date | null;
};

async function gateLookup(ctx: Ctx, where: SQL): Promise<GateLookup | null> {
  const g = ctx.garage.id;
  const [r] = await db
    .select({
      passId: gatePass.id,
      number: gatePass.number,
      jobId: job.id,
      jobNumber: job.jobNumber,
      stage: job.stage,
      make: vehicle.make,
      model: vehicle.model,
      registrationNo: vehicle.registrationNo,
      colour: vehicle.colour,
      customerName: customer.name,
      receiverName: gatePass.receiverName,
      receiverPhone: gatePass.receiverPhone,
      relation: gatePass.relation,
      idProofType: gatePass.idProofType,
      idProofLast4: gatePass.idProofLast4,
      issuedAt: gatePass.createdAt,
      otpExpiresAt: gatePass.otpExpiresAt,
      otpAttempts: gatePass.otpAttempts,
      verifiedAt: gatePass.verifiedAt,
      revokedAt: gatePass.revokedAt,
    })
    .from(gatePass)
    .innerJoin(delivery, eq(delivery.id, gatePass.deliveryId))
    .innerJoin(job, eq(job.id, delivery.jobId))
    .innerJoin(vehicle, eq(vehicle.id, job.vehicleId))
    .innerJoin(customer, eq(customer.id, job.customerId))
    .where(and(eq(gatePass.garageId, g), eq(job.garageId, g), where))
    .orderBy(asc(gatePass.revokedAt))
    .limit(1);
  if (!r) return null;
  return {
    passId: r.passId,
    number: r.number,
    jobId: r.jobId,
    jobNumber: r.jobNumber,
    vehicle: `${r.make} ${r.model}`,
    registrationNo: r.registrationNo,
    colour: r.colour,
    customerName: r.customerName,
    receiverName: r.receiverName,
    receiverPhone: r.receiverPhone,
    relation: r.relation,
    idProofType: r.idProofType,
    idProofLast4: r.idProofLast4,
    issuedAt: r.issuedAt,
    otpExpiresAt: r.otpExpiresAt,
    otpAttempts: r.otpAttempts,
    verifiedAt: r.verifiedAt,
    state: r.verifiedAt ? "used" : r.revokedAt ? "revoked" : r.stage !== "ready_for_delivery" ? "not_ready" : "active",
  };
}

/** The pass a scanned QR points at (any branch of the garage: the gate may serve several). */
export function findGatePassByToken(ctx: Ctx, token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return Promise.resolve(null);
  return gateLookup(ctx, eq(gatePass.scanToken, token));
}

export function findGatePassByNumber(ctx: Ctx, number: string) {
  const n = number.trim().toUpperCase();
  if (!n || n.length > 30) return Promise.resolve(null);
  return gateLookup(ctx, eq(sql`upper(${gatePass.number})`, n));
}

/** The current (or delivered) pass with letterhead and QR target, for the 4×6 print. */
export async function getGatePassForPrint(ctx: Ctx, jobId: string) {
  const detail = await getDeliveryDetail(ctx, jobId);
  if (!detail?.delivery || !detail.current) return null;
  const g = ctx.garage.id;
  const [[secret], lh] = await Promise.all([
    db.select({ scanToken: gatePass.scanToken }).from(gatePass).where(and(eq(gatePass.id, detail.current.id), eq(gatePass.garageId, g))),
    letterhead(g, detail.job.branchId),
  ]);
  if (!secret) return null;
  return { ...detail, pass: detail.current, scanToken: secret.scanToken, letterhead: lh };
}
