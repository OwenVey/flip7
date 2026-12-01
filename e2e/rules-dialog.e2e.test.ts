import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("the open Rules dialog passes the accessibility scan", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Full rules" }).click();

  const dialog = page.getByRole("dialog", { name: "How to play" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toBeFocused();
  await expect(dialog).toHaveCSS("opacity", "1");
  await page.evaluate(async () => {
    await document.fonts.ready;
  });

  const { violations } = await new AxeBuilder({ page }).analyze();

  expect(
    violations.map(({ id, nodes }) => ({
      id,
      elements: nodes.map(({ target, html }) => ({ target, html })),
    }))
  ).toEqual([]);
});
