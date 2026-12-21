import type { Operation, Parameter, Paths, Response, Schema } from "../types";
import { authErrors, envelope, jsonBody, pathId, publicErrors, query, ref, searchErrors, SECURITY, writeErrors } from "../components";

/*
 * The garage mobile app's API (/api/v1, docs/architecture/mobile-api-v1.md). Every route goes
 * through apiRoute (bearer token, MOBILE_API_ENABLED, per-person rate limit) except sign-in
 * (publicApiRoute). Handlers call the web's own server actions and queries, so the shapes below
 * follow packages/core/src: zod schemas for bodies, the queries and DTO mappers for answers.
 *
 * Units: amounts in responses are integer paise (`Paise`), tax rates integer basis points,
 * quantities decimal strings ("4.000"). Request bodies use the web forms' format: rupee strings
 * ("450.50"), and taxRate as a basis-point string ("1800").
 */

// ---------- Shared pieces ----------

const r = (name: string) => ({ $ref: `#/components/responses/${name}` });

const str: Schema = { type: "string" };
const strOrNull: Schema = { type: ["string", "null"] };
const int: Schema = { type: "integer" };
const intOrNull: Schema = { type: ["integer", "null"] };
const bool: Schema = { type: "boolean" };
const nul: Schema = { type: "null" };
const uuid = ref("Uuid");
const dateTime = ref("DateTime");
const dateTimeOrNull: Schema = { anyOf: [ref("DateTime"), nul] };
const paise = ref("Paise");
const rupees = ref("Rupees");
const quantity: Schema = { type: "string", description: 'Decimal quantity as a string, up to 3 decimals, e.g. "4.000".' };
const day: Schema = { type: "string", format: "date", description: "YYYY-MM-DD (India time)." };
const dayOrNull: Schema = { anyOf: [day, nul] };
const month: Schema = { type: "string", pattern: "^\\d{4}-\\d{2}$", description: "YYYY-MM (India time)." };
const taxRateInt: Schema = { type: "integer", description: "GST rate in basis points (1800 = 18%)." };
const taxRateBp: Schema = { type: "string", pattern: "^\\d{1,4}$", description: 'GST rate in basis points as a string, e.g. "1800" (at most "10000").' };
const gstRateBp: Schema = { type: "string", enum: ["0", "500", "1200", "1800", "2800"], description: "GST rate in basis points as a string." };
const optionalRupees: Schema = { type: "string", description: 'Rupees as a string ("100", "450.50"), or empty / left out for none.' };

const obj = (properties: Record<string, Schema>, required: string[] = Object.keys(properties), extra: Schema = {}): Schema => ({ type: "object", required, properties, ...extra });
const arr = (items: Schema, extra: Schema = {}): Schema => ({ type: "array", items, ...extra });

/** A step whose action returns no data: `data` is null and `message` is the web's toast. */
const nullData = (description: string): Response => envelope(nul, description);

const page = query("page", { type: "integer", minimum: 1, maximum: 10000, default: 1 }, "Page number (1-based). Out-of-range values fall back to 1.");
const size = query("size", { type: "integer", enum: [10, 25, 50], default: 25 }, "Rows per page. Any other value falls back to 25.");
const pagination = { page: int, size: int };

const errorWith = (description: string, example: { code: string; message: string }): Response => ({
  description,
  content: { "application/json": { schema: { ...ref("ErrorEnvelope"), example: { error: example } } } },
});

/** Read routes that also answer 409 (a refusal from the action or a closed record). */
const readWithRejected = { ...authErrors, "409": r("Rejected") };
/** Searches that go through fromAction: a guard() refusal comes back as 409 rather than 403. */
const actionSearchErrors = { ...searchErrors, "409": r("Rejected") };

const op = (tag: string, o: Omit<Operation, "tags" | "security"> & { security?: Operation["security"] }): Operation => ({
  tags: [`Mobile · ${tag}`],
  security: SECURITY.mobile,
  ...o,
});

const jobCardIdParam: Parameter = pathId("id", "Job card (work order) id (UUID).");

// ---------- Vehicles (features/vehicles/api-views.ts) ----------

const vehicleStatus: Schema = { type: "string", enum: ["in_workshop", "active", "inactive"], description: "in_workshop while the vehicle has an open job." };
const vehicleRow = obj({
  id: uuid,
  registrationNo: str,
  make: str,
  model: str,
  variant: strOrNull,
  year: intOrNull,
  fuel: { type: ["string", "null"], description: "Fuel master code." },
  fuelName: strOrNull,
  status: vehicleStatus,
  owner: obj({ id: uuid, name: str, phone: str }),
  lastService: { ...dateTimeOrNull, description: "When its last visit (not cancelled) checked in." },
});
const vehiclePage = obj({ rows: arr(vehicleRow), total: int, ...pagination });
const vehicleDetail = obj({
  id: uuid,
  registrationNo: str,
  make: str,
  model: str,
  variant: strOrNull,
  year: intOrNull,
  fuel: strOrNull,
  fuelName: strOrNull,
  transmission: strOrNull,
  transmissionName: strOrNull,
  colour: strOrNull,
  vin: strOrNull,
  engineNo: strOrNull,
  odometerKm: intOrNull,
  status: vehicleStatus,
  openJobs: int,
  lastService: dateTimeOrNull,
  owner: obj({ id: uuid, name: str, code: str, phone: str }),
  insurance: obj({ provider: strOrNull, policyNo: strOrNull, expiry: dayOrNull }),
  pucExpiry: dayOrNull,
  rcExpiry: dayOrNull,
  warrantyExpiry: dayOrNull,
  nextService: obj({ due: dayOrNull, km: intOrNull }),
  notes: strOrNull,
  jobs: arr(obj({ id: uuid, jobNumber: str, stage: str, checkedInAt: dateTimeOrNull, complaint: strOrNull, odometerIn: intOrNull }), { description: "Newest first, at most 50." }),
});

// ---------- Line items shared by Create Job Card and Create Estimate (linesShape) ----------

const serviceLine = obj(
  {
    custom: { type: "boolean", description: "true = typed by hand; false = picked from the garage's service catalogue (garageServiceId required)." },
    garageServiceId: { type: "string", description: 'Catalogue service id (UUID), or "" for a custom service.' },
    description: { type: "string", minLength: 1, maxLength: 200, description: "The service name." },
    minutes: { type: "string", pattern: "^\\d{0,4}$", description: "Whole minutes, optional." },
    unitPrice: rupees,
    taxRate: taxRateBp,
  },
  ["custom", "garageServiceId", "description", "unitPrice", "taxRate"],
);

const partLine = obj(
  {
    partId: { type: "string", description: 'Inventory part id (UUID), or "" for an outside part typed by name (billed, not taken from stock).' },
    description: { type: "string", maxLength: 200, description: 'Required when partId is "".' },
    quantity,
    unitPrice: rupees,
    taxRate: taxRateBp,
  },
  ["partId", "description", "quantity", "unitPrice", "taxRate"],
);

