import type { Parameter, Response, Schema } from "./types";

/*
 * Shared pieces of the CarVolf-API spec: the response envelopes from
 * packages/core/src/server/api/handler.ts (ok / apiError), the error codes, the security schemes
 * and the standard error responses. Path modules (./paths/*) refer to these through the helpers
 * below so every operation describes errors the same way.
 */

/** ApiErrorCode in packages/core/src/server/api/handler.ts. */
export const API_ERROR_CODES = [
  "invalid_request",
  "invalid_credentials",
  "unauthenticated",
  "forbidden",
  "password_change_required",
  "mfa_setup_required",
  "two_factor_required",
  "not_found",
  "rejected",
  "validation_failed",
  "rate_limited",
  "internal",
  "invalid_code",
  "challenge_expired",
  "mfa_locked",
] as const;

export const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

/** `{ data, message? }`: every successful JSON answer (ok() in handler.ts). */
export function envelope(data: Schema, description = "OK"): Response {
  return {
    description,
    content: {
      "application/json": {
        schema: {
          type: "object",
          required: ["data"],
          properties: { data, message: { type: "string", description: "A confirmation to show, when the action has one." } },
        },
      },
    },
  };
}

/** A JSON request body. */
export function jsonBody(schema: Schema, description?: string) {
  return { required: true, ...(description ? { description } : {}), content: { "application/json": { schema } } };
}

export const pathId = (name = "id", description = "Record id (UUID)."): Parameter => ({ name, in: "path", required: true, description, schema: { type: "string", format: "uuid" } });

export const query = (name: string, schema: Schema, description?: string): Parameter => ({ name, in: "query", ...(description ? { description } : {}), schema });

const r = (name: string) => ({ $ref: `#/components/responses/${name}` });

/** Errors every bearer-token route can answer (the wrapper's checks plus the handler's). */
export const authErrors = { "401": r("Unauthenticated"), "403": r("Forbidden"), "404": r("NotFound"), "429": r("RateLimited"), "500": r("Internal") };
/** Plus the write outcomes of fromAction(): a refused action and field errors. */
export const writeErrors = { ...authErrors, "400": r("InvalidRequest"), "409": r("Rejected"), "422": r("ValidationFailed") };
/** For POST searches: a bad body or filter. */
export const searchErrors = { ...authErrors, "400": r("InvalidRequest"), "422": r("ValidationFailed") };
export const publicErrors = { "400": r("InvalidRequest"), "404": r("NotFound"), "429": r("RateLimited"), "500": r("Internal") };

export const SECURITY = {
  mobile: [{ garageBearer: [] }],
  console: [{ consoleBearer: [] }],
  cookie: [{ garageSession: [] }],
  cron: [{ cronSecret: [] }],
  none: [] as Record<string, string[]>[],
};

const errorBody = (description: string, example?: { code: string; message: string; fieldErrors?: Record<string, string[]> }, headers?: Record<string, unknown>): Response => ({
  description,
  ...(headers ? { headers } : {}),
  content: { "application/json": { schema: { ...ref("ErrorEnvelope"), ...(example ? { example: { error: example } } : {}) } } },
});

export const components = {
  securitySchemes: {
    garageBearer: {
      type: "http",
      scheme: "bearer",
      description:
        "Garage mobile app (/api/v1). The `token` from POST /api/v1/auth/sign-in, sent as `Authorization: Bearer <token>`. Cookies are never accepted on these routes. The whole /api/v1 surface answers 404 unless MOBILE_API_ENABLED=true.",
    },
    consoleBearer: {
      type: "http",
      scheme: "bearer",
      description:
        "CarVolf Console app (/api/console/v1). The token from POST /api/console/v1/auth/sign-in (or its two-factor step). The account must be an active console admin with the route's area. Answers 404 unless CONSOLE_API_ENABLED=true.",
    },
    garageSession: {
      type: "apiKey",
      in: "cookie",
      name: "better-auth.session_token",
      description:
        "Browser session cookie set by the garage web app's sign-in (Better Auth; the prefix differs per surface, and production uses the __Secure- prefix). Used by notifications and backup downloads, which browsers reach through the web app's /api forwarding.",
    },
    cronSecret: {
      type: "http",
      scheme: "bearer",
      description: "Scheduled jobs only: `Authorization: Bearer <CRON_SECRET>`, as Vercel Cron sends it.",
    },
  },
  schemas: {
    ErrorEnvelope: {
      type: "object",
      required: ["error"],
      properties: {
        error: {
          type: "object",
          required: ["code", "message"],
          properties: {
            code: { type: "string", enum: [...API_ERROR_CODES] },
            message: { type: "string", description: "Safe to show to the person." },
            fieldErrors: {
              type: "object",
              description: "422 validation_failed only: messages per body field.",
              additionalProperties: { type: "array", items: { type: "string" } },
            },
          },
        },
      },
    },
    Rupees: { type: "string", pattern: "^-?\\d+(\\.\\d{1,2})?$", description: "An amount in rupees as a decimal string, e.g. \"1250.00\".", example: "1250.00" },
    Paise: { type: "integer", description: "An amount in paise (1 rupee = 100 paise)." },
    Uuid: { type: "string", format: "uuid" },
    DateTime: { type: "string", format: "date-time" },
    SessionUser: {
      type: "object",
      required: ["id", "name", "email"],
      properties: { id: { type: "string" }, name: { type: "string" }, email: { type: "string", format: "email" } },
    },
    SignInRequest: {
      type: "object",
      required: ["email", "password"],
      properties: { email: { type: "string", format: "email", maxLength: 254 }, password: { type: "string", minLength: 1, maxLength: 200 } },
    },
  } as Record<string, Schema>,
  responses: {
    InvalidRequest: errorBody("The body isn't a JSON object, or a parameter is malformed.", { code: "invalid_request", message: "Send a JSON object." }),
    Unauthenticated: errorBody("No token, or the session ended.", { code: "unauthenticated", message: "Sign in again." }),
    Forbidden: errorBody("Signed in, but not allowed: missing permission, or the account must change its password or set up two-step sign-in on the web first (codes forbidden, password_change_required, mfa_setup_required)."),
    NotFound: errorBody("No such record at this garage, or this API is switched off on the deployment.", { code: "not_found", message: "Not found." }),
    Rejected: errorBody("The action was refused by a business rule (for example the job card is closed).", { code: "rejected", message: "This job card is already closed." }),
    ValidationFailed: errorBody("Some fields are wrong; fieldErrors says which.", { code: "validation_failed", message: "Check the highlighted fields.", fieldErrors: { email: ["Enter your email address."] } }),
    RateLimited: errorBody("Too many requests.", { code: "rate_limited", message: "Too many requests. Wait a minute and try again." }, {
      "retry-after": { description: "Seconds to wait before trying again.", schema: { type: "integer" } },
    }),
    Internal: errorBody("Unexpected server error (reported to the error tracker).", { code: "internal", message: "The server couldn't finish that. Try again." }),
  } as Record<string, Response>,
};
