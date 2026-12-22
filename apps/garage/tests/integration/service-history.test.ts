import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, inArray } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { newQrToken } from "@bms-carvolf/core/features/vehicles/qr-token";

/*
 * Cross-garage service history (docs/security/rbac-permission-matrix.md → Cross-garage service
 * history): one registration at two garages, read from the vehicle page of one of them and from
 * the public QR page.
 */
const url = process.env.TEST_DATABASE_URL;

const auth = vi.hoisted(() => ({ garageId: "" }));
vi.mock("@bms-carvolf/core/server/auth/session", () => ({
  requireModule: async () => ({ garage: { id: auth.garageId } }),
}));

describe.skipIf(!url)("service history across garages (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const reg = `MH 12 SH ${stamp.slice(-4)}`;
  const key = reg.replace(/\W/g, "");
  const garages: string[] = [];
  const vehicles: Record<string, string> = {};
  const tokens: string[] = [];
  let h: typeof import("@bms-carvolf/core/features/vehicles/history");

  async function addGarage(name: string, n: number) {
    const [g] = await db.insert(schema.garage).values({ code: `SH${stamp.slice(-4)}${n}`, name, status: "active", requiresApproval: false }).returning({ id: schema.garage.id });
    const [b] = await db.insert(schema.branch).values({ garageId: g!.id, code: "B1", name: "Baner" }).returning({ id: schema.branch.id });
    const [c] = await db.insert(schema.customer).values({ garageId: g!.id, code: "CU-0001", name: "Ravi Sharma", phone: "+919829012345" }).returning({ id: schema.customer.id });
    const qrToken = newQrToken();
    tokens.push(qrToken);
    const [v] = await db
      .insert(schema.vehicle)
      .values({ garageId: g!.id, customerId: c!.id, make: "Maruti", model: "Swift VXi", registrationNo: reg, registrationKey: key, qrToken })
      .returning({ id: schema.vehicle.id });
    garages.push(g!.id);
    vehicles[name] = v!.id;
    return { garageId: g!.id, branchId: b!.id, customerId: c!.id, vehicleId: v!.id };
  }

  async function addVisit(
    at: { garageId: string; branchId: string; customerId: string; vehicleId: string },
    o: { n: number; day: string; stage?: "delivered" | "cancelled"; odometer?: number; part?: string },
  ) {
    const [j] = await db
      .insert(schema.job)
      .values({ garageId: at.garageId, branchId: at.branchId, jobNumber: `SH${stamp}_${o.n}`, customerId: at.customerId, vehicleId: at.vehicleId, stage: o.stage ?? "delivered", complaint: "Noise from front", odometerIn: o.odometer ?? null, checkedInAt: new Date(o.day) })
      .returning({ id: schema.job.id });
    const [wo] = await db.insert(schema.workOrder).values({ garageId: at.garageId, jobId: j!.id, number: `WO-SH${stamp}-${o.n}`, status: "delivered" }).returning({ id: schema.workOrder.id });
    await db.insert(schema.workOrderLine).values([
      { workOrderId: wo!.id, kind: "service", description: "General service", unitPrice: 2500_00, taxableAmount: 2500_00, total: 2500_00, sortOrder: 0 },
      ...(o.part ? [{ workOrderId: wo!.id, kind: "part" as const, description: o.part, quantity: "3.5", unit: "ltr", unitPrice: 450_00, taxableAmount: 450_00, total: 1575_00, sortOrder: 1 }] : []),
    ]);
  }

  beforeAll(async () => {
    h = await import("@bms-carvolf/core/features/vehicles/history");
    const a = await addGarage(`Shree Motors ${stamp}`, 1);
    const b = await addGarage(`Wakad Auto ${stamp}`, 2);
    await addVisit(a, { n: 1, day: "2026-01-10T05:00:00Z", odometer: 20_000, part: "Engine oil 5W-30" });
    await addVisit(b, { n: 2, day: "2026-06-10T05:00:00Z", odometer: 30_000, part: "Brake pads — front" });
    await addVisit(b, { n: 3, day: "2026-09-10T05:00:00Z", stage: "cancelled" });
    await addVisit(a, { n: 4, day: "2026-11-10T05:00:00Z", odometer: 40_000 });
  });

  afterAll(async () => {
    if (garages.length) {
      await db.delete(schema.job).where(inArray(schema.job.garageId, garages));
      await db.delete(schema.garage).where(inArray(schema.garage.id, garages));
    }
    await pool.end();
  });

  it("lists every garage's visits on the registration, newest first, without cancelled ones or amounts", async () => {
    const visits = await h.historyByRegistration(key);
    expect(visits.map((v) => v.jobNumber)).toEqual([`SH${stamp}_4`, `SH${stamp}_2`, `SH${stamp}_1`]);
    expect(visits[1]).toMatchObject({ garageName: `Wakad Auto ${stamp}`, odometerIn: 30_000, services: ["General service"], parts: [{ description: "Brake pads — front", quantity: "3.500", unit: "ltr" }] });
    expect(JSON.stringify(visits)).not.toMatch(/2500|1575|Ravi|9829012345/);
  });

  it("marks the reader's own garage and refuses another garage's vehicle id", async () => {
    auth.garageId = garages[0]!;
    const visits = await h.getVehicleServiceHistory(vehicles[`Shree Motors ${stamp}`]!);
    expect(visits!.map((v) => v.isOwnGarage)).toEqual([true, false, true]);
    expect(await h.getVehicleServiceHistory(vehicles[`Wakad Auto ${stamp}`]!)).toBeNull();
  });

  it("shows the QR scanner only the last visit at any garage, without parts, and counts the rest", async () => {
    // Garage 2's sticker: the last visit is garage 1's, the cancelled visit isn't counted.
    const v = await h.getPublicVehicle(tokens[1]!);
    expect(v).toMatchObject({ garageName: `Wakad Auto ${stamp}`, registrationNo: reg, earlierVisits: 2 });
    expect(v!.lastVisit).toEqual({ garageName: `Shree Motors ${stamp}`, jobNumber: `SH${stamp}_4`, checkedInAt: new Date("2026-11-10T05:00:00Z"), odometerIn: 40_000, complaint: "Noise from front", services: ["General service"] });
    expect(JSON.stringify(v)).not.toMatch(/Brake pads|Engine oil|registrationKey|2500|Ravi|9829012345/);
    expect(await h.getPublicVehicle("not-a-stored-token-xx")).toBeNull();
  });

  it("leaves out a deleted vehicle's visits", async () => {
    await db.update(schema.vehicle).set({ deletedAt: new Date() }).where(eq(schema.vehicle.id, vehicles[`Wakad Auto ${stamp}`]!));
    expect((await h.historyByRegistration(key)).map((v) => v.jobNumber)).toEqual([`SH${stamp}_4`, `SH${stamp}_1`]);
    expect(await h.countVisitsByRegistration(key)).toBe(2);
  });
});
