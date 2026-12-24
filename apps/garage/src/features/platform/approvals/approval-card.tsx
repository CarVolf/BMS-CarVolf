"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, Check, FileText, Paperclip, X } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Presence } from "@bms-carvolf/ui/presence";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { ReasonSelect } from "@/components/forms/reason-select";
import { REASONS } from "@bms-carvolf/core/config/reasons";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { cn } from "@bms-carvolf/ui/utils";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { UPLOAD_MAX_BYTES } from "@bms-carvolf/core/lib/images";
import { compressImage } from "@bms-carvolf/utils/image-compress";
import { IMAGE_MAX_BYTES } from "@bms-carvolf/utils/image-fit";
import { ATTACHMENT_ACCEPT, attachmentProblem, formatFileSize } from "@bms-carvolf/core/lib/attachments";
import { approvalStatus } from "@bms-carvolf/core/config/status";
import { approveChangeRequestAction, rejectChangeRequestAction } from "@bms-carvolf/core/features/platform/approvals/actions";
import type { ApprovalCard as Card, DisplayValue } from "@bms-carvolf/core/features/platform/approvals/queries";

function Value({ v, strong }: { v: DisplayValue; strong?: boolean }) {
  return (
    <span className={cn(v.empty ? "text-muted-foreground" : strong ? "text-foreground text-sm font-medium" : "text-foreground", v.mono && !v.empty && "font-mono")}>
      {v.text}
    </span>
  );
}

function Notice({ tone, children }: { tone: "warning" | "error"; children: React.ReactNode }) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2 rounded-md border px-3 py-2 text-sm",
        tone === "error" ? "border-error/30 bg-error-subtle text-error-text" : "border-warning/30 bg-warning-subtle text-warning-text",
      )}
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div>{children}</div>
    </div>
  );
}

