"use server";

import { revalidatePath } from "next/cache";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../../server/db";
import { garage } from "@bms-carvolf/database/schema";
import { logActivity } from "../../server/audit";
import { assertCan, ForbiddenError } from "../../server/auth/session";
import { deletePublicImage, ImageContentError, putPublicImage, StorageNotConfiguredError, ImageTooLargeError } from "../../server/storage";
import { IMAGE_TYPES, UPLOAD_MAX_BYTES, imageProblem } from "../../lib/images";
import type { ActionResult } from "../../lib/action";

/*
 * Garage Profile → icon and cover. The garage's own images; without them the Super Admin's
 * default garage icon and cover show. The icon prints at the top of invoices and other documents.
 * garage.logo_key / cover_key hold the stored file's public URL.
 */

type Kind = "icon" | "cover";
const LABEL: Record<Kind, string> = { icon: "Garage icon", cover: "Cover image" };

async function guard() {
  try {
    return { ctx: await assertCan("garage_profile", "edit") };
  } catch (err) {
    if (err instanceof ForbiddenError) return { error: err.message };
    throw err;
  }
}

async function swap(ctx: Awaited<ReturnType<typeof assertCan>>, kind: Kind, url: string | null) {
  const column = kind === "icon" ? "logoKey" : "coverKey";
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ logoKey: garage.logoKey, coverKey: garage.coverKey })
      .from(garage)
      .where(and(eq(garage.id, ctx.garage.id), isNull(garage.deletedAt)))
      .for("update");
    const previous = row?.[column] ?? null;
    await tx.update(garage).set({ [column]: url }).where(eq(garage.id, ctx.garage.id));
    await logActivity(tx, ctx, {
      action: "update",
      entityType: "garage",
      entityId: ctx.garage.id,
      summary: url ? `Changed the ${LABEL[kind].toLowerCase()}` : `Removed the ${LABEL[kind].toLowerCase()}`,
      before: { [column]: previous },
      after: { [column]: url },
    });
    return previous;
  });
}

/** FormData: kind ("icon" | "cover"), file. */
export async function uploadGarageImage(form: FormData): Promise<ActionResult<{ url: string }>> {
  const g = await guard();
  if ("error" in g) return { ok: false, message: g.error! };
  const kind = form.get("kind");
  if (kind !== "icon" && kind !== "cover") return { ok: false, message: "Unknown image." };
  const file = form.get("file");
  const isFile = file instanceof File;
  const problem = imageProblem(isFile ? file : null, { maxBytes: UPLOAD_MAX_BYTES, types: IMAGE_TYPES });
  if (problem || !isFile) return { ok: false, message: problem ?? "Choose an image to upload." };

  let url: string;
  try {
    url = await putPublicImage(`garages/${g.ctx.garage.id}/${kind}`, file);
  } catch (err) {
    if (err instanceof StorageNotConfiguredError || err instanceof ImageContentError || err instanceof ImageTooLargeError) return { ok: false, message: err.message };
    throw err;
  }
  const previous = await swap(g.ctx, kind, url);
  await deletePublicImage(previous);
  revalidatePath("/garage");
  return { ok: true, data: { url }, message: `${LABEL[kind]} updated.` };
}

/** Back to the CarVolf default. */
export async function removeGarageImage(kind: string): Promise<ActionResult> {
  const g = await guard();
  if ("error" in g) return { ok: false, message: g.error! };
  if (kind !== "icon" && kind !== "cover") return { ok: false, message: "Unknown image." };
  const previous = await swap(g.ctx, kind, null);
  await deletePublicImage(previous);
  revalidatePath("/garage");
  return { ok: true, data: undefined, message: `${LABEL[kind]} removed. The CarVolf default shows instead.` };
}
