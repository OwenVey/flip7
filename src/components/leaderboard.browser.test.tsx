import "../app.css";
import "@ui-sdk/core/web.css";
import "../styles/index.css";
import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser/context";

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

  it("centers the score breakdown tooltip over the score numeral, not the wider cell", async () => {
    await page.viewport(1280, 800);
    const scored = scoredRoom();

    render(() => (
      <div style={{ margin: "6rem auto", width: "18rem" }}>
        <Leaderboard
          room={scored}
          playerId="a"
          roundPoints={roundPointsFor(scored)}
        />
      </div>
    ));

    const trigger = page.getByRole("button", { name: "18 points, banked" });
    await userEvent.click(trigger);

    const tooltip = page.getByRole("tooltip");
    await expect.element(tooltip).toBeVisible();

    const triggerRect = trigger.element().getBoundingClientRect();
    const cellRect = trigger.element().closest("td")?.getBoundingClientRect();
    const tooltipRect = tooltip.element().getBoundingClientRect();

    expect(cellRect).toBeDefined();
    expect(triggerRect.width).toBeLessThan(cellRect?.width ?? 0);

    const triggerCenter = (triggerRect.left + triggerRect.right) / 2;
    const tooltipCenter = (tooltipRect.left + tooltipRect.right) / 2;
    expect(Math.abs(tooltipCenter - triggerCenter)).toBeLessThan(2);
  });
});
