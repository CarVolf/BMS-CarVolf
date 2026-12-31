"use client";

import { useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ImageIcon, RotateCcw, Upload } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { cn } from "@bms-carvolf/ui/utils";
import { compressImage } from "@bms-carvolf/utils/image-compress";
import { IMAGE_MAX_BYTES } from "@bms-carvolf/utils/image-fit";
import { imageProblem } from "@bms-carvolf/core/lib/images";
import type { ActionResult } from "@bms-carvolf/core/lib/action";

/**
 * Pick, shrink, check, upload and remove one image: the shared logic behind ImageSlot and brand
 * cards. A JPEG or WebP over IMAGE_MAX_BYTES is
 * made smaller here before it is sent, and the server fits whatever arrives. `maxBytes` is the
 * largest file sent at all.
 */
export function useImageUpload({
  types,
  maxBytes,
  upload,
  remove,
}: {
  types: readonly string[];
  maxBytes: number;
  upload: (form: FormData) => Promise<ActionResult<unknown>>;
  remove: () => Promise<ActionResult<unknown>>;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();

  function onPick(file: File | undefined) {
    if (input.current) input.current.value = "";
    if (!file) return;
    const wrongType = imageProblem(file, { maxBytes: Number.POSITIVE_INFINITY, types });
    if (wrongType) {
      toast.error(wrongType);
      return;
    }
    startTransition(async () => {
      // If the browser can't read it, send it as it is: the server re-checks and fits it.
      const small = await compressImage(file, { maxBytes: IMAGE_MAX_BYTES, sendLimit: maxBytes }).catch(() => file);
      const problem = imageProblem(small, { maxBytes, types });
      if (problem) {
        toast.error(problem);
        return;
      }
      const form = new FormData();
      form.set("file", small);
      const r = await upload(form);
      if (!r.ok) {
        toast.error(r.message ?? "Couldn't upload the image.");
        return;
      }
      toast.success(r.message ?? "Image updated.");
      router.refresh();
    });
  }

  function onRemove() {
    startTransition(async () => {
      const r = await remove();
      if (!r.ok) {
        toast.error(r.message ?? "Couldn't remove the image.");
        return;
      }
      toast.success(r.message ?? "Image removed.");
      router.refresh();
    });
  }

  return { input, pending, onPick, onRemove };
}

/**
 * One uploadable image: preview, Upload/Replace and Remove. `current` is the image in use
 * (custom or default); `custom` says whether it is this record's own upload. The server action
 * re-checks type and size and fits the image; this shrinks it first and stops obvious mistakes.
 */
export function ImageSlot({
  title,
  hint,
  current,
  custom,
  shape = "icon",
  dark = false,
  types,
  maxBytes,
  canEdit,
  removeLabel = "Remove",
  upload,
  remove,
}: {
  title: string;
  hint?: string;
  current: string | null;
  custom: boolean;
  /** cover fills the preview; icon and logo are fitted inside it. */
  shape?: "icon" | "logo" | "cover";
  /** Preview on a dark background (sidebar logo). */
  dark?: boolean;
  types: readonly string[];
  maxBytes: number;
  canEdit: boolean;
  removeLabel?: string;
  upload: (form: FormData) => Promise<ActionResult<unknown>>;
  remove: () => Promise<ActionResult<unknown>>;
}) {
  const { input, pending, onPick, onRemove } = useImageUpload({ types, maxBytes, upload, remove });

  return (
    <div className="flex flex-col gap-3">
      <div
        className={cn(
          "flex items-center justify-center overflow-hidden rounded-xl border border-border",
          dark ? "bg-sidebar" : "bg-background",
          shape === "cover" ? "aspect-4/1 w-full" : "h-28 w-full p-4",
        )}
      >
        {current ? (
          // eslint-disable-next-line @next/next/no-img-element -- user-uploaded image from storage, any size
          <img src={current} alt={title} className={cn("max-h-full max-w-full", shape === "cover" ? "size-full object-cover" : "object-contain")} />
        ) : (
          <ImageIcon className="size-6 text-muted-foreground" aria-hidden />
        )}
      </div>
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{title}</span>
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
        <span className="text-xs text-muted-foreground">{custom ? "Custom" : "Default"}</span>
      </div>
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <input ref={input} type="file" accept={types.join(",")} className="sr-only" aria-label={`Upload ${title}`} onChange={(e) => onPick(e.target.files?.[0])} tabIndex={-1} />
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => input.current?.click()}>
            <Upload />
            {pending ? "Uploading…" : custom ? "Replace" : "Upload"}
          </Button>
          {custom && (
            <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onRemove}>
              <RotateCcw />
              {removeLabel}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