export function ApprovalCard({ card }: { card: Card }) {
  const [dialog, setDialog] = useState<"approve" | "reject" | null>(null);
  const tag = approvalStatus[card.status];
  const pending = card.status === "pending";
  const blocked = Boolean(card.invalid) || card.targetMissing;

  return (
    <article className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5" aria-labelledby={`req-${card.id}`}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={`req-${card.id}`} className="text-base font-semibold text-foreground">
            <Link href={`/admin/garages/${card.garage.id}`} className="hover:text-primary">
              {card.garage.name}
            </Link>
            {card.branchName && <span className="text-muted-foreground"> · {card.branchName}</span>}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            <span className="font-mono">{card.garage.code}</span> · Requested by {card.requestedBy ?? "a former staff member"} on {formatDateTime(card.createdAt)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge>{card.type}</StatusBadge>
          <StatusBadge tone={tag.color}>{tag.label}</StatusBadge>
        </div>
      </header>

      <div className="overflow-hidden rounded-md border border-border">
        <Table label="Requested change">
          <TableHeader>
            <TableRow>
              <TableHead className="w-40">Field</TableHead>
              <TableHead>{pending ? "Current" : "Before"}</TableHead>
              <TableHead>Requested</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow className="[tbody_&]:hover:bg-transparent">
              <th scope="row" className="px-4 py-3 text-left align-middle font-normal text-muted-foreground">
                {card.label}
              </th>
              <TableCell>
                <Value v={card.current} />
              </TableCell>
              <TableCell>
                <Value v={card.requested} strong />
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>

      {pending && card.stale && (
        <Notice tone="warning">
          The {card.label} changed after this request was filed. It was <Value v={card.filed} /> then. Approving replaces today&apos;s value.
        </Notice>
      )}
      {pending && card.targetMissing && <Notice tone="error">The record this request changes no longer exists. Reject the request.</Notice>}
      {pending && card.invalid && <Notice tone="error">{card.invalid} Reject the request and ask the garage to file it again.</Notice>}
      {pending && card.warnings.map((w) => <Notice key={w} tone="warning">{w}</Notice>)}

      {card.payment && (
        <p className="text-sm">
          <span className="text-muted-foreground">Payment: </span>
          {card.payment}
        </p>
      )}

      {!pending && (
        <p className="text-sm text-muted-foreground">
          {tag.label} by {card.reviewedBy ?? "CarVolf"}
          {card.reviewedAt ? ` on ${formatDateTime(card.reviewedAt)}` : ""}
          {card.reviewNote ? (
            <>
              : <span className="text-foreground">{card.reviewNote}</span>
            </>
          ) : null}
        </p>
      )}
      {!pending && card.file && (
        <a
          href={`/admin/approvals/${card.id}/file`}
          {...NEW_TAB}
          className="inline-flex w-fit items-center gap-2 rounded-md border border-border px-3 py-2 text-sm hover:bg-accent"
        >
          <FileText className="size-4 text-muted-foreground" aria-hidden />
          <span className="font-medium">{card.file.name}</span>
          <span className="text-muted-foreground">{formatFileSize(card.file.size)}</span>
        </a>
      )}

      {pending && (
        <footer className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="outline" onClick={() => setDialog("reject")}>
            <X />
            Reject
          </Button>
          <Button onClick={() => setDialog("approve")} disabled={blocked}>
            <Check />
            Approve
          </Button>
        </footer>
      )}

      <Presence open={dialog === "approve"}>{(o) => <ApproveDialog card={card} open={o} onClose={() => setDialog(null)} />}</Presence>
      <Presence open={dialog === "reject"}>{(o) => <RejectDialog card={card} open={o} onClose={() => setDialog(null)} />}</Presence>
    </article>
  );
}

/**
 * Optional supporting file for a decision (PDF or image). An image is made smaller here before it
 * is sent, so a phone photo fits; a PDF goes as it is, up to 3 MB. The server re-checks it.
 */
function AttachmentField({
  id,
  file,
  onChange,
  onPreparing,
  error,
}: {
  id: string;
  file: File | null;
  onChange: (f: File | null) => void;
  /** True while an image is being made smaller: the decision waits for it. */
  onPreparing: (busy: boolean) => void;
  error?: string | null;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);

  async function choose(picked: File) {
    setPreparing(true);
    onPreparing(true);
    // If the browser can't read it, keep it as picked: the checks below and the server still apply.
    const small = await compressImage(picked, { maxBytes: IMAGE_MAX_BYTES, sendLimit: UPLOAD_MAX_BYTES }).catch(() => picked);
    const bad = attachmentProblem(small);
    setProblem(bad);
    onChange(bad ? null : small);
    setPreparing(false);
    onPreparing(false);
  }

  const message = problem ?? error ?? undefined;
  return (
    <FormField label="Supporting File" help="Optional, e.g. the GST certificate. PDF up to 3 MB; PNG, JPG or WebP images are reduced to 256 KB." error={message}>
      {(p) => (
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={input}
            id={p.id ?? id}
            type="file"
            accept={ATTACHMENT_ACCEPT}
            className="sr-only"
            aria-describedby={p["aria-describedby"]}
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              e.target.value = "";
              if (f) void choose(f);
            }}
          />
          <Button type="button" variant="outline" disabled={preparing} onClick={() => input.current?.click()}>
            <Paperclip />
            {preparing ? "Preparing…" : file ? "Replace File" : "Attach File"}
          </Button>
          {file && (
            <span className="flex min-w-0 items-center gap-2 text-sm">
              <span className="truncate">{file.name}</span>
              <span className="text-muted-foreground">{formatFileSize(file.size)}</span>
              <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove ${file.name}`} onClick={() => onChange(null)}>
                <X />
              </Button>
            </span>
          )}
        </div>
      )}
    </FormField>
  );
}

const formWith = (file: File | null) => {
  if (!file) return undefined;
  const form = new FormData();
  form.set("file", file);
  return form;
};

function ApproveDialog({ card, open, onClose }: { card: Card; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const mustAcknowledge = card.stale && !acknowledged;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (preparing) return;
    if (mustAcknowledge) {
      setError("Confirm you want to replace the current value.");
      return;
    }
    startTransition(async () => {
      const r = await approveChangeRequestAction(card.id, { note, acknowledgeStale: card.stale && acknowledged }, formWith(file));
      if (!r.ok) {
        if (r.fieldErrors?.file) setFileError(r.fieldErrors.file[0] ?? r.message);
        else setError(r.message);
        if (r.fieldErrors?.stale) router.refresh();
        return;
      }
      toast.success(r.message);
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Approve {card.label} change?</DialogTitle>
          <DialogDescription>
            {card.garage.name}
            {card.branchName ? ` · ${card.branchName}` : ""} gets <Value v={card.requested} /> straight away.
          </DialogDescription>
        </DialogHeader>
        <form id={`approve-${card.id}`} method="post" onSubmit={submit} className="flex flex-col gap-4" noValidate>
          {card.stale && (
            <label className="flex items-start gap-2 text-sm text-foreground">
              <Checkbox className="mt-0.5" checked={acknowledged} onCheckedChange={(v) => setAcknowledged(Boolean(v))} />
              <span>
                Replace the current value <Value v={card.current} />, which changed after the request was filed.
              </span>
            </label>
          )}
          <FormField label="Note" help="Optional. Kept with the request.">
            {(p) => <Textarea {...p} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} />}
          </FormField>
          <AttachmentField id={`approve-file-${card.id}`} file={file} onChange={(f) => { setFile(f); setFileError(null); }} onPreparing={setPreparing} error={fileError} />
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button type="submit" form={`approve-${card.id}`} disabled={pending || preparing}>
            {pending ? "Approving…" : "Approve Change"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RejectDialog({ card, open, onClose }: { card: Card; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (preparing) return;
    if (note.trim().length < 3) {
      setError("Choose why the change is rejected.");
      return;
    }
    startTransition(async () => {
      const r = await rejectChangeRequestAction(card.id, { note }, formWith(file));
      if (!r.ok) {
        if (r.fieldErrors?.file) setFileError(r.fieldErrors.file[0] ?? r.message);
        else setError(r.fieldErrors?.note?.[0] ?? r.message);
        return;
      }
      toast.success(r.message);
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reject {card.label} change?</DialogTitle>
          <DialogDescription>The current value stays. The note is kept with the request and in the garage&apos;s activity log.</DialogDescription>
        </DialogHeader>
        <form id={`reject-${card.id}`} method="post" onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <FormField label="Reason" required error={error ?? undefined}>
            {(p) => (
              <ReasonSelect {...p} value={note} onChange={setNote} reasons={REASONS.rejectChange} maxLength={500} />
            )}
          </FormField>
          <AttachmentField id={`reject-file-${card.id}`} file={file} onChange={(f) => { setFile(f); setFileError(null); }} onPreparing={setPreparing} error={fileError} />
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button type="submit" form={`reject-${card.id}`} disabled={pending || preparing}>
            {pending ? "Rejecting…" : "Reject Change"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
