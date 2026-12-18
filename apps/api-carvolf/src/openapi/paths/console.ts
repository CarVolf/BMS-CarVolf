import type { Paths, Response, Schema } from "../types";
import { authErrors, envelope, jsonBody, pathId, publicErrors, ref, searchErrors, SECURITY, writeErrors } from "../components";

/*
 * CarVolf Console app API (/api/console/v1), docs/architecture/console-mobile-api.md. Every route
 * goes through consoleRoute (bearer token, active console admin, the route's area, optional Super
 * Admin) except sign-in and the two code steps, which use publicConsoleRoute. The whole surface
 * answers 404 unless CONSOLE_API_ENABLED=true on the console deployment.
 *
 * Shapes follow the route handlers in src/app/api/console/v1 and the queries/actions they call in
 * packages/core/src/features/platform. Money is integer paise.
 */

// ---------- Shared pieces ----------

const str = { type: "string" };
const strOrNull = { type: ["string", "null"] };
const int = { type: "integer" };
const bool = { type: "boolean" };
const dateTime = ref("DateTime");
const dateTimeOrNull = { type: ["string", "null"], format: "date-time" };
const uuid = ref("Uuid");
const paiseOrNull = { type: ["integer", "null"], description: "Paise; null when not set." };

const obj = (properties: Record<string, Schema>, required: string[] = Object.keys(properties), extra: Schema = {}): Schema => ({
  type: "object",
  required,
  properties,
  ...extra,
});

const arrayOf = (items: Schema): Schema => ({ type: "array", items });

const errorEnvelope = (description: string): Response => ({
  description,
  content: { "application/json": { schema: ref("ErrorEnvelope") } },
});

const validationFailed = searchErrors["422"];

/** DisplayValue in features/platform/approvals/queries.ts, as the route sends it. */
const DisplayValue = obj({ text: str, mono: { type: "boolean", description: "Show in a monospace font (GSTIN)." }, empty: { type: "boolean", description: "Not set." } });

/** A fromAction() success that carries no data (`data: null`), with the web's toast in `message`. */
const actionOk = (description = "Done. `message` is the web's confirmation text."): Response => envelope({ type: "null" }, description);

/** fromAction() for the masters' save actions: `{ id }` of the row created or updated. */
const savedId = (description: string): Response => envelope(obj({ id: uuid }), description);

const PAGE = { page: { type: "integer", minimum: 1, maximum: 10000, default: 1 } };
const limit = (def: number) => ({ type: "integer", minimum: 1, maximum: 50, default: def });
const searchQ = { type: "string", maxLength: 100, description: "Free-text search. Sent in the body so it never reaches a URL or a log." };

const pageFields = { page: int, limit: int, total: int };

const GARAGE_STATUSES = ["pending", "trial", "active", "inactive", "suspended"];
const SUBSCRIPTION_STATUSES = ["trialing", "active", "past_due", "cancelled", "expired"];
const CYCLES = ["monthly", "yearly"];
const PLATFORM_AREAS = ["garages", "approvals", "plans", "features", "vehicle_master", "service_master", "locations", "parts_master", "admins", "branding"];
const RECORD_STATUSES = ["active", "invited", "disabled"];

const SignedInUser = obj({ id: str, name: str, email: { type: "string", format: "email" } });

/** SignedIn in packages/core/src/server/api/console-auth.ts. */
const signedInProps: Record<string, Schema> = {
  token: { type: "string", description: "Signed session token. Send as `Authorization: Bearer <token>`." },
  expiresAt: { ...dateTime, description: "Idle expiry (30 minutes, refreshed with use)." },
  absoluteExpiresAt: { ...dateTimeOrNull, description: "Hard cut 12 hours after sign-in, whatever the activity." },
  user: SignedInUser,
  deviceToken: { type: "string", description: "Only when this phone is now trusted: send it with the next password instead of a code. Keep it sealed." },
  deviceTrustedUntil: { ...dateTime, description: "Only with deviceToken: when the trust ends (30 days)." },
};
const SignedIn = obj(signedInProps, ["token", "expiresAt", "absoluteExpiresAt", "user"]);

/** MasterRow in packages/core/src/server/api/console-master.ts: one list row the app shows. */
const masterRow = (values?: Schema): Schema =>
  obj(
    {
      id: uuid,
      name: str,
      detail: { ...strOrNull, description: "Detail line, e.g. \"State · Code RJ · GST 08\"." },
      meta: { ...strOrNull, description: "Counts line, e.g. \"12 models · 1 vehicle\"." },
      status: { ...strOrNull, description: "The row's status when the list has one (e.g. active, inactive, upcoming)." },
      ...(values ? { values } : {}),
    },
    ["id", "name", "detail", "meta", "status"],
  );

const masterStats = { type: ["array", "null"], description: "Only with withSummary: the area's counts.", items: obj({ label: str, value: int }) };

const masterSearchBody = (kinds: string[]) =>
  jsonBody(
    obj(
      {
        kind: { type: "string", enum: kinds },
        q: searchQ,
        ...PAGE,
        limit: limit(25),
        withSummary: { type: "boolean", default: false, description: "Also return the area's counts (first page)." },
      },
      ["kind"],
    ),
  );

const masterSearchResult = (row: Schema) => envelope(obj({ items: arrayOf(row), ...pageFields, stats: masterStats }));

const name60 = (what: string) => ({ type: "string", minLength: 1, maxLength: 60, description: `The ${what}. Trimmed; inner whitespace collapsed.` });

const StateBody = obj({
  name: name60("state name"),
  code: { type: "string", pattern: "^[A-Za-z]{2}$", description: "RTO code, two letters (upper-cased), e.g. RJ." },
  gstCode: { type: "string", pattern: "^\\d{2}$", description: "GST state code, two digits 01–99, e.g. 08." },
  isUnionTerritory: bool,
});
const CityBody = obj({ stateId: uuid, name: name60("city name") });
const PartCategoryBody = obj(
  {
    name: name60("category name"),
    hsnCode: { type: "string", pattern: "^(\\d{4,8})?$", description: "HSN, 4 to 8 digits. Empty or omitted clears it." },
    defaultTaxRate: {
      type: "string",
      enum: ["", "0", "500", "1200", "1800", "2800", "4000"],
      description: "Default GST rate as a string of basis points (\"1800\" is 18%). Empty or omitted clears it.",
    },
  },
  ["name"],
);
const PartBrandBody = obj({ name: name60("brand name"), isOem: bool });

