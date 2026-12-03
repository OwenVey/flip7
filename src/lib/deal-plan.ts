import { isActionCard } from "../game/cards";
import type { Card } from "../game/cards";
import type { ActionResult, DealEvent, DrawEvent } from "../game/deal-events";
import type { HeldCard, Player } from "../game/engine";
import { roundStarted, sameGame } from "../game/protocol";
import type { RoomView } from "../game/protocol";

/** Beyond this many cards in one update, show the result without dealing it out. */
export const MAX_DEALT_CARDS = 20;

export type DealSpot =
  | { kind: "hand"; playerId: string }
  | { kind: "bust"; playerId: string }
  | { kind: "held"; playerId: string }
  | { kind: "choice" }
  | { kind: "discard"; playerId: string }
  | { kind: "played"; playerId: string };

/** The card shows at the player's seat, then leaves the table: discarded, or played on them. */
export const leavesTable = (spot: DealSpot) =>
  spot.kind === "discard" || spot.kind === "played";

export type StepEffect =
  | { kind: "freeze"; byId: string | null }
  | { kind: "gift" };

export interface DealStep {
  card: Card;
  /** Where the card starts: the deck, the action card prompt, or a held pile. */
  from: "deck" | "choice" | "held";
  /** A discarded card shows at the player's seat first, then leaves. */
  to: DealSpot;
  /** Set when the card is one of the flips of a Flip Three. */
  flip: DrawEvent["flip"];
  /** The Second Chance that cancels this card, discarded along with it. */
  partnerId: number | null;
  hit?: true;
  /** The player taking the forced draw, even when its card goes elsewhere. */
  drawerId?: string;
  /** Size of the shuffled deck immediately before this draw. */
  reshuffle?: number;
  effect?: StepEffect;
}

export const newDealEvents = (previous: RoomView, current: RoomView) => {
  const since = previous.dealSeq;
  const events = current.dealHistory.filter((event) => event.seq > since);

  return events.length === current.dealSeq - since &&
    events.every((event, index) => event.seq === since + index + 1)
    ? events
    : null;
};

const actionSpot = (result: ActionResult) => {
  const { playerId } = result;

  if (result.kind === "discard") {
    return { kind: "discard", playerId } satisfies DealSpot;
  }

  if (result.kind === "flipThree") {
    return { kind: "played", playerId } satisfies DealSpot;
  }

  return { kind: "hand", playerId } satisfies DealSpot;
};

const actionEffect = (result: ActionResult) => {
  if (result.kind === "freeze") {
    return { byId: result.byId, kind: "freeze" } satisfies StepEffect;
  }

  if (result.kind === "gift") {
    return { kind: "gift" } satisfies StepEffect;
  }

  return null;
};

const actionDetails = (result: ActionResult) => {
  const effect = actionEffect(result);

  return effect ? { effect } : {};
};

const drawStep = (draw: DrawEvent, reshuffle: number | undefined) => {
  const { card, flip, hit, playerId, result } = draw;

  const step: DealStep = {
    card,
    flip,
    from: "deck",
    partnerId: null,
    to: { kind: "hand", playerId },
    ...(hit && { hit }),
    ...(flip && { drawerId: playerId }),
    ...(reshuffle !== undefined && { reshuffle }),
  };

  if ("playerId" in result) {
    return { ...step, ...actionDetails(result), to: actionSpot(result) };
  }

  if (result.kind === "choice") {
    return { ...step, to: { kind: "choice" } } satisfies DealStep;
  }

  if (result.kind === "bust" || result.kind === "held") {
    return { ...step, to: { kind: result.kind, playerId } } satisfies DealStep;
  }

  if (result.kind === "saved") {
    return {
      ...step,
      partnerId: result.secondChanceId,
      to: { kind: "discard", playerId },
    } satisfies DealStep;
  }

  return step;
};

const actionStep = (
  event: Extract<DealEvent, { type: "action" }>,
  from: "choice" | "held",
  priorDraw: DealStep | undefined
) => {
  const { card, result } = event;
  const step = priorDraw ?? { card, flip: null, from, partnerId: null };

  if (result.kind === "assigned") {
    return {
      ...step,
      to: { kind: "held", playerId: result.playerId },
    } satisfies DealStep;
  }

  return {
    ...step,
    ...actionDetails(result),
    to: actionSpot(result),
  } satisfies DealStep;
};

