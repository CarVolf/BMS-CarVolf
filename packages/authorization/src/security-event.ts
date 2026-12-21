/**
 * Authentication events worth an audit trail (G6, docs/security/rbac-permission-matrix.md), and
 * the privacy rules for what is stored with them. Pure; the apps write the rows
 * (src/server/auth/security-events.ts).
 */
export const SECURITY_EVENTS = [
  "sign_in",
  "sign_in_failed",
  "sign_in_refused",
  "sign_in_throttled",
  "sign_out",
  "session_revoked",
  "password_changed",
  /** Someone asked for a reset link on the Forgot Password page (detail.sent says whether one went out). */
  "password_reset_requested",
  /** Password accepted; a one-time code is now required (console). */
  "mfa_challenge",
  /** A wrong one-time or backup code. */
  "mfa_failed",
  /** Two-step sign-in set up and confirmed with a first code. */
  "mfa_enrolled",
  /** Signed in with a backup code (one fewer left). */
  "mfa_backup_code_used",
  /** New backup codes generated; the old ones stop working. */
  "mfa_backup_codes_regenerated",
  /** Two-step sign-in turned off by the person themself, with their password (garage app, where it's optional). */
  "mfa_disabled",
  /** "Trust this device" ticked with a code: that browser skips the code for 30 days. */
  "mfa_device_trusted",
  /** A Super Admin opened a garage in support mode (Open Garage). */
  "support_opened",
  /** Support access ended: exited, replaced by a newer grant, or the admin was disabled. */
  "support_closed",
  /** A Garage Admin issued a one-time support code so CarVolf support can open their garage. */
  "support_code_issued",
  /** Open Garage refused: no support code, a wrong one, expired or locked. */
  "support_code_failed",
  /** A Super Admin cleared someone's two-step sign-in (lost phone); they set it up again at next sign-in. */
  "mfa_reset",
  /** A change made through the CarVolf Console app's API (route pattern and status; never a body). */
  "console_api_write",
  /** A garage's data was replaced from a backup (Settings → Backups). */
  "garage_restored",
  /** A Super Admin opened the console's customer directory (every garage's vehicles and customers), with a reason. */
  "directory_opened",
  /** Directory access ended: exited or replaced by a newer grant. */
  "directory_closed",
  /** A directory list or customer profile was viewed (which view, filters and row count; never the search text). */
  "directory_viewed",
] as const;
export type SecurityEventKind = (typeof SECURITY_EVENTS)[number];

/**
 * The network an IP belongs to, not the address: /24 for IPv4, /48 for IPv6. Enough to spot one
 * network trying many accounts, without keeping a person's address. Null for anything unparseable.
 */
export function ipPrefix(ip: string | null | undefined): string | null {
  const raw = ip?.trim();
  if (!raw) return null;
  const v4 = raw.replace(/^::ffff:/i, "").match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const parts = v4.slice(1, 4).map(Number);
    if (parts.some((n) => n > 255) || Number(v4[4]) > 255) return null;
    return `${parts.join(".")}.0/24`;
  }
  if (!raw.includes(":") || !/^[0-9a-f:]+$/i.test(raw)) return null;
  const [head = "", tail = ""] = raw.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (!raw.includes("::") && left.length !== 8)) return null;
  const groups = [...left, ...Array(raw.includes("::") ? missing : 0).fill("0"), ...right];
  if (groups.length !== 8 || groups.some((g) => g.length > 4)) return null;
  return `${groups.slice(0, 3).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/48`;
}

/** The browser string, cut to a length that identifies the client without storing a fingerprint. */
export function shortUserAgent(ua: string | null | undefined): string | null {
  const v = ua?.trim();
  return v ? v.slice(0, 160) : null;
}