const FeatureChange = {
  moduleKeys: { type: "array", minItems: 1, maxItems: 40, items: { type: "string", description: "A switchable module key (not an always-on module)." } },
  target: { type: "string", enum: ["on", "off", "plan"], description: "on/off override the plan; plan removes the override." },
  reason: { type: "string", maxLength: 300, description: "Required (at least 3 characters) for on and off; saved in the garages' activity logs." },
};
const featureResult = envelope(obj({ garages: { type: "integer", description: "Garages the change reached." }, changes: { type: "integer", description: "Overrides written or removed; 0 means nothing changed." } }), "Applied. `message` is the web's confirmation.");

const monthPoint = obj({ month: { type: "string", description: "YYYY-MM (India time)." }, label: { type: "string", description: "Short month name." }, value: int });

const TAG = {
  auth: "Console · Auth",
  account: "Console · Account",
  garages: "Console · Garages",
  approvals: "Console · Approvals",
  plans: "Console · Plans",
  features: "Console · Features",
  admins: "Console · Admins",
  branding: "Console · Branding",
  master: "Console · Master data",
};

/** Rupees as text, "" for none (planSchema / addonSchema in core features/platform/plans/schemas.ts). */
const rupeesText = (description: string): Schema => ({ type: "string", description, examples: ["2999", "2999.50", ""] });
const countText = (description: string): Schema => ({ type: "string", description: `${description} Whole number from 1 as text; "" for unlimited.` });

/** The web's plan form (planFormSchema). */
const PlanBody = obj(
  {
    code: { type: "string", pattern: "^[a-z][a-z0-9_]{1,31}$", description: "2–32 lowercase letters, digits or _, starting with a letter. Locked once garages have used the plan." },
    name: { type: "string", minLength: 1, maxLength: 60 },
    description: { type: "string", maxLength: 300, description: '"" for none.' },
    priceMonthly: rupeesText('Monthly price in rupees; "" means contact sales.'),
    priceYearly: rupeesText('Per-month price when billed yearly, in rupees; "" means contact sales.'),
    maxBranches: countText("Branch limit (up to 1000)."),
    maxStaff: countText("Staff limit (up to 100000)."),
    maxVehiclesPerMonth: countText("Vehicles per month (up to 10000000)."),
    trialDays: { type: "string", pattern: "^\\d+$", description: "0 to 90, as text." },
    sortOrder: { type: "string", pattern: "^\\d+$", description: "Display order, 0 to 99, as text." },
    isPopular: bool,
    isPublic: bool,
    isActive: bool,
    addonIds: { type: "array", items: uuid, maxItems: 200, description: "Add-ons garages on this plan can buy." },
  },
  ["code", "name", "priceMonthly", "priceYearly", "maxBranches", "maxStaff", "maxVehiclesPerMonth", "trialDays", "sortOrder", "isPopular", "isPublic", "isActive"],
);

/** The web's add-on form (addonSchema). */
const AddonBody = obj({
  code: { type: "string", pattern: "^[a-z][a-z0-9_]{1,31}$", description: "Locked once garages have bought it." },
  name: { type: "string", minLength: 1, maxLength: 80 },
  unit: { type: "string", enum: ["month", "user", "branch", "booking", "credit_pack", "gb"] },
  price: { type: "string", description: "Price in rupees as text, e.g. \"499\"." },
  isActive: bool,
});

const area = (a: string, superAdmin = false) => `Requires the \`${a}\` console area${superAdmin ? "; Super Admin only" : ""}.`;

// ---------- Paths ----------

