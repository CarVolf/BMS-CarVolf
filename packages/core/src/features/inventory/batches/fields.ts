import { z } from "zod";
import { optionalDate } from "../../../lib/validation";

/** Same batch, same text: capitals and single spaces, so "b 12" and "B 12" aren't two batches. */
const batchNoField = z
  .string()
  .trim()
  .max(40, "Keep the batch number under 40 characters.")
  .optional()
  .transform((v) => v?.replace(/\s+/g, " ").toUpperCase() || undefined);

/** Added to a line that receives goods. Both may be blank: not every bottle has them. */
export const batchFields = { batchNo: batchNoField, expiresOn: optionalDate };

/** The batch a line's goods arrived in; null when neither was given. */
export const batchOf = (l: { batchNo?: string; expiresOn?: string }) => (l.batchNo || l.expiresOn ? { batchNo: l.batchNo ?? null, expiresOn: l.expiresOn ?? null } : null);
