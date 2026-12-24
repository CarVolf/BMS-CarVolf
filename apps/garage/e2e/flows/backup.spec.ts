import { readFile } from "node:fs/promises";
import { asRole, expect, test } from "../support/test";

asRole("owner");

test("download an encrypted garage backup and preview the local file before restoring", async ({ page }) => {
  await page.goto("/settings?tab=backups");
  await page.getByRole("button", { name: "Back Up Now" }).click();
  const link = page.getByRole("link", { name: /Download the backup from/ }).first();
  await expect(link).toBeVisible();
  const [file] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(file.suggestedFilename()).toMatch(/\.cvg$/);
  await page.getByLabel("Restore from this computer").setInputFiles({ name: file.suggestedFilename(), mimeType: "application/octet-stream", buffer: await readFile(await file.path()) });
  await expect(page.getByRole("dialog").getByText(/Backup taken/)).toBeVisible();
});
