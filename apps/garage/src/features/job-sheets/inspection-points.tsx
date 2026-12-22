"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Camera, Copy, ExternalLink, ImageIcon, Plus, QrCode, Trash2, X } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { FormField } from "@/components/forms/form-field";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { Presence } from "@bms-carvolf/ui/presence";
import { PresenceFor } from "@bms-carvolf/ui/presence-for";
import { segmentedItem, segmentedItemActive, segmentedTrack } from "@bms-carvolf/ui/segmented";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { inspectionResult } from "@bms-carvolf/core/config/status";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { UPLOAD_MAX_BYTES } from "@bms-carvolf/core/lib/images";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { cn } from "@bms-carvolf/ui/utils";
import { addInspectionPointToSheet, removeInspectionPoint } from "@bms-carvolf/core/features/job-sheets/actions";
import { INSPECTION_RESULTS } from "@bms-carvolf/core/features/job-sheets/schemas";
import { canPrepareImage, compressImage, HeicNotReadableError } from "@bms-carvolf/utils/image-compress";
import { IMAGE_MAX_BYTES } from "@bms-carvolf/utils/image-fit";

export type InspectionPoint = {
  id: string;
  title: string;
  result: (typeof INSPECTION_RESULTS)[number];
  note: string | null;
  photoUrl: string | null;
  author: string | null;
  createdAt: Date | string;
};

/** QR and + buttons in the Inspection card header. */
export function InspectionCardActions({ woId, number, url, qrSvg, canAdd }: { woId: string; number: string; url: string; qrSvg: string; canAdd: boolean }) {
  const [qr, setQr] = useState(false);
  const [add, setAdd] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <Button size="icon-sm" variant="outline" aria-label="Update inspection on mobile" title="Update inspection on mobile" onClick={() => setQr(true)}>
        <QrCode />
      </Button>
      {canAdd && (
        <Button size="icon-sm" variant="outline" aria-label="Add inspection point" title="Add inspection point" onClick={() => setAdd(true)}>
          <Plus />
        </Button>
      )}
      <Presence open={qr}>{(o) => <QrDialog open={o} onClose={() => setQr(false)} number={number} url={url} svg={qrSvg} />}</Presence>
      <Presence open={add}>
        {(o) => (
          <Dialog open={o} onOpenChange={(v) => !v && setAdd(false)}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Add Inspection Point</DialogTitle>
                <DialogDescription>Saved on {number} with the engineer&apos;s name and time.</DialogDescription>
              </DialogHeader>
              <InspectionPointForm woId={woId} onSaved={() => setAdd(false)} />
            </DialogContent>
          </Dialog>
        )}
      </Presence>
    </div>
  );
}

function QrDialog({ open, onClose, number, url, svg }: { open: boolean; onClose: () => void; number: string; url: string; svg: string }) {
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied.");
    } catch {
      toast.error("Couldn't copy. Select the link and copy it manually.");
    }
  }
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Update Inspection on Mobile</DialogTitle>
          <DialogDescription>Scan with the engineer&apos;s phone to open {number} and add inspection points with photos. They sign in with their own account.</DialogDescription>
        </DialogHeader>
        {/* Server-generated SVG from the qrcode library; encodes only the job card's inspect URL. */}
        <div className="mx-auto size-56 rounded-lg border border-border bg-white p-2 [&>svg]:size-full" role="img" aria-label={`QR code for ${url}`} dangerouslySetInnerHTML={{ __html: svg }} />
        <Input readOnly value={url} aria-label="Inspection link" className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
        <DialogFooter>
          <Button variant="outline" onClick={copy}>
            <Copy />
            Copy Link
          </Button>
          <Button asChild>
            <a href={url} {...NEW_TAB}>
              <ExternalLink />
              Open Link
            </a>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The points recorded so far, with the photo of each defective part. */
