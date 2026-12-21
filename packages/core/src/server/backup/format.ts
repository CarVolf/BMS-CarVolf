import "server-only";
import { gunzipSync, gzipSync } from "node:zlib";
import journal from "@bms-carvolf/database/migrations-journal";
import { decryptWith, encryptWith, newDataKey, unwrapDataKey, type Envelope } from "./crypto";

/*
 * A backup file (.cvg; .cvbak before 21 Dec 2026, same format):
 *
 *   "CVBAK\n"  4-byte big-endian manifest length  manifest JSON  payload
 *
 * The manifest is readable without the key (dates, counts) but is bound to the payload as AES-GCM
 * additional data, so changing either makes the file fail to open. The payload is
 * gzip(lines of "<table>\t<row JSON>"), each row exactly as Postgres's row_to_json wrote it: keyed by
 * column name, numbers and dates untouched by JavaScript. Restoring hands the same JSON back to
 * Postgres (json_populate_recordset), matching columns by name, so a backup survives later migrations:
 * dropped columns are ignored and new columns take their defaults.
 */

export const BACKUP_FORMAT = 1;
const MAGIC = Buffer.from("CVBAK\n", "utf8");

export type BackupKind = "manual" | "scheduled" | "pre_restore";

export type Manifest = {
  format: number;
  /** Last migration applied when the backup was taken. */
  schema: string;
  garageId: string;
  garageCode: string;
  garageName: string;
  kind: BackupKind;
  createdAt: string;
  createdBy: string | null;
  /** Per table: rows and the columns the rows carry. */
  tables: Record<string, { rows: number; columns: string[] }>;
  encryption: Envelope & { iv: string; tag: string };
};

export class BackupFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupFileError";
  }
}

const TAGS = journal.entries.map((e) => e.tag);

/** The migration this build of the app runs on. */
export function currentSchemaTag(): string {
  return TAGS[TAGS.length - 1]!;
}

/** Position of a migration tag in this build's history, or -1 when this build doesn't know it (a newer app made it). */
export function schemaPosition(tag: string): number {
  return TAGS.indexOf(tag);
}

export type TableRows = Map<string, string[]>;

export function packBackup(meta: Omit<Manifest, "format" | "schema" | "encryption">, rows: TableRows): Buffer {
  const lines: string[] = [];
  for (const [table, list] of rows) for (const json of list) lines.push(`${table}\t${json}`);
  const plain = gzipSync(Buffer.from(lines.join("\n"), "utf8"));
  const { dataKey, envelope } = newDataKey();
  // The manifest without iv/tag is the additional data; iv/tag are added after encrypting.
  const head = { ...meta, format: BACKUP_FORMAT, schema: currentSchemaTag(), encryption: { ...envelope, iv: "", tag: "" } } satisfies Manifest;
  const aad = Buffer.from(JSON.stringify(aadOf(head)), "utf8");
  const sealed = encryptWith(dataKey, plain, aad);
  const manifest: Manifest = { ...head, encryption: { ...envelope, iv: sealed.iv.toString("base64"), tag: sealed.tag.toString("base64") } };
  const manifestBytes = Buffer.from(JSON.stringify(manifest), "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(manifestBytes.length);
  return Buffer.concat([MAGIC, len, manifestBytes, sealed.data]);
}

/** What the AES-GCM tag covers: everything in the manifest except the iv and tag themselves. */
function aadOf(m: Manifest) {
  return { ...m, encryption: { keyId: m.encryption.keyId, wrapped: m.encryption.wrapped } };
}

/** Reads the manifest only (no key needed). */
export function readManifest(file: Buffer): { manifest: Manifest; payload: Buffer } {
  if (file.length < MAGIC.length + 4 || !file.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BackupFileError("This isn't a CarVolf backup file.");
  }
  const len = file.readUInt32BE(MAGIC.length);
  const start = MAGIC.length + 4;
  if (len > 10_000_000 || start + len > file.length) throw new BackupFileError("This backup file is damaged.");
  let manifest: Manifest;
  try {
    manifest = JSON.parse(file.subarray(start, start + len).toString("utf8")) as Manifest;
  } catch {
    throw new BackupFileError("This backup file is damaged.");
  }
  if (typeof manifest?.format !== "number" || !manifest.encryption || !manifest.tables) throw new BackupFileError("This backup file is damaged.");
  return { manifest, payload: file.subarray(start + len) };
}

/** Opens a backup: checks it, decrypts it and splits its rows by table. */
export function unpackBackup(file: Buffer): { manifest: Manifest; rows: TableRows } {
  const { manifest, payload } = readManifest(file);
  if (manifest.format > BACKUP_FORMAT) throw new BackupFileError("This backup was made by a newer version of CarVolf. It can be restored once this server is updated.");
  let plain: Buffer;
  try {
    const dataKey = unwrapDataKey(manifest.encryption);
    const aad = Buffer.from(JSON.stringify(aadOf(manifest)), "utf8");
    plain = gunzipSync(decryptWith(dataKey, Buffer.from(manifest.encryption.iv, "base64"), Buffer.from(manifest.encryption.tag, "base64"), payload, aad));
  } catch (err) {
    if (err instanceof Error && err.name === "BackupKeyError") throw err;
    throw new BackupFileError("This backup file is damaged or was changed after it was made.");
  }
  const rows: TableRows = new Map();
  const text = plain.toString("utf8");
  if (text.length > 0) {
    for (const line of text.split("\n")) {
      const tab = line.indexOf("\t");
      if (tab <= 0) throw new BackupFileError("This backup file is damaged.");
      const table = line.slice(0, tab);
      const list = rows.get(table) ?? [];
      list.push(line.slice(tab + 1));
      rows.set(table, list);
    }
  }
  return { manifest, rows };
}
