import { formatDate, formatNumber } from "@bms-carvolf/utils/format";

/* What turning on Track Inventory does with a garage's opening counts, in words. Pure: used by both consoles. */

export type OpeningCount = {
  id: string;
  number: string;
  branchName: string;
  status: "counting" | "submitted";
  counted: number;
  /** Parts in the catalogue nobody entered. */
  left: number;
  submittedAt: string | null;
};

const parts = (n: number) => `${formatNumber(n)} ${n === 1 ? "part" : "parts"}`;

/** `blocked`: a count is still being entered, so tracking can't be turned on without losing it. */
export function openingNote(counts: OpeningCount[]): { text: string; blocked: boolean } {
  const busy = counts.filter((c) => c.status === "counting");
  if (busy.length) {
    const which = busy.map((c) => `${c.number} at ${c.branchName}`).join(", ");
    return { blocked: true, text: `Still being counted: ${which}. Ask the garage to submit or cancel ${busy.length === 1 ? "it" : "them"} first.` };
  }
  const cards = "Open job cards reserve parts again, and parts not in stock go pending.";
  if (counts.length === 0) {
    return { blocked: false, text: `No opening count is ready, so stock starts from the figures last recorded, or zero. ${cards} The garage can prepare a count first under Inventory → Stock Counts.` };
  }
  const set = counts.map(
    (c) => `${c.branchName} starts from ${c.number}: ${parts(c.counted)} counted${c.submittedAt ? `, submitted ${formatDate(c.submittedAt)}` : ""}${c.left ? `; ${parts(c.left)} not counted ${c.left === 1 ? "starts" : "start"} at zero` : ""}.`,
  );
  return { blocked: false, text: `${set.join(" ")} Other branches start from the figures last recorded, or zero. ${cards}` };
}