const immediatelyResolves = (
  events: DealEvent[],
  index: number,
  cardId: number
) =>
  events
    .slice(index + 1)
    .some(
      (event) =>
        event.type === "action" &&
        event.card.id === cardId &&
        event.result.kind !== "assigned"
    );

const showChoice = (
  choice: RoomView["choice"],
  previousChoiceId: number | undefined,
  pendingDraw: DealStep | undefined,
  steps: DealStep[]
) => {
  if (!choice || choice.card.id === previousChoiceId) {
    return;
  }

  steps.push(
    pendingDraw?.card.id === choice.card.id
      ? pendingDraw
      : {
          card: choice.card,
          flip: null,
          from: "held",
          partnerId: null,
          to: { kind: "choice" },
        }
  );
};

const initialHeldOwners = (previous: RoomView, newRound: boolean) =>
  new Map(
    newRound
      ? []
      : previous.held.map((entry) => [entry.card.id, entry.ownerId] as const)
  );

const skipAssigned = (
  events: DealEvent[],
  index: number,
  cardId: number,
  targetId: string,
  fromChoice: boolean,
  heldOwner: Map<number, string>
) => {
  const previousOwner = heldOwner.get(cardId);
  heldOwner.set(cardId, targetId);

  return (
    immediatelyResolves(events, index, cardId) ||
    (!fromChoice && previousOwner === targetId)
  );
};

/** Projects complete Deal history onto card flights between confirmed Room views. */
export const planDeal = (
  previous: RoomView,
  current: RoomView,
  events = newDealEvents(previous, current)
) => {
  if (current.phase === "lobby" || events === null) {
    return [];
  }

  const steps: DealStep[] = [];
  const newRound = roundStarted(previous, current);
  const heldOwner = initialHeldOwners(previous, newRound);

  let choiceId = newRound ? undefined : previous.choice?.card.id;
  let pendingDraw: DealStep | undefined;
  let reshuffle: number | undefined;

  for (const [index, event] of events.entries()) {
    if (event.type === "reshuffle") {
      reshuffle = event.deckCount;
    } else if (event.type === "draw") {
      const step = drawStep(event, reshuffle);
      reshuffle = undefined;

      if (event.result.kind === "held") {
        heldOwner.set(event.card.id, event.playerId);
      }

      if (event.result.kind === "choice") {
        pendingDraw = step;
      } else {
        steps.push(step);
      }
    } else if (event.type === "action") {
      const { card, result } = event;
      const fromChoice = choiceId === card.id;

      if (
        result.kind === "assigned" &&
        skipAssigned(
          events,
          index,
          card.id,
          result.playerId,
          fromChoice,
          heldOwner
        )
      ) {
        continue;
      }

      const drawn = pendingDraw?.card.id === card.id ? pendingDraw : undefined;
      steps.push(
        actionStep(event, fromChoice ? "choice" : event.source, drawn)
      );
      pendingDraw = drawn ? undefined : pendingDraw;
      choiceId = fromChoice ? undefined : choiceId;
    }
  }

  showChoice(current.choice, choiceId, pendingDraw, steps);

  return steps.length > MAX_DEALT_CARDS ? [] : steps;
};

interface Seat {
  player: Player;
  hand: Card[];
  bustCard: Card | null;
}

const openingSeat = (player: Player, sameGameSeat: Player | undefined) =>
  ({
    bustCard: null,
    hand: [],
    player: {
      ...player,
      lastRound: sameGameSeat?.lastRound ?? null,
      score: sameGameSeat?.score ?? 0,
      status: "active",
    },
  }) satisfies Seat;

const without = (cards: Card[], ...ids: (number | null)[]) => {
  const leaving = new Set(ids);

  return cards.filter((card) => !leaving.has(card.id));
};

