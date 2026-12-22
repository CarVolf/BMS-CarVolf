"use server";

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../../../server/db";
import { platformSetting } from "@bms-carvolf/database/schema";
import { assertPlatform, ForbiddenError, type PlatformContext } from "../../../server/auth/session";
import { logPlatformActivity } from "../../../server/platform-audit";
import { deletePublicImage, putPublicImage, ImageContentError, StorageNotConfiguredError, ImageTooLargeError } from "../../../server/storage";
import { UPLOAD_MAX_BYTES } from "../../../lib/images";
import type { ActionResult } from "../../../lib/action";
import { MAX_SIGNATURES, parseSignatures, signatureKey, SignatureImageError, signaturePng, type EmailSignature, type SignatureImage } from "./signature";

/*
 * Emails → Signature: each Super Admin keeps up to 3 signatures (a sign-off and an image). Images
 * are stored as PNGs (see signaturePng); a replaced or deleted image's file is removed after the
 * change is saved.
 */

async function superAdmin(): Promise<PlatformContext | ActionResult<never>> {
  try {
    return await assertPlatform("garages", { superAdmin: true });
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
}
const refused = (v: PlatformContext | ActionResult<never>): v is ActionResult<never> => "ok" in v;

class SignatureError extends Error {}
const FULL = `You can keep ${MAX_SIGNATURES} signatures. Delete one to add another.`;

type Result = { list: EmailSignature[]; id: string };

/** Change the list under a row lock and log it; returns the new list and the images it dropped. */
async function writeSignatures(ctx: PlatformContext, change: (before: EmailSignature[]) => { list: EmailSignature[]; id: string }, summary: string): Promise<Result & { dropped: string[] }> {
  const key = signatureKey(ctx.user.id);
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ value: platformSetting.value }).from(platformSetting).where(eq(platformSetting.key, key)).for("update");
    const before = parseSignatures(row?.value);
    const { list, id } = change(before);
    const value = { items: list };
    await tx
      .insert(platformSetting)
      .values({ key, value, updatedBy: ctx.user.id, updatedAt: new Date() })
      .onConflictDoUpdate({ target: platformSetting.key, set: { value, updatedBy: ctx.user.id, updatedAt: new Date() } });
    await logPlatformActivity(tx, ctx, null, { action: "update", entityType: "platform_setting", entityId: key, summary, before: { items: before }, after: value });
    const kept = new Set(list.flatMap((s) => s.image?.url ?? []));
    return { list, id, dropped: before.flatMap((s) => (s.image && !kept.has(s.image.url) ? [s.image.url] : [])) };
  });
}

/** Put `patch` on the signature `id`, or add a new one when `id` is null (up to 3). */
function upsert(list: EmailSignature[], id: string | null, patch: { text?: string | null; image?: SignatureImage | null }): { list: EmailSignature[]; id: string } {
  const found = id ? list.find((s) => s.id === id) : undefined;
  if (found) return { list: list.map((s) => (s.id === found.id ? { ...s, ...patch } : s)), id: found.id };
  if (list.length >= MAX_SIGNATURES) throw new SignatureError(FULL);
  const added: EmailSignature = { id: randomUUID(), text: patch.text ?? null, image: patch.image ?? null };
  return { list: [...list, added], id: added.id };
}

async function run(ctx: PlatformContext, change: Parameters<typeof writeSignatures>[1], summary: string, message: string): Promise<ActionResult<Result>> {
  try {
    const r = await writeSignatures(ctx, change, summary);
    for (const url of r.dropped) await deletePublicImage(url);
    return { ok: true, data: { list: r.list, id: r.id }, message };
  } catch (err) {
    if (err instanceof SignatureError) return { ok: false, message: err.message };
    throw err;
  }
}

/** Save the sign-off on signature `id`, or as a new signature when `id` is null. */
export async function saveSignature(id: string | null, text: string): Promise<ActionResult<Result>> {
  const ctx = await superAdmin();
  if (refused(ctx)) return ctx;
  const clean = String(text ?? "").trim();
  if (clean.length > 300) return { ok: false, message: "Keep the signature under 300 characters." };
  return run(ctx, (list) => upsert(list, id, { text: clean || null }), id ? "Changed an email signature" : "Added an email signature", "Signature saved.");
}

/** FormData: file (PNG or SVG; JPG and WebP also work), id (blank for a new signature), text. */
export async function uploadSignatureImage(form: FormData): Promise<ActionResult<Result>> {
  const ctx = await superAdmin();
  if (refused(ctx)) return ctx;
  const id = String(form.get("id") ?? "") || null;
  const text = String(form.get("text") ?? "").trim().slice(0, 300) || null;
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "Choose an image to upload." };
  if (file.size > UPLOAD_MAX_BYTES) return { ok: false, message: `Keep the image under ${Math.round(UPLOAD_MAX_BYTES / (1024 * 1024))} MB.` };

  let image: SignatureImage;
  try {
    const { png, width, height } = await signaturePng(Buffer.from(await file.arrayBuffer()), file.type);
    image = { url: await putPublicImage(`platform/signatures/${ctx.user.id}`, new File([new Uint8Array(png)], "signature.png", { type: "image/png" })), width, height };
  } catch (err) {
    if (err instanceof SignatureImageError || err instanceof ImageContentError || err instanceof StorageNotConfiguredError || err instanceof ImageTooLargeError) return { ok: false, message: err.message };
    throw err;
  }
  const r = await run(ctx, (list) => upsert(list, id, id ? { image } : { text, image }), "Changed an email signature image", "Signature image saved.");
  if (!r.ok) await deletePublicImage(image.url); // not saved (3 already): don't leave the file
  return r;
}

export async function removeSignatureImage(id: string): Promise<ActionResult<Result>> {
  const ctx = await superAdmin();
  if (refused(ctx)) return ctx;
  return run(ctx, (list) => ({ list: list.map((s) => (s.id === id ? { ...s, image: null } : s)), id }), "Removed an email signature image", "Signature image removed.");
}

export async function deleteSignature(id: string): Promise<ActionResult<Result>> {
  const ctx = await superAdmin();
  if (refused(ctx)) return ctx;
  return run(ctx, (list) => ({ list: list.filter((s) => s.id !== id), id }), "Deleted an email signature", "Signature deleted.");
}