const chargeLine = obj({
  kind: { type: "string", enum: ["labour", "other"] },
  description: { type: "string", minLength: 1, maxLength: 200, description: "e.g. Towing or Diagnosis." },
  unitPrice: rupees,
  taxRate: taxRateBp,
});

const linesShape: Record<string, Schema> = {
  services: arr(serviceLine, { maxItems: 100 }),
  parts: arr(partLine, { maxItems: 100 }),
  charges: arr(chargeLine, { maxItems: 50 }),
  discountMode: { type: "string", enum: ["amount", "percent"], default: "amount" },
  discountValue: { type: "string", description: 'Rupees in amount mode ("500"), a percentage up to 100 in percent mode ("7.5"); "" for none. Spread over the lines pro rata.' },
  withGst: { type: "boolean", default: true },
  notes: { type: "string", maxLength: 2000 },
};

// ---------- Response shapes ----------

const garageAccess = obj(
  {
    modules: arr(str, { description: "Module keys the garage has on (plan, overrides and workflow settings)." }),
    permissions: { type: "object", description: "Rights per module key.", additionalProperties: arr({ type: "string", enum: ["view", "create", "edit", "delete", "export", "settings"] }) },
  },
  ["modules", "permissions"],
);

const meData = obj({
  user: ref("SessionUser"),
  memberships: arr(obj({ garageId: uuid, garageName: str, garageCode: str })),
  garage: {
    anyOf: [
      obj({
        id: uuid,
        name: str,
        code: str,
        status: { type: "string", description: "Subscription status." },
        brandColor: { type: ["string", "null"], pattern: "^#[0-9A-F]{6}$", description: "The garage's own primary colour while its subscription is active; null = use the CarVolf default." },
      }),
      nul,
    ],
  },
  branch: { anyOf: [obj({ id: uuid, name: str, code: str }), nul] },
  branches: arr(obj({ id: uuid, name: str, code: str, isPrimary: bool })),
  staff: { anyOf: [obj({ id: uuid, name: str, roleKey: strOrNull, roleName: strOrNull }), nul] },
  access: { anyOf: [garageAccess, nul] },
});

const checkInVehicleOption = obj(
  {
    id: uuid,
    registrationNo: str,
    make: str,
    model: str,
    customerId: uuid,
    customerName: str,
    customerPhone: str,
    modelId: { anyOf: [uuid, nul], description: "The master model behind the vehicle's variant (for part fitment); null for a make and model typed by hand." },
    lastOdometerKm: intOrNull,
    openJob: { anyOf: [obj({ id: uuid, jobNumber: str }), nul] },
  },
  ["id", "registrationNo", "make", "model", "customerId", "customerName", "customerPhone", "lastOdometerKm", "openJob"],
);

const ownerOption = obj({ id: uuid, name: str, code: str, phone: str });

const woStatus: Schema = { type: "string", enum: ["received", "in_progress", "awaiting_parts", "paused", "awaiting_qc", "completed", "delivered", "rwr", "cancelled"] };
const jobStage: Schema = { type: "string", enum: ["checked_in", "inspection", "estimate", "in_service", "quality_check", "ready_for_delivery", "delivered", "rwr", "cancelled"] };

const jobCardRow = obj({
  id: uuid,
  number: str,
  jobNumber: str,
  customerName: str,
  customerPhone: str,
  vehicle: { type: "string", description: "Make and model." },
  registrationNo: str,
  engineer: strOrNull,
  bay: strOrNull,
  startedAt: dateTimeOrNull,
  expectedDeliveryAt: dateTimeOrNull,
  overdue: bool,
  status: woStatus,
  estimatedTotal: paise,
});

const jobCardDetail = obj({
  id: uuid,
  number: str,
  status: woStatus,
  isLocked: bool,
  instructions: strOrNull,
  startedAt: dateTimeOrNull,
  expectedDeliveryAt: dateTimeOrNull,
  completedAt: dateTimeOrNull,
  engineer: strOrNull,
  bay: strOrNull,
  job: obj({
    id: uuid,
    jobNumber: str,
    complaint: strOrNull,
    odometerIn: intOrNull,
    fuelIn: { type: ["string", "null"], enum: ["empty", "quarter", "half", "three_quarter", "full", null], deprecated: true, description: "Fuel level is no longer recorded; older job cards may still carry one." },
    checkedInAt: dateTimeOrNull,
    advisor: strOrNull,
  }),
  customer: obj({ name: str, phone: str }),
  vehicle: obj({ registrationNo: str, make: str, model: str, variant: strOrNull, fuelType: strOrNull, colour: strOrNull, year: intOrNull }),
  tasks: arr(
    obj({ id: uuid, title: str, action: strOrNull, status: { type: "string", enum: ["pending", "in_progress", "done", "skipped"] }, estimatedMinutes: intOrNull, completedAt: dateTimeOrNull }),
  ),
  lines: arr(
    obj({
      id: uuid,
      kind: { type: "string", enum: ["service", "part", "labour", "other"] },
      description: str,
      partNumber: strOrNull,
      quantity,
      unit: str,
      availability: { type: ["string", "null"], enum: ["available", "reserved", "issued", "pending", null], description: "Parts only." },
    }),
    { description: "No prices: the app's job card is the workshop view." },
  ),
  inspectionPoints: arr(
    obj({ id: uuid, title: str, result: { type: "string", enum: ["ok", "attention", "issue"] }, note: strOrNull, photoUrl: { type: ["string", "null"], format: "uri" }, author: strOrNull, createdAt: dateTimeOrNull }),
  ),
  actions: obj(
    {
      start: bool,
      pause: bool,
      resume: bool,
      complete: bool,
      updateTasks: bool,
      editLines: { type: "boolean", description: "Add or remove requested services and lines (an open job card, paused included)." },
      inspect: { type: "boolean", description: "Add or remove inspection points (not closed, not locked)." },
    },
    undefined,
    { description: "The workflow buttons that apply for this sheet and person. The server re-checks every action." },
  ),
  qc: { type: "boolean", description: "QC is on: completing sends the job card to QC instead of locking it." },
});

const lookupState: Schema = { type: "string", enum: ["active", "used", "revoked", "not_ready"] };

const gateLookup = obj({
  id: uuid,
  number: str,
  state: lookupState,
  jobId: uuid,
  jobNumber: str,
  vehicle: str,
  registrationNo: str,
  colour: strOrNull,
  customerName: str,
  receiverName: str,
  receiverPhone: str,
  relation: { type: "string", enum: ["owner", "family", "driver", "company_representative", "other"] },
  idProofType: { type: ["string", "null"], enum: ["driving_licence", "aadhaar", "pan", "voter_id", "passport", "company_id", "other", null] },
  idProofLast4: strOrNull,
  issuedAt: dateTime,
  verifiedAt: dateTimeOrNull,
  otpExpiresAt: dateTime,
  otpAttemptsLeft: int,
  otpLocked: bool,
});

