"use client";

import { latestBackupForLocalCopy } from "@bms-carvolf/core/features/backup/actions";
import { KEEP_BACKUPS, ownBackupFiles } from "@bms-carvolf/core/features/backup/constants";

export { KEEP_BACKUPS };

/*
 * Settings → Backups → This Computer. The garage picks a folder on its computer once (Chrome or
 * Edge: the File System Access API). While CarVolf is open in that browser, the newest backup kept
 * on CarVolf is saved into the folder as the same encrypted .cvg file, and only the newest
 * KEEP_BACKUPS files are kept there. The folder handle lives in this browser's IndexedDB, one per
 * garage; nothing about the folder is sent to CarVolf.
 *
 * Browsers ask again for permission after a restart: a background save never prompts, so the page
 * shows "Allow Again" and the person clicks it.
 */

const DB_NAME = "carvolf-local-backups";
const STORE = "folders";

type PermissionMode = { mode: "readwrite" };
type DirHandle = FileSystemDirectoryHandle & {
  queryPermission(d: PermissionMode): Promise<PermissionState>;
  requestPermission(d: PermissionMode): Promise<PermissionState>;
  values(): AsyncIterable<FileSystemHandle>;
};
type Picker = (opts: { id?: string; mode?: "readwrite"; startIn?: string }) => Promise<DirHandle>;

export type LocalFolder = { handle: DirHandle; name: string; lastFile: string | null; lastSavedAt: string | null };

export const localBackupSupported = () => typeof window !== "undefined" && typeof (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker === "function";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function getLocalFolder(garageId: string): Promise<LocalFolder | null> {
  if (!localBackupSupported()) return null;
  return ((await idb("readonly", (s) => s.get(garageId))) as LocalFolder | undefined) ?? null;
}

async function putLocalFolder(garageId: string, folder: LocalFolder) {
  await idb("readwrite", (s) => s.put(folder, garageId));
}

export async function forgetLocalFolder(garageId: string) {
  await idb("readwrite", (s) => s.delete(garageId));
}

/** Ask for a folder (needs a click). Returns null when the person cancels. */
export async function chooseLocalFolder(garageId: string): Promise<LocalFolder | null> {
  const picker = (window as unknown as { showDirectoryPicker: Picker }).showDirectoryPicker;
  let handle: DirHandle;
  try {
    handle = await picker({ id: "carvolf-backups", mode: "readwrite", startIn: "documents" });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return null;
    throw err;
  }
  const folder: LocalFolder = { handle, name: handle.name, lastFile: null, lastSavedAt: null };
  await putLocalFolder(garageId, folder);
  return folder;
}

/** Whether the browser still lets CarVolf write to the folder. `ask` prompts, so only from a click. */
export async function folderPermission(folder: LocalFolder, ask = false): Promise<PermissionState> {
  const state = await folder.handle.queryPermission({ mode: "readwrite" });
  if (state === "granted" || !ask) return state;
  return folder.handle.requestPermission({ mode: "readwrite" });
}

export type SaveOutcome =
  | { state: "saved"; file: string }
  | { state: "current"; file: string }
  | { state: "none" }
  | { state: "no-folder" }
  | { state: "needs-permission" }
  | { state: "error"; message: string };

/**
 * Save the newest CarVolf backup into the garage's folder if it isn't there yet, then keep only
 * the newest KEEP_BACKUPS of this garage's files. Never prompts unless `ask` (a click).
 */
export async function saveLatestToFolder(garageId: string, opts: { ask?: boolean } = {}): Promise<SaveOutcome> {
  const folder = await getLocalFolder(garageId);
  if (!folder) return { state: "no-folder" };
  if ((await folderPermission(folder, opts.ask)) !== "granted") return { state: "needs-permission" };
  const latest = await latestBackupForLocalCopy();
  if (!latest.ok) return { state: "error", message: latest.message };
  if (!latest.data) return { state: "none" };
  const { id, fileName, garageCode } = latest.data;

  const names: string[] = [];
  for await (const entry of folder.handle.values()) if (entry.kind === "file") names.push(entry.name);
  if (names.includes(fileName)) {
    await putLocalFolder(garageId, { ...folder, lastFile: fileName });
    return { state: "current", file: fileName };
  }

  const res = await fetch(`/api/backup/${id}/download`, { cache: "no-store" });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    return { state: "error", message: body?.error ?? "The backup couldn't be downloaded." };
  }
  const blob = await res.blob();
  // createWritable writes to a swap file; the backup appears under its name only on close(), so a
  // cut-off save never leaves a half-written .cvg behind.
  const fh = await folder.handle.getFileHandle(fileName, { create: true });
  const w = await fh.createWritable();
  try {
    await w.write(blob);
    await w.close();
  } catch (err) {
    await w.abort().catch(() => undefined);
    await folder.handle.removeEntry(fileName).catch(() => undefined);
    throw err;
  }

  for (const old of ownBackupFiles([...names, fileName], garageCode).slice(KEEP_BACKUPS)) {
    await folder.handle.removeEntry(old).catch(() => undefined);
  }
  await putLocalFolder(garageId, { ...folder, lastFile: fileName, lastSavedAt: new Date().toISOString() });
  return { state: "saved", file: fileName };
}
