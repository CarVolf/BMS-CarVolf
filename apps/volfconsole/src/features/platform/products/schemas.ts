import { z } from "zod";
import { DEFAULT_PRODUCTS, isProductKey, PRODUCT_LINES_REMOVABLE, productDef, RELEASED_PRODUCTS, type ProductKey } from "@bms-carvolf/config/products";

/*
 * Product lines in the console: which lines a business has. Client-safe, shared by the Product
 * Lines tab, the Add Garage wizard and the server.
 */

export const productKeySchema = z
  .string()
  .refine((k) => isProductKey(k) && RELEASED_PRODUCTS.includes(k), "This product line isn't available.")
  .transform((k) => k as ProductKey);

export const setProductLineSchema = z.object({
  garageId: z.uuid(),
  productKey: productKeySchema,
  enabled: z.boolean(),
  reason: z.string().trim().min(3, "Enter why, for the garage's activity log.").max(300, "Keep the reason under 300 characters."),
});
export type SetProductLineInput = z.input<typeof setProductLineSchema>;
export type SetProductLineValues = z.output<typeof setProductLineSchema>;

/** Why no line can be taken away yet, shown beside the locked switches and returned by the server. */
export const REMOVAL_LOCKED = "Can't be switched off yet: the phone app would still show it.";

/**
 * Whether a new business can start with these lines: null, or what is wrong. Only a Super Admin
 * chooses anything but the defaults, as on the Product Lines tab.
 */
export function newGarageLinesError(chosen: readonly ProductKey[], superAdmin: boolean, removable = PRODUCT_LINES_REMOVABLE): string | null {
  if (chosen.length === 0) return "Choose at least one product line.";
  const missing = DEFAULT_PRODUCTS.filter((k) => !chosen.includes(k));
  if (missing.length && !removable) return `${missing.map((k) => productDef(k).label).join(" and ")} can't be left out yet: the phone app would still show it.`;
  const extra = chosen.filter((k) => !DEFAULT_PRODUCTS.includes(k));
  if ((missing.length || extra.length) && !superAdmin) return "Only a Super Admin can change the product lines.";
  return null;
}