const gateOutcome: Schema = {
  oneOf: [
    obj({ released: { type: "boolean", const: true }, number: { type: "string", description: "Gate pass number." }, jobId: uuid, jobNumber: str, method: { type: "string", enum: ["scan", "otp"] } }),
    obj(
      {
        released: { type: "boolean", const: false },
        reason: { type: "string", enum: ["not_found", "revoked", "used", "expired", "locked", "mismatch", "not_ready", "unpaid"] },
        message: { type: "string", description: "Safe to show at the gate." },
        attemptsLeft: { type: "integer", description: "Wrong OTP only: tries left before the pass locks." },
      },
      ["released", "reason", "message"],
    ),
  ],
};

const deliveryRow = obj({
  jobId: uuid,
  jobNumber: str,
  customerName: str,
  vehicle: str,
  registrationNo: str,
  woNumber: strOrNull,
  bill: { type: "string", enum: ["paid", "partial", "unpaid", "pay_later", "not_issued"] },
  balance: { anyOf: [paise, nul], description: "Due on the issued invoice; null when none is issued." },
  status: { type: "string", enum: ["ready", "gate_pass_issued", "delivered"] },
  gatePassNumber: strOrNull,
  readyAt: dateTimeOrNull,
  deliveredAt: dateTimeOrNull,
});

const stockFields = {
  available: { type: "string", description: 'Available stock at the branch (on hand minus reserved) as a decimal string; "0" when the garage doesn\'t count stock.' },
  inStock: bool,
};

// ---------- Paths ----------

