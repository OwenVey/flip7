import "../app.css";
import "@ui-sdk/core/web.css";
import "../styles/index.css";
import { cleanup, render } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import type { Card } from "../game/cards";
import type { HeldCard } from "../game/engine";
import type { RoomConnection } from "../lib/room-connection";
import type { BarPrompt } from "../lib/table-prompt";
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

const decorativeChoiceCard = (container: Element) =>
  container.querySelector("[data-choice-card]");

const heldPile = () =>
  page.getByRole("list", { name: /^Held for Ana/u }).element();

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
        <div class="table">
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
        </div>
      ));

      const prompt = page.getByText(headline).element();
      const initial = boundsOf(prompt);

      setCard(FREEZE);
      flush();
      expect(boundsOf(prompt)).toStrictEqual(initial);
      const choiceBounds = boundsOf(decorativeChoiceCard(container));

      setHeld(HELD);
      flush();
      await expect.element(page.getByRole("list")).toBeVisible();
      expect([
        boundsOf(prompt),
        boundsOf(decorativeChoiceCard(container)),
      ]).toStrictEqual([initial, choiceBounds]);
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

  it.each([320, 390])(
    "fits every phase in one bar height at %ipx without scrolling",
    async (width) => {
      await page.viewport(width, 844);

      const headline =
        "Ben is offline. Pick who gets their Freeze, or the game will play it for them soon.";

      interface PhaseCase {
        gameOver?: boolean;
        held?: HeldCard[];
        prompt: BarPrompt;
        roundResults?: boolean;
      }

      const phases: PhaseCase[] = [
        { prompt: { controls: { kind: "none" }, headline, yours: false } },
        {
          prompt: {
            controls: { canStay: true, kind: "turn", roundPoints: 23 },
            headline: "Your turn",
            note: "23 points this round",
            yours: true,
          },
        },
        {
          held: HELD,
          prompt: {
            card: FREEZE,
            controls: { kind: "none" },
            headline,
            yours: false,
          },
        },
        {
          prompt: {
            controls: { kind: "nextRound" },
            headline: "Round 3 is over",
            note: "Ana banked 41 points and leads with 163",
            yours: true,
          },
          roundResults: true,
        },
        {
          prompt: {
            controls: {
              kind: "waitForHost",
              text: "Waiting for Bartholomew-Alexander to start the next round.",
            },
            headline: "Round 3 is over",
            note: "You banked 41 points",
            yours: false,
          },
          roundResults: true,
        },
        {
          gameOver: true,
          prompt: {
            controls: { canStart: true, kind: "gameOver" },
            headline: "Ana wins with 212 points",
            winner: true,
            yours: true,
          },
        },
        {
          gameOver: true,
          prompt: {
            controls: {
              kind: "waitForHost",
              text: "Waiting for Bartholomew-Alexander to play again or head back to the lobby.",
            },
            headline: "Ana wins with 212 points",
            winner: true,
            yours: false,
          },
        },
      ];

      const [current, setCurrent] = createSignal<PhaseCase>({
        prompt: { controls: { kind: "none" }, yours: false },
      });

      render(() => (
        <div class="table">
          <ActionBar
            room={{ ...room(), held: current().held ?? [] }}
            send={vi.fn<RoomConnection["send"]>()}
            prompt={current().prompt}
            gameOver={current().gameOver ?? false}
            roundResults={current().roundResults ?? false}
          />
        </div>
      ));

      const bar = page.getByRole("region").element();
      const scroller = bar.querySelector(".action-bar-scroll");

      const measurements = phases.map((entry) => {
        setCurrent(entry);
        flush();

        return {
          fits: (scroller?.scrollHeight ?? 0) <= (scroller?.clientHeight ?? 0),
          height: bar.getBoundingClientRect().height,
        };
      });

      const [first] = measurements;
      expect(measurements).toStrictEqual(
        phases.map(() => ({ fits: true, height: first?.height }))
      );
    }
  );
});
