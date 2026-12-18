import { z } from "zod";
import { fieldErrorsFrom } from "@bms-carvolf/core/lib/action";
import { publicConsoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { CHALLENGE_MAX, codeStep } from "@bms-carvolf/core/server/api/console-auth";
import { ApiError, ok, rateLimited, readJson } from "@bms-carvolf/core/server/api/handler";
import { limitByIp, RATE_LIMITS } from "@bms-carvolf/core/server/rate-limit";

/** The challenge goes back into a cookie header, so only the characters a signed cookie value uses. */
const challenge = z.string().min(1, "Sign in again.").max(CHALLENGE_MAX).regex(/^[A-Za-z0-9%._~-]+$/, "Sign in again.");

const schemas = {
  // trustDevice: true asks for a device token with the session (an authenticator code only).
  totp: z.object({ challenge, code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code from your authenticator app."), trustDevice: z.boolean().nullish() }),
  // Backup codes look like "AbCdE-fGhIj": sent as shown, dash included.
  backup_code: z.object({ challenge, code: z.string().trim().min(1, "Enter one of your backup codes.").max(32).regex(/^[A-Za-z0-9-]+$/, "Enter one of your backup codes.") }),
};

/**
 * The code step of the console app's sign-in, for both kinds of code: { challenge, code, trustDevice? }
 * → { token, expiresAt, absoluteExpiresAt, user, deviceToken?, deviceTrustedUntil? }. Shared by the two
 * routes beside this file. A backup code ignores trustDevice (console-auth.ts).
 */
export function codeRoute(kind: "totp" | "backup_code") {
  return publicConsoleRoute(async (request) => {
    const limited = await limitByIp("console-mfa", RATE_LIMITS.consoleMfaIp);
    if (!limited.allowed) return rateLimited(limited, "Too many attempts. Wait a few minutes and try again.");
    const parsed = schemas[kind].safeParse(await readJson(request));
    if (!parsed.success) {
      const fields = fieldErrorsFrom(parsed.error);
      // A malformed challenge can't be fixed by the person: back to the password.
      if (fields.challenge) throw new ApiError(401, "challenge_expired", "That sign-in has expired. Enter your email and password again.");
      throw new ApiError(422, "validation_failed", "Check the code.", fields);
    }
    const trustDevice = "trustDevice" in parsed.data && parsed.data.trustDevice === true;
    return ok(await codeStep(kind, parsed.data.challenge, parsed.data.code, trustDevice));
  });
}
