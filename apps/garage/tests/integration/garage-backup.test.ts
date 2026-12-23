import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq, sql } from "drizzle-orm";
import { Pool } from "pg";
import { createSupplierReturn, type ReturnActor } from "@bms-carvolf/core/features/inventory/supplier-returns/service";
import * as schema from "@bms-carvolf/database/schema";

import { applyReturnCredit, postSupplierBill, recordSupplierPayment, saveSupplierBill } from "@bms-carvolf/core/features/inventory/supplier-bills/service";

const url = process.env.TEST_DATABASE_URL;
process.env.BACKUP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const { createBackup, readGarageRows } = await import("@bms-carvolf/core/server/backup/create");
const { openBackupFor, previewRestore, restoreBackup, RestoreError } = await import("@bms-carvolf/core/server/backup/restore");
const { BackupFileError, readManifest } = await import("@bms-carvolf/core/server/backup/format");
const { backupPlan } = await import("@bms-carvolf/core/server/backup/tables");
const { adjustStock } = await import("@bms-carvolf/core/server/inventory/stock");

describe.skipIf(!url)("garage backup and restore (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 4 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `bak-owner-${stamp}`;
  const goneUserId = `bak-gone-${stamp}`;
  const garages: string[] = [];

  type Fixture = { garageId: string; code: string; branchId: string; customerId: string; partId: string; invoiceId: string };
  let a: Fixture;
  let b: Fixture;

  async function fixture(prefix: string): Promise<Fixture> {
    const code = `${prefix}${stamp}`;
    const [g] = await db.insert(schema.garage).values({ code, name: `${prefix} Motors` }).returning();
    garages.push(g!.id);
    const garageId = g!.id;
    // These tests count stock (Track Inventory on; garages default to off).
    await db.insert(schema.garageSetting).values({ garageId, key: "inventory", value: { trackQuantity: true } });
    const [br] = await db.insert(schema.branch).values({ garageId, code: "B1", name: "Main Branch" }).returning();
    const [c] = await db.insert(schema.customer).values({ garageId, code: "CU-0001", name: "Ravi Sharma", phone: "+919829012345", createdBy: goneUserId }).returning();
    await db.insert(schema.vehicle).values({ garageId, customerId: c!.id, make: "Maruti", model: "Swift VXi", registrationNo: "MH 12 AB 3456", registrationKey: `MH12AB${prefix}${stamp}`, qrToken: `qr-${prefix}-${stamp}` });
    const [p] = await db.insert(schema.part).values({ garageId, partNumber: "EO-5W30", name: "Engine Oil 5W-30", unit: "litre", sellingPrice: 520_00 }).returning();
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId: br!.id, partId: p!.id }, { quantity: "10.125", reason: "opening" }));
    // Bought and sent back: the return points at its supplier, its part and the ledger row it came in on.
    const [sup] = await db.insert(schema.supplier).values({ garageId, name: "City Spares" }).returning();
    await db.transaction((tx) => adjustStock(tx, { garageId, branchId: br!.id, partId: p!.id }, { quantity: "1", reason: "purchase_receipt", unitCost: 400_00, refType: "supplier", refId: sup!.id }));
    const [receipt] = await db.select().from(schema.stockMovement).where(and(eq(schema.stockMovement.garageId, garageId), eq(schema.stockMovement.refType, "supplier")));
    const who = { user: { id: userId, name: "Owner", email: `${userId}@example.test` }, garage: { id: garageId, name: g!.name, code, status: "active" }, staff: null, branches: [{ id: br!.id, name: "Main Branch", code: "B1", isPrimary: true, products: ["inventory"] }] } as unknown as ReturnActor;
    const ret = await db.transaction((tx) => createSupplierReturn(tx, who, { source: { kind: "part_in", id: receipt!.id }, reason: "damaged", note: undefined, lines: [{ lineId: receipt!.id, quantity: "1" }] }));
    // Billed for it, part paid and part settled by that return.
    const bill = await db.transaction((tx) => saveSupplierBill(tx, who, null, { supplierId: sup!.id, branchId: br!.id, supplierBillNo: "CS/77", billDate: "2026-11-01", interState: false, lines: [{ stockMovementId: receipt!.id, description: "Engine Oil 5W-30", quantity: "1", unitCost: 400_00, taxRate: 0 }] }));
    await db.transaction((tx) => postSupplierBill(tx, who, bill.id));
    await db.transaction((tx) => recordSupplierPayment(tx, who, { supplierId: sup!.id, method: "cash", amount: 150_00, paidOn: "2026-11-02", allocations: [{ billId: bill.id, amount: 150_00 }] }));
    await db.transaction((tx) => applyReturnCredit(tx, who, { returnId: ret.id, billId: bill.id, amount: 100_00 }));
    // On the road to a second branch when the backup is made.
    const [far] = await db.insert(schema.branch).values({ garageId, code: "B2", name: "Second Branch" }).returning();
    const [move] = await db.insert(schema.stockTransfer).values({ garageId, number: "ST-0001", fromBranchId: br!.id, toBranchId: far!.id, status: "sent" }).returning();
    await db.insert(schema.stockTransferLine).values({ garageId, transferId: move!.id, partId: p!.id, quantity: "2", received: "0.5" });
    const [inv] = await db
      .insert(schema.invoice)
      .values({ garageId, branchId: br!.id, customerId: c!.id, customerName: "Ravi Sharma", taxableAmount: 123_456_789_01, subtotal: 123_456_789_01, total: 123_456_789_01 })
      .returning();
    await db.insert(schema.invoiceLine).values({ invoiceId: inv!.id, kind: "labour", description: "Brake pads — front", unitPrice: 123_456_789_01, taxableAmount: 123_456_789_01, total: 123_456_789_01 });
    await db.insert(schema.garageSetting).values([
      { garageId, key: "documents", value: { invoiceTerms: "Goods once sold are not taken back." } },
      { garageId, key: "backup", value: { frequency: "daily" } },
    ]);
    await db.insert(schema.documentSequence).values({ garageId, kind: "invoice", period: "2026-27", nextValue: 5 });
    return { garageId, code, branchId: br!.id, customerId: c!.id, partId: p!.id, invoiceId: inv!.id };
  }

  const actor = (f: Fixture) => ({
    user: { id: userId, name: "Owner", email: `${userId}@example.test` },
    garage: { id: f.garageId, name: "Motors", code: f.code, status: "active" },
    staff: { id: "00000000-0000-7000-8000-000000000000", name: "Owner", roleKey: "garage_admin", roleName: "Garage Admin" },
  });

  /** The garage's restorable rows as sorted JSON, for comparing before and after. */
  async function snapshot(garageId: string) {
    const { rows } = await readGarageRows(db, garageId);
    const restorable = new Set(backupPlan().filter((t) => t.mode === "restore").map((t) => t.name));
    const out: Record<string, string[]> = {};
    for (const [t, list] of rows) if (restorable.has(t) && t !== "document_sequence") out[t] = [...list].sort();
    return out;
  }

  beforeAll(async () => {
    await db.insert(schema.user).values([
      { id: userId, name: "Owner", email: `${userId}@example.test` },
      { id: goneUserId, name: "Former Advisor", email: `${goneUserId}@example.test` },
    ]);
    a = await fixture("BKA");
    b = await fixture("BKB");
  });

  afterAll(async () => {
    for (const garageId of garages) {
      for (const t of ["payment", "invoice", "supplier_payment", "supplier_credit_allocation", "supplier_bill", "supplier_return", "stock_transfer", "stock_movement", "vehicle", "customer"]) await db.execute(sql.raw(`delete from "${t}" where garage_id = '${garageId}'`));
      await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    }
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await db.delete(schema.user).where(eq(schema.user.id, goneUserId));
    await pool.end();
  });

  it("restores a garage to exactly what the backup held, without touching another garage", async () => {
    const before = await snapshot(a.garageId);
    const otherBefore = await snapshot(b.garageId);
    const backup = await createBackup({ garageId: a.garageId, kind: "manual", userId });
    expect(backup.rowCounts.invoice).toBe(1);
    expect(backup.rowCounts.supplier_return_line).toBe(1);
    for (const t of ["supplier_bill", "supplier_bill_line", "supplier_payment", "supplier_payment_allocation", "supplier_credit_allocation"]) expect(backup.rowCounts[t]).toBe(1);
    expect(backup.rowCounts.stock_transfer_line).toBe(1);
    expect(backup.rowCounts.garage_subscription).toBeUndefined();

    // Changes after the backup: a renamed customer, more stock, a new customer, a later invoice number, a new schedule.
    await db.update(schema.customer).set({ name: "Ravi S." }).where(eq(schema.customer.id, a.customerId));
    await db.transaction((tx) => adjustStock(tx, { garageId: a.garageId, branchId: a.branchId, partId: a.partId }, { quantity: "2", reason: "purchase_receipt" }));
    await db.insert(schema.customer).values({ garageId: a.garageId, code: "CU-0002", name: "Priya Mehta", phone: "+919829054321" });
    await db.update(schema.documentSequence).set({ nextValue: 9 }).where(eq(schema.documentSequence.garageId, a.garageId));
    await db.update(schema.garageSetting).set({ value: { frequency: "weekly" } }).where(and(eq(schema.garageSetting.garageId, a.garageId), eq(schema.garageSetting.key, "backup")));
    // The user who created the customer is removed: the link is cleared, the customer stays.
    await db.delete(schema.user).where(eq(schema.user.id, goneUserId));

    const opened = openBackupFor(a.garageId, backup.file);
    const preview = await previewRestore(a.garageId, opened);
    expect(preview.tables.find((t) => t.name === "customer")).toMatchObject({ inBackup: 1, now: 2 });

    const safety = await createBackup({ garageId: a.garageId, kind: "pre_restore", userId });
    const result = await restoreBackup({ garageId: a.garageId, opened, backupId: backup.id, safetyBackupId: safety.id, actor: actor(a) });
    expect(result.restored.customer).toBe(1);
    expect(result.skipped).toEqual({});

    const after = await snapshot(a.garageId);
    const expected = {
      ...before,
      // The removed user's link is cleared; the schedule is kept as the garage set it after the backup.
      customer: before.customer!.map((r) => r.replace(`"created_by": "${goneUserId}"`, `"created_by": null`)),
      garage_setting: before.garage_setting!.map((r) => r.replace(`{"frequency": "daily"}`, `{"frequency": "weekly"}`)).sort(),
    };
    expect(after).toEqual(expected);
    expect(after.supplier_return_line![0]).not.toContain(`"stock_movement_id": null`);
    // Garage B is as it was (its customer lost the removed user's link through ON DELETE SET NULL, not the restore).
    const otherAfter = await snapshot(b.garageId);
    expect(otherAfter).toEqual({ ...otherBefore, customer: otherBefore.customer!.map((r) => r.replace(`"created_by": "${goneUserId}"`, `"created_by": null`)) });

    // Exact quantities and money, untouched by JavaScript numbers.
    const [level] = await db.select().from(schema.stockLevel).where(eq(schema.stockLevel.partId, a.partId));
    expect(level!.onHand).toBe("10.125");
    const [inv] = await db.select({ total: schema.invoice.total }).from(schema.invoice).where(eq(schema.invoice.id, a.invoiceId));
    expect(inv!.total).toBe(123_456_789_01);
    // Numbers never go backwards; the schedule is the garage's current one.
    const [seq] = await db.select().from(schema.documentSequence).where(eq(schema.documentSequence.garageId, a.garageId));
    expect(seq!.nextValue).toBe(9);
    const [setting] = await db.select().from(schema.garageSetting).where(and(eq(schema.garageSetting.garageId, a.garageId), eq(schema.garageSetting.key, "backup")));
    expect(setting!.value).toEqual({ frequency: "weekly" });
    // The restore is in the activity log.
    const logs = await db.select().from(schema.activityLog).where(and(eq(schema.activityLog.garageId, a.garageId), eq(schema.activityLog.action, "restore")));
    expect(logs).toHaveLength(1);
  });

  it("restores the safety backup to undo a restore", async () => {
    const [safety] = await db
      .select()
      .from(schema.garageBackup)
      .where(and(eq(schema.garageBackup.garageId, a.garageId), eq(schema.garageBackup.kind, "pre_restore")));
    const opened = openBackupFor(a.garageId, safety!.data!);
    const again = await createBackup({ garageId: a.garageId, kind: "pre_restore", userId });
    await restoreBackup({ garageId: a.garageId, opened, backupId: safety!.id, safetyBackupId: again.id, actor: actor(a) });
    const names = (await db.select({ name: schema.customer.name }).from(schema.customer).where(eq(schema.customer.garageId, a.garageId))).map((r) => r.name).sort();
    expect(names).toEqual(["Priya Mehta", "Ravi S."]);
    const [level] = await db.select().from(schema.stockLevel).where(eq(schema.stockLevel.partId, a.partId));
    expect(level!.onHand).toBe("12.125");
  });

  it("refuses another garage's backup", async () => {
    const backup = await createBackup({ garageId: b.garageId, kind: "manual", userId });
    expect(() => openBackupFor(a.garageId, backup.file)).toThrow(BackupFileError);
  });

  it("refuses a file that was changed after it was made", async () => {
    const backup = await createBackup({ garageId: b.garageId, kind: "manual", userId });
    const tampered = Buffer.from(backup.file);
    tampered[tampered.length - 5] = tampered[tampered.length - 5]! ^ 0xff;
    expect(() => openBackupFor(b.garageId, tampered)).toThrow(/damaged or was changed/);

    // Editing the readable manifest (say, pointing it at another garage) breaks it too.
    const { manifest, payload } = readManifest(backup.file);
    const forged = Buffer.from(JSON.stringify({ ...manifest, garageName: "Forged" }), "utf8");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(forged.length);
    expect(() => openBackupFor(b.garageId, Buffer.concat([Buffer.from("CVBAK\n"), len, forged, payload]))).toThrow(/damaged or was changed/);
  });

  it("refuses a backup made by a newer version of the app", async () => {
    const backup = await createBackup({ garageId: b.garageId, kind: "manual", userId });
    const { manifest, payload } = readManifest(backup.file);
    const newer = Buffer.from(JSON.stringify({ ...manifest, format: 99 }), "utf8");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(newer.length);
    expect(() => openBackupFor(b.garageId, Buffer.concat([Buffer.from("CVBAK\n"), len, newer, payload]))).toThrow(/newer version/);
  });

  it("leaves everything as it was when the backup's stock doesn't add up", async () => {
    const backup = await createBackup({ garageId: b.garageId, kind: "manual", userId });
    const opened = openBackupFor(b.garageId, backup.file);
    // Corrupt the snapshot in memory: a level that no movement explains.
    opened.rows.set("stock_level", opened.rows.get("stock_level")!.map((r) => r.replace(/"on_hand": [0-9.]+/, `"on_hand": 99`)));
    const before = await snapshot(b.garageId);
    const safety = await createBackup({ garageId: b.garageId, kind: "pre_restore", userId });
    await expect(restoreBackup({ garageId: b.garageId, opened, backupId: backup.id, safetyBackupId: safety.id, actor: actor(b) })).rejects.toBeInstanceOf(RestoreError);
    expect(await snapshot(b.garageId)).toEqual(before);
  });
});
