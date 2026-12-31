"use server";
import { z } from "zod";
import { ASSIGNABLE_PRODUCT_KEYS } from "@bms-carvolf/config/products";
import { db } from "@/server/db";
import { assertPlatform, ForbiddenError } from "@/server/auth/session";
import type { ActionResult } from "@bms-carvolf/core/lib/action";
import { ProductError, setBusinessProduct } from "@bms-carvolf/core/features/products/service";

const businessInput = z.object({ garageId: z.uuid(), product: z.enum(ASSIGNABLE_PRODUCT_KEYS), enabled: z.boolean(), reason: z.string().trim().min(3).max(500) });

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
