"use server";
import { z } from "zod";
import { ASSIGNABLE_PRODUCT_KEYS, PRODUCT_KEYS } from "@bms-carvolf/config/products";
import { db } from "../../server/db";
import { assertCan, assertPlatform, ForbiddenError } from "../../server/auth/session";
import type { ActionResult } from "../../lib/action";
import { ProductError, setBranchProducts, setBusinessProduct } from "./service";

const businessInput = z.object({ garageId: z.uuid(), product: z.enum(ASSIGNABLE_PRODUCT_KEYS), enabled: z.boolean(), reason: z.string().trim().min(3).max(500) });
const branchInput = z.object({ branchId: z.uuid(), products: z.array(z.enum(PRODUCT_KEYS)).max(PRODUCT_KEYS.length).nullable() });

export async function changeBusinessProduct(raw: z.input<typeof businessInput>): Promise<ActionResult> {
  try {
    const ctx = await assertPlatform("features", { superAdmin: true });
    const parsed = businessInput.safeParse(raw);
    if (!parsed.success) return { ok: false, message: "Choose a product line and enter a reason of at least three characters." };
    await db.transaction((tx) => setBusinessProduct(tx, ctx, parsed.data));
    return { ok: true, data: undefined, message: "Product line updated." };
  } catch (e) {
    if (e instanceof ForbiddenError || e instanceof ProductError) return { ok: false, message: e.message };
    throw e;
  }
}
export async function changeBranchProducts(raw: z.input<typeof branchInput>): Promise<ActionResult> {
  try {
    const ctx = await assertCan("branches", "settings");
    const parsed = branchInput.safeParse(raw);
    if (!parsed.success) return { ok: false, message: "Choose valid branch product lines." };
    await db.transaction((tx) => setBranchProducts(tx, ctx, parsed.data));
    return { ok: true, data: undefined, message: "Branch product lines updated." };
  } catch (e) {
    if (e instanceof ForbiddenError || e instanceof ProductError) return { ok: false, message: e.message };
    throw e;
  }
}
