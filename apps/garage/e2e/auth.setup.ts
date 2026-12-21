import { expect, test as setup, type Page } from "@playwright/test";
import { credentials, ROLE_LABEL, ROLES, storageState, type RoleKey } from "./support/accounts";

// Sign in once per role through the real form and keep the session for the other projects.
// No traces or screenshots here: they would capture the typed password.
setup.use({ trace: "off", screenshot: "off", video: "off" });

async function signIn(page: Page, role: RoleKey) {
  const { email, password } = credentials(role);
  await page.goto("/login");
  // All roles share a client IP. Honour the server's retry interval between sign-ins.
  for (let attempt = 0; attempt < 5; attempt++) {
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.url().includes("/api/auth/sign-in") && r.request().method() === "POST"),
      page.getByRole("button", { name: "Sign In" }).click(),
    ]);
    if (res.status() !== 429) break;
    const wait = Number(res.headers()["retry-after"] ?? res.headers()["x-retry-after"] ?? 10);
    await page.waitForTimeout((wait + 1) * 1000);
  }
  await expect(page).not.toHaveURL(/\/login/);
}

for (const role of ROLES) {
  setup(`sign in as ${ROLE_LABEL[role]}`, async ({ page }) => {
    try {
      await signIn(page, role);
    } catch (err) {
      // Keep the password out of Playwright's failure snapshot.
      await page.getByLabel("Password", { exact: true }).fill("").catch(() => {});
      throw err;
    }
    await expect(page.getByRole("main")).toBeVisible();
    await page.context().storageState({ path: storageState(role) });
  });
}
