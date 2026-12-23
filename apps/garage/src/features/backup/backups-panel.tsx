"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CloudUpload, DatabaseBackup, Download, HardDrive, History, ImageUp, Trash2, Unplug } from "lucide-react";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { Alert, AlertDescription, AlertTitle } from "@bms-carvolf/ui/alert";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent } from "@bms-carvolf/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { PresenceFor } from "@bms-carvolf/ui/presence-for";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { EmptyState } from "@/components/layout/empty-state";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { SelectInput } from "@/components/forms/fields";
import { FormField } from "@/components/forms/form-field";
import { formatFileSize } from "@bms-carvolf/core/lib/attachments";
import { backupStatus } from "@bms-carvolf/core/config/status";
import {
  backUpNow,
  connectGoogleDrive,
  deleteBackup,
  deleteDriveBackup,
  disconnectGoogleDrive,
  listDriveBackups,
  previewBackupRestore,
  restoreFromBackup,
  restorePhotosFromDrive,
  saveBackupSchedule,
  type DriveBackup,
} from "@bms-carvolf/core/features/backup/actions";
import { FREQUENCY_LABELS, KEEP_BACKUPS, MAX_LOCAL_BACKUP_BYTES } from "@bms-carvolf/core/features/backup/constants";
import type { BackupRow, BackupsData } from "@bms-carvolf/core/features/backup/queries";
import type { RestorePreview } from "@bms-carvolf/core/server/backup/restore";
import { LocalBackupCard } from "./local-backup";

const KIND_LABEL: Record<BackupRow["kind"], string> = { manual: "Manual", scheduled: "Scheduled", pre_restore: "Safety (before restore)" };
const FREQUENCY_OPTIONS = (Object.keys(FREQUENCY_LABELS) as (keyof typeof FREQUENCY_LABELS)[]).map((value) => ({ value, label: FREQUENCY_LABELS[value] }));

type Source = Parameters<typeof previewBackupRestore>[0];
type RestoreTarget = { source: Source; label: string };
type DeleteTarget = { source: Exclude<Source, { upload: unknown }>; label: string; inDrive: boolean; safety: boolean };

