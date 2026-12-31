import path from "node:path";
import type { Page } from "@playwright/test";
import { asRole, expect, expectToast, test } from "../support/test";
import type { RoleKey } from "../support/accounts";
import { ROOT } from "../support/config";

const PHOTO = path.join(ROOT, "public", "brand", "carvolf-logo-email.png");

/** The top bar shows the uploaded photo, and the initials when there is none or it can't load. */
async function photoInTopBar(page: Page, profile: string) {
  await page.goto(profile);
  const menu = page.getByRole("button", { name: /Account menu/ });
  const photo = menu.locator("img");
  const initials = menu.locator('[data-slot="avatar-fallback"]');
  await expect(initials).toHaveText(/^[A-Z]{1,2}$/);
  await expect(photo).toHaveCount(0);

  await page.getByLabel("Upload profile photo").setInputFiles(PHOTO);
  await expectToast(page, "Photo updated.");
  await expect(photo).toBeVisible();
  await expect(initials).toHaveCount(0);
  await page.reload();
  await expect(photo).toBeVisible();
  await menu.screenshot({ path: test.info().outputPath("photo.png") });

  const src = new URL((await photo.getAttribute("src"))!, page.url()).href;
  await page.route(src, (route) => route.abort());
  await page.reload();
  await expect(initials).toBeVisible();
  await expect(photo).toHaveCount(0);
  await page.unroute(src);

  await page.getByRole("main").getByRole("button", { name: "Remove", exact: true }).click();
  await expectToast(page, "Photo removed.");
  await expect(initials).toBeVisible();
  await expect(photo).toHaveCount(0);
  await menu.screenshot({ path: test.info().outputPath("initials.png") });
}

const PROFILES: [RoleKey, string][] = [
  ["owner", "/profile"],
  ["superadmin", "/admin/profile"],
];
for (const [role, profile] of PROFILES) {
  test.describe(`profile photo: ${role}`, () => {
    asRole(role);
    test("shows in the top bar until it is removed", ({ page }) => photoInTopBar(page, profile));
  });
}
