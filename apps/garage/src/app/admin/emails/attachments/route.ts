import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { NextResponse } from "next/server";
import { ATTACHMENT_FOLDER, attachmentProblem, DIRECT_UPLOAD_TYPES, isImageAttachment, MAX_ATTACHMENT_BYTES, safeFileName } from "@bms-carvolf/core/features/platform/owner-emails/attachments";
import { assertPlatform, ForbiddenError } from "@bms-carvolf/core/server/auth/session";
import { blobStorageOn, putLocalFile, StorageNotConfiguredError } from "@bms-carvolf/core/server/storage";

/*
 * POST /admin/emails/attachments: uploads for email attachments other than images, Super Admins
 * only. Images go through uploadImageAttachment, which holds them to the shared image limit, so
 * this route refuses them.
 *
 * - With Vercel Blob: the browser uploads straight to Blob (files up to 10 MB would pass the
 *   function's body limit otherwise). This route only issues the one-time upload permission,
 *   for the attachments folder, the non-image types and 10 MB.
 * - Without it, outside production: the file comes here as form data and is kept under
 *   public/uploads, so local development needs no account.
 */

const refuse = (message: string, status: number) => NextResponse.json({ error: message }, { status });

async function superAdmin() {
  try {
    return await assertPlatform("garages", { superAdmin: true });
  } catch (err) {
    if (err instanceof ForbiddenError) return null;
    throw err;
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  if (blobStorageOn()) {
    const body = (await request.json()) as HandleUploadBody;
    try {
      const result = await handleUpload({
        body,
        request,
        // Runs for the browser's request, with its sign-in. (The completion callback from
        // Vercel Blob needs nothing here: the composer keeps the URL it gets back.)
        onBeforeGenerateToken: async (pathname) => {
          if (!(await superAdmin())) throw new ForbiddenError("Only a Super Admin can attach files.");
          if (!pathname.startsWith(`${ATTACHMENT_FOLDER}/`) || pathname.includes("..")) throw new ForbiddenError("Files go in the email attachments folder.");
          return { allowedContentTypes: DIRECT_UPLOAD_TYPES, maximumSizeInBytes: MAX_ATTACHMENT_BYTES, addRandomSuffix: true };
        },
      });
      return NextResponse.json(result);
    } catch (err) {
      return refuse(err instanceof Error ? err.message : "The file couldn't be uploaded.", err instanceof ForbiddenError ? 403 : 400);
    }
  }

  const ctx = await superAdmin();
  if (!ctx) return refuse("Only a Super Admin can attach files.", 403);
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || file.size === 0) return refuse("Choose a file to attach.", 400);
  const problem = attachmentProblem([{ name: file.name, type: file.type, size: file.size }]);
  if (problem) return refuse(problem, 400);
  if (isImageAttachment(file.type)) return refuse("Attach images from the email form, so they can be made smaller first.", 400);
  try {
    const url = await putLocalFile(`${ATTACHMENT_FOLDER}/${ctx.user.id}`, safeFileName(file.name), new Uint8Array(await file.arrayBuffer()));
    return NextResponse.json({ url });
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return refuse(err.message, 503);
    throw err;
  }
}