export const mobilePaths: Paths = {
  // ----- Auth -----
  "/api/v1/auth/sign-in": {
    post: op("Auth", {
      summary: "Sign in",
      description:
        "Signs in with email and password through Better Auth, so the per-account limit, the audit trail and the garage-staff-only rule apply; this route adds its own per-IP limit (5 a minute). Returns the signed bearer token for every other /api/v1 call. Accounts with two-step sign-in can't use the app yet (403 two_factor_required).",
      operationId: "mobileSignIn",
      security: SECURITY.none,
      requestBody: jsonBody(ref("SignInRequest")),
      responses: {
        "200": envelope(
          obj({
            token: { type: "string", description: "Send as `Authorization: Bearer <token>`." },
            expiresAt: { anyOf: [ref("DateTime"), nul], description: "When the session ends." },
            user: ref("SessionUser"),
          }),
          "Signed in.",
        ),
        ...publicErrors,
        "401": errorWith("Email or password is wrong.", { code: "invalid_credentials", message: "Email or password is wrong." }),
        "403": {
          description: "Not active staff of any garage (forbidden), or the account uses two-step sign-in, which the app doesn't support yet (two_factor_required).",
          content: { "application/json": { schema: ref("ErrorEnvelope") } },
        },
        "422": r("ValidationFailed"),
      },
    }),
  },
  "/api/v1/auth/sign-out": {
    post: op("Auth", {
      summary: "Sign out",
      description: "Ends this token's session (audited as sign_out).",
      operationId: "mobileSignOut",
      responses: { "200": nullData("Signed out."), ...authErrors },
    }),
  },
  "/api/v1/me": {
    get: op("Auth", {
      summary: "Who am I",
      description:
        "Who is signed in, where they are working and what they may do. The app shows or hides screens from `access`, as the web does with can(); the server still checks every action. Send X-CarVolf-Garage / X-CarVolf-Branch to choose among `memberships` and `branches`. `garage.brandColor` is the garage's primary colour (\"#RRGGBB\", uppercase) while its subscription is active, otherwise null.",
      operationId: "mobileGetMe",
      parameters: [
        { name: "X-CarVolf-Garage", in: "header", description: "Preferred garage id (one of `memberships`); ignored when not valid for the person.", schema: { type: "string", format: "uuid" } },
        { name: "X-CarVolf-Branch", in: "header", description: "Preferred branch id (one of `branches`); ignored when not visible to the person.", schema: { type: "string", format: "uuid" } },
      ],
      responses: { "200": envelope(meData), ...authErrors },
    }),
  },

  // ----- Overview, payments -----
  "/api/v1/overview": {
    get: op("Overview", {
      summary: "Overview dashboard",
      description:
        "The web's Overview dashboard for the chosen branch: headline numbers, workshop status, rating, the last six months' revenue and engineer performance. `pending` (Pending Payments) is present only with payments/view, and `activity` (garage-wide Recent Activity) only for people who see every branch; otherwise null. Money in paise. Needs dashboard/view.",
      operationId: "mobileGetOverview",
      parameters: [query("period", { type: "string", enum: ["today", "yesterday", "7d", "month", "last_month", "quarter", "year"], default: "month" }, "Reporting period; anything else falls back to month. quarter and year are Indian financial-year periods.")],
      responses: {
        "200": envelope(
          obj({
            period: { type: "string", enum: ["today", "yesterday", "7d", "month", "last_month", "quarter", "year"] },
            range: obj({ from: day, to: day }, undefined, { description: "Half-open IST date range [from, to)." }),
            branch: obj({ id: uuid, name: str }),
            headline: obj({
              revenue: obj({ value: paise, invoices: int }),
              activeJobs: obj({ value: int, awaitingParts: int }),
              workshop: obj({ value: int, ready: int, byStage: arr(obj({ stage: jobStage, n: int })) }),
              pending: obj({ value: paise, invoices: int, overdue: int }),
            }),
            rating: obj({ garage: { type: ["number", "null"] }, service: { type: ["number", "null"] }, count: int }),
            revenue: arr(obj({ month, invoiced: paise, collected: paise }), { description: "The last six months." }),
            engineers: arr(obj({ staffId: uuid, name: str, completed: int, active: int, turnaroundMinutes: { type: ["number", "null"] }, qcAttempts: int, qcFails: int })),
            pending: { anyOf: [arr(obj({ id: uuid, number: str, customerName: str, dueDate: dayOrNull, daysOverdue: int, due: paise })), nul] },
            activity: { anyOf: [arr(obj({ id: uuid, actor: strOrNull, summary: str, createdAt: dateTime })), nul] },
          }),
        ),
        ...authErrors,
      },
    }),
  },
  "/api/v1/payments": {
    get: op("Payments", {
      summary: "Payments overview",
      description:
        "The web's Payments page for the chosen branch: collected, today, collection rate, pending, the last six months, collections by method and the ten latest receipts. Money in paise. Needs payments/view.",
      operationId: "mobileGetPayments",
      parameters: [query("period", { type: "string", enum: ["month", "last_month", "fy"], default: "month" }, "Reporting period; anything else falls back to month.")],
      responses: {
        "200": envelope(
          obj({
            period: { type: "string", enum: ["month", "last_month", "fy"] },
            range: obj({ from: day, to: day }),
            collected: obj({ value: paise, n: int }),
            today: obj({ value: paise, n: int }),
            rate: { type: ["number", "null"], description: "Percent of the period's issued value paid (one decimal); null when nothing was issued." },
            issuedValue: paise,
            pending: obj({ value: paise, n: int }),
            trend: arr(obj({ month, value: paise })),
            methods: arr(obj({ method: { type: "string", enum: ["upi", "cash", "card", "bank_transfer", "cheque", "net_banking", "wallet"] }, value: paise, n: int })),
            recent: arr(
              obj({
                id: uuid,
                receiptNumber: str,
                method: { type: "string", enum: ["upi", "cash", "card", "bank_transfer", "cheque", "net_banking", "wallet"] },
                amount: paise,
                receivedAt: dateTime,
                customerName: str,
                invoices: arr(str, { description: "Invoice numbers the receipt was allocated to." }),
              }),
            ),
          }),
        ),
        ...authErrors,
      },
    }),
  },
  "/api/v1/payments/outstanding": {
    get: op("Payments", {
      summary: "Outstanding invoices",
      description:
        "Issued invoices with money due at the chosen branch, oldest due date first, with the ageing totals. No search (names and plates stay out of the URL) and no phone numbers. Money in paise. Needs payments/view.",
      operationId: "mobileListOutstanding",
      parameters: [query("age", { type: "string", enum: ["0-30", "31-60", "61-90", "90+"] }, "Days-overdue bucket; anything else means all."), page, size],
      responses: {
        "200": envelope(
          obj({
            rows: arr(
              obj({
                id: uuid,
                number: str,
                customerName: str,
                vehicle: strOrNull,
                registrationNo: strOrNull,
                dueDate: dayOrNull,
                daysOverdue: int,
                bucket: { type: "string", enum: ["0-30", "31-60", "61-90", "90+"] },
                total: paise,
                amountPaid: paise,
                due: paise,
                payLater: bool,
              }),
            ),
            total: { type: "integer", description: "Rows matching, across pages." },
            ageing: arr(obj({ bucket: { type: "string", enum: ["0-30", "31-60", "61-90", "90+"] }, value: paise, n: int })),
            ...pagination,
          }),
        ),
        ...authErrors,
      },
    }),
  },

  // ----- Parts -----
  "/api/v1/parts": {
    get: op("Parts", {
      summary: "Parts catalogue",
      description:
        "The web's Parts Catalogue with stock at the chosen branch, by name, plus the categories in use for the filter. The search covers part names and numbers only; no purchase prices. When `trackQuantity` is false the garage doesn't count stock: onHand and available are \"0\" and reorderLevel null, so show `status` / `inStock` only, and low_stock matches nothing. Needs inventory/view.",
      operationId: "mobileListParts",
      parameters: [
        query("q", { type: "string", maxLength: 100 }, "Part name or number."),
        query("stock", { type: "string", enum: ["in_stock", "low_stock", "out_of_stock"] }, "Stock filter; anything else means all."),
        query("category", { type: "string" }, "Category name (one of `categories`)."),
        page,
        size,
      ],
      responses: {
        "200": envelope(
          obj({
            rows: arr(
              obj({
                id: uuid,
                name: str,
                partNumber: str,
                category: strOrNull,
                brand: strOrNull,
                unit: str,
                sellingPrice: paise,
                onHand: quantity,
                available: quantity,
                reorderLevel: { type: ["string", "null"], description: "Decimal string; null when the garage doesn't count stock or none is set." },
                status: { type: "string", enum: ["in_stock", "low_stock", "out_of_stock"] },
                inStock: bool,
                isUniversal: bool,
                models: arr(str, { description: "Names of the vehicle models the part fits." }),
              }),
            ),
            total: int,
            trackQuantity: bool,
            categories: arr(str),
            ...pagination,
          }),
        ),
        ...authErrors,
      },
    }),
    post: op("Parts", {
      summary: "Add part",
      description:
        "The web's Add Part form (`partSchema`): rupee amounts and quantities as strings, `taxRate` in basis points, `partNumber` empty to have the server number it. The action enforces inventory/create and books any opening stock at the active branch. Selling prices are saved in whole rupees.",
      operationId: "mobileCreatePart",
      requestBody: jsonBody(
        obj(
          {
            name: { type: "string", minLength: 1, maxLength: 160 },
            partNumber: { type: "string", maxLength: 60, description: 'Letters, numbers, - _ / or .; "" to have the server number it.' },
            type: { type: "string", enum: ["part", "consumable", "tool", "other"] },
            categoryId: { type: "string", description: 'Category master id (UUID), or "".' },
            brandId: { type: "string", description: 'Brand master id (UUID), "__custom" (then brandCustom), or "".' },
            brandCustom: { type: "string", maxLength: 80 },
            isUniversal: bool,
            modelIds: arr({ type: "string", format: "uuid" }, { maxItems: 100, description: "Models the part fits; at least one unless isUniversal." }),
            unit: { type: "string", enum: ["nos", "litre", "can", "set", "pair", "kg"], description: "kg is accepted for older parts only." },
            hsnCode: { type: "string", pattern: "^(\\d{4,8})?$" },
            taxRate: gstRateBp,
            purchasePrice: optionalRupees,
            sellingPrice: rupees,
            mrp: { ...optionalRupees, description: "Rupees, optional; selling price can't be more than MRP." },
            reorderLevel: { type: "string", description: "Decimal quantity, optional." },
            maxLevel: { type: "string", description: "Decimal quantity, optional; at least the reorder level." },
            rack: { type: "string", maxLength: 20 },
            shelf: { type: "string", maxLength: 20 },
            openingStock: { type: "string", description: "Decimal quantity, optional; booked at the active branch." },
            description: { type: "string", maxLength: 1000 },
          },
          ["name", "partNumber", "type", "isUniversal", "modelIds", "unit", "taxRate", "sellingPrice"],
        ),
      ),
      responses: { "201": envelope(obj({ id: uuid }), "Part created."), ...writeErrors },
    }),
  },
  "/api/v1/parts/{id}": {
    delete: op("Parts", {
      summary: "Delete part",
      description:
        "Deletes one part; the action enforces inventory/delete. A part with history (stock movements, stock on hand, purchase order lines, or estimate, job card or invoice lines) is archived instead: hidden from lists and pickers, history kept, restorable on the web (`archived: true`). A part that never moved is deleted for good. Refused (409) while the part is on open job cards, or when the id isn't a live part.",
      operationId: "mobileDeletePart",
      parameters: [pathId("id", "Part id (UUID).")],
      responses: { "200": envelope(obj({ archived: { ...bool, description: "true: archived and restorable; false: deleted for good." } }), "Part archived or deleted."), ...writeErrors },
    }),
  },
  "/api/v1/parts/bulk-delete": {
    post: op("Parts", {
      summary: "Delete parts",
      description:
        "Deletes many parts with the same rule as one: by `ids`, or every part matching the list's search and filters (`matching`, re-read on the server). At most 1000 at a time. Parts with history are archived (restorable on the web) and parts that never moved are deleted for good. Parts on open job cards are kept; the answer says how many. The action enforces inventory/delete. A bad body, or nothing to delete, is a 409 with the reason.",
      operationId: "mobileBulkDeleteParts",
      requestBody: jsonBody({
        oneOf: [
          obj({ ids: arr({ type: "string", format: "uuid" }, { minItems: 1, maxItems: 1000 }) }),
          obj({
            matching: obj(
              {
                q: { type: "string", maxLength: 200 },
                category: { type: "string", maxLength: 200 },
                brand: { type: "string", maxLength: 200 },
                make: { type: "string", maxLength: 60 },
                model: { type: "string", maxLength: 60 },
                stock: { type: "string", maxLength: 40, description: "in_stock, low_stock or out_of_stock." },
              },
              [],
            ),
          }),
        ],
      }),
      responses: {
        "200": envelope(
          obj({
            deleted: { type: "integer", description: "Parts that left the catalogue, archived ones included." },
            archived: { type: "integer", description: "Of `deleted`, the parts archived because they have history (since 21 Dec 2026)." },
            kept: { type: "integer", description: "Parts not deleted because they are on open job cards." },
          }),
          "Parts archived or deleted.",
        ),
        ...writeErrors,
      },
    }),
  },

  // ----- Check-in -----
  "/api/v1/check-ins/vehicle-search": {
    post: op("Check-in", {
      summary: "Search vehicles",
      description:
        "The vehicle search of New Check-In and Create Job Card: registration, VIN, owner mobile or owner name (at least 2 characters; up to 10 results), each with any open job. Needs check_in/create, or job_sheets/create for Create Job Card.",
      operationId: "mobileSearchCheckInVehicles",
      requestBody: jsonBody(obj({ q: { type: "string", maxLength: 100, description: "Search text; trimmed and cut to 100 characters." } })),
      responses: { "200": envelope(arr(checkInVehicleOption)), ...actionSearchErrors },
    }),
  },

  // ----- Vehicles -----
  "/api/v1/vehicles": {
    get: op("Vehicles", {
      summary: "List vehicles",
      description:
        "The web's Vehicles list, garage-wide, newest first unless sorted. No search here: owner names and mobiles go in a POST body (POST /api/v1/vehicles/search). Needs vehicles/view.",
      operationId: "mobileListVehicles",
      parameters: [
        query("status", { type: "string", enum: ["in_workshop", "active", "inactive"] }, "in_workshop: has an open job. Anything else means all."),
        query("fuel", { type: "string" }, "Fuel master code, e.g. petrol."),
        query("sort", { type: "string", pattern: "^(registration|year|service|created)\\.(asc|desc)$" }, "Column and direction; anything else means newest first."),
        page,
        size,
      ],
      responses: { "200": envelope(vehiclePage), ...authErrors },
    }),
  },
  "/api/v1/vehicles/search": {
    post: op("Vehicles", {
      summary: "Search vehicles",
      description:
        "The Vehicles list searched as on the web: registration, make and model, owner name, or owner mobile (from 4 digits). Same answer as GET /api/v1/vehicles. Needs vehicles/view.",
      operationId: "mobileSearchVehicles",
      requestBody: jsonBody(
        obj(
          {
            q: { type: "string", maxLength: 100, description: "Search text; trimmed and cut to 100 characters." },
            status: { type: "string", enum: ["in_workshop", "active", "inactive"] },
            fuel: str,
            sort: { type: "string", description: "As GET /api/v1/vehicles." },
            page: { type: "integer", minimum: 1 },
            size: { type: "integer", enum: [10, 25, 50] },
          },
          ["q"],
        ),
      ),
      responses: { "200": envelope(vehiclePage), ...searchErrors },
    }),
  },
  "/api/v1/vehicles/{id}": {
    get: op("Vehicles", {
      summary: "Get vehicle",
      description: "The web's vehicle page: details, owner, document due dates and the last 50 visits. 404 when the vehicle isn't in this garage. Needs vehicles/view.",
      operationId: "mobileGetVehicle",
      parameters: [pathId("id", "Vehicle id (UUID).")],
      responses: { "200": envelope(vehicleDetail), ...authErrors },
    }),
  },

  // ----- Job cards -----
  "/api/v1/job-cards": {
    get: op("Job cards", {
      summary: "List job cards",
      description: "Open job cards at the chosen branch, newest activity first, as on the web's Job Cards list, with the count per tab. Needs job_sheets/view.",
      operationId: "mobileListJobCards",
      parameters: [
        query("tab", { type: "string", enum: ["in_progress", "awaiting_parts", "awaiting_qc", "all"], default: "all" }, "Anything else means all."),
        query("assigned", { type: "string", enum: ["me"] }, "me: only job cards where the signed-in person is the engineer (My Jobs)."),
        query("q", { type: "string", maxLength: 100 }, "Job card number, Job ID, customer name or registration."),
        page,
        size,
      ],
      responses: {
        "200": envelope(
          obj({
            rows: arr(jobCardRow),
            total: int,
            tabCounts: obj({ in_progress: int, awaiting_parts: int, awaiting_qc: int, all: int }),
            ...pagination,
          }),
        ),
        ...authErrors,
      },
    }),
    post: op("Job cards", {
      summary: "Create job card",
      description:
        "Create Job Card, through the web's createServiceOrder (job_sheets/create). Opens the visit (Job ID) and its job card at the chosen branch with the services, parts and charges sent; inventory parts reserve stock. Fields left out keep the web form's defaults (walk_in, no lines, with GST); other fields are dropped. When the vehicle already has an open job the answer is 200 { openJob } and nothing is created: send again with allowSecondOpenJob: true once the person confirms. Not idempotent yet: don't retry automatically.",
      operationId: "mobileCreateJobCard",
      requestBody: jsonBody(
        obj(
          {
            vehicleId: { type: "string", format: "uuid" },
            odometerIn: { type: "string", description: 'Odometer in km, digits only (commas and spaces are stripped), e.g. "45210".' },
            fuelIn: { type: "string", deprecated: true, description: "Ignored: fuel level is no longer recorded. Accepted so older app builds keep working." },
            source: { type: "string", enum: ["walk_in", "appointment", "pick_up", "tow_in"], default: "walk_in" },
            complaint: { type: "string", maxLength: 1000, description: "Work requested; one point per line." },
            advisorStaffId: { type: "string", description: 'Staff id (UUID) or "".' },
            engineerStaffId: { type: "string", description: 'Staff id (UUID) or "".' },
            expectedDate: { type: "string", description: 'Expected delivery, YYYY-MM-DD, or "".' },
            allowSecondOpenJob: { type: "boolean", default: false },
            ...linesShape,
          },
          ["vehicleId", "odometerIn"],
        ),
      ),
      responses: {
        "201": envelope(obj({ id: uuid, number: { type: "string", description: "Job card number." }, jobNumber: { type: "string", description: "Job ID of the visit." } }), "Job card created."),
        "200": envelope(obj({ openJob: obj({ jobNumber: str }) }), "Nothing created: the vehicle already has an open job. Confirm, then send again with allowSecondOpenJob: true."),
        ...writeErrors,
      },
    }),
  },
  "/api/v1/job-cards/{id}": {
    get: op("Job cards", {
      summary: "Get job card",
      description: "The workshop view of one job card: no prices or totals, only the customer's name and phone, with `actions` (the buttons that apply) and `qc`. Needs job_sheets/view.",
      operationId: "mobileGetJobCard",
      parameters: [jobCardIdParam],
      responses: { "200": envelope(jobCardDetail), ...authErrors },
    }),
  },
  "/api/v1/job-cards/{id}/start": {
    post: op("Job cards", {
      summary: "Start work",
      description: "Starts work on a received job card, through the web's startWork. Needs job_sheets/edit (checked first, so a refusal is 403); a stale state is 409.",
      operationId: "mobileStartJobCard",
      parameters: [jobCardIdParam],
      responses: { "200": nullData("Work started."), ...writeErrors },
    }),
  },
  "/api/v1/job-cards/{id}/pause": {
    post: op("Job cards", {
      summary: "Pause work",
      description: "Pauses work through the web's pauseWork. Needs job_sheets/edit; a stale state is 409.",
      operationId: "mobilePauseJobCard",
      parameters: [jobCardIdParam],
      responses: { "200": nullData("Paused."), ...writeErrors },
    }),
  },
  "/api/v1/job-cards/{id}/resume": {
    post: op("Job cards", {
      summary: "Resume work",
      description: "Resumes a paused job card through the web's resumeWork. Needs job_sheets/edit; a stale state is 409.",
      operationId: "mobileResumeJobCard",
      parameters: [jobCardIdParam],
      responses: { "200": nullData("Resumed."), ...writeErrors },
    }),
  },
  "/api/v1/job-cards/{id}/complete": {
    post: op("Job cards", {
      summary: "Complete work",
      description:
        "Marks the work complete through the web's markWorkComplete: with QC on, the job card waits for QC; otherwise it completes and its invoice is drafted. Reserved parts are issued from stock. Needs job_sheets/edit; a stale state is 409.",
      operationId: "mobileCompleteJobCard",
      parameters: [jobCardIdParam],
      responses: { "200": nullData("Completed, or waiting for QC (see message)."), ...writeErrors },
    }),
  },
  "/api/v1/job-cards/{id}/tasks/{taskId}": {
    patch: op("Job cards", {
      summary: "Set task status",
      description: "Sets one task's status through the web's updateTask. Needs job_sheets/edit.",
      operationId: "mobileUpdateJobCardTask",
      parameters: [jobCardIdParam, pathId("taskId", "Task id (UUID).")],
      requestBody: jsonBody(obj({ status: { type: "string", enum: ["pending", "in_progress", "done", "skipped"] } })),
      responses: { "200": nullData("Task updated."), ...writeErrors },
    }),
  },
  "/api/v1/job-cards/{id}/requests": {
    post: op("Job cards", {
      summary: "Add requested service",
      description: "Adds a Requested Service task through the web's addRequestToSheet; it's also added to the visit's Work Requested. Open job cards only. Needs job_sheets/edit.",
      operationId: "mobileAddJobCardRequest",
      parameters: [jobCardIdParam],
      requestBody: jsonBody(obj({ text: { type: "string", minLength: 2, maxLength: 160, example: "AC not cooling" } })),
      responses: { "200": nullData("Requested service added."), ...writeErrors },
    }),
  },
  "/api/v1/job-cards/{id}/lines": {
    post: op("Job cards", {
      summary: "Add line",
      description:
        "Adds one service, part, labour or other-charge line through the web's addLine (Add Service / Add Part / Add Labour). An inventory part reserves stock at the job card's branch (pending when there isn't enough); an outside part (partId \"\") is billed, never taken from stock. Service lines are refused (409) when the garage has services switched off. Unknown fields are dropped; the workflow checks the job card is open. Needs job_sheets/edit. Not idempotent yet: don't retry automatically.",
      operationId: "mobileAddJobCardLine",
      parameters: [jobCardIdParam],
      requestBody: jsonBody({
        oneOf: [
          obj(
            {
              kind: { type: "string", const: "service" },
              garageServiceId: { type: "string", format: "uuid" },
              quantity,
              unitPrice: rupees,
              discount: optionalRupees,
              parts: arr(obj({ partId: { type: "string", format: "uuid" }, quantity }), { maxItems: 30, description: "Parts the service uses; each goes on at its selling price and reserves stock." }),
            },
            ["kind", "garageServiceId", "quantity", "unitPrice"],
          ),
          obj(
            {
              kind: { type: "string", const: "part" },
              partId: { type: "string", description: 'Inventory part id (UUID), or "" for an outside part (then description and taxRate are required).' },
              description: { type: "string", maxLength: 160, description: 'Outside parts: the part name (at least 2 characters).' },
              quantity,
              unitPrice: rupees,
              discount: optionalRupees,
              taxRate: { ...gstRateBp, description: "Outside parts: required." },
            },
            ["kind", "partId", "quantity", "unitPrice"],
          ),
          obj(
            { kind: { type: "string", const: "labour" }, description: { type: "string", minLength: 2, maxLength: 160 }, unitPrice: rupees, discount: optionalRupees, taxRate: gstRateBp },
            ["kind", "description", "unitPrice", "taxRate"],
          ),
          obj(
            { kind: { type: "string", const: "other" }, description: { type: "string", minLength: 2, maxLength: 160, description: "e.g. Towing or Diagnosis." }, unitPrice: rupees, discount: optionalRupees, taxRate: gstRateBp },
            ["kind", "description", "unitPrice", "taxRate"],
          ),
        ],
        discriminator: { propertyName: "kind" },
      }),
      responses: { "200": nullData("Line added."), ...writeErrors },
    }),
  },
  "/api/v1/job-cards/{id}/lines/{lineId}": {
    delete: op("Job cards", {
      summary: "Remove line",
      description: "Removes a line through the web's removeLine; a reserved part goes back to stock. Ask the person to confirm first. Needs job_sheets/edit.",
      operationId: "mobileRemoveJobCardLine",
      parameters: [jobCardIdParam, pathId("lineId", "Job card line id (UUID).")],
      responses: { "200": nullData("Line removed."), ...writeErrors },
    }),
  },
  "/api/v1/job-cards/{id}/inspection-points": {
    post: op("Job cards", {
      summary: "Add inspection point",
      description:
        "Adds an inspection point, optionally with a photo, through the web's addInspectionPointToSheet, which checks and stores the image. Must be multipart/form-data; any other content type is 400. Needs job_sheets/edit. Not idempotent yet.",
      operationId: "mobileAddJobCardInspectionPoint",
      parameters: [jobCardIdParam],
      requestBody: {
        required: true,
        content: {
          "multipart/form-data": {
            schema: obj(
              {
                title: { type: "string", minLength: 1, maxLength: 120, description: "The part or area checked." },
                result: { type: "string", enum: ["ok", "attention", "issue"] },
                note: { type: "string", maxLength: 500 },
                photo: { type: "string", format: "binary", contentMediaType: "image/jpeg", description: "Optional JPEG, PNG or WebP, up to 3 MB. HEIC is refused with 422: convert iPhone photos to JPEG on the device." },
              },
              ["title", "result"],
            ),
          },
        },
      },
      responses: { "201": envelope(obj({ id: uuid }), "Inspection point added."), ...writeErrors },
    }),
  },
  "/api/v1/job-cards/{id}/inspection-points/{pointId}": {
    delete: op("Job cards", {
      summary: "Remove inspection point",
      description: "Removes an inspection point through the web's removeInspectionPoint; its photo is deleted too. Ask the person to confirm first. Needs job_sheets/edit.",
      operationId: "mobileRemoveJobCardInspectionPoint",
      parameters: [jobCardIdParam, pathId("pointId", "Inspection point id (UUID).")],
      responses: { "200": nullData("Inspection point removed."), ...writeErrors },
    }),
  },

  // ----- Form options -----
  "/api/v1/options/job-card": {
    get: op("Options", {
      summary: "Create Job Card options",
      description: "What Create Job Card offers: visit sources and the garage's active staff for advisor and engineer, with the signed-in person as the default advisor. fuelLevels stays in the answer for older app builds only. Needs job_sheets/create.",
      operationId: "mobileGetJobCardOptions",
      responses: {
        "200": envelope(
          obj({
            sources: arr(obj({ key: { type: "string", enum: ["walk_in", "appointment", "pick_up", "tow_in"] }, label: str })),
            fuelLevels: { ...arr(obj({ key: { type: "string", enum: ["empty", "quarter", "half", "three_quarter", "full"] }, label: str })), deprecated: true, description: "For older app builds only: fuel level is no longer recorded." },
            staff: arr(obj({ id: uuid, name: str })),
            defaultAdvisorId: { anyOf: [uuid, nul] },
          }),
        ),
        ...authErrors,
      },
    }),
  },
  "/api/v1/options/job-card-lines": {
    get: op("Options", {
      summary: "Job card line options",
      description:
        "The services, parts (with available stock), charge kinds and GST rates the line picker offers. With jobCardId (adding lines to a job card; job_sheets/edit): at the job card's branch, cut to the parts that fit its car, plus `jobCard`. Otherwise (Create Job Card; job_sheets/create): at the chosen branch and, with vehicleId, that vehicle's car. Active items only. Prices in paise before GST, taxRate in basis points.",
      operationId: "mobileGetJobCardLineOptions",
      parameters: [
        query("jobCardId", { type: "string", format: "uuid" }, "Job card to add lines to."),
        query("vehicleId", { type: "string", format: "uuid" }, "Create Job Card: the vehicle, for part fitment. Ignored when jobCardId is sent."),
      ],
      responses: {
        "200": envelope(
          obj(
            {
              jobCard: obj({ id: uuid, number: str }, undefined, { description: "Only with jobCardId." }),
              servicesEnabled: { type: "boolean", description: "Off: the garage adds work as labour; service lines are refused." },
              services: arr(
                obj({
                  id: uuid,
                  name: str,
                  category: strOrNull,
                  minutes: int,
                  unitPrice: paise,
                  taxRate: taxRateInt,
                  parts: arr(
                    obj({ partId: uuid, name: str, partNumber: str, unit: str, quantity, unitPrice: paise, taxRate: taxRateInt, ...stockFields }),
                    { description: "The parts the service brings onto the job card; send the ones the person keeps as the line's parts." },
                  ),
                }),
              ),
              parts: arr(obj({ id: uuid, partNumber: str, name: str, brand: strOrNull, unit: str, unitPrice: paise, taxRate: taxRateInt, ...stockFields })),
              trackQuantity: { type: "boolean", description: "false: the garage doesn't count stock; `available` is \"0\", show inStock only." },
              chargeKinds: arr(obj({ key: { type: "string", enum: ["labour", "other"] }, label: str })),
              gstRates: arr({ type: "integer", enum: [0, 500, 1200, 1800, 2800] }),
            },
            ["servicesEnabled", "services", "parts", "trackQuantity", "chargeKinds", "gstRates"],
          ),
        ),
        ...authErrors,
      },
    }),
  },
  "/api/v1/options/estimate": {
    get: op("Options", {
      summary: "Create Estimate options",
      description:
        "The line catalogue Create Estimate offers for a job: active services (pre-tax price) and active parts with stock available at the job's branch. `canSend` says whether the person may Save & Send (estimates/edit) or only save a draft. A closed job is 409. Needs estimates/create.",
      operationId: "mobileGetEstimateOptions",
      parameters: [{ ...query("jobId", { type: "string", format: "uuid" }, "The open job to quote for."), required: true }],
      responses: {
        "200": envelope(
          obj({
            job: obj({ id: uuid, jobNumber: str }),
            services: arr(obj({ id: uuid, name: str, category: strOrNull, minutes: int, unitPrice: paise, taxRate: taxRateInt })),
            parts: arr(obj({ id: uuid, partNumber: str, name: str, brand: strOrNull, unit: str, unitPrice: paise, taxRate: taxRateInt, ...stockFields })),
            trackQuantity: { type: "boolean", description: "false: the garage doesn't count stock; `available` is \"0\", show inStock only." },
            canSend: bool,
          }),
        ),
        ...readWithRejected,
      },
    }),
  },
  "/api/v1/options/invoice": {
    get: op("Options", {
      summary: "Counter sale options",
      description:
        "What Create Counter Sale offers at the chosen branch: active services and parts (pre-tax prices, stock available), the states for place of supply with the branch's own as the default, the garage's default terms, and whether the person may issue (invoices/edit). Needs invoices/view and invoices/create.",
      operationId: "mobileGetInvoiceOptions",
      responses: {
        "200": envelope(
          obj({
            services: arr(obj({ id: uuid, name: str, category: strOrNull, sacCode: strOrNull, unitPrice: paise, taxRate: taxRateInt })),
            parts: arr(obj({ id: uuid, partNumber: str, name: str, brand: strOrNull, unit: str, hsnCode: strOrNull, unitPrice: paise, taxRate: taxRateInt, ...stockFields })),
            trackQuantity: { type: "boolean", description: "false: the garage doesn't count stock; `available` is \"0\", show inStock only." },
            states: arr(obj({ id: uuid, name: str, gstCode: { type: "string", description: "GSTIN prefix, e.g. 27." } })),
            sellerStateId: { anyOf: [uuid, nul], description: "The branch's own state: the default place of supply." },
            terms: { type: "string", description: "The garage's default invoice terms; empty when none." },
            canIssue: bool,
          }),
        ),
        ...authErrors,
      },
    }),
  },

  // ----- Estimates -----
  "/api/v1/estimates": {
    post: op("Estimates", {
      summary: "Create estimate",
      description:
        "A new estimate for an open job, through the web's saveEstimate (estimates/create; intent \"send\" also needs estimates/edit and emails the customer when they have an email). At least one line. Fields left out keep the web form's defaults; other fields are dropped. `revised` is true when it was saved as a new version.",
      operationId: "mobileCreateEstimate",
      requestBody: jsonBody(
        obj(
          {
            jobId: { type: "string", format: "uuid", description: "The open job to quote for (from GET /api/v1/estimates/open-jobs)." },
            ...linesShape,
            intent: { type: "string", enum: ["draft", "send"], default: "draft", description: "draft = Save as Draft; send = Save & Send." },
          },
          ["jobId"],
        ),
      ),
      responses: { "201": envelope(obj({ id: uuid, number: { type: "string", description: "Estimate label, with the version when revised." }, revised: bool }), "Estimate saved."), ...writeErrors },
    }),
  },
  "/api/v1/estimates/open-jobs": {
    get: op("Estimates", {
      summary: "Jobs to quote for",
      description: "Create Estimate's job picker: the chosen branch's open visits, newest first (up to 200). A job that already has an estimate carries it; that one is changed on the web. Needs estimates/view and estimates/create.",
      operationId: "mobileListEstimateOpenJobs",
      responses: {
        "200": envelope(
          arr(
            obj({
              id: uuid,
              jobNumber: str,
              stage: jobStage,
              checkedInAt: dateTime,
              customerName: str,
              vehicle: { type: "string", description: "Make and model." },
              registrationNo: str,
              complaint: strOrNull,
              estimate: { anyOf: [obj({ id: uuid, number: str, version: int }), nul] },
            }),
          ),
        ),
        ...authErrors,
      },
    }),
  },

  // ----- Invoices (counter sale) -----
  "/api/v1/invoices": {
    post: op("Invoices", {
      summary: "Create counter sale",
      description:
        "A counter sale (parts or services sold without a job card) at the chosen branch, through the web's saveInvoice (invoices/create; intent \"issue\" also needs invoices/edit). `number` is null for a draft. Job invoices are drafted on the web when QC passes. Fields left out keep the web form's defaults; other fields are dropped.",
      operationId: "mobileCreateInvoice",
      requestBody: jsonBody(
        obj(
          {
            customerId: { type: "string", format: "uuid" },
            vehicleId: { type: "string", description: 'One of the customer\'s vehicles (UUID), or "".' },
            customerGstin: { type: "string", description: 'Customer GSTIN (15 characters, checksum checked), or "".' },
            placeOfSupplyStateId: { type: "string", format: "uuid" },
            withGst: { type: "boolean", default: true },
            lines: arr(
              obj(
                {
                  kind: { type: "string", enum: ["service", "part", "labour", "other"] },
                  custom: { type: "boolean", description: "false = a service picked from the catalogue (garageServiceId required)." },
                  garageServiceId: { type: "string", description: 'Catalogue service id (UUID), or "".' },
                  partId: { type: "string", description: 'Inventory part id (UUID); required for part lines on a counter sale. "" otherwise.' },
                  description: { type: "string", minLength: 1, maxLength: 200 },
                  hsnSac: { type: "string", pattern: "^(\\d{4}|\\d{6}|\\d{8})?$" },
                  quantity,
                  unit: { type: "string", maxLength: 20, description: 'Defaults to "nos" when empty.' },
                  unitPrice: rupees,
                  discount: optionalRupees,
                  taxRate: taxRateBp,
                },
                ["kind", "garageServiceId", "partId", "description", "hsnSac", "quantity", "unit", "unitPrice", "discount", "taxRate"],
              ),
              { minItems: 1, maxItems: 150 },
            ),
            dueDate: { type: "string", description: 'YYYY-MM-DD, or "".' },
            notes: { type: "string", maxLength: 2000 },
            terms: { type: "string", maxLength: 2000 },
            intent: { type: "string", enum: ["draft", "issue"], default: "draft" },
          },
          ["customerId", "placeOfSupplyStateId", "lines"],
        ),
      ),
      responses: { "201": envelope(obj({ id: uuid, number: { type: ["string", "null"], description: "Null for a draft." } }), "Invoice saved."), ...writeErrors },
    }),
  },
  "/api/v1/invoices/customer-search": {
    post: op("Invoices", {
      summary: "Search customers",
      description: "Counter-sale customers by name, mobile or code. Needs invoices/create.",
      operationId: "mobileSearchBillingCustomers",
      requestBody: jsonBody(obj({ q: { type: "string", maxLength: 100, description: "Search text; trimmed and cut to 100 characters." } })),
      responses: { "200": envelope(arr(ownerOption)), ...actionSearchErrors },
    }),
  },
  "/api/v1/invoices/customers/{id}": {
    get: op("Invoices", {
      summary: "Get billing customer",
      description: "The picked customer's GSTIN, state and vehicles, for a counter sale. Needs invoices/create.",
      operationId: "mobileGetBillingCustomer",
      parameters: [pathId("id", "Customer id (UUID).")],
      responses: {
        "200": envelope(obj({ id: uuid, name: str, code: str, phone: str, gstin: strOrNull, stateId: { anyOf: [uuid, nul] }, vehicles: arr(obj({ id: uuid, label: str })) })),
        ...authErrors,
      },
    }),
  },

  // ----- Delivery and gate -----
  "/api/v1/deliveries": {
    get: op("Delivery", {
      summary: "List deliveries",
      description:
        "Vehicles at Ready for Delivery with the bill cleared, at the chosen branch, as on the web's Delivery list, with the count per tab. No search, so names and plates stay out of the URL. Needs delivery/view.",
      operationId: "mobileListDeliveries",
      parameters: [query("tab", { type: "string", enum: ["gate_pass_issued", "ready", "all"], default: "gate_pass_issued" }, "Anything else means gate_pass_issued."), page, size],
      responses: {
        "200": envelope(obj({ rows: arr(deliveryRow), total: int, counts: obj({ ready: int, gate_pass_issued: int }), ...pagination })),
        ...authErrors,
      },
    }),
  },
  "/api/v1/gate-passes/lookup": {
    post: op("Delivery", {
      summary: "Look up gate pass",
      description:
        "The gate's first step, as the web's /delivery/gate page: who may take which vehicle. By the token from a scanned QR, or the number printed on the pass. Never returns the token or the OTP. Needs delivery/edit.",
      operationId: "mobileLookupGatePass",
      requestBody: jsonBody({
        oneOf: [
          obj({ token: { type: "string", minLength: 1, maxLength: 200, description: "From the scanned QR." } }, ["token"], { additionalProperties: false }),
          obj({ number: { type: "string", minLength: 1, maxLength: 30, example: "GP-0077" } }, ["number"], { additionalProperties: false }),
        ],
      }),
      responses: { "200": envelope(gateLookup), ...searchErrors },
    }),
  },
  "/api/v1/gate-passes/verify-scan": {
    post: op("Delivery", {
      summary: "Release by QR",
      description:
        "Releases the vehicle on the scanned QR, as the web's gate view. A refusal at the gate (used, revoked, expired, locked, unpaid, not ready, not found) is 200 with released: false and the reason. Needs delivery/edit.",
      operationId: "mobileVerifyGatePassScan",
      requestBody: jsonBody(obj({ token: { type: "string", minLength: 1, maxLength: 200 } })),
      responses: { "200": envelope(gateOutcome, "Released, or refused with a reason."), ...writeErrors },
    }),
  },
  "/api/v1/gate-passes/{id}/verify-otp": {
    post: op("Delivery", {
      summary: "Release by OTP",
      description:
        "Releases the vehicle on the receiver's 6-digit OTP. A wrong OTP is 200 with released: false, reason \"mismatch\" and attemptsLeft, so the count commits; other refusals are 200 with their reason too. Needs delivery/edit.",
      operationId: "mobileVerifyGatePassOtp",
      parameters: [pathId("id", "Gate pass id (UUID).")],
      requestBody: jsonBody(obj({ otp: { type: "string", pattern: "^\\d{6}$", example: "123456" } })),
      responses: { "200": envelope(gateOutcome, "Released, or refused with a reason."), ...writeErrors },
    }),
  },
};
