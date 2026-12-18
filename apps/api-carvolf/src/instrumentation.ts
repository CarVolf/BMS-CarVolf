import type { Instrumentation } from "next";
import { log } from "@bms-carvolf/core/server/observability/logger";
import { scrubText, scrubUrl, sentryEnabled } from "@bms-carvolf/core/server/observability/scrub";

/*
 * Server instrumentation (Node and Edge). Sentry is loaded only when SENTRY_DSN is set and
 * NODE_ENV is production; otherwise request errors go to the structured logger. The Sentry
 * module is imported dynamically so development never loads it.
 */

const useSentry = sentryEnabled(process.env.SENTRY_DSN, process.env.NODE_ENV);

export async function register() {
  if (!useSentry) return;
  const { initSentry } = await import("@bms-carvolf/core/server/observability/sentry");
  initSentry(process.env.NEXT_RUNTIME === "edge" ? "edge" : "nodejs");
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (useSentry) {
    const { captureRequestError } = await import("@bms-carvolf/core/server/observability/sentry");
    await captureRequestError(error, request, context);
    return;
  }
  // Next prints request errors itself in development.
  if (process.env.NODE_ENV === "development") return;
  const err = error instanceof Error ? error : new Error(String(error));
  const digest = typeof error === "object" && error !== null && "digest" in error ? String((error as { digest: unknown }).digest) : undefined;
  log.error("request.error", {
    digest,
    method: request.method,
    path: scrubUrl(request.path),
    routePath: context.routePath,
    routeType: context.routeType,
    name: err.name,
    message: scrubText(err.message),
    stack: err.stack?.split("\n").slice(0, 8).join("\n"),
  });
};
