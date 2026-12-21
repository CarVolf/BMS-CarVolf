/*
 * Rules for uploaded images (brand logos, garage icons, covers). Pure, shared by the upload
 * controls and the server actions; the server always re-checks.
 */

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
/** SVG is allowed only for CarVolf's own brand logos, uploaded by a Super Admin. */
export const BRAND_IMAGE_TYPES = [...IMAGE_TYPES, "image/svg+xml"] as const;

/** One limit for every upload (icons, logos, covers): 3 MB, under the 4 MB server action body limit. */
export const UPLOAD_MAX_BYTES = 3 * 1024 * 1024;

/** Null when the file is fine, otherwise a message for the person. */
export function imageProblem(file: { type: string; size: number } | null | undefined, opts: { maxBytes: number; types: readonly string[] }): string | null {
  if (!file || file.size === 0) return "Choose an image to upload.";
  // iPhone photos: the browser converts them to JPEG first; HEVC can't be decoded here to fit or check.
  if (/^image\/hei[cf]/i.test(file.type)) return "HEIC photos can't be stored. Send the photo as JPG, PNG or WebP.";
  if (!opts.types.includes(file.type)) return opts.types.includes("image/svg+xml") ? "Use a PNG, JPG, WebP or SVG image." : "Use a PNG, JPG or WebP image.";
  if (file.size > opts.maxBytes) return `Keep the image under ${Math.round(opts.maxBytes / (1024 * 1024))} MB.`;
  return null;
}

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0) => sig.every((v, i) => b[at + i] === v);

/**
 * Whether the file's bytes match its declared type (the browser sets the type from the file
 * name, so it can't be trusted). Raster types are checked by their signature. SVG must parse as
 * an SVG document and carry no script, event handlers or external references; SVG is only
 * accepted for CarVolf's own brand logos.
 */
export function contentMatchesType(bytes: Uint8Array, type: string): boolean {
  switch (type) {
    case "image/png":
      return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    case "image/webp":
      return startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8);
    case "image/svg+xml": {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(/^\uFEFF/, "").trimStart();
      if (!/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(text)) return false;
      return !/<script|<foreignObject|\son[a-z]+\s*=|javascript:|<!ENTITY|xlink:href\s*=\s*["'](?!#)|\shref\s*=\s*["'](?!#)/i.test(text);
    }
    default:
      return false;
  }
}
