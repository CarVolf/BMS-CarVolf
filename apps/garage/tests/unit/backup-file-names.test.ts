import { describe, expect, it } from "vitest";
import { BACKUP_EXT, ownBackupFiles } from "@bms-carvolf/core/features/backup/constants";

describe("backup file names", () => {
  it("names new backups .cvg", () => {
    expect(BACKUP_EXT).toBe(".cvg");
  });

  it("finds this garage's .cvg and older .cvbak files, newest first, and nothing else", () => {
    const names = [
      "carvolf-CVG001-2026-12-20-0230.cvbak",
      "carvolf-CVG001-2026-12-22-0230.cvg",
      "carvolf-CVG001-2026-12-21-0230.cvg",
      "carvolf-CVG002-2026-12-22-0230.cvg",
      "carvolf-CVG001-2026-12-22-0230.cvg.part",
      "notes.txt",
    ];
    expect(ownBackupFiles(names, "CVG001")).toEqual([
      "carvolf-CVG001-2026-12-22-0230.cvg",
      "carvolf-CVG001-2026-12-21-0230.cvg",
      "carvolf-CVG001-2026-12-20-0230.cvbak",
    ]);
  });
});
