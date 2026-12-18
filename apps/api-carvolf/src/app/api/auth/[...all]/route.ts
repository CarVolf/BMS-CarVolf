import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@bms-carvolf/core/server/auth/auth";
import { withoutSessionToken } from "@bms-carvolf/core/server/auth/bearer";
import { surfaceRoute } from "@bms-carvolf/core/server/surface";

const handler = toNextJsHandler(auth);

/*
 * The browser's auth endpoints. The bearer plugin (src/server/auth/auth.ts) adds the session token
 * as a readable `set-auth-token` header to every response that sets the session cookie; removing it
 * here keeps the token in the HttpOnly cookie only, out of reach of page scripts.
 */
async function get(request: Request) {
  return withoutSessionToken(await handler.GET(request));
}

async function post(request: Request) {
  return withoutSessionToken(await handler.POST(request));
}

export const GET = surfaceRoute(get);
export const POST = surfaceRoute(post);