export function BackupsPanel({
  data,
  notice,
  garageId,
  garageCode,
  canChange,
  canDownload,
  canRestore,
}: {
  data: BackupsData;
  notice: { ok: boolean; message: string } | null;
  garageId: string;
  garageCode: string;
  canChange: boolean;
  canDownload: boolean;
  canRestore: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [schedule, setSchedule] = useState(data.schedule);
  const [driveList, setDriveList] = useState<DriveBackup[] | null>(null);
  const [restoring, setRestoring] = useState<RestoreTarget | null>(null);
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);

  if (!data.enabled) {
    return (
      <Card>
        <CardContent>
          <EmptyState icon={DatabaseBackup} title="Backups aren't switched on yet" description="CarVolf support switches backups on for this server. Your data is still kept safe in CarVolf's own database backups." />
        </CardContent>
      </Card>
    );
  }

  const run = (fn: () => Promise<{ ok: boolean; message?: string }>, after?: () => void) =>
    startTransition(async () => {
      const r = await fn();
      if (r.ok) toast.success(r.message ?? "Done.");
      else toast.error(r.message ?? "That didn't work.");
      if (r.ok) after?.();
      router.refresh();
    });

  return (
    <div className="flex flex-col gap-4">
      {notice && (
        <Alert variant={notice.ok ? "default" : "destructive"}>
          <AlertDescription>{notice.message}</AlertDescription>
        </Alert>
      )}
      <Card>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3">
              <FormField label="Backup Schedule" help="Scheduled backups run at about 2:30 am India time.">
                {(p) => <SelectInput {...p} value={schedule} onChange={(v) => setSchedule(v as typeof schedule)} options={FREQUENCY_OPTIONS} disabled={!canChange || pending} className="w-48" />}
              </FormField>
              {canChange && schedule !== data.schedule && (
                <Button variant="outline" disabled={pending} onClick={() => run(() => saveBackupSchedule({ frequency: schedule }))}>
                  Save Schedule
                </Button>
              )}
            </div>
            {canChange && (
              <Button disabled={pending} onClick={() => run(backUpNow)}>
                <CloudUpload />
                {pending ? "Working…" : "Back Up Now"}
              </Button>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            Encrypted .cvg backups include customers, vehicles, inspections, job cards, estimates, invoices, payments, inventory, purchase orders and garage settings. Restore them in CarVolf for this garage. Staff access, roles and plans stay unchanged. Only the newest {KEEP_BACKUPS} regular backups are kept.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <HardDrive className="size-4 text-muted-foreground" aria-hidden />
              <h2 className="text-sm font-medium">Google Drive</h2>
            </div>
            {data.drive && canChange && (
              <Button variant="ghost" disabled={pending} onClick={() => run(disconnectGoogleDrive)}>
                <Unplug />
                Disconnect
              </Button>
            )}
          </div>
          {!data.driveAvailable ? (
            <p className="text-sm text-muted-foreground">Google Drive isn&apos;t set up on this server yet. Backups are kept on CarVolf.</p>
          ) : data.drive ? (
            <>
              <p className="text-sm">
                Connected{data.drive.email ? <> as <span className="font-medium">{data.drive.email}</span></> : null} since {formatDateTime(data.drive.connectedAt)}. Each backup is saved to the folder
                &ldquo;CarVolf Backups&rdquo;, encrypted, and the last {KEEP_BACKUPS} are kept there; older ones go to your Drive trash. {data.drive.photos} photos copied so far.
              </p>
              {data.drive.lastError && (
                <Alert variant="destructive">
                  <AlertTitle>Google Drive needs attention</AlertTitle>
                  <AlertDescription>{data.drive.lastError}</AlertDescription>
                </Alert>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      const r = await listDriveBackups();
                      if (r.ok) setDriveList(r.data);
                      else toast.error(r.message);
                    })
                  }
                >
                  <History />
                  Show Backups in Drive
                </Button>
                {canRestore && (
                  <Button variant="outline" disabled={pending} onClick={() => run(restorePhotosFromDrive)}>
                    <ImageUp />
                    Put Back Missing Photos
                  </Button>
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">Sign in with the garage owner&apos;s Google account. CarVolf saves encrypted .cvg backups and separate encrypted photo files in Google Drive.</p>
              {canChange && (
                <Button variant="outline" disabled={pending} onClick={() => run(connectGoogleDrive)}>
                  Connect Google Drive
                </Button>
              )}
            </div>
          )}
          {driveList && (
            <DriveTable
              rows={driveList}
              canRestore={canRestore}
              onRestore={(f) => setRestoring({ source: { driveFileId: f.id }, label: f.name })}
              onDelete={(f) => setDeleting({ source: { driveFileId: f.id }, label: f.name, inDrive: true, safety: false })}
            />
          )}
        </CardContent>
      </Card>

      {canRestore && (
        <Card>
          <CardContent className="flex flex-col gap-2">
            <FormField label="Restore from this computer" help="Choose a .cvg or older .cvbak file up to 3 MB. For larger backups, use the CarVolf or Google Drive list. You can review changes before restoring.">
              {(props) => (
                <Input
                  {...props}
                  type="file"
                  accept=".cvg,.cvbak"
                  disabled={pending}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (!file) return;
                    if (!/\.(cvg|cvbak)$/i.test(file.name) || !file.size) return toast.error("Choose a CarVolf backup file.");
                    if (file.size > MAX_LOCAL_BACKUP_BYTES) return toast.error("Use CarVolf or Google Drive for backups over 3 MB.");
                    startTransition(async () => {
                      try {
                        const upload = new Uint8Array(await file.arrayBuffer());
                        setRestoring({ source: { upload }, label: file.name });
                      } catch {
                        toast.error("Could not read the selected backup.");
                      }
                    });
                  }}
                />
              )}
            </FormField>
          </CardContent>
        </Card>
      )}
      {canDownload && <LocalBackupCard garageId={garageId} />}

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        {data.backups.length === 0 ? (
          <EmptyState icon={DatabaseBackup} title="No backups yet" description="Click Back Up Now, or choose a schedule." />
        ) : (
          <Table label="Backups">
            <TableHeader>
              <TableRow>
                <TableHead>Taken</TableHead>
                <TableHead>Type</TableHead>
                <TableHead className="text-right">Records</TableHead>
                <TableHead className="text-right">Size</TableHead>
                <TableHead>Kept In</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.backups.map((b) => (
                <TableRow key={b.id}>
                  <TableCell className="whitespace-nowrap">{formatDateTime(b.createdAt)}</TableCell>
                  <TableCell>{KIND_LABEL[b.kind]}</TableCell>
                  <TableCell className="text-right tabular-nums">{b.status === "ready" ? b.records.toLocaleString("en-IN") : "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{b.status === "ready" ? formatFileSize(b.sizeBytes) : "—"}</TableCell>
                  <TableCell>{[b.onServer && "CarVolf", b.inDrive && "Google Drive"].filter(Boolean).join(", ") || "—"}</TableCell>
                  <TableCell>
                    <StatusBadge tone={backupStatus[b.status].color} title={b.error ?? undefined}>
                      {backupStatus[b.status].label}
                    </StatusBadge>
                  </TableCell>
                  <TableCell className="py-1.5 text-right whitespace-nowrap">
                    {b.status === "ready" && b.onServer && canDownload && (
                      <Button size="icon-sm" variant="ghost" aria-label={`Download the backup from ${formatDateTime(b.createdAt)}`} asChild>
                        <a href={`/api/backup/${b.id}/download`} download>
                          <Download />
                        </a>
                      </Button>
                    )}
                    {b.status === "ready" && canRestore && (
                      <Button size="sm" variant="ghost" onClick={() => setRestoring({ source: { backupId: b.id }, label: `the backup from ${formatDateTime(b.createdAt)}` })}>
                        Restore
                      </Button>
                    )}
                    {canRestore && (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`Delete the backup from ${formatDateTime(b.createdAt)}`}
                        onClick={() => setDeleting({ source: { backupId: b.id }, label: `the backup from ${formatDateTime(b.createdAt)}`, inDrive: b.inDrive, safety: b.kind === "pre_restore" })}
                      >
                        <Trash2 />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <PresenceFor value={restoring}>
        {(kept, open) => <RestoreDialog target={kept} open={open} garageCode={garageCode} onClose={() => setRestoring(null)} />}
      </PresenceFor>
      <PresenceFor value={deleting}>
        {(kept, open) => (
          <DeleteDialog
            target={kept}
            open={open}
            onClose={() => setDeleting(null)}
            onDeleted={() => {
              const src = kept.source;
              if ("driveFileId" in src) setDriveList((l) => l?.filter((f) => f.id !== src.driveFileId) ?? null);
              else setDriveList(null); // its Drive copy may be gone too; list again to see
            }}
          />
        )}
      </PresenceFor>
    </div>
  );
}

function DriveTable({ rows, canRestore, onRestore, onDelete }: { rows: DriveBackup[]; canRestore: boolean; onRestore: (f: DriveBackup) => void; onDelete: (f: DriveBackup) => void }) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No backups in Google Drive yet.</p>;
  return (
    <Table label="Backups in Google Drive">
      <TableHeader>
        <TableRow>
          <TableHead>File</TableHead>
          <TableHead>Saved</TableHead>
          <TableHead className="text-right">Size</TableHead>
          <TableHead>
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((f) => (
          <TableRow key={f.id}>
            <TableCell className="font-mono text-xs">{f.name}</TableCell>
            <TableCell className="whitespace-nowrap">{f.createdAt ? formatDateTime(f.createdAt) : "—"}</TableCell>
            <TableCell className="text-right tabular-nums">{formatFileSize(f.sizeBytes)}</TableCell>
            <TableCell className="py-1.5 text-right whitespace-nowrap">
              {canRestore && (
                <>
                  <Button size="sm" variant="ghost" onClick={() => onRestore(f)}>
                    Restore
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label={`Delete ${f.name} from Google Drive`} onClick={() => onDelete(f)}>
                    <Trash2 />
                  </Button>
                </>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function DeleteDialog({ target, open, onClose, onDeleted }: { target: DeleteTarget; open: boolean; onClose: () => void; onDeleted: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const fromDrive = "driveFileId" in target.source;

  function remove() {
    startTransition(async () => {
      const src = target.source;
      const r = "driveFileId" in src ? await deleteDriveBackup({ driveFileId: src.driveFileId }) : await deleteBackup({ backupId: src.backupId });
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      onDeleted();
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Delete {target.label}?</DialogTitle>
          <DialogDescription>
            {fromDrive
              ? "The file goes to your Google Drive trash, where you can get it back for 30 days. A copy kept on CarVolf stays."
              : target.inDrive
                ? "CarVolf's copy is deleted, and the Google Drive copy goes to your Drive trash, where you can get it back for 30 days."
                : "CarVolf's copy is deleted for good."}
            {target.safety && " This is the safety backup taken before your last restore: without it, that restore can't be undone."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button variant="destructive" disabled={pending} onClick={remove}>
            <Trash2 />
            {pending ? "Deleting…" : "Delete Backup"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RestoreDialog({ target, open, garageCode, onClose }: { target: RestoreTarget; open: boolean; garageCode: string; onClose: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});

  // Open the backup once when the dialog mounts (PresenceFor mounts it per target).
  useEffect(() => {
    let live = true;
    startTransition(async () => {
      const r = await previewBackupRestore(target.source);
      if (!live) return;
      if (r.ok) setPreview(r.data);
      else setLoadError(r.message);
    });
    return () => {
      live = false;
    };
  }, [target.source]);

  function restore() {
    setErrors({});
    startTransition(async () => {
      const r = await restoreFromBackup({ source: target.source, password, garageCode: code });
      setPassword("");
      if (!r.ok) {
        setErrors({ password: r.fieldErrors?.password?.[0], garageCode: r.fieldErrors?.garageCode?.[0] });
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      onClose();
      router.refresh();
    });
  }

  const changed = preview?.tables.filter((t) => t.inBackup !== t.now) ?? [];

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Restore {target.label}?</DialogTitle>
          <DialogDescription>
            Your garage&apos;s data is replaced with the backup&apos;s. A safety backup of today&apos;s data is taken first, so you can undo this. Staff, roles and your plan stay as they are.
          </DialogDescription>
        </DialogHeader>
        {loadError ? (
          <Alert variant="destructive">
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        ) : !preview ? (
          <p className="text-sm text-muted-foreground">Opening the backup…</p>
        ) : (
          <form
            id="restore-form"
            method="post"
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              restore();
            }}
          >
            <p className="text-sm">Backup taken {formatDateTime(preview.createdAt)}.</p>
            {changed.length > 0 && (
              <div className="max-h-48 overflow-auto rounded-lg border border-border">
                <Table label="What changes">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Records</TableHead>
                      <TableHead className="text-right">Now</TableHead>
                      <TableHead className="text-right">After Restore</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {changed.map((t) => (
                      <TableRow key={t.name}>
                        <TableCell className="capitalize">{t.name.replace(/_/g, " ")}</TableCell>
                        <TableCell className="text-right tabular-nums">{t.now.toLocaleString("en-IN")}</TableCell>
                        <TableCell className="text-right tabular-nums">{t.inBackup.toLocaleString("en-IN")}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            {preview.invoicesAfterCount > 0 && (
              <Alert variant="destructive">
                <AlertTitle>{preview.invoicesAfterCount} invoices issued after this backup will be removed</AlertTitle>
                <AlertDescription>
                  {preview.invoicesAfter.map((i) => i.number).filter(Boolean).join(", ")}
                  {preview.invoicesAfterCount > preview.invoicesAfter.length ? " and more" : ""}. Their numbers won&apos;t be issued again. Check with your CA before restoring.
                </AlertDescription>
              </Alert>
            )}
            <FormField label="Your Password" required error={errors.password}>
              {(p) => <Input {...p} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
            </FormField>
            <FormField label={`Type ${garageCode} to Confirm`} required error={errors.garageCode}>
              {(p) => <Input {...p} className="font-mono" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />}
            </FormField>
          </form>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" form="restore-form" variant="destructive" disabled={pending || !preview || !password || code.trim().toUpperCase() !== garageCode.toUpperCase()}>
            {pending && preview ? "Restoring…" : "Restore Backup"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
