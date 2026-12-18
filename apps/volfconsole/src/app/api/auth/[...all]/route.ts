import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/server/auth/auth";
import { explainAuthRateLimit } from "@/server/rate-limit";
import { withoutSessionToken } from "@/server/auth/bearer";

const handler = toNextJsHandler(auth);

/*
 * The browser's auth endpoints. The bearer plugin (src/server/auth/auth.ts) adds the session token
 * as a readable `set-auth-token` header to every response that sets the session cookie; removing it
 * here keeps the token in the HttpOnly cookie only, out of reach of page scripts. A refusal from Better
 * Auth's per-IP limiter gets a message with the wait in it (explainAuthRateLimit).
 */
export async function GET(request: Request) {
  return withoutSessionToken(await explainAuthRateLimit(request, await handler.GET(request)));
}

export async function POST(request: Request) {
  return withoutSessionToken(await explainAuthRateLimit(request, await handler.POST(request)));
}
