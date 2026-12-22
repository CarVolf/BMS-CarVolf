import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { auditServerActions } from "./audit-scan";
import { ROOT, sourceFiles } from "./files";

/**
 * Server actions that write without an activity_log entry, each with the reason. Keep this
 * list short: anything that changes business data belongs in the trail.
 */
const NOT_AUDITED: Record<string, string> = {
  "packages/core/src/features/notifications/actions.ts#markNotificationReadAction": "marks the signed-in person's own notification read; not business data",
  "packages/core/src/features/notifications/actions.ts#markAllNotificationsReadAction": "marks the signed-in person's own notifications read; not business data",
  "packages/core/src/features/ratings/public-actions.ts#submitRating": "public rating link, no signed-in person; the rating is kept with its time on job_rating",
  "packages/core/src/features/platform/payments/public-actions.ts#submitPaymentReference":
    "public payment page, no signed-in person; the reference and its time are kept on platform_payment, and confirming or rejecting it is logged",
  "packages/core/src/features/platform/payments/public-actions.ts#buyServiceHistory": "public sticker page, no signed-in person; the buyer and time are kept on platform_payment",
  "packages/core/src/features/platform/owner-emails/unsubscribe-actions.ts#unsubscribeGarage": "public link in an offer email, no signed-in person; the opt-out is kept with its time in garage_setting",
  "packages/core/src/features/account/password-reset-action.ts#requestPasswordReset":
    "public Forgot Password form, no signed-in person; it writes only the rate-limit counter and a reset link, and records the request in security_event (password_reset_requested)",
  "packages/core/src/features/account/two-factor-actions.ts#startMfaSetup":
    "its only direct write is the rate-limit counter; Better Auth stores the set-up and the auth hooks record it in security_event (mfa_enrolled)",
  "packages/core/src/features/account/two-factor-actions.ts#disableMfa":
    "its only direct write is the rate-limit counter; Better Auth removes the set-up and the auth hook records it in security_event (mfa_disabled)",
  "packages/core/src/features/backup/actions.ts#listDriveBackups":
    "reads Drive; its only write is driveSession's housekeeping on the Drive link (folder ids, last error), not business data",
  "packages/core/src/features/backup/actions.ts#previewBackupRestore":
    "reads a backup to show what a restore would change; its only write is driveSession's housekeeping on the Drive link",
};

describe("audit coverage guardrail", () => {
  const actionFiles = sourceFiles().filter((f) => /^\s*["']use server["'];?/.test(readFileSync(f, "utf8")));
  const results = auditServerActions(ROOT, actionFiles);

  it("finds the server actions", () => {
    expect(actionFiles.length).toBeGreaterThan(20);
    expect(results.filter((r) => r.writes.length > 0).length).toBeGreaterThan(100);
    expect(results.find((r) => r.name === "verifyOtpAction")).toMatchObject({ audited: true });
    expect(results.find((r) => r.name === "setActiveBranch")).toMatchObject({ writes: [] });
  });

  it("every server action that writes reaches logActivity or logPlatformActivity", () => {
    const gaps = results.filter((r) => r.writes.length > 0 && !r.audited && !NOT_AUDITED[`${r.file}#${r.name}`]);
    const report = gaps.map((g) => `${g.file}#${g.name} writes ${g.writes.join(", ")}`).join("\n");
    expect(gaps, `Server actions that write without an audit entry. Call logActivity in the same transaction, or allow-list with a reason:\n${report}`).toEqual([]);
  });

  it("the allow-list has no stale entries", () => {
    const known = new Set(results.filter((r) => r.writes.length > 0 && !r.audited).map((r) => `${r.file}#${r.name}`));
    expect(Object.keys(NOT_AUDITED).filter((k) => !known.has(k))).toEqual([]);
  });
});
