/**
 * One mapping from domain status → tag colour, used by every list and detail screen.
 * Statuses come from the product document (job card lifecycle, estimates, invoices, stock).
 * Colour meanings: green done/healthy · blue active · purple waiting on a check ·
 * orange needs attention · red blocked/lost/overdue · neutral inactive or not started.
 */
/** Ghost-UI status tones (StatusBadge). The same status always uses the same tone across modules. */
export type StatusTone = "success" | "warning" | "error" | "info" | "pending" | "neutral";

/** Ghost-UI status tones (StatusBadge). */
export type TagColor = StatusTone;

/** The visit (job.stage): one Job ID from arrival to exit. */
export const jobStage = {
  checked_in: { label: "Checked In", color: "info" },
  inspection: { label: "Inspection", color: "info" },
  estimate: { label: "Estimate", color: "warning" },
  in_service: { label: "In Service", color: "info" },
  quality_check: { label: "Quality Check", color: "pending" },
  ready_for_delivery: { label: "Ready for Delivery", color: "success" },
  delivered: { label: "Delivered", color: "neutral" },
  rwr: { label: "RWR", color: "error" },
  cancelled: { label: "Cancelled", color: "neutral" },
} as const satisfies Record<string, { label: string; color: TagColor }>;

/** Job card lifecycle (work_order.status). */
export const workOrderStatus = {
  received: { label: "Received", color: "neutral" },
  in_progress: { label: "In Progress", color: "info" },
  awaiting_parts: { label: "Awaiting Parts", color: "warning" },
  paused: { label: "Paused", color: "neutral" },
  awaiting_qc: { label: "Awaiting QC", color: "pending" },
  completed: { label: "Completed", color: "success" },
  delivered: { label: "Delivered", color: "neutral" },
  rwr: { label: "RWR", color: "error" },
  cancelled: { label: "Cancelled", color: "neutral" },
} as const satisfies Record<string, { label: string; color: TagColor }>;

export const inspectionStatus = {
  draft: { label: "In Progress", color: "info" },
  completed: { label: "Completed", color: "success" },
} as const satisfies Record<string, { label: string; color: TagColor }>;

export const inspectionResult = {
  ok: { label: "OK", color: "success" },
  attention: { label: "Attention", color: "warning" },
  issue: { label: "Issue", color: "error" },
} as const satisfies Record<string, { label: string; color: TagColor }>;

export const partAvailability = {
  available: { label: "Available", color: "success" },
  reserved: { label: "Reserved", color: "info" },
  issued: { label: "Issued", color: "success" },
  pending: { label: "Pending", color: "warning" },
} as const satisfies Record<string, { label: string; color: TagColor }>;

/** A job card part line: its full quantity is held or fitted from stock, or some of it is still to arrive. */
export const lineStock = {
  in_stock: { label: "In Stock", color: "success" },
  out_of_stock: { label: "Out of Stock", color: "error" },
} as const satisfies Record<string, { label: string; color: TagColor }>;

/** A job card part the customer isn't charged for. */
export const warrantyTag = { label: "Warranty", color: "info" } as const satisfies { label: string; color: TagColor };

export const qcResult = {
  pass: { label: "Passed", color: "success" },
  fail: { label: "Failed", color: "error" },
} as const satisfies Record<string, { label: string; color: TagColor }>;

export const priorityTag = {
  low: { label: "Low", color: "neutral" },
  medium: { label: "Medium", color: "warning" },
  high: { label: "High", color: "error" },
} as const satisfies Record<string, { label: string; color: TagColor }>;

export const estimateStatus = {
  draft: { label: "Draft", color: "neutral" },
  sent: { label: "Awaiting Approval", color: "info" },
  approved: { label: "Approved", color: "success" },
  rejected: { label: "Rejected", color: "error" },
  /** Derived, not stored: sent and past valid_until. */
  expired: { label: "Expired", color: "warning" },
} as const satisfies Record<string, { label: string; color: TagColor }>;

export const invoiceStatus = {
  paid: { label: "Paid", color: "success" },
  partial: { label: "Partial", color: "warning" },
  unpaid: { label: "Unpaid", color: "neutral" },
  overdue: { label: "Overdue", color: "error" },
} as const satisfies Record<string, { label: string; color: TagColor }>;

