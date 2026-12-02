import "../app.css";
import "@ui-sdk/core/web.css";
import "../styles/index.css";
import { cleanup, render } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { Card } from "../game/cards";
import type { HeldCard } from "../game/engine";
import type { RoomConnection } from "../lib/room-connection";
import { room } from "../test/room-view";
import ActionBar from "./action-bar";

const FREEZE: Card = { id: 3, kind: "freeze" };

const HELD: HeldCard[] = [
  { card: { id: 4, kind: "flipThree" }, ownerId: "a" },
  { card: { id: 5, kind: "freeze" }, ownerId: "a" },
];

const boundsOf = (element: Element | null) => {
  if (element === null) {
    throw new Error("Expected a visible action bar item.");
  }

  const { x, y, width: inlineSize, height } = element.getBoundingClientRect();

  return { height, inlineSize, x, y };
};

describe(ActionBar, () => {
  afterEach(cleanup);

  it.each([320, 390])(
    "keeps the compact prompt in place at %ipx as action cards come and go",
    async (width) => {
      await page.viewport(width, 844);
      const [card, setCard] = createSignal<Card>();
      const [held, setHeld] = createSignal<HeldCard[]>([]);
      const view = room();
      const headline = "Ana is choosing who receives Freeze.";
      const send = vi.fn<RoomConnection["send"]>();

      const { container } = render(() => (
        <ActionBar
          room={{ ...view, held: held() }}
          send={send}
          prompt={{
            card: card(),
            controls: { kind: "none" },
            headline,
            yours: false,
          }}
          gameOver={false}
          roundResults={false}
        />
      ));

      const prompt = page.getByText(headline).element();

      const choiceCard = () => container.querySelector("[data-choice-card]");
      const heldPile = () => container.querySelector("[data-held]");
      const initial = boundsOf(prompt);

      setCard(FREEZE);
      flush();
      expect(boundsOf(prompt)).toStrictEqual(initial);
      const choiceBounds = boundsOf(choiceCard());

      setHeld(HELD);
      flush();
      await expect
        .element(page.getByText("Held", { exact: true }))
        .toBeVisible();
      expect([boundsOf(prompt), boundsOf(choiceCard())]).toStrictEqual([
        initial,
        choiceBounds,
      ]);
      const heldBounds = boundsOf(heldPile());

      setCard(undefined);
      flush();
      expect([boundsOf(prompt), boundsOf(heldPile())]).toStrictEqual([
        initial,
        heldBounds,
      ]);

      setHeld([]);
      flush();
      expect(boundsOf(prompt)).toStrictEqual(initial);
    }
  );
});