export const consolePaths: Paths = {
  // ----- Auth -----
  "/api/console/v1/auth/sign-in": {
    post: {
      tags: [TAG.auth],
      summary: "Sign in (password step)",
      description:
        "Email and password. Usually answers with a `challenge` for the code step (`twoFactorRequired: true`); send it with a code to /auth/two-factor/totp or /auth/two-factor/backup-code within 10 minutes. With a `deviceToken` the two-factor plugin accepts (a trusted phone), answers instead with the session itself and a renewed `deviceToken` (the old one stops working). A malformed or refused deviceToken just means a code. Per-IP limit (5 a minute) plus a per-account limit. An account without two-step sign-in set up gets no session: 403 mfa_setup_required.",
      operationId: "consoleSignIn",
      security: SECURITY.none,
      requestBody: jsonBody(
        obj(
          {
            email: { type: "string", format: "email", maxLength: 254, description: "Trimmed and lower-cased." },
            password: { type: "string", minLength: 1, maxLength: 200 },
            deviceToken: { type: ["string", "null"], maxLength: 512, pattern: "^[A-Za-z0-9%._~!-]+$", description: "A trusted phone's token from an earlier code step. Anything malformed is ignored." },
          },
          ["email", "password"],
        ),
      ),
      responses: {
        "200": envelope(
          {
            oneOf: [
              obj(
                {
                  twoFactorRequired: { type: "boolean", const: true },
                  challenge: { type: "string", description: "Opaque; send it back with the code. Never log it." },
                  challengeExpiresAt: dateTime,
                  methods: { type: "array", items: { type: "string", enum: ["totp", "backup_code"] } },
                },
              ),
              obj({ twoFactorRequired: { type: "boolean", const: false }, ...signedInProps }, ["twoFactorRequired", "token", "expiresAt", "absoluteExpiresAt", "user", "deviceToken", "deviceTrustedUntil"]),
            ],
          },
          "A challenge for the code step, or (trusted phone) the session.",
        ),
        ...publicErrors,
        "401": errorEnvelope("`invalid_credentials`: email or password is wrong."),
        "403": errorEnvelope("`mfa_setup_required`: set up two-step sign-in on the web first (no session is kept); or `forbidden`: not an active console admin."),
        "422": validationFailed,
        "429": errorEnvelope("`rate_limited`: too many sign-in attempts (per IP or per account). See Retry-After."),
      },
    },
  },
  "/api/console/v1/auth/two-factor/totp": {
    post: {
      tags: [TAG.auth],
      summary: "Sign in (authenticator code)",
      description:
        "The code step with the authenticator app's 6 digits and the `challenge` from sign-in. With `trustDevice: true` the answer also carries a `deviceToken` (30 days) for the next sign-in. Per-IP limit (10 per 10 minutes); five wrong codes per challenge, and five in a row lock the account's code check for 15 minutes.",
      operationId: "consoleVerifyTotp",
      security: SECURITY.none,
      requestBody: jsonBody(
        obj(
          {
            challenge: { type: "string", minLength: 1, maxLength: 512, pattern: "^[A-Za-z0-9%._~-]+$" },
            code: { type: "string", pattern: "^\\d{6}$", description: "6 digits (trimmed)." },
            trustDevice: { type: ["boolean", "null"], description: "Trust this phone: return a deviceToken." },
          },
          ["challenge", "code"],
        ),
      ),
      responses: {
        "200": envelope(SignedIn, "Signed in. deviceToken and deviceTrustedUntil only when trustDevice was true."),
        ...publicErrors,
        "401": errorEnvelope("`invalid_code`: wrong code (stay on the code screen); `challenge_expired`: expired, used, malformed or out of tries (back to email and password)."),
        "403": errorEnvelope("`forbidden`: the account is no longer an active console admin."),
        "422": validationFailed,
        "429": errorEnvelope("`mfa_locked`: too many wrong codes, the code check is locked for 15 minutes; or `rate_limited` (per IP). See Retry-After."),
      },
    },
  },
  "/api/console/v1/auth/two-factor/backup-code": {
    post: {
      tags: [TAG.auth],
      summary: "Sign in (backup code)",
      description:
        "The code step with one of the account's backup codes and the `challenge` from sign-in. The code is used up. A backup code never trusts the phone (no deviceToken), whatever is sent. Same limits as the authenticator step.",
      operationId: "consoleVerifyBackupCode",
      security: SECURITY.none,
      requestBody: jsonBody(
        obj({
          challenge: { type: "string", minLength: 1, maxLength: 512, pattern: "^[A-Za-z0-9%._~-]+$" },
          code: { type: "string", minLength: 1, maxLength: 32, pattern: "^[A-Za-z0-9-]+$", description: "As shown, dash included, e.g. AbCdE-fGhIj." },
        }),
      ),
      responses: {
        "200": envelope(obj({ token: signedInProps.token!, expiresAt: signedInProps.expiresAt!, absoluteExpiresAt: signedInProps.absoluteExpiresAt!, user: SignedInUser }), "Signed in."),
        ...publicErrors,
        "401": errorEnvelope("`invalid_code`: wrong or already used backup code; `challenge_expired`: expired, used, malformed or out of tries (back to email and password)."),
        "403": errorEnvelope("`forbidden`: the account is no longer an active console admin."),
        "422": validationFailed,
        "429": errorEnvelope("`mfa_locked`: too many wrong codes, the code check is locked for 15 minutes; or `rate_limited` (per IP). See Retry-After."),
      },
    },
  },
  "/api/console/v1/auth/sign-out": {
    post: {
      tags: [TAG.auth],
      summary: "Sign out",
      description: "Ends this token's session only (audited as sign_out). Any console admin; no area needed. No body.",
      operationId: "consoleSignOut",
      security: SECURITY.console,
      responses: { "200": envelope({ type: "null" }, "Signed out."), ...authErrors },
    },
  },

  // ----- Account -----
  "/api/console/v1/me": {
    get: {
      tags: [TAG.account],
      summary: "Signed-in admin",
      description:
        "The signed-in console admin, their role and areas, and when this session ends (idle and absolute), so the app can warn before the 12-hour cut. Show only these areas and hide Super Admin actions for Admins; the server still checks every call. Any console admin.",
      operationId: "consoleGetMe",
      security: SECURITY.console,
      responses: {
        "200": envelope(
          obj({
            user: { ...ref("SessionUser"), description: "The signed-in user (session context)." },
            platform: obj({ role: { type: "string", enum: ["super_admin", "admin"] }, areas: arrayOf({ type: "string", enum: PLATFORM_AREAS }) }),
            session: { oneOf: [obj({ expiresAt: dateTime, absoluteExpiresAt: dateTimeOrNull }), { type: "null" }] },
          }),
        ),
        ...authErrors,
      },
    },
  },
  "/api/console/v1/overview": {
    get: {
      tags: [TAG.account],
      summary: "Console overview figures",
      description:
        "The console's opening figures, as the /admin page shows them. Each block is null unless the admin has its area: garages and jobs need `garages`; plans needs `garages` or `plans`. Any console admin. Money in paise.",
      operationId: "consoleGetOverview",
      security: SECURITY.console,
      responses: {
        "200": envelope(
          obj({
            garages: {
              oneOf: [
                obj({
                  byStatus: arrayOf(obj({ status: { type: "string", enum: GARAGE_STATUSES }, n: int })),
                  newGarages: { ...arrayOf(monthPoint), description: "Garages created per month, last six months, oldest first." },
                  newThisMonth: int,
                  byState: { ...arrayOf(obj({ name: str, n: int })), description: "Top six states by primary branch." },
                  topByVehicles: { ...arrayOf(obj({ id: uuid, name: str, code: str, vehicles: int })), description: "Up to five garages with the most vehicles (zero left out)." },
                  vehicles: { type: "integer", description: "Vehicles across every live garage." },
                }),
                { type: "null" },
              ],
            },
            jobs: { oneOf: [obj({ series: { ...arrayOf(monthPoint), description: "Jobs opened per month, last six months." }, thisMonth: int }), { type: "null" }] },
            plans: {
              oneOf: [
                obj({
                  byPlan: arrayOf(obj({ code: str, name: str, n: { type: "integer", description: "Live subscriptions (trials included)." } })),
                  mrr: { type: "integer", description: "Monthly recurring revenue in paise (yearly ÷ 12; trials excluded)." },
                  paying: int,
                  trials: int,
                }),
                { type: "null" },
              ],
            },
          }),
        ),
        ...authErrors,
      },
    },
  },

  // ----- Garages -----
  "/api/console/v1/garages/search": {
    post: {
      tags: [TAG.garages],
      summary: "Search garages",
      description: `The Garages list, filtered, sorted and paged as on the web. Rows carry what the list shows; contact details stay on the garage's own screen. ${area("garages")}`,
      operationId: "consoleSearchGarages",
      security: SECURITY.console,
      requestBody: jsonBody(
        obj(
          {
            q: { ...searchQ, description: "Name, code, GSTIN or email. In the body so it never reaches a URL or a log." },
            status: { type: "string", enum: [...GARAGE_STATUSES, "archived"], description: "A garage status, or archived for archived garages instead of live ones." },
            planId: uuid,
            cityId: uuid,
            sort: { type: "string", enum: ["name", "joined", "status", "vehicles"], description: "Default: newest joined first." },
            dir: { type: "string", enum: ["asc", "desc"], description: "With sort; default asc." },
            ...PAGE,
            limit: limit(25),
            withSummary: { type: "boolean", default: false, description: "Also return the status counts and the plan and city filter choices." },
          },
          [],
        ),
      ),
      responses: {
        "200": envelope(
          obj({
            items: arrayOf(
              obj({
                id: uuid,
                name: str,
                code: str,
                status: { type: "string", enum: GARAGE_STATUSES },
                ownerName: strOrNull,
                city: strOrNull,
                state: strOrNull,
                planName: strOrNull,
                cycle: { type: ["string", "null"], enum: [...CYCLES, null] },
                vehicles: int,
                createdAt: dateTime,
                archivedAt: dateTimeOrNull,
              }),
            ),
            ...pageFields,
            stats: { oneOf: [obj({ total: int, active: int, pending: int, inactive: int, archived: int }), { type: "null" }], description: "Only with withSummary." },
            filters: {
              oneOf: [obj({ plans: arrayOf(obj({ id: uuid, name: str })), cities: arrayOf(obj({ id: uuid, name: str })) }), { type: "null" }],
              description: "Only with withSummary.",
            },
          }),
        ),
        ...searchErrors,
      },
    },
  },
  "/api/console/v1/garages/{id}": {
    get: {
      tags: [TAG.garages],
      summary: "Get a garage",
      description: `One live garage's header and overview (details, branches, owner, recent history), as the console's garage page shows them. Archived or unknown: 404. ${area("garages")}`,
      operationId: "consoleGetGarage",
      security: SECURITY.console,
      parameters: [pathId("id", "Garage id (UUID).")],
      responses: {
        "200": envelope(
          obj({
            id: uuid,
            name: str,
            code: str,
            status: { type: "string", enum: GARAGE_STATUSES },
            requiresApproval: bool,
            plan: {
              oneOf: [
                obj({ id: uuid, name: strOrNull, cycle: { type: ["string", "null"], enum: [...CYCLES, null] }, status: { type: ["string", "null"], enum: [...SUBSCRIPTION_STATUSES, null] } }),
                { type: "null" },
              ],
              description: "The live subscription, or null.",
            },
            legalName: strOrNull,
            type: { type: "string", enum: ["independent", "franchise", "authorised_service_centre", "multi_brand", "detailing_studio"] },
            gstin: strOrNull,
            phone: strOrNull,
            email: strOrNull,
            website: strOrNull,
            createdAt: dateTime,
            approvedAt: dateTimeOrNull,
            owner: { oneOf: [obj({ name: str, email: strOrNull, phone: strOrNull }), { type: "null" }], description: "The first Garage Admin." },
            branches: arrayOf(
              obj({
                id: uuid,
                name: str,
                code: str,
                isPrimary: bool,
                status: { type: "string", enum: RECORD_STATUSES },
                city: strOrNull,
                state: strOrNull,
                addressLine1: strOrNull,
                addressLine2: strOrNull,
                pincode: strOrNull,
                phone: strOrNull,
              }),
            ),
            history: { ...arrayOf(obj({ id: uuid, action: str, summary: strOrNull, actor: strOrNull, at: dateTime })), description: "Last 20 garage and subscription events, newest first." },
          }),
        ),
        ...authErrors,
      },
    },
  },
  "/api/console/v1/garages/{id}/approve": {
    post: {
      tags: [TAG.garages],
      summary: "Approve a pending garage",
      description: `A garage waiting for approval goes to trial or active (matching its subscription) and its Garage Admins are emailed, through the web's own action. A garage that isn't pending is refused (409). No body. ${area("garages")}`,
      operationId: "consoleApproveGarage",
      security: SECURITY.console,
      parameters: [pathId("id", "Garage id (UUID).")],
      responses: { "200": actionOk("Approved. `message` says how many Garage Admins were emailed."), ...writeErrors },
    },
  },
  "/api/console/v1/garages/{id}/status": {
    post: {
      tags: [TAG.garages],
      summary: "Set a garage's status",
      description: `Activate (back to trial or active), deactivate or suspend a garage, through the web's own action. Deactivating or suspending needs a reason, which the garage team sees in its activity log. ${area("garages")}`,
      operationId: "consoleSetGarageStatus",
      security: SECURITY.console,
      parameters: [pathId("id", "Garage id (UUID).")],
      requestBody: jsonBody(
        obj(
          {
            status: { type: "string", enum: ["active", "inactive", "suspended"] },
            reason: { type: "string", maxLength: 500, description: "Required for inactive and suspended." },
          },
          ["status"],
        ),
      ),
      responses: { "200": actionOk(), ...writeErrors },
    },
  },

  // ----- Approvals -----
  "/api/console/v1/approvals/search": {
    post: {
      tags: [TAG.approvals],
      summary: "Search change requests",
      description: `The Pending Approvals queue, as on the web. Pending requests come oldest first and show today's value beside the requested one; decided ones come newest first. The supporting file is named, not served. ${area("approvals")}`,
      operationId: "consoleSearchApprovals",
      security: SECURITY.console,
      requestBody: jsonBody(obj({ status: { type: "string", enum: ["pending", "approved", "rejected"], default: "pending" }, ...PAGE, limit: limit(20) }, [])),
      responses: {
        "200": envelope(
          obj({
            items: arrayOf(
              obj({
                id: uuid,
                status: { type: "string", enum: ["pending", "approved", "rejected"] },
                garage: obj({ id: uuid, name: str, code: str }),
                branchName: strOrNull,
                type: { type: "string", description: "e.g. Name Change, GSTIN Change, Address Change, Plan Upgrade." },
                label: { type: "string", description: "The field, e.g. Garage Name, GSTIN, Registered Address, Plan." },
                requestedBy: strOrNull,
                createdAt: dateTime,
                reviewedBy: strOrNull,
                reviewedAt: dateTimeOrNull,
                reviewNote: strOrNull,
                fileName: { ...strOrNull, description: "CarVolf's supporting file on the decision, if any (served on the web only)." },
                current: DisplayValue,
                requested: DisplayValue,
                filed: DisplayValue,
                stale: { type: "boolean", description: "The current value changed since the request was filed." },
                targetMissing: bool,
                invalid: { ...strOrNull, description: "Why the requested value can't be applied, if it can't." },
                warnings: arrayOf(str),
              }),
            ),
            ...pageFields,
            counts: obj({ pending: int, approved: int, rejected: int }),
          }),
        ),
        ...searchErrors,
      },
    },
  },
  "/api/console/v1/approvals/{id}/approve": {
    post: {
      tags: [TAG.approvals],
      summary: "Approve a change request",
      description: `Approve a garage's change request and apply it, through the web's own action (which checks the approvals area again). A request whose current value changed since it was filed is refused with 422 fieldErrors.stale until acknowledgeStale is sent, as on the web. The supporting file stays on the web. ${area("approvals")}`,
      operationId: "consoleApproveChangeRequest",
      security: SECURITY.console,
      parameters: [pathId("id", "Change request id (UUID).")],
      requestBody: jsonBody(
        obj(
          {
            note: { type: "string", maxLength: 500, description: "Optional review note." },
            acknowledgeStale: { type: "boolean", default: false, description: "Apply even though the current value changed since filing." },
          },
          [],
        ),
      ),
      responses: { "200": envelope(obj({}, [], { additionalProperties: false }), "Approved and applied. `data` is an empty object."), ...writeErrors },
    },
  },
  "/api/console/v1/approvals/{id}/reject": {
    post: {
      tags: [TAG.approvals],
      summary: "Reject a change request",
      description: `Reject a garage's change request; the current value stays. The note is required (the garage sees it), through the web's own action. ${area("approvals")}`,
      operationId: "consoleRejectChangeRequest",
      security: SECURITY.console,
      parameters: [pathId("id", "Change request id (UUID).")],
      requestBody: jsonBody(obj({ note: { type: "string", minLength: 3, maxLength: 500, description: "Why the change is rejected (trimmed)." } })),
      responses: { "200": actionOk("Rejected. The current value stays."), ...writeErrors },
    },
  },

  // ----- Plans -----
  "/api/console/v1/plans": {
    get: {
      tags: [TAG.plans],
      summary: "Plans, add-ons and totals",
      description: `The plans and add-ons garages can be on, with live usage, and the subscription totals, as the web's Plans pages show them. Prices in paise; a null price means "contact sales" and a null limit means unlimited. Each plan also carries what the edit form needs: display order, the add-ons it offers, and whether garages have used it (then its code is locked). ${area("plans")}`,
      operationId: "consoleListPlans",
      security: SECURITY.console,
      responses: {
        "200": envelope(
          obj({
            plans: arrayOf(
              obj({
                id: uuid,
                code: str,
                name: str,
                description: strOrNull,
                priceMonthly: paiseOrNull,
                priceYearly: paiseOrNull,
                maxBranches: { type: ["integer", "null"] },
                maxStaff: { type: ["integer", "null"] },
                maxVehiclesPerMonth: { type: ["integer", "null"] },
                trialDays: int,
                sortOrder: { type: "integer", description: "Display order." },
                isPopular: bool,
                isPublic: bool,
                isActive: bool,
                liveGarages: { type: "integer", description: "Garages with a live subscription on this plan." },
                everUsed: { type: "boolean", description: "Garages have been on this plan; its code can no longer change." },
                addonIds: { type: "array", items: uuid, description: "Add-ons garages on this plan can buy." },
              }),
            ),
            addons: arrayOf(
              obj({
                id: uuid,
                code: str,
                name: str,
                unit: { type: "string", description: "e.g. month, booking, user, branch, credit_pack, gb." },
                price: ref("Paise"),
                isActive: bool,
                garages: { type: "integer", description: "Garages with this add-on now." },
              }),
            ),
            totals: obj({
              live: int,
              trialing: int,
              pastDue: int,
              mrr: { type: "integer", description: "Monthly recurring revenue in paise." },
              unpriced: { type: "integer", description: "Live subscriptions with no price to count." },
            }),
          }),
        ),
        ...authErrors,
      },
    },
    post: {
      tags: [TAG.plans],
      summary: "Create a plan",
      description: `Create a plan through the web's own action. Left out, addonIds gives the plan every active add-on. Choose its modules afterwards in Plan Access on the web. ${area("plans", true)}`,
      operationId: "consoleCreatePlan",
      security: SECURITY.console,
      requestBody: jsonBody(PlanBody),
      responses: { "201": savedId("Created."), ...writeErrors },
    },
  },
  "/api/console/v1/plans/{id}": {
    put: {
      tags: [TAG.plans],
      summary: "Edit a plan",
      description: `Edit a plan through the web's own action. Left out, addonIds keeps the plan's add-ons. A code garages have used can't change (422 on code). ${area("plans", true)}`,
      operationId: "consoleUpdatePlan",
      security: SECURITY.console,
      parameters: [pathId("id", "Plan id (UUID). A malformed id answers 404.")],
      requestBody: jsonBody(PlanBody),
      responses: { "200": savedId("Saved."), ...writeErrors },
    },
    delete: {
      tags: [TAG.plans],
      summary: "Delete a plan",
      description: `A plan garages are on is refused (409); one they used before is archived instead, so their past subscriptions still show it. ${area("plans", true)}`,
      operationId: "consoleDeletePlan",
      security: SECURITY.console,
      parameters: [pathId("id", "Plan id (UUID). A malformed id answers 404.")],
      responses: { "200": actionOk("Deleted or archived."), ...writeErrors },
    },
  },
  "/api/console/v1/plans/addons": {
    post: {
      tags: [TAG.plans],
      summary: "Add an add-on",
      description: `Add an add-on through the web's own action. ${area("plans", true)}`,
      operationId: "consoleCreateAddon",
      security: SECURITY.console,
      requestBody: jsonBody(AddonBody),
      responses: { "201": savedId("Created."), ...writeErrors },
    },
  },
  "/api/console/v1/plans/addons/{id}": {
    put: {
      tags: [TAG.plans],
      summary: "Edit an add-on",
      description: `Edit an add-on. A code garages have bought can't change. ${area("plans", true)}`,
      operationId: "consoleUpdateAddon",
      security: SECURITY.console,
      parameters: [pathId("id", "Add-on id (UUID). A malformed id answers 404.")],
      requestBody: jsonBody(AddonBody),
      responses: { "200": savedId("Saved."), ...writeErrors },
    },
    delete: {
      tags: [TAG.plans],
      summary: "Delete an add-on",
      description: `One garages have bought is refused (409): mark it inactive instead. ${area("plans", true)}`,
      operationId: "consoleDeleteAddon",
      security: SECURITY.console,
      parameters: [pathId("id", "Add-on id (UUID). A malformed id answers 404.")],
      responses: { "200": actionOk("Deleted."), ...writeErrors },
    },
  },
  "/api/console/v1/plans/subscriptions/search": {
    post: {
      tags: [TAG.plans],
      summary: "Search subscriptions",
      description: `Every garage's subscription, filtered and paged as on the web (earliest period end first). ${area("plans")}`,
      operationId: "consoleSearchSubscriptions",
      security: SECURITY.console,
      requestBody: jsonBody(
        obj(
          {
            q: { ...searchQ, description: "Garage name or code." },
            status: { type: "string", enum: ["live", ...SUBSCRIPTION_STATUSES, "all"], default: "all", description: "live = trialing, active or past_due." },
            cycle: { type: "string", enum: CYCLES },
            planId: uuid,
            ...PAGE,
            limit: limit(25),
          },
          [],
        ),
      ),
      responses: {
        "200": envelope(
          obj({
            items: arrayOf(
              obj({
                id: uuid,
                garage: obj({ id: uuid, name: str, code: str }),
                planName: str,
                cycle: { type: "string", enum: CYCLES },
                status: { type: "string", enum: SUBSCRIPTION_STATUSES },
                mrr: { type: ["integer", "null"], description: "Monthly figure in paise; null when unpriced." },
                periodEnd: dateTime,
                trialEndsAt: dateTimeOrNull,
                seatsUsed: { type: "integer", description: "Active signed-up staff, Garage Admins excluded." },
                maxStaff: { type: ["integer", "null"], description: "null = unlimited." },
                lapsed: { type: "boolean", description: "Live, but the trial or period end has passed (renewal not recorded)." },
              }),
            ),
            ...pageFields,
          }),
        ),
        ...searchErrors,
      },
    },
  },

  // ----- Features -----
  "/api/console/v1/features": {
    get: {
      tags: [TAG.features],
      summary: "Feature matrix",
      description: `Every switchable module, with how many garages have it on and how many have an override, as the web's Features page shows them. Per-garage detail is /features/garages/{id}. ${area("features")}`,
      operationId: "consoleGetFeatureMatrix",
      security: SECURITY.console,
      responses: {
        "200": envelope(
          obj({
            garages: { type: "integer", description: "Live garages counted." },
            modules: arrayOf(obj({ key: str, label: str, on: { type: "integer", description: "Garages it's on for." }, overridden: { type: "integer", description: "Garages with an override on it." } })),
          }),
        ),
        ...authErrors,
      },
    },
    post: {
      tags: [TAG.features],
      summary: "Switch features for every garage",
      description: `Switch modules on or off for every garage, or back to each garage's plan, as the web's Features page does. allGarages must be sent as true (400 otherwise), so a request that lost its garage id can never reach every garage. On and off need a reason (422 fieldErrors.reason). ${area("features")}`,
      operationId: "consoleApplyFeaturesAllGarages",
      security: SECURITY.console,
      requestBody: jsonBody(obj({ allGarages: { type: "boolean", const: true }, ...FeatureChange }, ["allGarages", "moduleKeys", "target"])),
      responses: { "200": featureResult, ...writeErrors },
    },
  },
  "/api/console/v1/features/garages/{id}": {
    get: {
      tags: [TAG.features],
      summary: "A garage's features",
      description: `One garage's modules: plan default, override and the effect. Who changed an override stays on the web. ${area("features")}`,
      operationId: "consoleGetGarageFeatures",
      security: SECURITY.console,
      parameters: [pathId("id", "Garage id (UUID).")],
      responses: {
        "200": envelope(
          obj({
            garage: obj({ id: uuid, name: str, code: str, status: { type: "string", enum: GARAGE_STATUSES } }),
            plan: { oneOf: [obj({ id: uuid, name: str }), { type: "null" }] },
            modules: arrayOf(
              obj({
                key: str,
                label: str,
                alwaysOn: bool,
                planDefault: bool,
                override: { oneOf: [obj({ enabled: bool, reason: strOrNull, updatedAt: dateTime }), { type: "null" }] },
                effective: bool,
              }),
            ),
          }),
        ),
        ...authErrors,
      },
    },
    post: {
      tags: [TAG.features],
      summary: "Switch a garage's features",
      description: `Switch modules on or off for this garage, or back to its plan, through the web's own action. On and off need a reason, saved in the garage's activity log. ${area("features")}`,
      operationId: "consoleApplyGarageFeatures",
      security: SECURITY.console,
      parameters: [pathId("id", "Garage id (UUID).")],
      requestBody: jsonBody(obj(FeatureChange, ["moduleKeys", "target"])),
      responses: { "200": featureResult, ...writeErrors },
    },
  },

  // ----- Admins -----
  "/api/console/v1/admins/search": {
    post: {
      tags: [TAG.admins],
      summary: "Search console admins",
      description: `Who can sign in to the console, and their role and areas. Contact details, personal details and sign-in set-up are left out. ${area("admins")}`,
      operationId: "consoleSearchAdmins",
      security: SECURITY.console,
      requestBody: jsonBody(
        obj(
          {
            q: { ...searchQ, description: "Name or email." },
            role: { type: "string", enum: ["super_admin", "admin"] },
            status: { type: "string", enum: RECORD_STATUSES },
            sort: { type: "string", enum: ["name", "role", "status", "added"] },
            dir: { type: "string", enum: ["asc", "desc"] },
            ...PAGE,
            limit: limit(25),
            withSummary: { type: "boolean", default: false, description: "Also return the counts." },
          },
          [],
        ),
      ),
      responses: {
        "200": envelope(
          obj({
            items: arrayOf(
              obj({
                id: uuid,
                name: str,
                role: { type: "string", enum: ["super_admin", "admin"] },
                areas: arrayOf({ type: "string", enum: PLATFORM_AREAS }),
                platformRoleId: { type: ["string", "null"], format: "uuid", description: "The console role an Admin's areas follow; null when the areas are ticked one by one." },
                department: strOrNull,
                status: { type: "string", enum: RECORD_STATUSES },
                invitedByName: strOrNull,
                createdAt: dateTime,
                isSelf: { type: "boolean", description: "The caller's own row: their role and access can't change here." },
              }),
            ),
            ...pageFields,
            stats: {
              oneOf: [obj({ total: int, superAdmins: { type: "integer", description: "Active." }, admins: { type: "integer", description: "Active." }, invited: int }), { type: "null" }],
              description: "Only with withSummary.",
            },
          }),
        ),
        ...searchErrors,
      },
    },
  },

  "/api/console/v1/admins/options": {
    get: {
      tags: [TAG.admins],
      summary: "Console roles",
      description: `The console roles (Console Settings → Roles) an Admin's access can follow, with the areas each opens. ${area("admins")}`,
      operationId: "consoleAdminOptions",
      security: SECURITY.console,
      responses: {
        "200": envelope(obj({ roles: arrayOf(obj({ id: uuid, name: str, areas: arrayOf({ type: "string", enum: PLATFORM_AREAS }) })) })),
        ...authErrors,
      },
    },
  },
  "/api/console/v1/admins/{id}": {
    patch: {
      tags: [TAG.admins],
      summary: "Change an admin's access",
      description: `Change role, areas and console role through \`updateAdminAccess\`; the name and personal details stay as they are. An Admin needs a console role or at least one area. Nobody changes their own role, and one active Super Admin must remain (409). ${area("admins", true)}`,
      operationId: "consoleUpdateAdminAccess",
      security: SECURITY.console,
      parameters: [pathId("id", "Admin id (UUID), as the search returns it. A malformed id answers 404.")],
      requestBody: jsonBody(
        obj(
          {
            role: { type: "string", enum: ["super_admin", "admin"] },
            areas: { ...arrayOf({ type: "string", enum: PLATFORM_AREAS }), description: "The areas an Admin opens when no console role is chosen. Ignored for a Super Admin, and replaced by the role's areas when one is chosen." },
            platformRoleId: { type: "string", description: 'A console role id, or "" for areas ticked one by one.' },
          },
          ["role", "areas"],
        ),
      ),
      responses: { "200": actionOk("Saved."), ...writeErrors },
    },
  },
  "/api/console/v1/admins/{id}/status": {
    post: {
      tags: [TAG.admins],
      summary: "Enable or disable an admin",
      description: `Disabling signs them out of the console at once and closes any garage they have open in support mode; nobody disables themselves, and one active Super Admin must remain. Enabling someone who never set a password puts them back to Invited; the new invite link is sent from the web. ${area("admins", true)}`,
      operationId: "consoleSetAdminStatus",
      security: SECURITY.console,
      parameters: [pathId("id", "Admin id (UUID). A malformed id answers 404.")],
      requestBody: jsonBody(obj({ status: { type: "string", enum: ["active", "disabled"] } })),
      responses: { "200": actionOk(), ...writeErrors },
    },
  },
  "/api/console/v1/admins/{id}/reset-two-factor": {
    post: {
      tags: [TAG.admins],
      summary: "Reset an admin's two-step sign-in",
      description: `Clears their authenticator and backup codes (a lost phone) and signs them out of the console; they set it up again at their next sign-in. The reason is logged. Never on one's own account, and refused for someone without two-step set up (409). ${area("admins", true)}`,
      operationId: "consoleResetAdminTwoFactor",
      security: SECURITY.console,
      parameters: [pathId("id", "Admin id (UUID). A malformed id answers 404.")],
      requestBody: jsonBody(obj({ reason: { type: "string", minLength: 5, maxLength: 500, description: 'Why, e.g. "Lost phone, confirmed on a call".' } })),
      responses: { "200": actionOk(), ...writeErrors },
    },
  },

  // ----- Branding -----
  "/api/console/v1/branding": {
    get: {
      tags: [TAG.branding],
      summary: "Branding settings",
      description: `The "Powered by CarVolf" seal settings and CarVolf's public brand images (URLs). Read only. ${area("branding")}`,
      operationId: "consoleGetBranding",
      security: SECURITY.console,
      responses: {
        "200": envelope(
          obj({
            settings: obj({ showOnDocuments: bool, showOnPublicPages: bool, variant: { type: "string", enum: ["seal", "wordmark", "text"] }, text: { type: "string", minLength: 1, maxLength: 40 } }),
            updatedAt: dateTimeOrNull,
            assets: obj(
              { brandLogoLight: str, brandLogoDark: str, garageIcon: str, garageCover: str },
              [],
              { description: "Image URLs; a missing slot means the built-in artwork." },
            ),
          }),
        ),
        ...authErrors,
      },
    },
  },

  // ----- Master data: locations -----
  "/api/console/v1/master/locations/search": {
    post: {
      tags: [TAG.master],
      summary: "Search states or cities",
      description: `States and union territories, or cities. Rows carry \`values\` for the app's edit forms. ${area("locations")}`,
      operationId: "consoleSearchLocations",
      security: SECURITY.console,
      requestBody: masterSearchBody(["states", "cities"]),
      responses: {
        "200": masterSearchResult(
          masterRow({
            type: "object",
            description: "states: { name, code, gstCode, isUnionTerritory }; cities: { stateId, name }.",
            additionalProperties: { type: ["string", "boolean", "null"] },
          }),
        ),
        ...searchErrors,
      },
    },
  },
  "/api/console/v1/master/locations/states": {
    get: {
      tags: [TAG.master],
      summary: "State picker",
      description: `Every state, id and name, for the city form's picker. ${area("locations")}`,
      operationId: "consoleListStates",
      security: SECURITY.console,
      responses: { "200": envelope(obj({ items: arrayOf(obj({ id: uuid, name: str })) })), ...authErrors },
    },
    post: {
      tags: [TAG.master],
      summary: "Add a state",
      description: `Add a state or union territory through the web's own action (its schema checks every field). A duplicate is refused (409). ${area("locations")}`,
      operationId: "consoleCreateState",
      security: SECURITY.console,
      requestBody: jsonBody(StateBody),
      responses: { "201": savedId("Created."), ...writeErrors },
    },
  },
  "/api/console/v1/master/locations/states/{id}": {
    put: {
      tags: [TAG.master],
      summary: "Edit a state",
      description: `Edit a state, through the web's own action. ${area("locations")}`,
      operationId: "consoleUpdateState",
      security: SECURITY.console,
      parameters: [pathId("id", "State id (UUID).")],
      requestBody: jsonBody(StateBody),
      responses: { "200": savedId("Saved (or \"No changes to save.\")."), ...writeErrors },
    },
    delete: {
      tags: [TAG.master],
      summary: "Delete a state",
      description: `Delete a state. A state garages use is refused (409); force delete stays on the web. ${area("locations", true)}`,
      operationId: "consoleDeleteState",
      security: SECURITY.console,
      parameters: [pathId("id", "State id (UUID).")],
      responses: { "200": actionOk("Deleted."), ...writeErrors },
    },
  },
  "/api/console/v1/master/locations/cities": {
    post: {
      tags: [TAG.master],
      summary: "Add a city",
      description: `Add a city, through the web's own action. A duplicate in the same state is refused (409). ${area("locations")}`,
      operationId: "consoleCreateCity",
      security: SECURITY.console,
      requestBody: jsonBody(CityBody),
      responses: { "201": savedId("Created."), ...writeErrors },
    },
  },
  "/api/console/v1/master/locations/cities/{id}": {
    put: {
      tags: [TAG.master],
      summary: "Edit a city",
      description: `Edit a city, through the web's own action. ${area("locations")}`,
      operationId: "consoleUpdateCity",
      security: SECURITY.console,
      parameters: [pathId("id", "City id (UUID).")],
      requestBody: jsonBody(CityBody),
      responses: { "200": savedId("Saved (or \"No changes to save.\")."), ...writeErrors },
    },
    delete: {
      tags: [TAG.master],
      summary: "Delete a city",
      description: `Delete a city. A city in use is refused (409); force delete stays on the web. ${area("locations", true)}`,
      operationId: "consoleDeleteCity",
      security: SECURITY.console,
      parameters: [pathId("id", "City id (UUID).")],
      responses: { "200": actionOk("Deleted."), ...writeErrors },
    },
  },

  // ----- Master data: parts -----
  "/api/console/v1/master/parts/search": {
    post: {
      tags: [TAG.master],
      summary: "Search parts master",
      description: `Part categories, part brands, or the inventory master. Category and brand rows carry \`values\` for the app's edit forms (the tax rate as the form sends it, a string of basis points); inventory rows have none. ${area("parts_master")}`,
      operationId: "consoleSearchParts",
      security: SECURITY.console,
      requestBody: masterSearchBody(["categories", "brands", "inventory"]),
      responses: {
        "200": masterSearchResult(
          masterRow({
            type: "object",
            description: "categories: { name, hsnCode, defaultTaxRate }; brands: { name, isOem }. Absent for inventory.",
            additionalProperties: { type: ["string", "boolean", "null"] },
          }),
        ),
        ...searchErrors,
      },
    },
  },
  "/api/console/v1/master/parts/categories": {
    post: {
      tags: [TAG.master],
      summary: "Add a part category",
      description: `Add a part category through the web's own action (its schema checks every field). \`defaultTaxRate\` is a string of basis points ("1800" is 18%). ${area("parts_master")}`,
      operationId: "consoleCreatePartCategory",
      security: SECURITY.console,
      requestBody: jsonBody(PartCategoryBody),
      responses: { "201": savedId("Created."), ...writeErrors },
    },
  },
  "/api/console/v1/master/parts/categories/{id}": {
    put: {
      tags: [TAG.master],
      summary: "Edit a part category",
      description: `Edit a part category, through the web's own action. ${area("parts_master")}`,
      operationId: "consoleUpdatePartCategory",
      security: SECURITY.console,
      parameters: [pathId("id", "Part category id (UUID).")],
      requestBody: jsonBody(PartCategoryBody),
      responses: { "200": savedId("Saved (or \"No changes to save.\")."), ...writeErrors },
    },
    delete: {
      tags: [TAG.master],
      summary: "Delete a part category",
      description: `Delete a part category. A category garages file parts under is refused (409); force delete stays on the web. ${area("parts_master", true)}`,
      operationId: "consoleDeletePartCategory",
      security: SECURITY.console,
      parameters: [pathId("id", "Part category id (UUID).")],
      responses: { "200": actionOk("Deleted."), ...writeErrors },
    },
  },
  "/api/console/v1/master/parts/brands": {
    post: {
      tags: [TAG.master],
      summary: "Add a part brand",
      description: `Add a part brand through the web's own action. ${area("parts_master")}`,
      operationId: "consoleCreatePartBrand",
      security: SECURITY.console,
      requestBody: jsonBody(PartBrandBody),
      responses: { "201": savedId("Created."), ...writeErrors },
    },
  },
  "/api/console/v1/master/parts/brands/{id}": {
    put: {
      tags: [TAG.master],
      summary: "Edit a part brand",
      description: `Edit a part brand, through the web's own action. ${area("parts_master")}`,
      operationId: "consoleUpdatePartBrand",
      security: SECURITY.console,
      parameters: [pathId("id", "Part brand id (UUID).")],
      requestBody: jsonBody(PartBrandBody),
      responses: { "200": savedId("Saved (or \"No changes to save.\")."), ...writeErrors },
    },
    delete: {
      tags: [TAG.master],
      summary: "Delete a part brand",
      description: `Delete a part brand. A brand garages stock parts of is refused (409); force delete stays on the web. ${area("parts_master", true)}`,
      operationId: "consoleDeletePartBrand",
      security: SECURITY.console,
      parameters: [pathId("id", "Part brand id (UUID).")],
      responses: { "200": actionOk("Deleted."), ...writeErrors },
    },
  },

  // ----- Master data: services and vehicles (read only) -----
  "/api/console/v1/master/services": {
    get: {
      tags: [TAG.master],
      summary: "Service categories and facilities",
      description: `Service categories with their counts, and branch facilities. Read only. ${area("service_master")}`,
      operationId: "consoleListServiceMaster",
      security: SECURITY.console,
      responses: { "200": envelope(obj({ categories: arrayOf(masterRow()), facilities: arrayOf(masterRow()) })), ...authErrors },
    },
  },
  "/api/console/v1/master/vehicles/search": {
    post: {
      tags: [TAG.master],
      summary: "Search vehicle master",
      description: `Vehicle makes, models or variants. Rows carry the master status (active, inactive or upcoming). ${area("vehicle_master")}`,
      operationId: "consoleSearchVehicles",
      security: SECURITY.console,
      requestBody: masterSearchBody(["makes", "models", "variants"]),
      responses: { "200": masterSearchResult(masterRow()), ...searchErrors },
    },
  },
};

