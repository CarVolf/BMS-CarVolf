/** httpOnly cookie holding the Google Drive OAuth state between Connect and the callback. */
export const DRIVE_STATE_COOKIE = "cv_backup_drive_state";

export const FREQUENCY_LABELS = { manual: "Manual", daily: "Daily", weekly: "Every 7 Days" } as const;

/** What the Google Drive callback reports back to Settings → Backups (?drive=…). */
export const DRIVE_RESULTS = {
  connected: { ok: true, message: "Google Drive connected. The next backup is saved there too." },
  not_set_up: { ok: false, message: "Google Drive isn't set up on this server yet. Ask CarVolf support." },
  expired: { ok: false, message: "That Google sign-in expired. Click Connect Google Drive again." },
  cancelled: { ok: false, message: "Google Drive wasn't connected." },
  forbidden: { ok: false, message: "You don't have permission to connect Google Drive." },
  wrong_account: { ok: false, message: "Finish connecting Google Drive in the same garage and account you started from." },
  scope: { ok: false, message: "Google Drive wasn't connected: allow access to the files CarVolf saves on Google's screen." },
  failed: { ok: false, message: "Google Drive wasn't connected. Try again." },
} as const;
export type DriveResult = keyof typeof DRIVE_RESULTS;

/**
 * Backups kept per garage, on CarVolf, in Google Drive and in the This Computer folder: the newest
 * manual or scheduled ones. Making one more removes the oldest. The newest safety backup (taken
 * before a restore) is kept besides these, so a restore can always be undone.
 */
export const KEEP_BACKUPS = 3;

/** Backup file extension. Files made before 21 Dec 2026 end in .cvbak; both are the same format. */
export const BACKUP_EXT = ".cvg";

// Leave space for the action envelope under the Garage server action limit.
export const MAX_LOCAL_BACKUP_BYTES = 3 * 1024 * 1024;

/** This garage's backup files among a folder's file names, newest first (the names sort by date). */
export function ownBackupFiles(names: string[], garageCode: string): string[] {
  const prefix = `carvolf-${garageCode.replace(/[^A-Za-z0-9_-]/g, "-")}-`;
  return names.filter((n) => n.startsWith(prefix) && /^\d{4}-\d{2}-\d{2}-\d{4}(?:\d{5})?\.(?:cvg|cvbak)$/.test(n.slice(prefix.length))).sort().reverse();
}
