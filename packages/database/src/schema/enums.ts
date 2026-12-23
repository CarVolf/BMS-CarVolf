import { pgEnum } from "drizzle-orm/pg-core";

/*
 * Lifecycle enums. Values are stable identifiers; user-facing labels live in
 * src/config/status.ts. Adding a value is a cheap migration; renaming/removing is not.
 */

// Platform
export const platformAdminRole = pgEnum("platform_admin_role", ["super_admin", "admin"]);
export const recordStatus = pgEnum("record_status", ["active", "invited", "disabled"]);
export const garageStatus = pgEnum("garage_status", ["pending", "trial", "active", "inactive", "suspended"]);
export const garageType = pgEnum("garage_type", [
  "independent",
  "franchise",
  "authorised_service_centre",
  "multi_brand",
  "detailing_studio",
]);
export const billingCycle = pgEnum("billing_cycle", ["monthly", "yearly"]);
export const subscriptionStatus = pgEnum("subscription_status", ["trialing", "active", "past_due", "cancelled", "expired"]);
export const changeRequestStatus = pgEnum("change_request_status", ["pending", "approved", "rejected"]);
export const masterStatus = pgEnum("master_status", ["active", "inactive", "upcoming"]);

// Fuel, transmission and vehicle segment are master tables (fuel_master etc. in platform.ts).

// Staff
export const employmentType = pgEnum("employment_type", ["full_time", "part_time", "contract", "intern"]);
export const attendanceStatus = pgEnum("attendance_status", ["present", "absent", "half_day", "leave", "holiday"]);
/** Who wrote an attendance row: a manager on the board, the person themselves (QR/location), or an approved leave. */
export const attendanceSource = pgEnum("attendance_source", ["manager", "self", "leave"]);
export const leaveType = pgEnum("leave_type", ["casual", "sick", "earned", "unpaid"]);
export const leaveStatus = pgEnum("leave_status", ["pending", "approved", "rejected", "cancelled"]);

// Customers & vehicles
export const customerType = pgEnum("customer_type", ["individual", "business", "fleet"]);
export const contactChannel = pgEnum("contact_channel", ["whatsapp", "phone", "email", "sms"]);
export const vehicleStatus = pgEnum("vehicle_status", ["active", "inactive"]);

// Service journey
export const jobSource = pgEnum("job_source", ["walk_in", "appointment", "pick_up", "tow_in"]);
export const jobStage = pgEnum("job_stage", [
  "checked_in",
  "inspection",
  "estimate",
  "in_service",
  "quality_check",
  "ready_for_delivery",
  "delivered",
  "rwr",
  "cancelled",
]);
export const fuelLevel = pgEnum("fuel_level", ["empty", "quarter", "half", "three_quarter", "full"]);
export const inspectionType = pgEnum("inspection_type", ["pre_service", "insurance_survey", "pre_delivery", "diagnostics", "full"]);
export const inspectionStatus = pgEnum("inspection_status", ["draft", "completed"]);
export const inspectionResult = pgEnum("inspection_result", ["ok", "attention", "issue"]);
export const estimateStatus = pgEnum("estimate_status", ["draft", "sent", "approved", "rejected"]);
export const lineKind = pgEnum("line_kind", ["service", "part", "labour", "other"]);
export const workOrderStatus = pgEnum("work_order_status", [
  "received",
  "in_progress",
  "awaiting_parts",
  "paused",
  "awaiting_qc",
  "completed",
  "delivered",
  "rwr",
  "cancelled",
]);
export const workOrderSource = pgEnum("work_order_source", ["inspection", "estimate", "manual"]);
export const taskStatus = pgEnum("task_status", ["pending", "in_progress", "done", "skipped"]);
export const priority = pgEnum("priority", ["low", "medium", "high"]);
export const partAvailability = pgEnum("part_availability", ["available", "reserved", "issued", "pending"]);
export const bayType = pgEnum("bay_type", ["flat", "hydraulic_lift", "detailing", "ev"]);
export const qcResult = pgEnum("qc_result", ["pass", "fail"]);
export const deliveryStatus = pgEnum("delivery_status", ["ready", "gate_pass_issued", "delivered"]);
export const idProofType = pgEnum("id_proof_type", ["driving_licence", "aadhaar", "pan", "voter_id", "passport", "company_id", "other"]);
export const receiverRelation = pgEnum("receiver_relation", ["owner", "family", "driver", "company_representative", "other"]);
/** Who brought the vehicle in for the owner (Create Job Card → Brought By). */
export const broughtByRelation = pgEnum("brought_by_relation", ["family", "sibling", "friend", "driver", "employee", "other"]);
export const gateVerifyMethod = pgEnum("gate_verify_method", ["scan", "otp"]);
export const rwrStage = pgEnum("rwr_stage", ["check_in", "inspection", "estimate", "service_order", "delivery"]);
export const rwrReason = pgEnum("rwr_reason", [
  "cost_too_high",
  "repair_elsewhere",
  "diagnosis_only",
  "parts_unavailable",
  "time_too_long",
  "other",
]);
export const followUpStatus = pgEnum("follow_up_status", ["not_contacted", "will_return", "not_interested", "returned"]);

