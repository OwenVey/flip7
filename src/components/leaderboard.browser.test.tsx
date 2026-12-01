import "../app.css";
import "@ui-sdk/core/web.css";
import "../styles/index.css";
import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { calculateRoundScore } from "../game/cards";
import type { Card } from "../game/cards";
import { roundPointsFor } from "../lib/deal-playback";
import { itemAt } from "../test/item-at";
import { room } from "../test/room-view";
import Leaderboard from "./leaderboard";

const HAND: Card[] = [
  { id: 1, kind: "number", value: 12 },
  { id: 2, kind: "modifier", value: 6 },
];

const scoredRoom = () => {
  const ana = itemAt(room().players, 0);

  return room({
    phase: "roundOver",
    players: [
      {
        ...ana,
        hand: HAND,
        lastRound: calculateRoundScore(HAND),
        status: "stayed",
      },
    ],
  });
};

describe(Leaderboard, () => {
  afterEach(cleanup);

  it("opens the score breakdown with the tooltip's own transition, not the round's fade-in", async () => {
    const scored = scoredRoom();

    render(() => (
      <Leaderboard
        room={scored}
        playerId="a"
        roundPoints={roundPointsFor(scored)}
      />
    ));

    await userEvent.click(
      page.getByRole("button", { name: "18 points, banked" })
    );

    const tooltip = page.getByRole("tooltip");
    await expect.element(tooltip).toBeVisible();

    const style = getComputedStyle(tooltip.element());
    expect(style.animationName).toBe("none");
    expect(style.transitionDuration).toBe("0.15s, 0.15s, 0.15s");
  });
});