export function InspectionPointList({ woId, points, canRemove, large }: { woId: string; points: InspectionPoint[]; canRemove: boolean; large?: boolean }) {
  const [removing, setRemoving] = useState<InspectionPoint | null>(null);
  return (
    <>
      <ul className="flex flex-col divide-y divide-border">
        {points.map((p) => {
          const tag = inspectionResult[p.result];
          return (
            <li key={p.id} className="flex gap-3 py-3 first:pt-0 last:pb-0">
              {p.photoUrl ? (
                <a href={p.photoUrl} {...NEW_TAB} className={cn("shrink-0 overflow-hidden rounded-md border border-border", large ? "size-20" : "size-14")} aria-label={`Photo of ${p.title}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- user-uploaded photo from storage, any host */}
                  <img src={p.photoUrl} alt="" className="size-full object-cover" loading="lazy" />
                </a>
              ) : (
                <span className={cn("flex shrink-0 items-center justify-center rounded-md border border-dashed border-border text-muted-foreground", large ? "size-20" : "size-14")} aria-hidden>
                  <ImageIcon className="size-4" />
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{p.title}</span>
                  <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
                </div>
                {p.note && <p className="mt-0.5 text-sm whitespace-pre-line text-muted-foreground">{p.note}</p>}
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {p.author ?? "Removed user"} · {formatDateTime(p.createdAt)}
                </p>
              </div>
              {canRemove && (
                <Button size="icon-sm" variant="ghost" aria-label={`Remove ${p.title}`} onClick={() => setRemoving(p)}>
                  <Trash2 />
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <PresenceFor value={removing}>{(kept, o) => <RemoveDialog open={o} woId={woId} point={kept} onClose={() => setRemoving(null)} />}</PresenceFor>
    </>
  );
}

function RemoveDialog({ open, woId, point, onClose }: { open: boolean; woId: string; point: InspectionPoint; onClose: () => void }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Remove {point.title}?</DialogTitle>
          <DialogDescription>The point and its photo are deleted from the job card.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button
            variant="destructive"
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await removeInspectionPoint(woId, point.id);
                if (!r.ok) {
                  toast.error(r.message);
                  return;
                }
                toast.success(r.message);
                onClose();
                router.refresh();
              })
            }
          >
            {busy ? "Removing…" : "Remove Point"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Errors = Partial<Record<"title" | "result" | "note" | "photo", string>>;

/**
 * Title, condition, note and a photo. On a phone the photo button opens the camera. Photos are
 * made smaller in the browser (a JPEG of at most 1600 px and 256 KB) so a 12 MP shot uploads in
 * a second; the server fits anything larger that still arrives.
 */
export function InspectionPointForm({ woId, onSaved, large }: { woId: string; onSaved?: () => void; large?: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [title, setTitle] = useState("");
  const [result, setResult] = useState<InspectionPoint["result"] | "">("");
  const [note, setNote] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [preparing, setPreparing] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);

  // Free the last preview URL when the form goes away.
  const previewRef = useRef<string | null>(null);
  useEffect(() => () => {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
  }, []);

  function showPhoto(file: File | null) {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = file ? URL.createObjectURL(file) : null;
    setPhoto(file);
    setPreview(previewRef.current);
  }

  async function choose(file: File | undefined) {
    if (!file) return;
    setPreparing(true);
    try {
      const small = await shrink(file);
      if (small.size > UPLOAD_MAX_BYTES) {
        setErrors((e) => ({ ...e, photo: "This photo is still over 3 MB. Take it again at a lower resolution." }));
        return;
      }
      setErrors((e) => ({ ...e, photo: undefined }));
      showPhoto(small);
    } catch (err) {
      const message = err instanceof HeicNotReadableError ? err.message : "Couldn't read that photo. Use a JPG, PNG, WebP or HEIC photo.";
      setErrors((e) => ({ ...e, photo: message }));
    } finally {
      setPreparing(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  function clearPhoto() {
    showPhoto(null);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const next: Errors = {};
    if (!title.trim()) next.title = "Name the part or area checked.";
    if (!result) next.result = "Choose the condition.";
    setErrors(next);
    if (next.title || next.result) return;
    const form = new FormData();
    form.set("title", title);
    form.set("result", result);
    form.set("note", note);
    if (photo) form.set("photo", photo);
    start(async () => {
      const r = await addInspectionPointToSheet(woId, form);
      if (!r.ok) {
        const fe = r.fieldErrors ?? {};
        setErrors({ title: fe.title?.[0], result: fe.result?.[0], note: fe.note?.[0], photo: fe.photo?.[0] });
        if (!r.fieldErrors) toast.error(r.message);
        return;
      }
      toast.success(r.message);
      setTitle("");
      setResult("");
      setNote("");
      clearPhoto();
      setErrors({});
      router.refresh();
      onSaved?.();
      titleInput.current?.focus();
    });
  }

  return (
    <form method="post" noValidate onSubmit={submit} className="flex flex-col gap-4">
      <FormField label="Part or Area" required error={errors.title}>
        {(p) => <Input {...p} ref={titleInput} className={large ? "h-12 text-base" : undefined} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} autoComplete="off" placeholder="Front brake pads" />}
      </FormField>
      <div className="flex flex-col gap-2">
        <span id={`${woId}-result`} className="flex items-center gap-1 text-sm font-medium">
          Condition<span className="text-destructive" aria-hidden>*</span>
        </span>
        <div role="radiogroup" aria-labelledby={`${woId}-result`} className={cn(segmentedTrack, "w-full", large && "h-12")}>
          {INSPECTION_RESULTS.map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={result === k}
              onClick={() => {
                setResult(k);
                setErrors((e) => ({ ...e, result: undefined }));
              }}
              className={cn(segmentedItem, "flex-1", result === k && segmentedItemActive)}
            >
              {inspectionResult[k].label}
            </button>
          ))}
        </div>
        {errors.result && <p className="text-sm text-destructive">{errors.result}</p>}
      </div>
      <FormField label="Note" error={errors.note} help="What's wrong and what you recommend.">
        {(p) => <Textarea {...p} value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} placeholder="Pads worn to 2 mm. Replace before next service." />}
      </FormField>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">Photo of Defective Part</span>
        <input ref={fileInput} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => choose(e.target.files?.[0])} />
        {preview ? (
          <div className="flex items-start gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element -- local preview (blob: URL) */}
            <img src={preview} alt="Photo to upload" className="size-24 rounded-md border border-border object-cover" />
            <Button type="button" variant="ghost" size="sm" onClick={clearPhoto}>
              <X />
              Remove Photo
            </Button>
          </div>
        ) : (
          <Button type="button" variant="outline" size={large ? "lg" : "default"} className="self-start" disabled={preparing} onClick={() => fileInput.current?.click()}>
            <Camera />
            {preparing ? "Preparing photo…" : "Take or Choose Photo"}
          </Button>
        )}
        {errors.photo && <p className="text-sm text-destructive">{errors.photo}</p>}
      </div>
      <Button type="submit" size={large ? "lg" : "default"} disabled={busy || preparing} className={large ? "w-full" : "self-end"}>
        {busy ? "Saving…" : "Add Point"}
      </Button>
    </form>
  );
}

/**
 * A photo as a JPEG of at most 1600 px and 256 KB, at the best quality that fits; an iPhone HEIC is
 * converted too, since the server takes only JPG, PNG and WebP. The server re-checks it.
 */
async function shrink(file: File): Promise<File> {
  const opts = { maxBytes: IMAGE_MAX_BYTES, sendLimit: UPLOAD_MAX_BYTES, convertTo: "image/jpeg" as const };
  if (!canPrepareImage(file, opts)) throw new Error("not a supported image");
  return compressImage(file, opts);
}
