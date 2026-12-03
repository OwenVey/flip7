import { calculateRoundScore, isActionCard, isHeldActionCard } from "./cards";
import type { ActionCard, Card, HeldActionCard, Random } from "./cards";
import { recordDeal } from "./deal-events";
import type {
  ActionDisposition,
  ActionResult,
  DrawEvent,
  DrawResult,
} from "./deal-events";
import type { GameState } from "./engine";
import { GameError } from "./game-error";
import { named } from "./game-events";
import type { LogPlayer } from "./game-events";
import { recordGameEvent } from "./game-log";
import type { Player } from "./player";
import { drawCard, placeNumberOrModifier } from "./round-cards";

export const FLIP_THREE_COUNT = 3;

export interface ActionCardChoice {
  chooserId: string;
  card: ActionCard;
  options: string[];
}

export interface HeldCard {
  card: ActionCard;
  ownerId: string;
}

interface FlipThreeSequence {
  /** The Flip Three card being resolved. It goes to the discard pile once its draws end. */
  card: ActionCard;
  targetId: string;
  remaining: number;
  deferred: HeldActionCard[];
}

interface QueuedAction {
  ownerId: string;
  card: HeldActionCard;
  targetId: string;
}

/**
 * The Freeze and Flip Three cards a finished Flip Three set aside. Its target
 * assigns every one, in reveal order, before any of them takes effect.
 */
interface DeferredAssignment {
  chooserId: string;
  cards: HeldActionCard[];
  assigned: QueuedAction[];
}

export interface ActionCardState {
  actionQueue: QueuedAction[];
  assignment: DeferredAssignment | null;
  choice: ActionCardChoice | null;
  flipSequences: FlipThreeSequence[];
}

const recordAction = (state: GameState, disposition: ActionDisposition) => {
  recordDeal(state, { ...disposition, type: "action" });
};

const findPlayer = (state: GameState, playerId: string) =>
  state.players.find((player) => player.id === playerId);

const logPlayer = (player: LogPlayer | undefined) =>
  player === undefined ? null : named(player);

const discardAction = (
  state: GameState,
  card: ActionCard,
  playerId: string,
  source: ActionDisposition["source"]
) => {
  state.discard.push(card);
  recordAction(state, { card, result: { kind: "discard", playerId }, source });
};

const discardAssignment = (
  state: GameState,
  assignment: DeferredAssignment
) => {
  for (const card of assignment.cards) {
    discardAction(state, card, assignment.chooserId, "held");
  }

  for (const { card, targetId } of assignment.assigned) {
    discardAction(state, card, targetId, "held");
  }

  state.assignment = null;
};

export const initialActionCards = () =>
  ({
    actionQueue: [],
    assignment: null,
    choice: null,
    flipSequences: [],
  }) satisfies ActionCardState;

export const discardActionCards = (state: GameState) => {
  for (const sequence of state.flipSequences) {
    state.discard.push(sequence.card);

    for (const card of sequence.deferred) {
      discardAction(state, card, sequence.targetId, "held");
    }
  }

  for (const { card, targetId } of state.actionQueue) {
    discardAction(state, card, targetId, "held");
  }

  if (state.assignment) {
    discardAssignment(state, state.assignment);
  } else if (state.choice) {
    discardAction(state, state.choice.card, state.choice.chooserId, "choice");
  }

  Object.assign(state, initialActionCards());
};

const startFlipThree = (
  state: ActionCardState,
  targetId: string,
  card: ActionCard
) => {
  state.flipSequences.push({
    card,
    deferred: [],
    remaining: FLIP_THREE_COUNT,
    targetId,
  });
};

const applyAction = (
  state: GameState,
  owner: LogPlayer | null,
  card: ActionCard,
  target: Player
) => {
  const by = owner && named(owner);
  const parties = { byId: by?.id ?? null, playerId: target.id };

  if (card.kind === "freeze") {
    target.hand.push(card);
    target.status = "frozen";
    recordGameEvent(state, {
      by,
      points: calculateRoundScore(target.hand).total,
      target: named(target),
      type: "frozen",
    });

    return { ...parties, kind: "freeze" } satisfies ActionResult;
  }

  if (card.kind === "flipThree") {
    startFlipThree(state, target.id, card);
    recordGameEvent(state, {
      by,
      target: named(target),
      type: "flipThreeStarted",
    });

    return { ...parties, kind: "flipThree" } satisfies ActionResult;
  }

  target.hand.push(card);
  recordGameEvent(state, {
    by,
    target: named(target),
    type: "secondChanceGiven",
  });

  return { ...parties, kind: "gift" } satisfies ActionResult;
};

