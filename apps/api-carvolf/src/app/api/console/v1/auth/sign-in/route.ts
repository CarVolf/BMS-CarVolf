import { z } from "zod";
import { fieldErrorsFrom } from "@bms-carvolf/core/lib/action";
import { publicConsoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { DEVICE_TOKEN_MAX, DEVICE_TOKEN_PATTERN, passwordStep } from "@bms-carvolf/core/server/api/console-auth";
import { ApiError, ok, rateLimited, readJson } from "@bms-carvolf/core/server/api/handler";
import { limitByIp, RATE_LIMITS } from "@bms-carvolf/core/server/rate-limit";

const schema = z.object({
  email: z.email("Enter your email address.").trim().toLowerCase().max(254),
  password: z.string().min(1, "Enter your password.").max(200),
  // A trusted phone's token from an earlier code step. Anything malformed counts as none: a code then.
  deviceToken: z.string().max(DEVICE_TOKEN_MAX).regex(DEVICE_TOKEN_PATTERN).nullish().catch(undefined),
});

/**
 * POST /api/console/v1/auth/sign-in: { email, password, deviceToken? } → { twoFactorRequired: true,
 * challenge, challengeExpiresAt, methods }. No session yet: the app sends the challenge with a code to
 * /auth/two-factor/totp or /auth/two-factor/backup-code. On a trusted phone (a deviceToken the
 * two-factor plugin accepts) the answer is instead { twoFactorRequired: false, token, expiresAt,
 * absoluteExpiresAt, user, deviceToken, deviceTrustedUntil }, with a new deviceToken each time. Better Auth's per-IP limit covers HTTP
 * requests only, so this route sets its own; the per-account limit runs in auth.ts.
 */
export const POST = publicConsoleRoute(async (request) => {
  const limited = await limitByIp("console-sign-in", RATE_LIMITS.consoleSignInIp);
  if (!limited.allowed) return rateLimited(limited, "Too many sign-in attempts. Wait a minute and try again.");
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw new ApiError(422, "validation_failed", "Check the highlighted fields.", fieldErrorsFrom(parsed.error));
  const step = await passwordStep(parsed.data.email, parsed.data.password, parsed.data.deviceToken ?? undefined);
  return ok(step.twoFactorRequired ? { ...step, methods: ["totp", "backup_code"] } : step);
});
