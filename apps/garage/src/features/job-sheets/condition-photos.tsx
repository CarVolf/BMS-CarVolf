"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Camera, Trash2 } from "lucide-react";
import { FormField } from "@/components/forms/form-field";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { PresenceFor } from "@bms-carvolf/ui/presence-for";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { addConditionPhoto, removeInspectionPoint } from "@bms-carvolf/core/features/job-sheets/actions";
import { PHASE_LABELS, photoArea, type PhotoPhase } from "@bms-carvolf/core/features/job-sheets/photos";
import { preparePhoto } from "./prepare-photo";

export type ConditionPhoto = { id: string; title: string; photoUrl: string | null; author: string | null; createdAt: Date | string };

const EMPTY: Record<PhotoPhase, string> = { before: "No photos before the work.", after: "No photos after the work." };

/** Before and After photos side by side, each with its own Add Photos button. */
export function ConditionPhotos({ woId, before, after, canEdit }: { woId: string; before: ConditionPhoto[]; after: ConditionPhoto[]; canEdit: boolean }) {
  const [adding, setAdding] = useState<PhotoPhase | null>(null);
  const [removing, setRemoving] = useState<{ photo: ConditionPhoto; label: string } | null>(null);
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      {([["before", before], ["after", after]] as const).map(([phase, photos]) => (
        <section key={phase} aria-labelledby={`${phase}-photos`} className="flex min-w-0 flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h3 id={`${phase}-photos`} className="text-sm font-medium">
              {PHASE_LABELS[phase]} <span className="font-normal text-muted-foreground tabular-nums">· {photos.length}</span>
            </h3>
            {canEdit && (
              <Button type="button" size="sm" variant="outline" aria-label={`Add Photos: ${PHASE_LABELS[phase]}`} onClick={() => setAdding(phase)}>
                <Camera />
                Add Photos
              </Button>
            )}
          </div>
          {photos.length === 0 ? (
            <p className="text-sm text-muted-foreground">{EMPTY[phase]}</p>
          ) : (
            <ul className="grid grid-cols-2 gap-3 md:grid-cols-3">
              {photos.map((p, i) => {
                const area = photoArea(p.title);
                const label = area ? `${PHASE_LABELS[phase]} photo of ${area}` : `${PHASE_LABELS[phase]} photo ${i + 1}`;
                return (
                  <li key={p.id} className="flex min-w-0 flex-col gap-1">
                    {p.photoUrl && (
                      <a href={p.photoUrl} {...NEW_TAB} className="block overflow-hidden rounded-md border border-border" aria-label={label} title={`${p.author ?? "Removed user"} · ${formatDateTime(p.createdAt)}`}>
                        {/* eslint-disable-next-line @next/next/no-img-element -- user-uploaded photo from storage, any host */}
                        <img src={p.photoUrl} alt="" className="aspect-4/3 w-full object-cover" loading="lazy" />
                      </a>
                    )}
                    <div className="flex min-h-8 items-center justify-between gap-1">
                      <span className="truncate text-xs text-muted-foreground">{area ?? ""}</span>
                      {canEdit && (
                        <Button size="icon-sm" variant="ghost" aria-label={`Remove ${label}`} onClick={() => setRemoving({ photo: p, label })}>
                          <Trash2 />
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ))}
      <PresenceFor value={adding}>{(phase, o) => <AddPhotosDialog key={phase} woId={woId} phase={phase} open={o} onClose={() => setAdding(null)} />}</PresenceFor>
      <PresenceFor value={removing}>{(kept, o) => <RemovePhotoDialog woId={woId} photo={kept.photo} label={kept.label} open={o} onClose={() => setRemoving(null)} />}</PresenceFor>
    </div>
  );
}

function AddPhotosDialog({ woId, phase, open, onClose }: { woId: string; phase: PhotoPhase; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [area, setArea] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  /** One request per photo, so a weak connection loses one photo and not the whole set. */
  function upload(files: File[]) {
    if (files.length === 0) return;
    setError(null);
    start(async () => {
      let saved = 0;
      let problem: string | null = null;
      for (const [i, file] of files.entries()) {
        setProgress(files.length > 1 ? `Adding ${i + 1} of ${files.length}…` : "Adding…");
        const ready = await preparePhoto(file);
        if ("problem" in ready) {
          problem = ready.problem;
          continue;
        }
        const form = new FormData();
        form.set("phase", phase);
        form.set("area", area);
        form.set("photo", ready.file);
        const r = await addConditionPhoto(woId, form);
        if (r.ok) saved++;
        else problem = r.fieldErrors?.photo?.[0] ?? r.fieldErrors?.area?.[0] ?? r.message;
      }
      setProgress(null);
      if (input.current) input.current.value = "";
      if (saved) {
        toast.success(`${saved} ${saved === 1 ? "photo" : "photos"} added.`);
        router.refresh();
      }
      if (problem) setError(files.length > 1 ? `${files.length - saved} of ${files.length} not added. ${problem}` : problem);
      else {
        setArea("");
        onClose();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add {PHASE_LABELS[phase]} Photos</DialogTitle>
          <DialogDescription>Saved with your name and the time.</DialogDescription>
        </DialogHeader>
        <FormField label="Area" help="Optional. Used for every photo you choose now.">
          {(p) => <Input {...p} value={area} onChange={(e) => setArea(e.target.value)} maxLength={60} autoComplete="off" placeholder="Bonnet" disabled={busy} />}
        </FormField>
        <input ref={input} type="file" accept="image/*" multiple className="sr-only" tabIndex={-1} aria-label={`${PHASE_LABELS[phase]} photos`} onChange={(e) => upload([...(e.target.files ?? [])])} />
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost" disabled={busy}>Cancel</Button>
          </DialogClose>
          <Button disabled={busy} onClick={() => input.current?.click()}>
            <Camera />
            {progress ?? "Take or Choose Photos"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RemovePhotoDialog({ woId, photo, label, open, onClose }: { woId: string; photo: ConditionPhoto; label: string; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Remove {label}?</DialogTitle>
          <DialogDescription>The photo is deleted from the job card.</DialogDescription>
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
                const r = await removeInspectionPoint(woId, photo.id);
                if (!r.ok) {
                  toast.error(r.message);
                  return;
                }
                toast.success("Photo removed.");
                onClose();
                router.refresh();
              })
            }
          >
            {busy ? "Removing…" : "Remove Photo"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
