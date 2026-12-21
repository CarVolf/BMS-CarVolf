"use client";

import { useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { toast } from "sonner";
import { FolderOpen, FolderSync, Monitor } from "lucide-react";
import { formatDateTime } from "@bms-carvolf/utils/format";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardContent } from "@bms-carvolf/ui/card";
import {
  chooseLocalFolder,
  folderPermission,
  forgetLocalFolder,
  getLocalFolder,
  KEEP_BACKUPS,
  localBackupSupported,
  saveLatestToFolder,
  type LocalFolder,
  type SaveOutcome,
} from "./local-folder";

const noSubscribe = () => () => undefined;

const MESSAGES: Record<SaveOutcome["state"], string> = {
  saved: "Latest backup saved to your folder.",
  current: "Your folder already has the latest backup.",
  none: "There's no backup on CarVolf yet. Click Back Up Now first.",
  "no-folder": "Choose a folder first.",
  "needs-permission": "Allow CarVolf to use the folder again.",
  error: "The backup couldn't be saved to your folder.",
};

/**
 * Settings → Backups → This Computer: pick a folder once; while CarVolf is open in this browser,
 * the newest backup is saved there (see local-folder.ts).
 */
export function LocalBackupCard({ garageId }: { garageId: string }) {
  // null while rendering on the server; the browser decides once it's on screen.
  const supported = useSyncExternalStore(noSubscribe, localBackupSupported, () => null);
  const [folder, setFolder] = useState<LocalFolder | null>(null);
  const [permission, setPermission] = useState<PermissionState | null>(null);
  const [pending, startTransition] = useTransition();

  async function refresh() {
    const f = await getLocalFolder(garageId);
    setFolder(f);
    setPermission(f ? await folderPermission(f) : null);
  }

  useEffect(() => {
    if (!supported) return;
    let live = true;
    void getLocalFolder(garageId).then(async (f) => {
      const p = f ? await folderPermission(f) : null;
      if (!live) return;
      setFolder(f);
      setPermission(p);
    });
    return () => {
      live = false;
    };
  }, [garageId, supported]);

  function save(ask: boolean) {
    startTransition(async () => {
      try {
        const r = await saveLatestToFolder(garageId, { ask });
        const message = r.state === "error" ? r.message : MESSAGES[r.state];
        if (r.state === "saved" || r.state === "current") toast.success(message);
        else toast.error(message);
      } catch {
        toast.error(MESSAGES.error);
      }
      await refresh();
    });
  }

  function choose() {
    startTransition(async () => {
      try {
        const f = await chooseLocalFolder(garageId);
        if (!f) return;
        setFolder(f);
        setPermission(await folderPermission(f));
        const r = await saveLatestToFolder(garageId);
        toast.success(r.state === "saved" ? `Saving backups to “${f.name}”. The latest one is there now.` : `Saving backups to “${f.name}”.`);
      } catch {
        toast.error("That folder can't be used. Choose another one.");
      }
      await refresh();
    });
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Monitor className="size-4 text-muted-foreground" aria-hidden />
            <h2 className="text-sm font-medium">This Computer</h2>
          </div>
          {folder && (
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  await forgetLocalFolder(garageId);
                  await refresh();
                  toast.success("Backups are no longer saved on this computer. Files already there are kept.");
                })
              }
            >
              Stop Saving Here
            </Button>
          )}
        </div>
        {supported === false ? (
          <p className="text-sm text-muted-foreground">Saving backups to a folder works in Google Chrome or Microsoft Edge on a computer. Use Download on a backup below instead.</p>
        ) : !folder ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              Choose a folder on this computer, such as an external drive. While CarVolf is open here, each new backup is saved there and the last {KEEP_BACKUPS} are kept.
            </p>
            <Button variant="outline" disabled={pending || supported === null} onClick={choose}>
              <FolderOpen />
              Choose Folder
            </Button>
          </div>
        ) : (
          <>
            <p className="text-sm">
              Saving to <span className="font-medium">“{folder.name}”</span>
              {folder.lastFile ? (
                <>
                  . Latest there: <span className="font-mono text-xs">{folder.lastFile}</span>
                  {folder.lastSavedAt ? `, saved ${formatDateTime(folder.lastSavedAt)}` : ""}.
                </>
              ) : (
                ". No backup saved there yet."
              )}
            </p>
            {permission !== "granted" && (
              <p className="text-sm text-warning-text">The browser needs your OK again before CarVolf can save to this folder.</p>
            )}
            <div className="flex flex-wrap gap-2">
              {permission !== "granted" ? (
                <Button variant="outline" disabled={pending} onClick={() => save(true)}>
                  <FolderSync />
                  Allow Again
                </Button>
              ) : (
                <Button variant="outline" disabled={pending} onClick={() => save(false)}>
                  <FolderSync />
                  {pending ? "Saving…" : "Save Latest Now"}
                </Button>
              )}
              <Button variant="ghost" disabled={pending} onClick={choose}>
                Change Folder
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

const EVERY_MS = 30 * 60_000;

/**
 * Mounted in the garage layout for people who may download backups: while CarVolf is open, saves
 * the newest backup into this computer's folder (if one was chosen and the browser still allows
 * it) on load and every 30 minutes. Silent unless a new file was saved; never prompts.
 */
export function LocalBackupAutoSave({ garageId }: { garageId: string }) {
  useEffect(() => {
    if (!localBackupSupported()) return;
    let stopped = false;
    const tick = async () => {
      try {
        const r = await saveLatestToFolder(garageId);
        if (!stopped && r.state === "saved") toast.success(`Backup saved on this computer: ${r.file}`);
      } catch {
        // A background save never interrupts work; Settings → Backups shows the folder's state.
      }
    };
    const first = setTimeout(tick, 15_000); // after the page has settled
    const timer = setInterval(tick, EVERY_MS);
    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [garageId]);
  return null;
}
