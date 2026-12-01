import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const waitForFontsAndTimedAnimations = async () => {
  await document.fonts.ready;
  await Promise.all(
    document
      .getAnimations()
      .filter(
        (animation) =>
          animation.timeline === document.timeline &&
          animation.effect?.getComputedTiming().endTime !==
            Number.POSITIVE_INFINITY
      )
      .map(async (animation) => await animation.finished)
  );
};

test("the home page with the Rules dialog open passes the accessibility scan", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Full rules" }).click();

  const dialog = page.getByRole("dialog", { name: "How to play" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toBeFocused();
  await page.evaluate(waitForFontsAndTimedAnimations);

  const { violations } = await new AxeBuilder({ page }).analyze();

  expect(
    violations.map(({ id, nodes }) => ({
      id,
      elements: nodes.map(({ target, html }) => ({ target, html })),
    }))
  ).toEqual([]);
});
