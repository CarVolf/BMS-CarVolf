import { z } from "zod";

/*
 * Files attached to an email from Emails. Shared by the upload box (checks before uploading),
 * the upload route and the send action (checks again). Files are uploaded first, straight to
 * file storage, so their size isn't held back by the 4 MB server-action limit; the email then
 * carries links the email service fetches.
 */

export const MAX_ATTACHMENTS = 5;
/** All files together, per email. */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
/** Emails with files go one at a time (the email service's bulk sending takes no files). */
export const MAX_RECIPIENTS_WITH_FILES = 50;
/** Where attachments are stored: the upload route only issues uploads under it. */
export const ATTACHMENT_FOLDER = "platform/email-attachments";

/** Documents and images people expect in an email; nothing that runs (no HTML, SVG, scripts or archives). */
export const ATTACHMENT_TYPES: Record<string, string> = {
  "application/pdf": "PDF",
  "image/png": "PNG",
  "image/jpeg": "JPG",
  "image/webp": "WebP",
  "application/msword": "Word",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
  "application/vnd.ms-excel": "Excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel",
  "text/csv": "CSV",
  "text/plain": "Text",
};
export const ATTACHMENT_ACCEPT = Object.keys(ATTACHMENT_TYPES).join(",");
/** Images are uploaded through the server, which holds them to the shared image limit. */
export const isImageAttachment = (type: string) => type.startsWith("image/");
/** The only types a browser may send straight to file storage. */
export const DIRECT_UPLOAD_TYPES = Object.keys(ATTACHMENT_TYPES).filter((t) => !isImageAttachment(t));

/** "2.4 MB", "820 KB". */
export function fileSize(bytes: number): string {
  if (bytes <= 0) return "0 KB";
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** A file name that is safe in a storage path and an email header: letters, digits, dot, dash. */
export function safeFileName(name: string): string {
  const dot = name.lastIndexOf(".");
  const base = (dot > 0 ? name.slice(0, dot) : name).normalize("NFKD").replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "file";
  const ext = dot > 0 ? name.slice(dot + 1).replace(/[^a-z0-9]/gi, "").slice(0, 8).toLowerCase() : "";
  return ext ? `${base}.${ext}` : base;
}

/** Why these files can't be attached together, or null when they can. */
export function attachmentProblem(files: { name: string; type: string; size: number }[]): string | null {
  if (files.length > MAX_ATTACHMENTS) return `Attach up to ${MAX_ATTACHMENTS} files.`;
  const odd = files.find((f) => !ATTACHMENT_TYPES[f.type]);
  if (odd) return `${odd.name} can't be attached. Use PDF, images, Word, Excel, CSV or text files.`;
  const total = files.reduce((s, f) => s + f.size, 0);
  if (total > MAX_ATTACHMENT_BYTES) return `Files together are ${fileSize(total)}. Keep them under ${fileSize(MAX_ATTACHMENT_BYTES)}.`;
  return null;
}

export const attachmentSchema = z.object({
  name: z.string().trim().min(1).max(120),
  url: z.string().trim().min(1).max(1000),
  type: z.string().refine((t) => Boolean(ATTACHMENT_TYPES[t]), "That kind of file can't be attached."),
  size: z.number().int().positive(),
});
export type Attachment = z.output<typeof attachmentSchema>;

export const attachmentsSchema = z
  .array(attachmentSchema)
  .max(MAX_ATTACHMENTS, `Attach up to ${MAX_ATTACHMENTS} files.`)
  .default([])
  .refine((list) => list.reduce((s, f) => s + f.size, 0) <= MAX_ATTACHMENT_BYTES, `Keep files together under ${fileSize(MAX_ATTACHMENT_BYTES)}.`);
