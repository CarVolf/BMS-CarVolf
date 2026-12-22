"use server";

import { eq } from "drizzle-orm";
import { updateTag } from "next/cache";
import { db } from "@/server/db";
import { platformSetting } from "@bms-carvolf/database/schema";
import { assertPlatform, ForbiddenError } from "@/server/auth/session";
import { logPlatformActivity } from "@/server/platform-audit";
import { deletePublicImage, ImageContentError, putPublicImage, StorageNotConfiguredError, ImageTooLargeError } from "@/server/storage";
import { BRAND_IMAGE_TYPES, COVER_MAX_BYTES, ICON_MAX_BYTES, IMAGE_TYPES, imageProblem } from "@/lib/images";
import type { ActionResult } from "@/lib/action";
import { BRAND_ASSET_LABELS, BRAND_ASSETS_KEY, BRAND_ASSETS_TAG, isBrandAssetSlot, readBrandAssets, type BrandAssetSlot } from "./assets";

/*
 * Console → Branding → Brand Assets. Super Admin only: the CarVolf logo and the default garage
 * icon and cover are platform-wide, so garages and other console admins can't change them.
 */

async function guard() {
  try {
    return { ctx: await assertPlatform("branding", { superAdmin: true }) };
  } catch (err) {
    if (err instanceof ForbiddenError) return { error: err.message || "Only a Super Admin can change brand assets." };
    throw err;
  }
}

async function writeSlot(slot: BrandAssetSlot, url: string | null, actor: Awaited<ReturnType<typeof assertPlatform>>) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ value: platformSetting.value }).from(platformSetting).where(eq(platformSetting.key, BRAND_ASSETS_KEY)).for("update");
    const before = readBrandAssets(row?.value);
    const next = { ...before };
    if (url) next[slot] = url;
    else delete next[slot];
    await tx
      .insert(platformSetting)
      .values({ key: BRAND_ASSETS_KEY, value: next, updatedBy: actor.user.id, updatedAt: new Date() })
      .onConflictDoUpdate({ target: platformSetting.key, set: { value: next, updatedBy: actor.user.id, updatedAt: new Date() } });
    await logPlatformActivity(tx, actor, null, {
      action: "update",
      entityType: "platform_setting",
      entityId: BRAND_ASSETS_KEY,
      summary: `${url ? "Changed" : "Reset"} ${BRAND_ASSET_LABELS[slot].title}`,
      before: { [slot]: before[slot] ?? null },
      after: { [slot]: url },
    });
    return before[slot] ?? null;
  });
}

/** FormData: slot, file. */
export async function uploadBrandAsset(form: FormData): Promise<ActionResult<{ url: string }>> {
  const g = await guard();
  if ("error" in g) return { ok: false, message: g.error! };
  const slot = String(form.get("slot") ?? "");
  if (!isBrandAssetSlot(slot)) return { ok: false, message: "Unknown brand asset." };
  const file = form.get("file");
  const isFile = file instanceof File;
  const problem = imageProblem(isFile ? file : null, {
    maxBytes: slot === "garageCover" ? COVER_MAX_BYTES : ICON_MAX_BYTES,
    types: slot === "brandLogoLight" || slot === "brandLogoDark" ? BRAND_IMAGE_TYPES : IMAGE_TYPES,
  });
  if (problem || !isFile) return { ok: false, message: problem ?? "Choose an image to upload." };

  let url: string;
  try {
    url = await putPublicImage(`platform/${slot}`, file);
  } catch (err) {
    if (err instanceof StorageNotConfiguredError || err instanceof ImageContentError || err instanceof ImageTooLargeError) return { ok: false, message: err.message };
    throw err;
  }
  const previous = await writeSlot(slot, url, g.ctx);
  await deletePublicImage(previous);
  updateTag(BRAND_ASSETS_TAG);
  return { ok: true, data: { url }, message: `${BRAND_ASSET_LABELS[slot].title} updated.` };
}

/** Back to the built-in artwork. */
export async function removeBrandAsset(slot: string): Promise<ActionResult> {
  const g = await guard();
  if ("error" in g) return { ok: false, message: g.error! };
  if (!isBrandAssetSlot(slot)) return { ok: false, message: "Unknown brand asset." };
  const previous = await writeSlot(slot, null, g.ctx);
  await deletePublicImage(previous);
  updateTag(BRAND_ASSETS_TAG);
  return { ok: true, data: undefined, message: `${BRAND_ASSET_LABELS[slot].title} reset to the default.` };
}
