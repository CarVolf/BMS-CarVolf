/*
 * Before and after photos on a job card. They are inspection points with a `phase`, so uploading,
 * the Drive copy, the 30-day archive, backups and erasing a garage already cover them. The title
 * carries the phase ("Before: Bonnet") because the phone app lists every point by its title.
 */

export const PHOTO_PHASES = ["before", "after"] as const;
export type PhotoPhase = (typeof PHOTO_PHASES)[number];
export const PHASE_LABELS: Record<PhotoPhase, string> = { before: "Before", after: "After" };

export const photoTitle = (phase: PhotoPhase, area: string) => (area ? `${PHASE_LABELS[phase]}: ${area}` : PHASE_LABELS[phase]);

/** The area typed for the photo, or null: "Before: Bonnet" → "Bonnet". */
export function photoArea(title: string): string | null {
  const at = title.indexOf(": ");
  return at === -1 ? null : title.slice(at + 2);
}

/** Things checked on one side, condition photos on the other. */
export function splitPoints<P extends { phase: string | null }>(points: readonly P[]) {
  return {
    checks: points.filter((p) => p.phase === null),
    before: points.filter((p) => p.phase === "before"),
    after: points.filter((p) => p.phase === "after"),
  };
}