export const stockStatus = {
  in_stock: { label: "In Stock", color: "success" },
  low_stock: { label: "Low Stock", color: "warning" },
  expiring: { label: "Expiring", color: "warning" },
  out_of_stock: { label: "Out of Stock", color: "error" },
} as const satisfies Record<string, { label: string; color: TagColor }>;

export const stockCountStatus = {
  counting: { label: "Counting", color: "info" },
  submitted: { label: "Awaiting Approval", color: "warning" },
  approved: { label: "Approved", color: "success" },
  cancelled: { label: "Cancelled", color: "neutral" },
} as const satisfies Record<string, { label: string; color: TagColor }>;

export const stockTransferStatus = {
  draft: { label: "Draft", color: "neutral" },
  sent: { label: "On the Way", color: "info" },
  completed: { label: "Completed", color: "success" },
  cancelled: { label: "Cancelled", color: "neutral" },
} as const satisfies Record<string, { label: string; color: TagColor }>;

export const purchaseOrderStatus = {
  draft: { label: "Draft", color: "neutral" },
  pending: { label: "Pending", color: "info" },
  partially_received: { label: "Partially Received", color: "warning" },
  received: { label: "Received", color: "success" },
  cancelled: { label: "Cancelled", color: "neutral" },
} as const satisfies Record<string, { label: string; color: TagColor }>;

type TagMap = Record<string, { label: string; color: TagColor }>;

/** Plain labels from a tag map, for filters, selects and CSV columns. */
export function tagLabels<T extends TagMap>(tags: T): { [K in keyof T]: T[K]["label"] } {
  return Object.fromEntries(Object.entries(tags).map(([k, v]) => [k, v.label])) as { [K in keyof T]: T[K]["label"] };
}

/** Markers (Primary, Default, OEM, You, System) name a fact, not a state: neutral. */
export const markerColor: TagColor = "neutral";

/** Any on/off record: suppliers, bays, add-ons, branch rows, vehicles on a customer. */
export const activeState = {
  active: { label: "Active", color: "success" },
  inactive: { label: "Inactive", color: "neutral" },
} as const satisfies TagMap;

/** Shown to customers or kept off the menu (plans, garage services). */
export const visibilityState = {
  public: { label: "Public", color: "success" },
  hidden: { label: "Hidden", color: "neutral" },
} as const satisfies TagMap;

/** A feature switch as it applies to one garage. */
export const switchState = {
  on: { label: "On", color: "success" },
  off: { label: "Off", color: "neutral" },
} as const satisfies TagMap;

/** Invoice tags: payment states plus Draft, Void and Pay Later (balance kept in Outstanding). */
export const invoiceTag = {
  ...invoiceStatus,
  draft: { label: "Draft", color: "neutral" },
  void: { label: "Void", color: "neutral" },
  pay_later: { label: "Pay Later", color: "info" },
} as const satisfies TagMap;

/** The bill on a vehicle waiting for delivery. */
export const billState = {
  paid: invoiceStatus.paid,
  partial: invoiceStatus.partial,
  unpaid: invoiceStatus.unpaid,
  pay_later: invoiceTag.pay_later,
  not_issued: { label: "Not Issued", color: "neutral" },
} as const satisfies TagMap;

/** delivery.status */
export const deliveryStatus = {
  ready: { label: "Ready for Delivery", color: "success" },
  gate_pass_issued: { label: "Gate Pass Issued", color: "info" },
  delivered: { label: "Delivered", color: "neutral" },
} as const satisfies TagMap;

/** An RWR case: the vehicle is still here, or has been handed back. */
export const rwrCaseStatus = {
  awaiting: { label: "Awaiting Handover", color: "warning" },
  handed_back: { label: "Handed Back", color: "success" },
} as const satisfies TagMap;

/** Vehicle on the vehicles list (derived from its jobs and archive flag). */
export const vehicleStatus = {
  in_workshop: { label: "In Workshop", color: "info" },
  active: { label: "Active", color: "success" },
  inactive: { label: "Inactive", color: "neutral" },
} as const satisfies TagMap;

/** Document reminders (insurance, PUC, warranty, next service). */
export const reminderStatus = {
  not_set: { label: "Not Set", color: "neutral" },
  expired: { label: "Expired", color: "error" },
  due: { label: "Due", color: "warning" },
  ok: { label: "OK", color: "success" },
} as const satisfies TagMap;

/** Staff members, branches and console admins (record_status). */
export const recordStatus = {
  active: { label: "Active", color: "success" },
  invited: { label: "Invited", color: "warning" },
  disabled: { label: "Disabled", color: "neutral" },
} as const satisfies TagMap;

