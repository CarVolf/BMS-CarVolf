"use server";

import { updateTag } from "next/cache";
import { db } from "../../../server/db";
import { assertPlatform } from "../../../server/auth/session";
import { logPlatformActivity } from "../../../server/platform-audit";
import type { ActionResult } from "../../../lib/action";
import { deleteAllSpec, isDeleteAllKind, previewDeleteAllIn, runDeleteAllIn, type DeleteAllPreview } from "./delete-all";
import { refused, stillReferenced } from "./server";
import { DELETE_ALL_PHRASE } from "./schemas";

/** What "Delete All" on this list would delete and keep, for the confirm dialog. Super Admins only. */
export async function previewDeleteAll(kind: string): Promise<ActionResult<DeleteAllPreview>> {
  if (!isDeleteAllKind(kind)) return { ok: false, message: "Unknown list." };
  try {
    await assertPlatform(deleteAllSpec(kind).area, { superAdmin: true });
  } catch (err) {
    return refused(err);
  }
  const data = await db.transaction((tx) => previewDeleteAllIn(tx, kind));
  return { ok: true, data };
}

/**
 * Clear a whole master list (Super Admins only). `phrase` must be DELETE ALL, typed in the dialog.
 * One transaction, one audit entry with the counts. This can't be undone.
 */
export async function deleteAllMaster(kind: string, phrase: string): Promise<ActionResult> {
  if (!isDeleteAllKind(kind)) return { ok: false, message: "Unknown list." };
  const spec = deleteAllSpec(kind);
  let ctx;
  try {
    ctx = await assertPlatform(spec.area, { superAdmin: true });
  } catch (err) {
    return refused(err);
  }
  if (phrase.trim() !== DELETE_ALL_PHRASE) return { ok: false, message: `Type ${DELETE_ALL_PHRASE} to confirm.` };
  let outcome;
  try {
    outcome = await db.transaction(async (tx) => {
      const r = await runDeleteAllIn(tx, kind);
      if (r.deleted.length === 0) return { ...r, logged: false };
      await logPlatformActivity(tx, ctx, null, {
        action: "delete",
        entityType: spec.entityType,
        summary: `Deleted ${spec.title}: ${r.deleted.join(", ")}${r.kept.length ? ` (kept ${r.kept.join(", ")})` : ""}`,
        after: { deleted: r.deleted, kept: r.kept },
      });
      return { ...r, logged: true };
    });
  } catch (err) {
    // A record still points at a row through a restrict link: the whole delete rolled back.
    if (stillReferenced(err)) return { ok: false, message: "Some rows are still in use, so nothing was deleted." };
    throw err;
  }
  if (!outcome.logged) return { ok: false, message: outcome.kept.length ? `Nothing deleted. Kept ${outcome.kept.join(", ")}.` : "There's nothing to delete." };
  if (spec.tag) updateTag(spec.tag);
  return { ok: true, data: undefined, message: `Deleted ${outcome.deleted.join(", ")}.${outcome.kept.length ? ` Kept ${outcome.kept.join(", ")}.` : ""}` };
}
