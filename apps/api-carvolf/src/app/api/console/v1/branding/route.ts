import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { ok } from "@bms-carvolf/core/server/api/handler";
import { brandingForConsole, getBrandAssets } from "@bms-carvolf/core/features/platform/branding/queries";

/** GET /api/console/v1/branding: the "Powered by CarVolf" seal settings and CarVolf's public brand images. Read only. */
export const GET = consoleRoute({ area: "branding" }, async () => {
  const [{ settings, updatedAt }, assets] = await Promise.all([brandingForConsole(), getBrandAssets()]);
  return ok({ settings, updatedAt: updatedAt?.toISOString() ?? null, assets });
});