/** Whether a staff member can sign in. */
export const loginState = {
  active: { label: "Can Sign In", color: "success" },
  pending: { label: "Invite Pending", color: "warning" },
  none: { label: "No Login", color: "neutral" },
} as const satisfies TagMap;

/** Role kind on the roles list. Both are markers. */
export const roleType = {
  system: { label: "System", color: "neutral" },
  custom: { label: "Custom", color: "neutral" },
} as const satisfies TagMap;

/** garage.status (platform console and the garage profile). */
export const garageStatus = {
  pending: { label: "Pending Approval", color: "warning" },
  trial: { label: "Trial", color: "info" },
  active: { label: "Active", color: "success" },
  inactive: { label: "Inactive", color: "neutral" },
  suspended: { label: "Suspended", color: "error" },
} as const satisfies TagMap;

/** A garage archived from the console (soft-deleted): kept, hidden, restorable. */
export const archivedTag = { label: "Archived", color: "neutral" } as const;

/** subscription.status. Past Due is overdue money: red. */
export const subscriptionStatus = {
  trialing: { label: "Trial", color: "info" },
  active: { label: "Active", color: "success" },
  past_due: { label: "Past Due", color: "error" },
  cancelled: { label: "Cancelled", color: "neutral" },
  expired: { label: "Expired", color: "neutral" },
} as const satisfies TagMap;

/** Plan markers on the plan list and picker. */
export const planBadge = {
  popular: { label: "Popular", color: "neutral" },
  current: { label: "Current", color: "info" },
} as const satisfies TagMap;

/** Change requests a garage sends for CarVolf approval. */
export const approvalStatus = {
  pending: { label: "Pending", color: "warning" },
  approved: { label: "Approved", color: "success" },
  rejected: { label: "Rejected", color: "error" },
} as const satisfies TagMap;

/** Payments to CarVolf (platform_payment.status). */
export const platformPaymentStatus = {
  submitted: { label: "To Confirm", color: "pending" },
  awaiting: { label: "Not Paid Yet", color: "neutral" },
  confirmed: { label: "Confirmed", color: "success" },
  rejected: { label: "Rejected", color: "error" },
  cancelled: { label: "Cancelled", color: "neutral" },
} as const satisfies TagMap;

/** Shared master data rows (vehicles, services, parts, locations). */
export const masterStatus = {
  active: { label: "Active", color: "success" },
  inactive: { label: "Inactive", color: "neutral" },
  upcoming: { label: "Upcoming", color: "neutral" },
} as const satisfies TagMap;

/** A garage price compared with the master rate. */
export const priceSync = {
  matches: { label: "Matches", color: "success" },
  changed: { label: "Changed", color: "warning" },
} as const satisfies TagMap;

/** Notification severity. */
export const severityTag = {
  info: { label: "Info", color: "info" },
  warning: { label: "Warning", color: "warning" },
  critical: { label: "Critical", color: "error" },
} as const satisfies TagMap;

/** One day on the attendance register (short codes for the grid live in features/attendance/rules.ts). */
export const attendanceDay = {
  present: { label: "Present", color: "success" },
  late: { label: "Late", color: "warning" },
  overtime: { label: "Overtime", color: "success" },
  half_day: { label: "Half Day", color: "pending" },
  absent: { label: "Absent", color: "error" },
  leave: { label: "On Leave", color: "info" },
  week_off: { label: "Week Off", color: "neutral" },
  holiday: { label: "Holiday", color: "neutral" },
} as const satisfies TagMap;

/** Leave applications. */
export const leaveStatus = {
  pending: { label: "Pending", color: "warning" },
  approved: { label: "Approved", color: "success" },
  rejected: { label: "Rejected", color: "error" },
  cancelled: { label: "Cancelled", color: "neutral" },
} as const satisfies TagMap;

/** Garage backups (Settings → Backups). */
export const backupStatus = {
  ready: { label: "Ready", color: "success" },
  failed: { label: "Failed", color: "error" },
} as const satisfies TagMap;

/** A transfer's badge. Some goods settled and some not: it arrived short, and someone has to sort it out. */
export function transferTag(t: { status: keyof typeof stockTransferStatus; settled: boolean }): { label: string; color: TagColor } {
  return t.status === "sent" && t.settled ? { label: "Partly Received", color: "warning" } : stockTransferStatus[t.status];
}