const arrive = (
  seats: Map<string, Seat>,
  frame: { choice: RoomView["choice"]; held: HeldCard[] },
  step: DealStep,
  current: RoomView
) => {
  if (step.from === "choice") {
    frame.choice = null;
  }

  const { to } = step;

  if (step.from === "held" && (!leavesTable(to) || to.kind === "played")) {
    frame.held = frame.held.filter((entry) => entry.card.id !== step.card.id);
  }

  if (to.kind === "choice") {
    frame.choice = current.choice;

    return;
  }

  const seat = seats.get(to.playerId);

  if (to.kind === "held" && isActionCard(step.card)) {
    frame.held = [...frame.held, { card: step.card, ownerId: to.playerId }];
  } else if (seat && to.kind === "bust") {
    seat.bustCard = step.card;
  } else if (
    seat &&
    to.kind !== "played" &&
    (to.kind === "hand" || step.from !== "held")
  ) {
    seat.hand = [...seat.hand, step.card];
  }
};

const complete = (
  seats: Map<string, Seat>,
  frame: { held: HeldCard[] },
  step: DealStep
) => {
  if (!leavesTable(step.to)) {
    return;
  }

  const seat = seats.get(step.to.playerId);

  if (seat) {
    seat.hand = without(seat.hand, step.card.id, step.partnerId);
  }

  frame.held = frame.held.filter((entry) => entry.card.id !== step.card.id);
};

const settledStatus = (step: DealStep) => {
  if (step.to.kind === "bust") {
    return "busted";
  }

  return step.effect?.kind === "freeze" ? "frozen" : null;
};

const settleStep = (seats: Map<string, Seat>, step: DealStep) => {
  const status = settledStatus(step);
  const playerId = stepPlayerId(step);
  const seat = playerId === null ? undefined : seats.get(playerId);

  if (status !== null && seat) {
    seat.player = { ...seat.player, status };
  }
};

export const stepPlayerId = (step: DealStep) =>
  step.to.kind === "choice" ? null : step.to.playerId;

/**
 * The room to show while the first `shown` steps are on the table (the last
 * of them still in flight). Everything except the moving cards stays as it was
 * until the deal ends, so a bust or a freeze shows only once its card lands.
 */
export const dealFrame = (
  previous: RoomView,
  current: RoomView,
  steps: DealStep[],
  shown: number,
  options?: { landed?: boolean; completed?: boolean; reshuffled?: number }
) => {
  const newRound = roundStarted(previous, current);
  const before = new Map(previous.players.map((seat) => [seat.id, seat]));
  const remaining = steps.slice(shown);
  const waiting = new Set(remaining.map(stepPlayerId));

  const nextShuffle = remaining.findIndex(
    (step) => step.reshuffle !== undefined
  );

  const deckCount =
    options?.reshuffled ??
    (nextShuffle === -1
      ? current.deckCount +
        remaining.filter((step) => step.from === "deck").length
      : remaining.slice(0, nextShuffle).filter((step) => step.from === "deck")
          .length);

  const seatFor = (player: Player) => {
    const earlier = before.get(player.id);

    if (newRound) {
      return openingSeat(
        player,
        sameGame(previous, current) ? earlier : undefined
      );
    }

    if (earlier) {
      return {
        bustCard: earlier.bustCard,
        hand: [...earlier.hand],
        player: { ...earlier, connected: player.connected },
      } satisfies Seat;
    }

    return {
      bustCard: null,
      hand: [],
      player: {
        ...player,
        status: waiting.has(player.id) ? "active" : player.status,
      },
    } satisfies Seat;
  };

  const seats = new Map(
    current.players.map((player) => [player.id, seatFor(player)])
  );

  const frame = {
    choice: newRound ? null : previous.choice,
    held: newRound ? [] : [...previous.held],
  };

  const shownSteps = steps.slice(0, shown);

  for (const [index, step] of shownSteps.entries()) {
    arrive(seats, frame, step, current);

    if (index < shown - 1 || options?.completed === true) {
      complete(seats, frame, step);
      settleStep(seats, step);
    } else if (options?.landed === true) {
      settleStep(seats, step);
    }
  }

  const view: RoomView = {
    ...(newRound ? current : previous),
    choice: frame.choice,
    deckCount,
    discardCount:
      options?.reshuffled !== undefined ||
      shownSteps.some((step) => step.reshuffle !== undefined)
        ? 0
        : (newRound ? current : previous).discardCount,
    held: frame.held,
    phase: newRound ? "playing" : previous.phase,
    players: [...seats.values()].map(({ player, hand, bustCard }) => ({
      ...player,
      bustCard,
      hand,
    })),
    turnId: newRound ? null : previous.turnId,
  };

  return view;
};
