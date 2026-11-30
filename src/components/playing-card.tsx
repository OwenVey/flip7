import Heart from "@lucide/solid/icons/heart";
import PlayingCardsFan from "@lucide/solid/icons/playing-cards-fan";
import Snowflake from "@lucide/solid/icons/snowflake";
import { TooltipTrigger } from "@ui-sdk/solid/tooltip";
import { Match, Show, Switch } from "solid-js";

import { cardLabel, isActionCard, isScoreModifierCard } from "../game/cards";
import type { Card, CardKind } from "../game/cards";
import { useCardTooltips } from "./card-tooltips";

const CARD_HINTS = {
  modifier: "Score Modifier card that adds the points shown",
  double: "Score Modifier card that doubles the value of your Number cards",
  flipThree: "The receiving player takes the next three cards, one at a time",
  freeze: "The receiving player banks their points and exits the round",
  number: "",
  secondChance: "Discard this card and your next duplicate Number card",
} as const;

const cardName = (card: Card, bust: boolean) => {
  const hint = CARD_HINTS[card.kind];
  const name = hint === "" ? cardLabel(card) : `${cardLabel(card)}: ${hint}`;

  return bust ? `${name}, busted` : name;
};

const ActionIcon = (props: { kind: CardKind }) => (
  <Switch>
    <Match when={props.kind === "freeze"}>
      <Snowflake class="card-icon" />
    </Match>
    <Match when={props.kind === "flipThree"}>
      <PlayingCardsFan class="card-icon" />
    </Match>
    <Match when={props.kind === "secondChance"}>
      <Heart class="card-icon" />
    </Match>
  </Switch>
);

/** How a card is drawn: full size in a hand, or shrunk everywhere smaller. */
export type CardSize = "full" | "mini";

export default function PlayingCard(props: {
  card: Card;
  size?: CardSize;
  bust?: boolean;
  decorative?: boolean;
  /** The card a bust card duplicates. */
  dupe?: boolean;
  /** Position in a hand, used to stagger Flip 7 shine. */
  index?: number;
}) {
  const tooltips = useCardTooltips();
  const hint = () => CARD_HINTS[props.card.kind];

  const controller = () =>
    props.decorative === true || hint() === "" ? null : tooltips;

  const name = () => cardName(props.card, props.bust === true);

  const style = () => {
    const color =
      props.card.kind === "number"
        ? `var(--number-${props.card.value})`
        : undefined;

    return color === undefined && props.index === undefined
      ? undefined
      : {
          ...(color !== undefined && { "--card-color": color }),
          ...(props.index !== undefined && { "--card-index": props.index }),
        };
  };

  const attributes = () => ({
    class: "card",
    "data-bust": props.bust === true ? "" : undefined,
    "data-card-id": props.card.id,
    "data-dupe": props.dupe === true ? "" : undefined,
    "data-kind": props.card.kind,
    "data-number": props.card.kind === "number" ? props.card.value : undefined,
    "data-score-modifier": isScoreModifierCard(props.card) ? "" : undefined,
    "data-size": props.size ?? "full",
    style: style(),
  });

  const face = () => (
    <>
      <Show when={!isActionCard(props.card)}>
        <span class="card-corner" aria-hidden="true">
          {cardLabel(props.card)}
        </span>
      </Show>
      <span class="card-face" aria-hidden={controller() ? "true" : undefined}>
        <Show when={isActionCard(props.card)}>
          <ActionIcon kind={props.card.kind} />
        </Show>
        <span class="card-label">{cardLabel(props.card)}</span>
      </span>
      <Show when={!isActionCard(props.card)}>
        <span class="card-corner" data-end="" aria-hidden="true">
          {cardLabel(props.card)}
        </span>
      </Show>
    </>
  );

  return (
    <li {...attributes()} aria-label={controller() ? undefined : name()}>
      {face()}
      <Show when={controller()}>
        {(tooltip) => (
          <TooltipTrigger
            aria-label={name()}
            class="card-hint"
            controller={tooltip()}
            payload={hint()}
          />
        )}
      </Show>
    </li>
  );
}
