import { cleanup, render, screen, within } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vite-plus/test";

import CardTooltips from "./card-tooltips";
import PlayingCard from "./playing-card";

describe(PlayingCard, () => {
  afterEach(cleanup);

  it("gives action-card hints a named, focusable trigger inside the card list", () => {
    render(() => (
      <CardTooltips>
        <ul aria-label="Cards">
          <PlayingCard card={{ id: 1, kind: "freeze" }} />
          <PlayingCard card={{ id: 2, kind: "number", value: 7 }} />
          <PlayingCard card={{ id: 3, kind: "secondChance" }} decorative />
        </ul>
      </CardTooltips>
    ));

    const cards = screen.getByRole("list", { name: "Cards" });

    const trigger = within(cards).getByRole("button", {
      name: "Freeze: The receiving player banks their points and exits the round",
    });

    const card = trigger.closest("li");
    expect(card).toHaveAttribute("data-kind", "freeze");
    expect(within(cards).getAllByRole("button")).toStrictEqual([trigger]);
    expect(within(cards).getByRole("listitem", { name: "7" })).toBeVisible();

    trigger.focus();
    expect(trigger).toHaveFocus();
  });
});
