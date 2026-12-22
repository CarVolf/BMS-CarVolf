"use client";

import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ImageUp, Plus, Save, Trash2, X } from "lucide-react";
import { FormField } from "@/components/forms/form-field";
import { Button } from "@bms-carvolf/ui/button";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { UPLOAD_MAX_BYTES } from "@bms-carvolf/core/lib/images";
import { compressImage } from "@bms-carvolf/utils/image-compress";
import { IMAGE_MAX_BYTES } from "@bms-carvolf/utils/image-fit";
import { cn } from "@bms-carvolf/ui/utils";
import { shownSize } from "@bms-carvolf/core/features/platform/owner-emails/schemas";
import { deleteSignature, removeSignatureImage, saveSignature, uploadSignatureImage } from "@bms-carvolf/core/features/platform/owner-emails/signature-actions";

export type SavedSignature = { id: string; text: string | null; image: { url: string; width: number; height: number } | null };

const MAX = 3;
const ACCEPT = "image/png,image/svg+xml,image/jpeg,image/webp";

/** "Regards, Anita Rao…" from the first two lines, or "Signature 2". */
const nameOf = (s: SavedSignature, i: number) => s.text?.split("\n").filter(Boolean).slice(0, 2).join(", ").slice(0, 28) || `Signature ${i + 1}`;

/**
 * Up to 3 saved signatures: pick one for this email, or start a new one. Each is a sign-off with
 * an image under it (PNG or SVG; stored as a PNG). Images save as soon as they're picked; Save
 * Signature keeps the sign-off.
 */
export function SignatureBox({
  list,
  onList,
  selectedId,
  onSelect,
  text,
  onText,
  error,
}: {
  list: SavedSignature[];
  onList: (list: SavedSignature[]) => void;
  /** Null: a new signature not saved yet. */
  selectedId: string | null;
  onSelect: (id: string | null, text: string) => void;
  text: string;
  onText: (v: string) => void;
  error?: string;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, start] = useTransition();
  const current = list.find((s) => s.id === selectedId) ?? null;
  const image = current?.image ?? null;
  const shown = image ? shownSize(image) : null;
  const full = list.length >= MAX;

  /** Run an action; on success take its list and select the signature it points at. */
  function act(fn: () => Promise<{ ok: true; data: { list: SavedSignature[]; id: string }; message?: string } | { ok: false; message: string }>, select?: (r: { list: SavedSignature[]; id: string }) => void) {
    setProblem(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) {
        setProblem(r.message);
        return;
      }
      onList(r.data.list);
      select?.(r.data);
      if (r.message) toast.success(r.message);
    });
  }

  async function upload(picked: File) {
    // A large photo of a signature is made smaller first; SVG goes as it is.
    const f = await compressImage(picked, { maxBytes: IMAGE_MAX_BYTES, sendLimit: UPLOAD_MAX_BYTES }).catch(() => picked);
    if (f.size > UPLOAD_MAX_BYTES) {
      setProblem(`Keep the image under ${Math.round(UPLOAD_MAX_BYTES / (1024 * 1024))} MB.`);
      return;
    }
    const form = new FormData();
    form.set("file", f);
    form.set("id", selectedId ?? "");
    form.set("text", text);
    act(() => uploadSignatureImage(form), (d) => onSelect(d.id, text));
  }

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Saved signatures">
        {list.map((s, i) => (
          <button
            key={s.id}
            type="button"
            role="radio"
            aria-checked={s.id === selectedId}
            onClick={() => onSelect(s.id, s.text ?? "")}
            className={cn(
              "max-w-56 truncate rounded-md border border-border px-3 py-1.5 text-sm hover:bg-accent",
              s.id === selectedId && "border-primary bg-info-subtle text-primary hover:bg-info-subtle",
            )}
          >
            {nameOf(s, i)}
          </button>
        ))}
        {selectedId === null && list.length > 0 && (
          <span className="rounded-md border border-dashed border-primary bg-info-subtle px-3 py-1.5 text-sm text-primary">New signature</span>
        )}
        {!full && selectedId !== null && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onSelect(null, "")}>
            <Plus />
            New
          </Button>
        )}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          {list.length} of {MAX} saved
        </span>
      </div>

      <FormField label="Sign-off" error={error} help="Up to 300 characters. Shown under the message, with the image below it.">
        {(p) => <Textarea {...p} value={text} onChange={(e) => onText(e.target.value)} rows={3} maxLength={300} placeholder={"Regards,\nAnita Rao\nCarVolf Support"} />}
      </FormField>

      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">Signature Image</p>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex h-20 w-60 items-center justify-center rounded-md border border-dashed border-border bg-background p-2">
            {image && shown ? (
              // A stored upload, already a checked PNG, shown at the size the email uses.
              // eslint-disable-next-line @next/next/no-img-element
              <img src={image.url} alt="Signature" width={shown.width} height={shown.height} className="max-h-full max-w-full object-contain" />
            ) : (
              <span className="text-xs text-muted-foreground">No image</span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" disabled={busy || (selectedId === null && full)} onClick={() => file.current?.click()}>
              <ImageUp />
              {busy ? "Saving…" : image ? "Change Image" : "Upload Image"}
            </Button>
            {image && selectedId && (
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => act(() => removeSignatureImage(selectedId))}>
                <X />
                Remove Image
              </Button>
            )}
          </div>
        </div>
        <input
          ref={file}
          type="file"
          accept={ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-label="Signature image file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void upload(f);
          }}
        />
        <p className="text-xs text-muted-foreground">PNG or SVG (JPG and WebP work too). Images are stored at 256 KB or less. SVGs are turned into a PNG so every email app shows them. Shown up to 240 px wide.</p>
        {problem && (
          <p className="text-sm text-destructive" role="alert">
            {problem}
          </p>
        )}
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        {selectedId &&
          (confirmDelete ? (
            <span className="flex flex-wrap items-center gap-2 text-sm">
              Delete &ldquo;{nameOf(current ?? { id: selectedId, text: null, image: null }, list.findIndex((s) => s.id === selectedId))}&rdquo;?
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setConfirmDelete(false);
                  act(
                    () => deleteSignature(selectedId),
                    (d) => onSelect(d.list[0]?.id ?? null, d.list[0]?.text ?? ""),
                  );
                }}
              >
                Delete
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                Keep
              </Button>
            </span>
          ) : (
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmDelete(true)}>
              <Trash2 />
              Delete Signature
            </Button>
          ))}
        <Button type="button" variant="outline" size="sm" disabled={busy || (selectedId === null && full)} onClick={() => act(() => saveSignature(selectedId, text), (d) => onSelect(d.id, text))}>
          <Save />
          {selectedId ? "Save Signature" : "Save as New Signature"}
        </Button>
      </div>
    </div>
  );
}
