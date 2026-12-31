import type { Breadcrumb, Event } from "@sentry/nextjs";

/*
 * PII scrubbing for error events, shared by the server, edge and browser Sentry clients.
 * Browser-safe: no Node or server-only imports.
 *
 * Removed: cookies, auth and IP headers, request bodies, query strings carrying credentials
 * (token, uid, otp) and everything after "?" on credential routes, the public QR token in
 * /v/<token> or /pay/<token>, and the user's email, name, phone and IP. Kept: the user id and the garage id tag.
 */

const DROP_HEADERS = new Set([
  "cookie",
  "set-cookie",
  "authorization",
  "proxy-authorization",
  "x-forwarded-for",
  "x-real-ip",
  "x-vercel-forwarded-for",
  "x-vercel-proxy-signature",
  "cf-connecting-ip",
  "true-client-ip",
  "x-client-ip",
  // The customer website's key and its visitor's address (server/customer/visitor.ts).
  "x-carvolf-web-key",
  "x-carvolf-client-ip",
]);

/** Pages whose URL itself carries a one-time credential or a capability token. */
const CREDENTIAL_ROUTES = [/^\/set-password\b/, /^\/reset-password\b/, /^\/forgot-password\b/, /^\/delivery\/gate\b/, /^\/api\/auth\b/];
const SENSITIVE_PARAMS = /^(token|uid|otp|code|password|secret|callbackurl)$/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// Indian mobile numbers with or without +91 / 0, spaced or not.
const PHONE = /(?:\+?91[\s-]?|\b0)?\b[6-9]\d{4}[\s-]?\d{5}\b/g;

export function scrubText(text: string): string {
  return text.replace(EMAIL, "[email]").replace(PHONE, "[phone]");
}

/** Removes credentials from a URL or path. Relative paths stay relative. */
export function scrubUrl(input: string): string {
  const relative = !/^[a-z][a-z0-9+.-]*:\/\//i.test(input);
  let url: URL;
  try {
    url = new URL(input, "http://scrub.invalid");
  } catch {
    return input.split("?")[0]!;
  }
  url.pathname = url.pathname.replace(/^\/(v|pay)\/[^/]+/, "/$1/[token]");
  if (CREDENTIAL_ROUTES.some((r) => r.test(url.pathname))) url.search = "";
  else for (const key of [...url.searchParams.keys()]) if (SENSITIVE_PARAMS.test(key)) url.searchParams.set(key, "[filtered]");
  url.hash = "";
  const out = relative ? `${url.pathname}${url.search}` : url.toString();
  return out.replace(/%5Bfiltered%5D/g, "[filtered]");
}

function scrubHeaders(headers: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!headers) return headers;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (DROP_HEADERS.has(k.toLowerCase())) continue;
    out[k] = k.toLowerCase() === "referer" ? scrubUrl(v) : v;
  }
  return out;
}

export function scrubEvent<T extends Event>(event: T): T {
  if (event.request) {
    const r = event.request;
    delete r.cookies;
    delete r.data;
    delete r.env;
    if (r.url) r.url = scrubUrl(r.url);
    if (r.query_string !== undefined) {
      const qs = typeof r.query_string === "string" ? r.query_string : new URLSearchParams(r.query_string as Record<string, string>).toString();
      const path = r.url ? new URL(r.url, "http://scrub.invalid").pathname : "/";
      const cleaned = scrubUrl(`${path}?${qs}`).split("?")[1];
      if (cleaned) r.query_string = cleaned;
      else delete r.query_string;
    }
    r.headers = scrubHeaders(r.headers);
  }
  if (event.user) {
    event.user = event.user.id != null ? { id: event.user.id } : undefined;
  }
  if (event.transaction) event.transaction = scrubUrl(event.transaction);
  if (event.message) event.message = scrubText(event.message);
  for (const ex of event.exception?.values ?? []) if (ex.value) ex.value = scrubText(ex.value);
  if (event.tags) {
    for (const k of Object.keys(event.tags)) if (/url|path/i.test(k) && typeof event.tags[k] === "string") event.tags[k] = scrubUrl(event.tags[k] as string);
  }
  if (event.breadcrumbs) event.breadcrumbs = event.breadcrumbs.map(scrubBreadcrumb).filter((b): b is Breadcrumb => b !== null);
  return event;
}

export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  const data = crumb.data ? { ...crumb.data } : undefined;
  if (data) {
    for (const key of ["url", "to", "from"]) if (typeof data[key] === "string") data[key] = scrubUrl(data[key] as string);
    delete data.body;
    delete data.request_body;
    delete data.response_body;
  }
  return { ...crumb, data, message: crumb.message ? scrubText(crumb.message) : crumb.message };
}

/** Sentry runs only in production and only with a DSN. Local dev never sends anything. */
export function sentryEnabled(dsn: string | undefined, nodeEnv: string | undefined): boolean {
  return Boolean(dsn && dsn.trim()) && nodeEnv === "production";
}

/** The ingest origin for a DSN (for CSP connect-src), or null. */
export function sentryOrigin(dsn: string | undefined): string | null {
  if (!dsn) return null;
  try {
    const u = new URL(dsn);
    return u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}
