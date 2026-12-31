/*
 * The only way from the browser to CarVolf-API's customer endpoints (/api/customer/v1). The sign-in token
 * lives in an HttpOnly cookie on this site and is added here, so page scripts never see it. Only the calls
 * the site makes are passed on, and a change is accepted only from this site's own pages.
 */

export type ProxyConfig = {
  /** CarVolf-API's origin. Unset: the site runs on sample data and nothing is passed on. */
  origin?: string;
  /** Shared with CarVolf-API, which trusts the visitor's address only with it. */
  webKey?: string;
  /** On Vercel, x-real-ip is set by the platform. Elsewhere a visitor could write it. */
  trustedIp: boolean;
};

const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const ALLOWED = [
  "POST auth/code", "POST auth/verify", "POST auth/google", "POST auth/sign-out",
  "GET me", "PATCH me", "DELETE me",
  "GET vehicles", "POST vehicles", `DELETE vehicles/${ID}`, `POST vehicles/${ID}/current`,
  "POST garages/search", "GET garages/recent", `GET garages/${ID}`, `POST garages/${ID}/registration`,
  "GET appointments", "POST appointments", `GET appointments/${ID}`, `POST appointments/${ID}/cancel`,
].map((r) => new RegExp(`^${r}$`, "i"));

const SESSION_SECONDS = 30 * 86_400;
const MAX_BODY = 10_000;

const answer = (status: number, body: unknown, headers?: Record<string, string>) =>
  Response.json(body, { status, headers: { "cache-control": "private, no-store", ...headers } });
const problem = (status: number, code: string, message: string) => answer(status, { error: { code, message } });
const UNREACHABLE = () => problem(503, "unavailable", "Could not connect. Check your internet and try again.");

/** __Host- ties the cookie to exactly this host over HTTPS; plain HTTP (local development) can't use it. */
const cookieName = (secure: boolean) => (secure ? "__Host-carvolf_customer" : "carvolf_customer");
function setCookie(secure: boolean, token: string, maxAge: number): string {
  return `${cookieName(secure)}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}
function readToken(request: Request, secure: boolean): string | null {
  const name = `${cookieName(secure)}=`;
  const part = (request.headers.get("cookie") ?? "").split("; ").find((c) => c.startsWith(name));
  if (!part) return null;
  try {
    return decodeURIComponent(part.slice(name.length)) || null;
  } catch {
    return null;
  }
}

function fromThisSite(request: Request): boolean {
  const origin = request.headers.get("origin");
  try {
    return origin !== null && new URL(origin).host === request.headers.get("host");
  } catch {
    return false;
  }
}

export async function proxyToApi(request: Request, path: string, config: ProxyConfig, send: typeof fetch = fetch): Promise<Response> {
  if (!config.origin || !ALLOWED.some((r) => r.test(`${request.method} ${path}`))) return problem(404, "not_found", "Not found.");
  if (request.method !== "GET" && !fromThisSite(request)) return problem(403, "forbidden", "Open this page again and retry.");
  const body = request.method === "GET" ? undefined : await request.text();
  if (body && body.length > MAX_BODY) return problem(413, "too_large", "That is too long.");

  const secure = (request.headers.get("x-forwarded-proto") ?? new URL(request.url).protocol.replace(":", "")) === "https";
  const signedOut = { "set-cookie": setCookie(secure, "", 0) };
  const token = readToken(request, secure);
  const makesSession = path === "auth/verify" || path === "auth/google";
  const signIn = path === "auth/code" || makesSession;
  if (!signIn && !token) return answer(401, { error: { code: "unauthenticated", message: "Sign in again." } });

  const headers = new Headers({ accept: "application/json" });
  if (body) headers.set("content-type", "application/json");
  if (!signIn && token) headers.set("authorization", `Bearer ${token}`);
  const key = request.headers.get("idempotency-key");
  if (key) headers.set("idempotency-key", key);
  const ip = config.trustedIp ? request.headers.get("x-real-ip") : null;
  if (ip && config.webKey) {
    headers.set("x-carvolf-client-ip", ip);
    headers.set("x-carvolf-web-key", config.webKey);
  }

  let response: Response;
  let data: unknown;
  try {
    response = await send(`${config.origin}/api/customer/v1/${path}`, { method: request.method, headers, body: body || undefined, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000) });
    data = await response.json();
  } catch {
    // Leaving always works here, even when the API can't be told.
    return path === "auth/sign-out" ? answer(200, { data: null }, signedOut) : UNREACHABLE();
  }

  const out: Record<string, string> = {};
  const retry = response.headers.get("retry-after");
  if (retry) out["retry-after"] = retry;
  if (path === "auth/sign-out") return answer(200, { data: null }, signedOut);
  if (response.status === 401) return answer(401, data, signedOut);
  if (response.ok && path === "me" && request.method === "DELETE") Object.assign(out, signedOut);
  // Each visit extends the API's session, so it extends the cookie too.
  if (response.ok && path === "me" && request.method === "GET" && token) out["set-cookie"] = setCookie(secure, token, SESSION_SECONDS);
  if (response.ok && makesSession) {
    const { token: made, state, customer } = (data as { data: { token: string; state: unknown; customer: unknown } }).data;
    return answer(response.status, { data: { state, customer } }, { ...out, "set-cookie": setCookie(secure, made, SESSION_SECONDS) });
  }
  return answer(response.status, data, out);
}
