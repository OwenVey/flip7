import "../app.css";
import "@ui-sdk/core/web.css";
import "../styles/index.css";
import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

import RulesDialog from "./rules-dialog";

describe(RulesDialog, () => {
  afterEach(cleanup);

  it("opens from the keyboard and returns focus when dismissed with Escape", async () => {
    render(() => <RulesDialog targetScore={300} />);

    const trigger = page.getByRole("button", { name: "Rules" });
    trigger.element().focus();
    await userEvent.keyboard("{Enter}");

    const dialog = page.getByRole("dialog", { name: "How to play" });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog).toHaveFocus();
    await expect
      .element(dialog.getByText(/at least 300 points/u))
      .toBeVisible();

    await userEvent.keyboard("{Escape}");

    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(trigger).toHaveFocus();
  });
});
