import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { and, eq } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { checkInVehicle, type ServiceActor } from "@bms-carvolf/core/features/jobs/service";
import { setBusinessProduct } from "@bms-carvolf/core/features/products/service";
import type { PlatformContext } from "@bms-carvolf/core/server/auth/session";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("jobs by product line (integration)", () => {
  const pool = new Pool({ connectionString: url, max: 1 });
  const db = drizzle(pool, { schema, casing: "snake_case" });
  const stamp = Date.now().toString().slice(-8);
  const userId = `job-lines-${stamp}`;
  const user = { id: userId, name: "Asha Verma", email: `${userId}@example.test` };
  let garageId = "";
  let main = "";
  let second = "";
  let customerId = "";
  let vehicleId = "";
  let n = 0;
  const actor = () => ({ user, garage: { id: garageId, name: "Lines", code: `JL${stamp}`, status: "active" }, staff: { id: "", name: "Asha", roleKey: "garage_admin", roleName: "Garage Admin" } }) as unknown as ServiceActor;
  const checkIn = (branchId: string) =>
    db.transaction((tx) => checkInVehicle(tx, actor(), { branchId, customerId, vehicleId, source: "walk_in", complaint: "Wash", odometerIn: 1200, allowSecondOpenJob: true }));
  const insert = (productKey: string, branchId = main) => db.insert(schema.job).values({ garageId, branchId, customerId, vehicleId, jobNumber: `JL-${++n}`, productKey }).returning({ id: schema.job.id });
  const line = (productKey: string, enabled: boolean) =>
    db.insert(schema.garageProduct).values({ garageId, productKey, enabled }).onConflictDoUpdate({ target: [schema.garageProduct.garageId, schema.garageProduct.productKey], set: { enabled } });
  /** The database's own message is on the driver error under Drizzle's. */
  const refused = (p: Promise<unknown>) => expect(p.then(() => "written", (e: { cause?: { message?: string } }) => e.cause?.message)).resolves;

  beforeAll(async () => {
    await db.insert(schema.user).values(user);
    const [g] = await db.insert(schema.garage).values({ code: `JL${stamp}`, name: "Lines" }).returning();
    garageId = g!.id;
    const [a, b] = await db.insert(schema.branch).values([{ garageId, code: "MAIN", name: "Baner" }, { garageId, code: "T2", name: "Wakad" }]).returning();
    main = a!.id;
    second = b!.id;
    const [c] = await db.insert(schema.customer).values({ garageId, code: "C1", name: "Ravi Sharma", phone: "+919829012345" }).returning();
    customerId = c!.id;
    const [v] = await db.insert(schema.vehicle).values({ garageId, customerId, make: "Maruti", model: "Swift VXi", registrationNo: "MH 12 JL 0001", registrationKey: "MH12JL0001", qrToken: `jl-${stamp}` }).returning();
    vehicleId = v!.id;
  });

  afterAll(async () => {
    await db.delete(schema.job).where(eq(schema.job.garageId, garageId));
    await db.delete(schema.garage).where(eq(schema.garage.id, garageId));
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await pool.end();
  });

  it("records Garage on a job in a garage like today's", async () => {
    const r = await checkIn(main);
    const [j] = await db.select({ line: schema.job.productKey }).from(schema.job).where(eq(schema.job.id, r.id));
    expect(j!.line).toBe("garage");
  });

  it("refuses a detailing job until the garage has the line, then holds it to that line", async () => {
    await refused(insert("detailing")).toBe("Product line is disabled");
    await line("detailing", true);
    const [d] = await insert("detailing");
    await db.update(schema.job).set({ complaint: "Ceramic coating" }).where(eq(schema.job.id, d!.id));
    await line("detailing", false);
    await refused(db.update(schema.job).set({ complaint: "Changed" }).where(eq(schema.job.id, d!.id))).toBe("Product line is disabled");
    await insert("garage"); // the other line isn't affected
  });

  it("holds a job to the lines of its own branch", async () => {
    await line("detailing", true);
    await db.update(schema.branch).set({ inheritProducts: false }).where(eq(schema.branch.id, second));
    await db.insert(schema.branchProduct).values({ garageId, branchId: second, productKey: "detailing" });
    await insert("detailing", second);
    await refused(insert("garage", second)).toBe("Product line is disabled for this branch");
  });

  it("accepts only known job lines", async () => {
    await expect(insert("inventory")).rejects.toThrow();
    await expect(insert("used_cars")).rejects.toThrow();
  });

  it("says so, before the database does, when the branch takes no jobs", async () => {
    await db.delete(schema.branchProduct).where(eq(schema.branchProduct.branchId, second));
    await db.insert(schema.branchProduct).values({ garageId, branchId: second, productKey: "inventory" });
    await expect(checkIn(second)).rejects.toThrow("This branch doesn't take job cards");
  });

  it("turning Garage off looks only at Garage jobs", async () => {
    const ctx = { user, platform: { role: "super_admin", areas: ["features"] } } as unknown as PlatformContext;
    const off = () => db.transaction((tx) => setBusinessProduct(tx, ctx, { garageId, product: "garage", enabled: false, reason: "Detailing only" }));
    await expect(off()).rejects.toThrow("records");
    await db.delete(schema.job).where(and(eq(schema.job.garageId, garageId), eq(schema.job.productKey, "garage")));
    await off(); // detailing jobs remain and don't block it
    expect((await db.select().from(schema.job).where(eq(schema.job.garageId, garageId))).length).toBeGreaterThan(0);
  });
});