// Finance
export const invoiceKind = pgEnum("invoice_kind", ["tax_invoice", "payment_memo"]);
export const invoiceStatus = pgEnum("invoice_status", ["draft", "issued", "void"]);
/** Cashless: the insurer pays the workshop its part. Reimbursement: the customer pays all of it and claims it back. */
export const claimKind = pgEnum("claim_kind", ["cashless", "reimbursement"]);
/** Settled isn't here: it is worked out from the insurer's invoice. */
export const claimStatus = pgEnum("claim_status", ["intimated", "survey_pending", "estimate_sent", "approved", "partly_approved", "rejected", "re_inspection"]);
/** Who owes an invoice. A body job can have one of each: the insurer's part and the customer's. */
export const invoicePayer = pgEnum("invoice_payer", ["customer", "insurer"]);
export const paymentStatus = pgEnum("payment_status", ["unpaid", "partial", "paid"]);
export const paymentMethod = pgEnum("payment_method", [
  "upi",
  "cash",
  "card",
  "bank_transfer",
  "cheque",
  "net_banking",
  "wallet",
]);
export const paymentRecordStatus = pgEnum("payment_record_status", ["received", "refunded", "bounced"]);

// Inventory
export const partType = pgEnum("part_type", ["part", "consumable", "tool", "other"]);
export const stockReason = pgEnum("stock_reason", [
  "opening",
  "purchase_receipt",
  "customer_return",
  "correction",
  "damaged",
  "used_in_service",
  "returned_from_service",
  "transfer_in",
  "transfer_out",
  "counter_sale",
  "supplier_return",
]);
export const purchaseOrderStatus = pgEnum("purchase_order_status", [
  "draft",
  "pending",
  "partially_received",
  "received",
  "cancelled",
]);

// ---------- Stock counts ----------

/** opening: the first count, applied when CarVolf turns on Track Inventory. partial: chosen categories. */
export const stockCountKind = pgEnum("stock_count_kind", ["opening", "full", "partial"]);
export const stockCountStatus = pgEnum("stock_count_status", ["counting", "submitted", "approved", "cancelled"]);

// ---------- Branch transfers ----------

/** sent: some goods are still on the road. completed: every one was received, brought back or written off. */
export const stockTransferStatus = pgEnum("stock_transfer_status", ["draft", "sent", "completed", "cancelled"]);

// ---------- Supplier bills ----------

/** posted: owed to the supplier, and no longer edited. Paid or not is worked out from the amounts. */
export const supplierBillStatus = pgEnum("supplier_bill_status", ["draft", "posted", "void"]);

// ---------- Payments to CarVolf ----------
export const platformPaymentPurpose = pgEnum("platform_payment_purpose", ["plan", "service_history", "other"]);
export const platformPaymentPayer = pgEnum("platform_payment_payer", ["garage", "customer", "other"]);
export const platformPaymentStatus = pgEnum("platform_payment_status", ["awaiting", "submitted", "confirmed", "rejected", "cancelled"]);
