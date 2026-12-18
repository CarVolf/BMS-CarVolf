import type { Paths, Response, Schema } from "../types";
import { pathId, query, SECURITY } from "../components";

/*
 * The non-mobile, non-console routes of CarVolf-API: the root answer, health, the browser's Better
 * Auth endpoints, the bell (notifications), backup downloads and the Google Drive callback, and the
 * two Vercel Cron jobs. None of these use the ok()/apiError() envelopes of the mobile APIs: each
 * shape below is what the handler returns with Response.json, a file stream or a redirect.
 */

/** `{ error: string }`: the plain error body these handlers return (not ErrorEnvelope). */
const plainError = (description: string, example: string): Response => ({
  description,
  content: {
    "application/json": {
      schema: { type: "object", required: ["error"], properties: { error: { type: "string", description: "Safe to show to the person." } }, example: { error: example } },
    },
  },
});

/** apps/api-carvolf/src/proxy.ts: the optimistic session-cookie check in front of every cookie endpoint. */
const proxyRedirect: Response = {
  description:
    "Redirect from the proxy (NextResponse.redirect, 307) to the surface's web origin: /login when no session cookie is present, or /admin when the request came through the console outside support mode. The session itself is validated by the handler, not here.",
  headers: { location: { description: "Absolute URL on the web app (BETTER_AUTH_URL origin, or CONSOLE_APP_URL for console requests).", schema: { type: "string", format: "uri" } } },
};

/** The proxy's 404 for a console-only path reached through the garage surface. */
const proxyNotFound: Response = {
  description: "Not found (proxy routing rules).",
  content: {
    "application/json": {
      schema: {
        type: "object",
        required: ["error"],
        properties: { error: { type: "object", required: ["code", "message"], properties: { code: { type: "string", const: "not_found" }, message: { type: "string" } } } },
      },
    },
  },
};

/** tooManyResponse() in packages/core/src/server/rate-limit.ts: plain text, not JSON. */
const tooMany: Response = {
  description: "Rate limited (120 requests a minute per person, shared by both bell endpoints). Plain-text message.",
  headers: { "retry-after": { description: "Seconds to wait before trying again.", schema: { type: "integer" } } },
  content: { "text/plain": { schema: { type: "string" } } },
};

const unhandled: Response = { description: "Unexpected server error (unhandled exception; Next's default error response, no defined body)." };

const severity: Schema = { type: "string", enum: ["info", "warning", "critical"] };

const feedItem: Schema = {
  type: "object",
  required: ["id", "type", "severity", "title", "body", "href", "read", "createdAt"],
  properties: {
    id: { type: "string" },
    type: { type: "string" },
    severity,
    title: { type: "string" },
    body: { type: ["string", "null"] },
    href: { type: ["string", "null"], description: "null when the entity has no screen or the person can't open it." },
    read: { type: "boolean" },
    createdAt: { type: "string", format: "date-time" },
  },
};

const businessAlert: Schema = {
  type: "object",
  required: ["key", "severity", "title", "body", "href", "items"],
  properties: {
    key: { type: "string", enum: ["low_stock", "overdue_invoices", "awaiting_parts", "branch_limit", "staff_limit"] },
    severity,
    title: { type: "string" },
    body: { type: "string" },
    href: { type: "string" },
    items: {
      type: "array",
      maxItems: 3,
      description: "Up to three examples, most urgent first.",
      items: {
        type: "object",
        required: ["id", "label", "detail", "href"],
        properties: { id: { type: "string" }, label: { type: "string" }, detail: { type: "string" }, href: { type: "string" } },
      },
    },
  },
};

const json = (schema: Schema, description: string, headers?: Record<string, unknown>): Response => ({
  description,
  ...(headers ? { headers } : {}),
  content: { "application/json": { schema } },
});

const noStore = { "cache-control": { description: "Always `private, no-store` or `no-store`.", schema: { type: "string" } } };

const attachment = (contentType: string, description: string, fileName: string): Response => ({
  description,
  headers: {
    "content-disposition": { description: `\`attachment; filename="${fileName}"\``, schema: { type: "string" } },
    "cache-control": { schema: { type: "string", const: "private, no-store" } },
    "x-content-type-options": { schema: { type: "string", const: "nosniff" } },
  },
  content: { [contentType]: { schema: { type: "string", format: "binary" } } },
});

const cronUnauthorised = plainError("Missing or wrong `Authorization: Bearer <CRON_SECRET>` (also when CRON_SECRET is unset).", "Unauthorised");
const skipped = (reason: string): Schema => ({
  type: "object",
  required: ["skipped"],
  properties: { skipped: { type: "string", description: reason } },
});

