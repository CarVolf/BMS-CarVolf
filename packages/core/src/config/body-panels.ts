/* Panels and kinds of body work on an estimate line of a Body Shop job. Keys are stored: never rename one. */

export const BODY_PANELS = {
  front_bumper: "Front Bumper",
  grille: "Grille",
  bonnet: "Bonnet",
  windshield_front: "Front Windshield",
  headlamp_left: "Left Headlamp",
  headlamp_right: "Right Headlamp",
  fender_left: "Left Front Fender",
  fender_right: "Right Front Fender",
  mirror_left: "Left Mirror",
  mirror_right: "Right Mirror",
  door_front_left: "Left Front Door",
  door_front_right: "Right Front Door",
  door_rear_left: "Left Rear Door",
  door_rear_right: "Right Rear Door",
  sill_left: "Left Running Board",
  sill_right: "Right Running Board",
  quarter_left: "Left Quarter Panel",
  quarter_right: "Right Quarter Panel",
  roof: "Roof",
  boot: "Boot / Tailgate",
  windshield_rear: "Rear Windshield",
  tail_lamp_left: "Left Tail Lamp",
  tail_lamp_right: "Right Tail Lamp",
  rear_bumper: "Rear Bumper",
  underbody: "Underbody",
  interior: "Interior",
} as const;
export type BodyPanel = keyof typeof BODY_PANELS;

export const BODY_ACTIONS = { repair: "Repair", replace: "Replace", paint: "Paint" } as const;
export type BodyAction = keyof typeof BODY_ACTIONS;

/** "Front Bumper · Repair", or null when neither is set. Unknown stored keys are left out. */
export function bodyWork(l: { panel?: string | null; bodyAction?: string | null }): string | null {
  const parts = [BODY_PANELS[l.panel as BodyPanel], BODY_ACTIONS[l.bodyAction as BodyAction]].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** A line's name with its panel, for a document that lists it on its own: "Paint (Front Bumper)". Kept to 200 characters. */
export function withPanel(description: string, panel: string | null | undefined): string {
  const name = BODY_PANELS[panel as BodyPanel];
  return name ? `${description.slice(0, 197 - name.length)} (${name})` : description;
}
