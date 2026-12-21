/**
 * E2E fixtures, run by scripts/e2e-server.mjs after the demo seed on the throwaway E2E
 * database only. Adds customers, each with one Maruti Suzuki Swift (so the seeded Swift parts
 * are compatible), for tests to check in. Registration numbers are random per run.
 *
 * Also a CarVolf Admin limited to the Garages area (e2e-admin@<owner domain>, password
 * SEED_OWNER_PASSWORD) for the console permission tests.
 *
 * Fixture n (1-based) is "E2E Customer n", registration RJ-14-EE-<base+n>; the list is
 * written to .data/e2e/fixtures.json for the tests.
 */
import { config } from "dotenv";
config({ path: [".env.local", ".env"], quiet: true });

const COUNT = 24;

async function main() {
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const { and, eq } = await import("drizzle-orm");
  const { db } = await import("@bms-carvolf/core/server/db");
  const s = await import("@bms-carvolf/database/schema");
  const { registrationKey } = await import("@bms-carvolf/core/lib/numbering");
  const { newQrToken } = await import("@bms-carvolf/core/features/vehicles/qr-token");

  if (!/:(\d+)\//.test(process.env.DATABASE_URL ?? "") || process.env.DATABASE_URL!.includes(":6006/")) {
    throw new Error("e2e-fixtures only runs against the E2E database.");
  }

  const [g] = await db.select({ id: s.garage.id }).from(s.garage).where(eq(s.garage.code, "CVG001"));
  if (!g) throw new Error("Run the demo seed first.");
  // The visit tests exercise all three optional steps, which new garages leave off.
  await db.insert(s.garageSetting).values({
    garageId: g.id,
    key: "workflow",
    value: { check_in: true, inspections: true, qc: true },
  });
  const [make] = await db.select({ id: s.vehicleMake.id }).from(s.vehicleMake).where(eq(s.vehicleMake.name, "Maruti Suzuki"));
  const [model] = await db.select({ id: s.vehicleModel.id }).from(s.vehicleModel).where(and(eq(s.vehicleModel.makeId, make!.id), eq(s.vehicleModel.name, "Swift")));
  const [variant] = await db.select({ id: s.vehicleVariant.id }).from(s.vehicleVariant).where(and(eq(s.vehicleVariant.modelId, model!.id), eq(s.vehicleVariant.name, "VXI")));

  const base = 1000 + Math.floor(Math.random() * 8000);
  const fixtures: { customer: string; phone: string; registration: string }[] = [];
  for (let n = 1; n <= COUNT; n++) {
    const registration = `RJ-14-EE-${base + n}`;
    const phone = `+9198290${String(10000 + n * 7).padStart(5, "0")}`;
    const name = `E2E Customer ${n}`;
    await db.transaction(async (tx) => {
      const [c] = await tx.insert(s.customer).values({ garageId: g.id, code: `E2E-${String(n).padStart(4, "0")}`, name, phone, email: `e2e${n}@example.test` }).returning({ id: s.customer.id });
      const [v] = await tx
        .insert(s.vehicle)
        .values({
          garageId: g.id,
          customerId: c!.id,
          variantId: variant?.id,
          make: "Maruti Suzuki",
          model: "Swift",
          variant: "VXI",
          registrationNo: registration,
          registrationKey: registrationKey(registration),
          year: 2021,
          fuel: "petrol",
          transmission: "manual",
          odometerKm: 42_000 + n * 100,
          qrToken: newQrToken(),
        })
        .returning({ id: s.vehicle.id });
      await tx.insert(s.vehicleOwnership).values({ garageId: g.id, vehicleId: v!.id, customerId: c!.id });
    });
    fixtures.push({ customer: name, phone, registration });
  }
  // CarVolf Admin with only the Garages area.
  const { auth } = await import("@bms-carvolf/core/server/auth/auth");
  const ctx = await auth.$context;
  const adminEmail = `e2e-admin@${process.env.SEED_OWNER_EMAIL!.split("@")[1]}`;
  const found = await ctx.internalAdapter.findUserByEmail(adminEmail);
  const adminId =
    found?.user.id ??
    (await (async () => {
      const u = await ctx.internalAdapter.createUser({ email: adminEmail, name: "E2E Garages Admin", emailVerified: true }, { method: "admin" });
      await ctx.internalAdapter.linkAccount({ userId: u.id, providerId: "credential", accountId: u.id, password: await ctx.password.hash(process.env.SEED_OWNER_PASSWORD!) });
      return u.id;
    })());
  await db.insert(s.platformAdmin).values({ userId: adminId, role: "admin", areas: ["garages"], status: "active" }).onConflictDoNothing();

  mkdirSync(".data/e2e", { recursive: true });
  writeFileSync(".data/e2e/fixtures.json", JSON.stringify(fixtures, null, 2));
  console.log(`E2E fixtures: ${COUNT} customers with vehicles`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