const hasSecondChance = (player: Player) =>
  player.hand.some((card) => card.kind === "secondChance");

const actionTargets = (state: GameState, ownerId: string, card: ActionCard) =>
  state.players.filter(
    (player) =>
      player.status === "active" &&
      (card.kind !== "secondChance" ||
        (player.id !== ownerId && !hasSecondChance(player)))
  );

const startAction = (state: GameState, owner: Player, card: ActionCard) => {
  if (card.kind === "secondChance" && !hasSecondChance(owner)) {
    owner.hand.push(card);
    recordGameEvent(state, { player: named(owner), type: "secondChanceKept" });

    return { kind: "kept" } satisfies DrawResult;
  }

  const targets = actionTargets(state, owner.id, card);
  const [first] = targets;

  if (!first) {
    if (card.kind === "secondChance") {
      recordGameEvent(state, {
        player: named(owner),
        type: "secondChanceDiscarded",
      });
    }

    state.discard.push(card);

    return { kind: "discard", playerId: owner.id } satisfies DrawResult;
  }

  if (targets.length === 1) {
    return applyAction(state, owner, card, first);
  }

  state.choice = {
    card,
    chooserId: owner.id,
    options: targets.map(({ id }) => id),
  };

  return { kind: "choice" } satisfies DrawResult;
};

const placeDealtCard = (state: GameState, player: Player, card: Card) =>
  isActionCard(card)
    ? startAction(state, player, card)
    : placeNumberOrModifier(state, player, card);

interface RevealContext {
  hit?: boolean;
  sequence?: FlipThreeSequence;
}

const revealCard = (
  state: GameState,
  player: Player,
  card: Card,
  { hit = false, sequence }: RevealContext = {}
) => {
  let flip: DrawEvent["flip"] = null;
  let result: DrawResult;

  if (sequence) {
    sequence.remaining -= 1;
    flip = {
      index: FLIP_THREE_COUNT - sequence.remaining,
      total: FLIP_THREE_COUNT,
    };
  }

  if (sequence && isHeldActionCard(card)) {
    sequence.deferred.push(card);
    result = { kind: "held" };
  } else {
    result = placeDealtCard(state, player, card);
  }

  if (sequence && !state.flipThreeTargetIds.includes(player.id)) {
    state.flipThreeTargetIds = [...state.flipThreeTargetIds, player.id];
  }

  recordDeal(state, {
    card,
    flip,
    ...(hit && { hit: true }),
    playerId: player.id,
    result,
    type: "draw",
  });
};

/**
 * Draws and resolves one card for an opening deal or a Hit, sharing
 * `revealCard` with Flip Three forced draws.
 */
export const dealCard = (
  state: GameState,
  player: Player,
  random: Random,
  { hit = false }: { hit?: boolean } = {}
) => {
  const card = drawCard(state, random);

  if (card) {
    revealCard(state, player, card, { hit });
  }
};

const finishFlipThree = (state: GameState, sequence: FlipThreeSequence) => {
  if (sequence.deferred.length === 0) {
    return;
  }

  const target = findPlayer(state, sequence.targetId);

  if (target?.status !== "active") {
    for (const card of sequence.deferred) {
      discardAction(state, card, sequence.targetId, "held");
    }

    recordGameEvent(state, {
      cards: sequence.deferred.map((card) => card.kind),
      type: "heldActionsDiscarded",
    });

    return;
  }

  state.assignment = {
    assigned: [],
    cards: [...sequence.deferred],
    chooserId: target.id,
  };
};

const assignDeferred = (
  state: GameState,
  assignment: DeferredAssignment,
  targetId: string
) => {
  const card = assignment.cards.shift();
  const chooser = findPlayer(state, assignment.chooserId);
  const target = findPlayer(state, targetId);

  if (!card) {
    return;
  }

  assignment.assigned.push({ card, ownerId: assignment.chooserId, targetId });
  recordAction(state, {
    card,
    result: { kind: "assigned", playerId: targetId },
    source: "held",
  });
  recordGameEvent(state, {
    by: logPlayer(chooser),
    card: card.kind,
    target: logPlayer(target),
    type: "actionAssigned",
  });
};

