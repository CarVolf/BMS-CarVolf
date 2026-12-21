import { asRole, expect, test } from "../support/test";
import { approveEstimate, buildAndSendEstimate, checkInVehicle, issueGatePass, openQc, passQc, sendToEstimate, settleBill, tickHandover, workJobSheet } from "../support/flows";

asRole("owner");

test("full visit: check-in, estimate, job sheet, QC, bill, gate pass, delivered", async ({ page }) => {
  test.setTimeout(600_000);
  const { jobId, registration } = await test.step("check in a vehicle", () => checkInVehicle(page));
  await test.step("send to estimate", () => sendToEstimate(page, jobId));
  await test.step("estimate: catalogue service and inventory part, save and send", () => buildAndSendEstimate(page));
  await test.step("approve the estimate", () => approveEstimate(page));
  await test.step("job sheet: start, finish the task, work complete", () => workJobSheet(page));
  await test.step("QC: pass all, pass QC", async () => {
    await openQc(page, registration);
    await passQc(page);
  });
  await test.step("delivery: issue invoice, record full UPI payment", async () => {
    await page.goto(`/delivery/${jobId}`);
    await settleBill(page);
  });
  await test.step("handover checklist", () => tickHandover(page));
  const gatePass = await test.step("issue the gate pass", () => issueGatePass(page));
  await test.step("the OTP is shown on screen, not sent", async () => {
    await expect(page.getByText("Give this to", { exact: false })).toBeVisible();
  });

  await test.step("verify the OTP at the gate and mark delivered", async () => {
    await page.getByLabel("OTP from Receiver").fill(gatePass.otp);
    await page.getByRole("button", { name: "Mark Delivered" }).click();
    await expect(page.getByText(/is delivered\.|Left the garage/).first()).toBeVisible();
  });

  await test.step("listed in Completed Services", async () => {
    await page.goto("/completed");
    await page.getByRole("textbox", { name: "Search" }).fill(registration);
    await expect(page.getByRole("row", { name: new RegExp(registration) })).toBeVisible();
  });
});
