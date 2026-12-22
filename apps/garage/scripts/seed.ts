/**
 * Idempotent seed. Always loads master data (locations, vehicle master, service master,
 * plans). With SEED_DEMO_USERS=true outside production it also builds a demo garage with
 * one login per staff role and a CarVolf Super Admin, all using SEED_OWNER_PASSWORD.
 *
 * Usage: npm run db:seed   (reads .env.local / .env)
 */
import { config } from "dotenv";
config({ path: [".env.local", ".env"] });

import type { InventorySeed } from "./lib/masters";

async function main() {
  const { and, eq } = await import("drizzle-orm");
  const { db } = await import("@bms-carvolf/core/server/db");
  const s = await import("@bms-carvolf/database/schema");
  const { auth } = await import("@bms-carvolf/core/server/auth/auth");
  const { ROLE_TEMPLATES } = await import("@bms-carvolf/config/role-templates");
  const { DEFAULT_PRODUCTS } = await import("@bms-carvolf/config/products");
  const { loadMasters, loadSeedFile } = await import("./lib/masters");

  await loadMasters(db);
  const inventory = loadSeedFile<InventorySeed>("inventory.json");

  // ---------- Demo garage and logins (development only) ----------
  const demo = process.env.SEED_DEMO_USERS === "true" && process.env.NODE_ENV !== "production";
  const email = process.env.SEED_OWNER_EMAIL;
  const password = process.env.SEED_OWNER_PASSWORD;
  if (!demo) {
    console.log("Skipping demo garage (SEED_DEMO_USERS is not true or NODE_ENV=production).");
    process.exit(0);
  }
  if (!email || !password) throw new Error("Set SEED_OWNER_EMAIL and SEED_OWNER_PASSWORD");
  const domain = email.split("@")[1];

  const authCtx = await auth.$context;
  async function ensureUser(userEmail: string, userName: string) {
    const existing = await authCtx.internalAdapter.findUserByEmail(userEmail);
    if (existing) return existing.user.id;
    const created = await authCtx.internalAdapter.createUser({ email: userEmail, name: userName, emailVerified: true }, { method: "admin" });
    await authCtx.internalAdapter.linkAccount({
      userId: created.id,
      providerId: "credential",
      accountId: created.id,
      password: await authCtx.password.hash(password!),
    });
    return created.id;
  }

  // CarVolf Super Admin
  const superId = await ensureUser(`superadmin@${domain}`, "CarVolf Super Admin");
  await db.insert(s.platformAdmin).values({ userId: superId, role: "super_admin", status: "active" }).onConflictDoNothing();

  // Garage
  const [rj] = await db.select({ id: s.state.id }).from(s.state).where(eq(s.state.code, "RJ"));
  const [jaipur] = await db.select({ id: s.city.id }).from(s.city).where(and(eq(s.city.stateId, rj!.id), eq(s.city.name, "Jaipur")));
  await db
    .insert(s.garage)
    .values({ code: "CVG001", name: "CarVolf Demo Garage", legalName: "CarVolf Demo Garage Pvt Ltd", status: "active", requiresApproval: false, approvedAt: new Date(), gstin: "08ABCDE1234F1Z0", phone: "+919829012345", email: `garage@${domain}` })
    .onConflictDoNothing();
  const [g] = await db.select({ id: s.garage.id }).from(s.garage).where(eq(s.garage.code, "CVG001"));
  const garageId = g!.id;
  // Only when it has none, so running the seed again never switches a line back on.
  const productRows = await db.select({ key: s.garageProduct.productKey }).from(s.garageProduct).where(eq(s.garageProduct.garageId, garageId));
  if (productRows.length === 0) await db.insert(s.garageProduct).values(DEFAULT_PRODUCTS.map((productKey) => ({ garageId, productKey, updatedBy: superId })));

  await db
    .insert(s.branch)
    .values({ garageId, code: "MAIN", name: "Main Branch · Jaipur", isPrimary: true, gstin: "08ABCDE1234F1Z0", addressLine1: "12 Tonk Road", cityId: jaipur?.id, stateId: rj!.id, pincode: "302015", phone: "+919829012345", upiId: "carvolfdemo@upi" })
    .onConflictDoNothing();
  const [mainBranch] = await db.select({ id: s.branch.id }).from(s.branch).where(and(eq(s.branch.garageId, garageId), eq(s.branch.code, "MAIN")));

  await db
    .insert(s.bay)
    .values([
      { garageId, branchId: mainBranch!.id, name: "Bay 1", type: "flat" as const, sortOrder: 1 },
      { garageId, branchId: mainBranch!.id, name: "Lift 1", type: "hydraulic_lift" as const, sortOrder: 2 },
      { garageId, branchId: mainBranch!.id, name: "Lift 2", type: "hydraulic_lift" as const, sortOrder: 3 },
      { garageId, branchId: mainBranch!.id, name: "Detailing", type: "detailing" as const, sortOrder: 4 },
    ])
    .onConflictDoNothing();

  const [pro] = await db.select({ id: s.plan.id }).from(s.plan).where(eq(s.plan.code, "professional"));
  const [existingSub] = await db.select({ id: s.garageSubscription.id }).from(s.garageSubscription).where(eq(s.garageSubscription.garageId, garageId));
  if (!existingSub) {
    const now = new Date();
    await db.insert(s.garageSubscription).values({ garageId, planId: pro!.id, cycle: "yearly", status: "active", currentPeriodStart: now, currentPeriodEnd: new Date(now.getTime() + 365 * 864e5) });
  }

  await db
    .insert(s.role)
    .values(ROLE_TEMPLATES.map((t) => ({ garageId, key: t.key, name: t.name, description: t.description, isSystem: true, permissions: t.permissions })))
    .onConflictDoNothing();
  const roles = await db.select({ id: s.role.id, key: s.role.key }).from(s.role).where(eq(s.role.garageId, garageId));
  const roleId = (key: string) => roles.find((r) => r.key === key)!.id;

  const TEAM = [
    { key: "garage_admin", email, name: process.env.SEED_OWNER_NAME ?? "Test Owner", code: "EMP-0001", designation: "Owner" },
    { key: "manager", email: `manager@${domain}`, name: "Test General Manager", code: "EMP-0002", designation: "General Manager" },
    { key: "cco", email: `cco@${domain}`, name: "Test CCO", code: "EMP-0003", designation: "Customer Care Officer" },
    { key: "technician", email: `technician@${domain}`, name: "Test Technician", code: "EMP-0004", designation: "Sr. Engineer" },
    { key: "bodyshop_technician", email: `bodyshop@${domain}`, name: "Test Bodyshop Technician", code: "EMP-0005", designation: "Painter" },
    { key: "inventory_manager", email: `inventory@${domain}`, name: "Test Inventory Manager", code: "EMP-0006", designation: "Inventory Manager" },
  ];
  for (const m of TEAM) {
    const userId = await ensureUser(m.email, m.name);
    await db
      .insert(s.staff)
      .values({ garageId, userId, roleId: roleId(m.key), employeeCode: m.code, name: m.name, email: m.email, designation: m.designation, joiningDate: "2026-01-01" })
      .onConflictDoNothing();
    const [st] = await db.select({ id: s.staff.id }).from(s.staff).where(and(eq(s.staff.garageId, garageId), eq(s.staff.employeeCode, m.code)));
    await db.insert(s.staffBranch).values({ staffId: st!.id, branchId: mainBranch!.id, isHome: true }).onConflictDoNothing();
  }
  // A driver without a login (staff records don't need accounts).
  await db.insert(s.staff).values({ garageId, employeeCode: "EMP-0009", name: "Ramesh Kumar", phone: "+919811122233", designation: "Driver", isDriver: true }).onConflictDoNothing();

  // Garage service catalogue from the master.
  const masters = await db
    .select({ id: s.serviceMaster.id, name: s.serviceMaster.name, category: s.serviceCategory.name, price: s.serviceMaster.defaultPrice, minutes: s.serviceMaster.defaultMinutes, sac: s.serviceMaster.sacCode })
    .from(s.serviceMaster)
    .innerJoin(s.serviceCategory, eq(s.serviceMaster.categoryId, s.serviceCategory.id));
  await db
    .insert(s.garageService)
    .values(masters.map((m) => ({ garageId, serviceMasterId: m.id, name: m.name, category: m.category, sacCode: m.sac, price: m.price, minutes: m.minutes })))
    .onConflictDoNothing();

  // Default tax rates. Rates reflect GST after the Sept 2025 rationalisation; confirm with your CA.
  await db
    .insert(s.taxRate)
    .values([
      { garageId, category: "Labour & Service Charges", hsnSac: "998714", rate: 1800, isDefault: true },
      { garageId, category: "Spare Parts", hsnSac: "8708", rate: 1800 },
      { garageId, category: "Lubricants & Oils", hsnSac: "2710", rate: 1800 },
      { garageId, category: "Batteries", hsnSac: "8507", rate: 1800 },
      { garageId, category: "Tyres", hsnSac: "4011", rate: 1800 },
    ])
    .onConflictDoNothing();

  // Demo inventory: parts with compatibility, opening stock through the stock service, suppliers.
  const { adjustStock } = await import("@bms-carvolf/core/server/inventory/stock");
  const categoryRows = await db.select({ id: s.partCategoryMaster.id, name: s.partCategoryMaster.name }).from(s.partCategoryMaster);
  const brandRows = await db.select({ id: s.partBrandMaster.id, name: s.partBrandMaster.name }).from(s.partBrandMaster);
  const modelRows = await db.select({ id: s.vehicleModel.id, name: s.vehicleModel.name }).from(s.vehicleModel);
  let seededParts = 0;
  for (const p of inventory.parts) {
    const [existing] = await db.select({ id: s.part.id }).from(s.part).where(and(eq(s.part.garageId, garageId), eq(s.part.partNumber, p.no)));
    if (existing) continue;
    await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(s.part)
        .values({
          garageId,
          partNumber: p.no,
          name: p.name,
          type: "part",
          categoryId: categoryRows.find((c) => c.name === p.category)?.id,
          category: p.category,
          brandId: brandRows.find((b) => b.name === p.brand)?.id,
          brand: p.brand,
          unit: p.unit,
          hsnCode: p.hsn,
          taxRate: 1800,
          purchasePrice: p.buy * 100,
          sellingPrice: p.sell * 100,
          mrp: p.mrp * 100,
          reorderLevel: String(p.reorder),
          isUniversal: p.fits.length === 0,
        })
        .returning({ id: s.part.id });
      const fits = [...new Set(p.fits.flatMap((name) => modelRows.filter((m) => m.name === name).map((m) => m.id)))];
      if (fits.length) await tx.insert(s.partCompatibility).values(fits.map((vehicleModelId) => ({ partId: row!.id, vehicleModelId }))).onConflictDoNothing();
      if (p.qty > 0) {
        await adjustStock(tx, { garageId, branchId: mainBranch!.id, partId: row!.id }, { quantity: String(p.qty), reason: "opening", unitCost: p.buy * 100, note: "Opening stock (demo)" });
      } else {
        await tx.insert(s.stockLevel).values({ garageId, partId: row!.id, branchId: mainBranch!.id }).onConflictDoNothing();
      }
    });
    seededParts++;
  }
  for (const sup of inventory.suppliers) {
    const [existing] = await db.select({ id: s.supplier.id }).from(s.supplier).where(and(eq(s.supplier.garageId, garageId), eq(s.supplier.name, sup.name)));
    if (!existing) {
      await db.insert(s.supplier).values({ garageId, name: sup.name, type: sup.type, phone: sup.phone, contactPerson: sup.contact, paymentTermsDays: sup.terms, isDefault: sup.name === "Maharashtra Auto Parts" });
    }
  }
  console.log(`Demo inventory: ${seededParts} new parts, ${inventory.suppliers.length} suppliers`);

  console.log(`Demo garage CVG001 with ${TEAM.length} logins (${TEAM.map((t) => t.email.split("@")[0]).join(", ")}) + superadmin@${domain}`);
  console.log("Password for all demo logins: SEED_OWNER_PASSWORD in your env file.");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