export const servicePaths: Paths = {
  "/": {
    get: {
      tags: ["Service · Health"],
      summary: "Root",
      description:
        "A small JSON answer so opening the API's domain in a browser doesn't show Next's 404 page. Every real endpoint lives under /api; uptime checks use /api/health. No database call.",
      operationId: "getRoot",
      security: SECURITY.none,
      responses: {
        "200": json(
          {
            type: "object",
            required: ["service", "status", "health"],
            properties: { service: { type: "string", const: "api-carvolf" }, status: { type: "string", const: "ok" }, health: { type: "string", const: "/api/health" } },
          },
          "Always this body.",
          { "cache-control": { schema: { type: "string", const: "no-store" } } },
        ),
      },
    },
  },

  "/api/health": {
    get: {
      tags: ["Service · Health"],
      summary: "Health check",
      description:
        "Liveness plus a database round trip (the auth schema probe: selects every column this build declares on the sign-in tables, 5 s timeout). Answers 503 `degraded` when the database is down or the schema is behind the code. Public, never cached; returns no configuration or error details.",
      operationId: "getHealth",
      security: SECURITY.none,
      responses: {
        "200": json(
          {
            type: "object",
            required: ["status", "db", "schema", "version"],
            properties: {
              status: { type: "string", enum: ["ok", "degraded"] },
              db: { type: "string", enum: ["ok", "down"] },
              schema: { type: "string", enum: ["ok", "mismatch", "unknown"], description: "unknown when the database couldn't be reached." },
              version: { type: "string", description: "Deployed commit (first 7 characters of VERCEL_GIT_COMMIT_SHA), else the package version." },
            },
            example: { status: "ok", db: "ok", schema: "ok", version: "a1b2c3d" },
          },
          "Healthy: status ok, db ok, schema ok.",
          { "cache-control": { schema: { type: "string", const: "no-store" } } },
        ),
        "503": json(
          {
            type: "object",
            required: ["status", "db", "schema", "version"],
            properties: {
              status: { type: "string", const: "degraded" },
              db: { type: "string", enum: ["ok", "down"] },
              schema: { type: "string", enum: ["ok", "mismatch", "unknown"] },
              version: { type: "string" },
            },
            example: { status: "degraded", db: "down", schema: "unknown", version: "a1b2c3d" },
          },
          "Degraded: the database is down or timed out, or the schema probe reports mismatch (migrations behind).",
          { "cache-control": { schema: { type: "string", const: "no-store" } } },
        ),
      },
    },
  },

  "/api/auth/{all}": {
    get: {
      tags: ["Service · Auth"],
      summary: "Better Auth (GET)",
      description:
        "The browsers' auth endpoints, handled entirely by Better Auth (https://www.better-auth.com/docs) for the request's surface (garage or console: own cookie names, secret and session rules). Main GET endpoint the web apps use: `get-session` (useSession). The `set-auth-token` header the bearer plugin adds is stripped, so the session token stays in the HttpOnly cookie. Request and response shapes are Better Auth's.",
      operationId: "betterAuthGet",
      security: SECURITY.none,
      parameters: [{ name: "all", in: "path", required: true, description: "The Better Auth endpoint path, e.g. `get-session`.", schema: { type: "string" } }],
      responses: {
        "200": json({ type: "object", additionalProperties: true }, "Better Auth's response (for get-session: the session and user, or null when signed out)."),
        "4XX": json({ type: "object", additionalProperties: true }, "Better Auth error (its own shape, not ErrorEnvelope)."),
      },
    },
    post: {
      tags: ["Service · Auth"],
      summary: "Better Auth (POST)",
      description:
        "The browsers' auth endpoints, handled entirely by Better Auth (https://www.better-auth.com/docs). Main POST endpoints the web apps use: `sign-in/email`, `sign-out`, `two-factor/verify-totp` and `two-factor/verify-backup-code` (two-step sign-in, where the surface has it on). Self sign-up (`sign-up/email`) is disabled in production. Responses that set the session cookie never carry the `set-auth-token` header. Mobile apps sign in through /api/v1 and /api/console/v1 instead.",
      operationId: "betterAuthPost",
      security: SECURITY.none,
      parameters: [{ name: "all", in: "path", required: true, description: "The Better Auth endpoint path, e.g. `sign-in/email`, `sign-out`, `two-factor/verify-totp`.", schema: { type: "string" } }],
      requestBody: { required: false, description: "Better Auth's request body for the endpoint.", content: { "application/json": { schema: { type: "object", additionalProperties: true } } } },
      responses: {
        "200": json({ type: "object", additionalProperties: true }, "Better Auth's response; sign-in sets the session cookie (Set-Cookie)."),
        "4XX": json({ type: "object", additionalProperties: true }, "Better Auth error (its own shape, not ErrorEnvelope): wrong credentials, wrong code, locked, rate limited."),
      },
    },
  },

  "/api/notifications": {
    get: {
      tags: ["Service · Notifications"],
      summary: "Unread count",
      description: "The signed-in person's unread notification count, for the bell. Never cached.",
      operationId: "getNotificationsUnread",
      security: SECURITY.cookie,
      responses: {
        "200": json({ type: "object", required: ["unread"], properties: { unread: { type: "integer", minimum: 0 } } }, "The unread count.", noStore),
        "307": proxyRedirect,
        "403": plainError(
          "No usable garage session: signed out or session invalid, wrong surface, must change password or set up two-step sign-in first, or no staff/branch access.",
          "You don't have permission to do that.",
        ),
        "404": proxyNotFound,
        "429": tooMany,
        "500": unhandled,
      },
    },
  },

  "/api/notifications/feed": {
    get: {
      tags: ["Service · Notifications"],
      summary: "Notification feed",
      description: "The signed-in person's feed (latest 30 items, newest first) and business alerts for the current branch. Never cached.",
      operationId: "getNotificationsFeed",
      security: SECURITY.cookie,
      responses: {
        "200": json(
          {
            type: "object",
            required: ["unread", "items", "alerts"],
            properties: { unread: { type: "integer", minimum: 0 }, items: { type: "array", maxItems: 30, items: feedItem }, alerts: { type: "array", items: businessAlert } },
          },
          "Unread count, feed items and alerts.",
          noStore,
        ),
        "307": proxyRedirect,
        "403": plainError(
          "No usable garage session: signed out or session invalid, wrong surface, must change password or set up two-step sign-in first, or no staff/branch access.",
          "You don't have permission to do that.",
        ),
        "404": proxyNotFound,
        "429": tooMany,
        "500": unhandled,
      },
    },
  },

  "/api/backup/{id}/download": {
    get: {
      tags: ["Service · Backups"],
      summary: "Download backup file",
      description:
        "Settings → Backups → Download: the encrypted backup file (.cvbak) for the garage's own records, streamed so files over Vercel's 4.5 MB body limit still download. Needs settings:export; never in support mode. Logged as an export. The file only opens on a CarVolf server that holds the backup key.",
      operationId: "downloadBackup",
      security: SECURITY.cookie,
      parameters: [pathId("id", "Backup id (UUID). Must be a ready backup of the signed-in garage.")],
      responses: {
        "200": attachment("application/octet-stream", "The encrypted backup file.", "carvolf-<garage code>-YYYY-MM-DD-HHmm.cvbak"),
        "307": proxyRedirect,
        "403": plainError("No usable garage session, missing settings:export, or CarVolf support mode.", "CarVolf support can't download a garage's backups."),
        "404": plainError("Malformed id (`Not found`), no ready backup with this id at this garage, or its file is no longer kept on CarVolf.", "That backup isn't kept on CarVolf any more."),
        "500": unhandled,
      },
    },
  },

  "/api/backup/full-copy": {
    get: {
      tags: ["Service · Backups"],
      summary: "Download full copy (Excel)",
      description:
        "Settings → Backups → Download Full Copy: the garage's data as an Excel workbook it can open on its own computer. Needs settings:export; never in support mode. Logged. Works whether or not encrypted backups are switched on. May take up to 300 s.",
      operationId: "downloadFullCopy",
      security: SECURITY.cookie,
      responses: {
        "200": attachment("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "The workbook.", "<file name from buildFullCopy>.xlsx"),
        "307": proxyRedirect,
        "403": plainError("No usable garage session, missing settings:export, or CarVolf support mode.", "CarVolf support can't download a garage's data."),
        "404": proxyNotFound,
        "500": unhandled,
      },
    },
  },

  "/api/backup/google/callback": {
    get: {
      tags: ["Service · Backups"],
      summary: "Google Drive OAuth callback",
      description:
        "Google sends the owner here after the consent screen (Settings → Backups → Connect Google Drive). The state must match the httpOnly `cv_backup_drive_state` cookie, be signed by CarVolf, unexpired, and name the garage and person signed in now; the person must hold settings:settings and not be in support mode, and must grant the drive.file scope. Only then is the refresh token stored, encrypted. Every outcome is a 303 redirect back to the web app's Settings → Backups with a fixed result code; the state cookie is deleted.",
      operationId: "googleDriveCallback",
      security: SECURITY.cookie,
      parameters: [
        query("state", { type: "string" }, "OAuth state, signed by CarVolf; must equal the cv_backup_drive_state cookie."),
        query("code", { type: "string" }, "OAuth authorization code from Google."),
        query("error", { type: "string" }, "Set by Google when the owner cancelled or consent failed."),
      ],
      responses: {
        "303": {
          description:
            "Back to `/settings?tab=backups&drive=<result>` on the web app's origin. result is one of: connected, not_set_up (Google Drive not configured on the server), expired (state missing, invalid or not matching the cookie), cancelled (Google returned error, or no code), forbidden (no usable session or missing settings:settings), wrong_account (support mode, or a different garage/person than started), scope (drive.file not granted; the grant is revoked), failed (token exchange or save failed). Also clears the `cv_backup_drive_state` cookie (path /api/backup/google).",
          headers: {
            location: {
              description: "e.g. `https://<web app>/settings?tab=backups&drive=connected`",
              schema: { type: "string", format: "uri" },
            },
          },
        },
        "307": proxyRedirect,
        "404": proxyNotFound,
        "500": unhandled,
      },
    },
  },

  "/api/cron/archive-inspection-photos": {
    get: {
      tags: ["Service · Cron"],
      summary: "Archive inspection photos (daily)",
      description:
        "Daily Vercel Cron job: moves inspection photos of job cards completed more than 30 days ago to the backup folder. Only `Authorization: Bearer <CRON_SECRET>` gets in (constant-time check). On the console surface it answers without doing anything. May run up to 300 s; answers 500 with the same body when any photo failed.",
      operationId: "cronArchiveInspectionPhotos",
      security: SECURITY.cron,
      responses: {
        "200": json(
          {
            oneOf: [
              {
                type: "object",
                required: ["moved", "failed", "remaining"],
                properties: {
                  moved: { type: "integer", minimum: 0 },
                  failed: { type: "integer", const: 0 },
                  remaining: { type: "boolean", description: "True when more photos are left for the next run." },
                },
              },
              skipped("`Runs on the garage app.` (console surface)."),
            ],
          },
          "The run's result, or skipped on the console surface.",
        ),
        "401": cronUnauthorised,
        "500": json(
          {
            type: "object",
            required: ["moved", "failed", "remaining"],
            properties: { moved: { type: "integer", minimum: 0 }, failed: { type: "integer", minimum: 1 }, remaining: { type: "boolean" } },
          },
          "Finished with failures (failed > 0); the body is the run's result. An unhandled exception also gives 500, without this body.",
        ),
      },
    },
  },

  "/api/cron/garage-backups": {
    get: {
      tags: ["Service · Cron"],
      summary: "Scheduled garage backups (daily)",
      description:
        "Daily Vercel Cron job (02:30 India time): backs up every garage whose schedule (Daily or Every 7 Days) says a backup is due, one at a time, stopping before the function's limit (250 s budget); garages left over go first tomorrow. Only `Authorization: Bearer <CRON_SECRET>` gets in. Skips on the console surface, and when BACKUP_ENCRYPTION_KEY is not set. Answers 500 with the same body when any backup failed.",
      operationId: "cronGarageBackups",
      security: SECURITY.cron,
      responses: {
        "200": json(
          {
            oneOf: [
              {
                type: "object",
                required: ["due", "done", "failed", "remaining"],
                properties: {
                  due: { type: "integer", minimum: 0, description: "Garages due a backup." },
                  done: { type: "integer", minimum: 0 },
                  failed: { type: "integer", const: 0 },
                  remaining: { type: "integer", minimum: 0, description: "Due garages left for the next run." },
                },
              },
              skipped("`Runs on the garage app.` (console surface) or `BACKUP_ENCRYPTION_KEY is not set.`"),
            ],
          },
          "The run's result, or skipped.",
        ),
        "401": cronUnauthorised,
        "500": json(
          {
            type: "object",
            required: ["due", "done", "failed", "remaining"],
            properties: { due: { type: "integer" }, done: { type: "integer" }, failed: { type: "integer", minimum: 1 }, remaining: { type: "integer" } },
          },
          "Finished with failures (failed > 0); the body is the run's result. An unhandled exception also gives 500, without this body.",
        ),
      },
    },
  },
};
