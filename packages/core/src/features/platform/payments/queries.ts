import "server-only";
import { and, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "../../../server/db";
import { garage, platformPayment, platformSetting, user } from "@bms-carvolf/database/schema";
import { requirePlatform } from "../../../server/auth/session";
import { historyByRegistration, type HistoryVisit } from "../../vehicles/history";
import { qrSvg } from "../../vehicles/qr";
import {
  acceptedMethods,
  isPaymentToken,
  PAYMENT_STATUSES,
  RECEIVING_ACCOUNT_KEY,
  parseReceivingAccount,
  upiLink,
  type HistoryPaymentDetails,
  type PlanPaymentDetails,
  type PlatformPaymentStatus,
  type ReceivingAccount,
} from "./schemas";
import { receivingAccount } from "./service";

/** Whether CarVolf has an account to be paid into. */
export async function acceptsPayments(): Promise<boolean> {
  return acceptedMethods(await receivingAccount()).length > 0;
}

// ---------- Public payment page ----------

export type PayPage = {
  code: string;
  status: PlatformPaymentStatus;
  description: string;
  amount: number;
  reference: string | null;
  reviewNote: string | null;
  reviewedAt: Date | null;
  /** Null once there is nothing to pay, or while CarVolf has no account set. */
  payTo: (ReceivingAccount & { upiUrl: string | null; upiQr: string | null }) | null;
  /** A confirmed service-history payment: the visits up to the day it was confirmed. */
  history: { registrationNo: string; visits: HistoryVisit[] } | null;
};

/** /pay/[token]. No session: the random token is the only key. Never returns the payer's name or phone. */
export async function getPayPage(token: string): Promise<PayPage | null> {
  if (!isPaymentToken(token)) return null;
  // tenant-scope: public page, read by its own random token
  const [p] = await db.select().from(platformPayment).where(eq(platformPayment.token, token));
  if (!p) return null;
  let payTo: PayPage["payTo"] = null;
  if (p.status === "awaiting" || p.status === "rejected") {
    const account = await receivingAccount();
    if (acceptedMethods(account).length) {
      const upiUrl = account.upiId ? upiLink({ upiId: account.upiId, payeeName: account.payeeName }, p) : null;
      payTo = { ...account, upiUrl, upiQr: upiUrl ? await qrSvg(upiUrl) : null };
    }
  }
  let history: PayPage["history"] = null;
  if (p.status === "confirmed" && p.purpose === "service_history") {
    const d = p.details as HistoryPaymentDetails;
    // What was bought is the history as of the payment, not the car's visits from then on.
    history = { registrationNo: d.registrationNo, visits: await historyByRegistration(d.registrationKey, undefined, p.reviewedAt ?? undefined) };
  }
  return { code: p.code, status: p.status, description: p.description, amount: p.amount, reference: p.reference, reviewNote: p.reviewNote, reviewedAt: p.reviewedAt, payTo, history };
}

// ---------- Plan requests ----------

export type PlanPayment = { status: PlatformPaymentStatus; amount: number; reference: string | null; code: string; token: string } & PlanPaymentDetails;

/** Payments made against plan requests, newest first: the garage's Plan Details, and Pending Approvals. */
export async function paymentsForPlanRequests(garageIds: string[], requestIds: string[]): Promise<PlanPayment[]> {
  if (!garageIds.length || !requestIds.length) return [];
  const rows = await db
    .select()
    .from(platformPayment)
    .where(
      and(
        inArray(platformPayment.garageId, garageIds),
        eq(platformPayment.purpose, "plan"),
        inArray(sql`${platformPayment.details}->>'requestId'`, requestIds),
        inArray(platformPayment.status, ["awaiting", "submitted", "confirmed", "rejected"]),
      ),
    )
    .orderBy(desc(platformPayment.createdAt));
  return rows.map((r) => ({ status: r.status, amount: r.amount, reference: r.reference, code: r.code, token: r.token, ...(r.details as PlanPaymentDetails) }));
}

// ---------- Console ----------

async function superAdminOnly() {
  const ctx = await requirePlatform();
  if (ctx.platform.role !== "super_admin") throw new Error("Payments are for Super Admins only.");
}

export async function receivingAccountForConsole() {
  await superAdminOnly();
  const [row] = await db
    .select({ value: platformSetting.value, updatedAt: platformSetting.updatedAt, updatedBy: user.name })
    .from(platformSetting)
    .leftJoin(user, eq(user.id, platformSetting.updatedBy))
    .where(eq(platformSetting.key, RECEIVING_ACCOUNT_KEY));
  const account = parseReceivingAccount(row?.value);
  return {
    account,
    updatedAt: row?.updatedAt ?? null,
    updatedBy: row?.updatedBy ?? null,
    upiQr: account.upiId ? await qrSvg(upiLink({ upiId: account.upiId, payeeName: account.payeeName })) : null,
  };
}

export async function paymentTotals() {
  await superAdminOnly();
  // tenant-scope: CarVolf's own takings, across every payer
  const rows = await db
    .select({ status: platformPayment.status, n: sql<number>`count(*)::int`, amount: sql<string>`sum(${platformPayment.amount})` })
    .from(platformPayment)
    .groupBy(platformPayment.status);
  // tenant-scope: CarVolf's own takings, across every payer
  const [month] = await db
    .select({ amount: sql<string>`coalesce(sum(${platformPayment.amount}), 0)` })
    .from(platformPayment)
    .where(and(eq(platformPayment.status, "confirmed"), sql`${platformPayment.reviewedAt} >= date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'`));
  const of = (s: PlatformPaymentStatus) => rows.find((r) => r.status === s);
  return {
    counts: Object.fromEntries(PAYMENT_STATUSES.map((s) => [s, of(s)?.n ?? 0])) as Record<PlatformPaymentStatus, number>,
    toConfirm: Number(of("submitted")?.amount ?? 0),
    notPaidYet: Number(of("awaiting")?.amount ?? 0),
    confirmed: Number(of("confirmed")?.amount ?? 0),
    confirmedThisMonth: Number(month?.amount ?? 0),
  };
}

export async function listPayments(status: PlatformPaymentStatus | "all", q: string | undefined, page: number, size: number) {
  await superAdminOnly();
  const conds: (SQL | undefined)[] = [status === "all" ? undefined : eq(platformPayment.status, status)];
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    conds.push(or(ilike(platformPayment.code, like), ilike(platformPayment.reference, like), ilike(platformPayment.payerName, like), ilike(platformPayment.payerPhone, like), ilike(platformPayment.description, like)));
  }
  const where = and(...conds);
  const [rows, [total]] = await Promise.all([
    // tenant-scope: CarVolf's own takings, across every payer
    db
      .select({
        id: platformPayment.id,
        code: platformPayment.code,
        token: platformPayment.token,
        payerType: platformPayment.payerType,
        payerName: platformPayment.payerName,
        payerPhone: platformPayment.payerPhone,
        garageId: platformPayment.garageId,
        garageCode: garage.code,
        description: platformPayment.description,
        amount: platformPayment.amount,
        status: platformPayment.status,
        method: platformPayment.method,
        reference: platformPayment.reference,
        paidTo: platformPayment.paidTo,
        reviewNote: platformPayment.reviewNote,
        reviewedBy: user.name,
        reviewedAt: platformPayment.reviewedAt,
        submittedAt: platformPayment.submittedAt,
        createdAt: platformPayment.createdAt,
      })
      .from(platformPayment)
      .leftJoin(garage, eq(garage.id, platformPayment.garageId))
      .leftJoin(user, eq(user.id, platformPayment.reviewedBy))
      .where(where)
      // Waiting ones oldest first (first come, first served); everything else newest first.
      .orderBy(status === "submitted" ? platformPayment.submittedAt : desc(platformPayment.createdAt), platformPayment.id)
      .limit(size)
      .offset((page - 1) * size),
    // tenant-scope: CarVolf's own takings, across every payer
    db.select({ n: sql<number>`count(*)::int` }).from(platformPayment).where(where),
  ]);
  // The same reference on two payments: one transfer claimed twice, or a typo.
  const refs = [...new Set(rows.filter((r) => r.status === "submitted").map((r) => r.reference!))];
  const twice = refs.length
    ? // tenant-scope: CarVolf's own takings, across every payer
      await db
        .select({ reference: platformPayment.reference })
        .from(platformPayment)
        .where(and(inArray(platformPayment.reference, refs), inArray(platformPayment.status, ["submitted", "confirmed"])))
        .groupBy(platformPayment.reference)
        .having(sql`count(*) > 1`)
    : [];
  const repeated = new Set(twice.map((t) => t.reference));
  return { rows: rows.map((r) => ({ ...r, repeated: r.status === "submitted" && repeated.has(r.reference) })), total: total?.n ?? 0 };
}
export type PaymentRow = Awaited<ReturnType<typeof listPayments>>["rows"][number];
