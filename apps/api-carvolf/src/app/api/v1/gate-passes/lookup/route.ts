import { apiRoute, ApiError, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { assertCan } from "@bms-carvolf/core/server/auth/session";
import { gateLookupDto, lookupBody } from "@bms-carvolf/core/features/delivery/api";
import { findGatePassByNumber, findGatePassByToken } from "@bms-carvolf/core/features/delivery/queries";

/**
 * POST /api/v1/gate-passes/lookup with { "token": "…" } (scanned QR) or { "number": "GP-0077" }.
 * The gate's first step, as the web's /delivery/gate page: who may take which vehicle. Delivery
 * edit, like the gate page, since only the gate releases vehicles.
 */
export const POST = apiRoute(async (request) => {
  const ctx = await assertCan("delivery", "edit");
  const parsed = lookupBody.safeParse(await readJson(request));
  if (!parsed.success) throw new ApiError(422, "validation_failed", "Scan the QR or enter the gate pass number.", { number: ["Enter the gate pass number."] });
  const found = "token" in parsed.data ? await findGatePassByToken(ctx, parsed.data.token) : await findGatePassByNumber(ctx, parsed.data.number);
  if (!found) {
    throw new ApiError(
      404,
      "not_found",
      "token" in parsed.data ? "This QR code doesn't match a gate pass at this garage." : `No gate pass ${parsed.data.number.toUpperCase()} at this garage. Check the number on the pass.`,
    );
  }
  return ok(gateLookupDto(found));
});