const stepAssignment = (state: GameState) => {
  const { assignment } = state;

  if (!assignment) {
    return false;
  }

  const [card] = assignment.cards;

  if (card === undefined) {
    state.actionQueue = [...state.actionQueue, ...assignment.assigned];
    state.assignment = null;

    return true;
  }

  const targets = actionTargets(state, assignment.chooserId, card);
  const [first] = targets;

  if (!first) {
    discardAssignment(state, assignment);
  } else if (targets.length === 1) {
    assignDeferred(state, assignment, first.id);
  } else {
    state.choice = {
      card,
      chooserId: assignment.chooserId,
      options: targets.map(({ id }) => id),
    };
  }

  return true;
};

const stepFlipThree = (state: GameState, random: Random) => {
  const sequence = state.flipSequences.at(-1);

  if (!sequence) {
    return false;
  }

  const target = findPlayer(state, sequence.targetId);

  if (sequence.remaining === 0 || target?.status !== "active") {
    state.flipSequences.pop();
    state.discard.push(sequence.card);

    finishFlipThree(state, sequence);

    return true;
  }

  const card = drawCard(state, random);

  if (!card) {
    sequence.remaining = 0;

    return true;
  }

  revealCard(state, target, card, { sequence });

  return true;
};

const stepActionQueue = (state: GameState) => {
  const queued = state.actionQueue.shift();

  if (!queued) {
    return false;
  }

  const owner = findPlayer(state, queued.ownerId);

  const target = findPlayer(state, queued.targetId);

  if (target?.status !== "active") {
    discardAction(state, queued.card, queued.targetId, "held");
    recordGameEvent(state, {
      card: queued.card.kind,
      target: logPlayer(target),
      type: "actionDiscarded",
    });

    return true;
  }

  recordAction(state, {
    card: queued.card,
    result: applyAction(state, logPlayer(owner), queued.card, target),
    source: "held",
  });

  return true;
};

export const chooseActionCard = (state: GameState, targetId: string) => {
  const { assignment, choice } = state;
  state.choice = null;

  if (!choice) {
    return;
  }

  if (assignment?.cards[0]?.id === choice.card.id) {
    assignDeferred(state, assignment, targetId);

    return;
  }

  const target = findPlayer(state, targetId);

  if (!target) {
    throw new GameError("That player isn't in this room.");
  }

  recordAction(state, {
    card: choice.card,
    result: applyAction(
      state,
      logPlayer(findPlayer(state, choice.chooserId)),
      choice.card,
      target
    ),
    source: "choice",
  });
};

export const advanceActionCards = (state: GameState, random: Random) =>
  stepFlipThree(state, random) ||
  stepAssignment(state) ||
  stepActionQueue(state);

export const evictFromActionCards = (state: GameState, playerId: string) => {
  const { assignment, choice } = state;

  if (assignment?.chooserId === playerId) {
    discardAssignment(state, assignment);
    state.choice = null;
  } else if (assignment) {
    state.choice = null;
  } else if (choice?.chooserId === playerId) {
    discardAction(state, choice.card, choice.chooserId, "choice");
    state.choice = null;
  } else if (choice) {
    choice.options = choice.options.filter((id) => id !== playerId);

    if (choice.options.length === 0) {
      discardAction(state, choice.card, choice.chooserId, "choice");
      state.choice = null;
    }
  }
};

const heldCards = (state: ActionCardState) => {
  const { assignment } = state;

  const held: HeldCard[] = state.flipSequences.flatMap((sequence) =>
    sequence.deferred.map((card) => ({ card, ownerId: sequence.targetId }))
  );

  if (assignment) {
    for (const card of assignment.cards) {
      if (card.id !== state.choice?.card.id) {
        held.push({ card, ownerId: assignment.chooserId });
      }
    }

    for (const { card, targetId } of assignment.assigned) {
      held.push({ card, ownerId: targetId });
    }
  }

  for (const { card, targetId } of state.actionQueue) {
    held.push({ card, ownerId: targetId });
  }

  return held;
};

export const projectActionCards = (state: ActionCardState) => ({
  choice: state.choice,
  flips: state.flipSequences.map(({ remaining, targetId }) => ({
    remaining,
    targetId,
  })),
  held: heldCards(state),
});
