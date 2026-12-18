import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@bms-carvolf/core/server/auth/auth";
import { explainAuthRateLimit } from "@bms-carvolf/core/server/rate-limit";
import { withoutSessionToken } from "@bms-carvolf/core/server/auth/bearer";
import { surfaceRoute } from "@bms-carvolf/core/server/surface";

const handler = toNextJsHandler(auth);

/*
 * The browser's auth endpoints. The bearer plugin (src/server/auth/auth.ts) adds the session token
 * as a readable `set-auth-token` header to every response that sets the session cookie; removing it
 * here keeps the token in the HttpOnly cookie only, out of reach of page scripts. A refusal from Better
 * Auth's per-IP limiter gets a message with the wait in it (explainAuthRateLimit).
 */
async function get(request: Request) {
  return withoutSessionToken(await explainAuthRateLimit(request, await handler.GET(request)));
}

async function post(request: Request) {
  return withoutSessionToken(await explainAuthRateLimit(request, await handler.POST(request)));
}

export const GET = surfaceRoute(get);
export const POST = surfaceRoute(post);
