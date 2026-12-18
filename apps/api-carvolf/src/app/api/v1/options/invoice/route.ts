import { getInventorySettings } from "@bms-carvolf/core/features/settings/settings-store";
import { apiRoute, ok } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { can } from "@bms-carvolf/authorization/access";
import { invoiceFormOptions } from "@bms-carvolf/core/features/invoices/queries";
import { getDocumentSettings } from "@bms-carvolf/core/features/settings/settings-store";

/**
 * GET /api/v1/options/invoice: what Create Counter Sale offers at the chosen branch: active services
 * and parts (pre-tax prices, stock available), the states for place of supply with the branch's own
 * as the default, the garage's default terms, and whether the person may issue (invoices/edit).
 */
export const GET = apiRoute(async () => {
  // View first: the query's own guard (requireModule) would redirect, not refuse.
  await assertCan("invoices", "view");
  const ctx = await assertCan("invoices", "create");
  const [options, settings] = await Promise.all([invoiceFormOptions(ctx.branch.id), getDocumentSettings(ctx.garage.id)]);
  return ok({
    services: options.services.filter((s) => s.isActive).map((s) => ({ id: s.id, name: s.name, category: s.category, sacCode: s.sacCode, unitPrice: s.unitPrice, taxRate: s.taxRate })),
    parts: options.parts
      .filter((p) => p.isActive)
      .map((p) => ({ id: p.id, partNumber: p.partNumber, name: p.name, brand: p.brand, unit: p.unit, hsnCode: p.hsnCode, unitPrice: p.sellingPrice, taxRate: p.taxRate, available: p.available, inStock: p.inStock })),
    // false: the garage doesn't count stock; `available` is "0", show inStock only.
    trackQuantity: options.parts[0]?.trackQuantity ?? (await getInventorySettings(ctx.garage.id)).trackQuantity,
    states: options.states,
    sellerStateId: options.sellerStateId,
    terms: settings.invoiceTerms ?? "",
    canIssue: can(ctx.access, "invoices", "edit"),
  });
});
