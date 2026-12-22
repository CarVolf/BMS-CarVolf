"use server";

import { assertPlatform, ForbiddenError, type PlatformContext } from "../../../server/auth/session";
import { ImageContentError, ImageTooLargeError, putPublicImage, StorageNotConfiguredError, storedFileSize } from "../../../server/storage";
import { UPLOAD_MAX_BYTES, IMAGE_TYPES, imageProblem } from "../../../lib/images";
import type { ActionResult } from "../../../lib/action";
import { ATTACHMENT_FOLDER } from "./attachments";

/*
 * Image attachments for Emails. Other files go from the browser straight to file storage (see the
 * attachments route); images come through here so the shared image rule applies to them.
 */

/** FormData: file. Returns where it was stored and its stored size. */
export async function uploadImageAttachment(form: FormData): Promise<ActionResult<{ url: string; size: number }>> {
  let ctx: PlatformContext;
  try {
    ctx = await assertPlatform("garages", { superAdmin: true });
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message || "Only a Super Admin can attach files." };
    throw err;
  }
  const file = form.get("file");
  const isFile = file instanceof File;
  const problem = imageProblem(isFile ? file : null, { maxBytes: UPLOAD_MAX_BYTES, types: IMAGE_TYPES });
  if (problem || !isFile) return { ok: false, message: problem ?? "Choose an image to upload." };
  const folder = `${ATTACHMENT_FOLDER}/${ctx.user.id}`;
  try {
    const url = await putPublicImage(folder, file);
    const size = await storedFileSize(url, ATTACHMENT_FOLDER);
    if (size == null) return { ok: false, message: "The image couldn't be uploaded. Attach it again." };
    return { ok: true, data: { url, size } };
  } catch (err) {
    if (err instanceof StorageNotConfiguredError || err instanceof ImageContentError || err instanceof ImageTooLargeError) return { ok: false, message: err.message };
    throw err;
  }
}
