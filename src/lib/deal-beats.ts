import type { DealEvent, DrawResult } from "../game/deal-events";
import type { GameEvent } from "../game/game-events";
import { availableMoves } from "../game/moves";
import { roundStarted } from "../game/protocol";
import type { RoomView } from "../game/protocol";
import { newDealEvents, planDeal } from "./deal-plan";
import type { DealStep } from "./deal-plan";
import { readRoomFeedback } from "./room-cues";
import type { GameCue, RoomCue } from "./room-cues";

/** A key result Deal playback holds on the table before play moves on. */
export type PlaybackMoment =
  | { kind: "reshuffle" }
  | { kind: "flipSeven"; playerId: string }
  | { kind: "bust"; playerId: string }
  | { kind: "freeze"; playerId: string; byId: string | null }
  | { kind: "stay"; playerId: string; points: number }
  | { kind: "saved"; playerId: string }
  | { kind: "secondChanceGiven"; playerId: string }
  | { kind: "outOfCards" };

/** Outcomes at the viewer's seat that Deal playback reports as a vibration. */
export type HapticOutcome =
  | "bust"
  | "celebrate"
  | "flipThree"
  | "freeze"
  | "saved";

/** A moment to show, the sound it plays and how long it holds. */
export interface MomentSettle {
  cue: RoomCue | null;
  duration: number;
  moment: PlaybackMoment;
}

/** One dealt card and everything that happens around it. */
export interface CardBeat {
  step: DealStep;
  /**
   * The Flip Three opens on this card: show the lead-in before it flies, with
   * this sound, unless playback is behind and plays the sound with the flight.
   */
  leadIn: { cue: RoomCue | null } | null;
  /** Felt as the Flip Three opens, at the lead-in or else as the card flies. */
  flipHaptic: HapticOutcome | null;
  /** Felt as the card lands at the viewer's seat. */
  landHaptic: HapticOutcome | null;
  /** Played as the card lands. A saved card adds the Second Chance sound once it holds. */
  landCue: "flipThree" | "reveal";
  /** A bust or freeze in the middle of the batch, held before the next card. */
  settle: MomentSettle | null;
}

/** The sounds played and the vibration felt as one beat shows. */
export interface BeatFeedback {
  cues: RoomCue[];
  /** For the viewer; playback drops it when the update didn't arrive live. */
  haptic: HapticOutcome | null;
}

/** The moment held after the last card, before the room settles. */
export interface SettleBeat extends BeatFeedback {
  moment: PlaybackMoment;
  duration: number;
}

/** Everything Deal playback shows for one Room update, in order. */
export interface DealBeats {
  newRound: boolean;
  cards: CardBeat[];
  /** The moment held after the last card, or null to go straight to the room. */
  settle: SettleBeat | null;
  /** As the room settles: after the trailing moment, or straight after the cards. */
  end: BeatFeedback;
  /** Someone else is choosing who gets a dealt action card, so the table holds on it. */
  holdsOtherChoice: boolean;
}

const FLIP_SEVEN_SETTLE_MS = 1400;
const BUST_SETTLE_MS = 640;
const FREEZE_SETTLE_MS = 520;
export const SAVE_SETTLE_MS = 450;
const STAY_SETTLE_MS = 460;
const GIFT_SETTLE_MS = 320;
const OUT_OF_CARDS_SETTLE_MS = 500;

const RESULT_CUE = {
  assigned: "special",
  bust: "bust",
  choice: null,
  discard: null,
  flipSeven: "flipSeven",
  flipThree: "flipThree",
  freeze: "freeze",
  gift: "special",
  held: null,
  kept: null,
  saved: "secondChance",
} as const satisfies Record<DrawResult["kind"] | "assigned", GameCue | null>;

const dealCues = (events: DealEvent[]) => {
  const cues = new Set<GameCue>();

  for (const event of events) {
    if (event.type === "reshuffle") {
      cues.add("shuffle");
    } else if (
      event.type === "draw" &&
      event.card.kind === "secondChance" &&
      event.result.kind === "kept"
    ) {
      cues.add("special");
    } else if (event.type !== "outOfCards") {
      const cue = RESULT_CUE[event.result.kind];

      if (cue) {
        cues.add(cue);
      }
    }
  }

  return cues;
};

const bustSettle = (playerId: string) =>
  ({
    cue: "bust",
    duration: BUST_SETTLE_MS,
    moment: { kind: "bust", playerId },
  }) satisfies MomentSettle;

const freezeSettle = (playerId: string, byId: string | null) =>
  ({
    cue: "freeze",
    duration: FREEZE_SETTLE_MS,
    moment: { byId, kind: "freeze", playerId },
  }) satisfies MomentSettle;

const stepSettle = (step: DealStep) => {
  if (step.to.kind === "bust") {
    return bustSettle(step.to.playerId);
  }

  if (step.effect?.kind === "freeze" && step.to.kind !== "choice") {
    return freezeSettle(step.to.playerId, step.effect.byId);
  }

  return null;
};

const trailingSettle = (
  history: DealEvent[],
  events: GameEvent[],
  steps: DealStep[],
  current: RoomView
) => {
  const flipSeven = history.findLast(
    (event) => event.type === "draw" && event.result.kind === "flipSeven"
  );

  if (flipSeven?.type === "draw" && steps.length > 0) {
    return {
      cue: "flipSeven",
      duration: FLIP_SEVEN_SETTLE_MS,
      moment: { kind: "flipSeven", playerId: flipSeven.playerId },
    } satisfies MomentSettle;
  }

  const last = steps.at(-1);
  const outcome = last && stepSettle(last);

  if (outcome) {
    return outcome;
  }

  const stayed = events.findLast((event) => event.type === "stayed");

  if (stayed) {
    return {
      cue: "bank",
      duration: STAY_SETTLE_MS,
      moment: {
        kind: "stay",
        playerId: stayed.player.id,
        points: stayed.points,
      },
    } satisfies MomentSettle;
  }

  const gifted = steps.findLast((step) => step.effect?.kind === "gift");

  if (gifted?.to.kind === "hand") {
    return {
      cue: null,
      duration: GIFT_SETTLE_MS,
      moment: { kind: "secondChanceGiven", playerId: gifted.to.playerId },
    } satisfies MomentSettle;
  }

  const emptied = history.some((event) => event.type === "outOfCards");

  if (
    emptied &&
    (current.phase === "roundOver" || current.phase === "gameOver")
  ) {
    return {
      cue: current.phase === "roundOver" ? "round" : null,
      duration: OUT_OF_CARDS_SETTLE_MS,
      moment: { kind: "outOfCards" },
    } satisfies MomentSettle;
  }

  return null;
};

const landedHaptic = (step: DealStep, playerId: string | null) => {
  const { to } = step;

  if (to.kind !== "choice" && to.playerId === playerId) {
    if (to.kind === "bust") {
      return "bust";
    }

    if (to.kind === "discard" && step.partnerId !== null) {
      return "saved";
    }

    if (step.effect?.kind === "freeze") {
      return "freeze";
    }
  }

  return null;
};

const settledHaptic = (
  previous: RoomView,
  current: RoomView,
  playerId: string,
  steps: DealStep[]
) => {
  const before = previous.players.find(({ id }) => id === playerId);
  const player = current.players.find(({ id }) => id === playerId);
  const priorStatus = roundStarted(previous, current) ? null : before?.status;

  if (
    (current.phase === "gameOver" &&
      previous.phase !== "gameOver" &&
      current.winnerIds.includes(playerId)) ||
    (player?.status === "flipSeven" && priorStatus !== "flipSeven")
  ) {
    return "celebrate";
  }

  const froze = player?.status === "frozen" && priorStatus !== "frozen";

  if (steps.length > 0) {
    return froze &&
      !steps.some((step) => landedHaptic(step, playerId) === "freeze")
      ? "freeze"
      : null;
  }

  const draws = current.dealHistory.flatMap((event) =>
    event.type === "draw" &&
    event.seq > previous.dealSeq &&
    event.playerId === playerId
      ? [event]
      : []
  );

  if (draws.some((event) => event.result.kind === "bust")) {
    return "bust";
  }

  if (draws.some((event) => event.result.kind === "saved")) {
    return "saved";
  }

  if (froze) {
    return "freeze";
  }

  return draws.some(({ flip }) => flip?.index === 1) ? "flipThree" : null;
};

const cardBeat = (
  step: DealStep,
  previous: DealStep | undefined,
  hasNext: boolean,
  viewerId: string | null
) => {
  const firstFlip = step.flip?.index === 1;

  return {
    flipHaptic: firstFlip && step.drawerId === viewerId ? "flipThree" : null,
    landCue: step.to.kind === "played" ? "flipThree" : "reveal",
    landHaptic: landedHaptic(step, viewerId),
    leadIn:
      firstFlip && previous?.to.kind !== "played" ? { cue: "flipThree" } : null,
    settle: hasNext ? stepSettle(step) : null,
    step,
  } satisfies CardBeat;
};

const cueStaged = (cue: RoomCue, cards: CardBeat[]) =>
  cards.some(
    ({ landCue, leadIn, settle, step }) =>
      cue === landCue ||
      cue === leadIn?.cue ||
      cue === settle?.cue ||
      cue === "deal" ||
      (cue === "shuffle" && step.reshuffle !== undefined) ||
      (cue === "secondChance" && step.partnerId !== null)
  );

const celebratesAtEnd = (
  settle: MomentSettle,
  finale: "win" | "lose" | null,
  outcome: HapticOutcome | null,
  viewerId: string | null
) =>
  finale !== null &&
  outcome === "celebrate" &&
  !(settle.moment.kind === "flipSeven" && settle.moment.playerId === viewerId);

const endFeedback = ({
  cues,
  finale,
  outcome,
  settle,
  viewerId,
}: {
  cues: RoomCue[];
  finale: "win" | "lose" | null;
  outcome: HapticOutcome | null;
  settle: MomentSettle | null;
  viewerId: string | null;
}) => {
  if (settle === null) {
    return { cues, haptic: outcome } satisfies BeatFeedback;
  }

  return {
    cues: finale ? [finale] : [],
    haptic: celebratesAtEnd(settle, finale, outcome, viewerId) ? outcome : null,
  } satisfies BeatFeedback;
};

/**
 * Reads one Room update into what Deal playback shows the viewer, in order:
 * each dealt card with its sounds, vibrations and any moment it settles, then
 * the moment that holds after the last card and the sounds as the room
 * settles. A sound plays once for each event that calls for it, whether a
 * card plays it as it lands or the room plays it at the end. With `animate`
 * off no cards fly, so the room's sounds all play as it settles. Vibrations
 * are for `viewerId`; playback drops them when the update didn't arrive live.
 * A game the viewer wins celebrates as the room settles, unless the trailing
 * moment is their own Flip 7, which celebrates it there.
 */
export const readTransition = (
  previous: RoomView,
  current: RoomView,
  viewerId: string | null,
  animate: boolean
) => {
  const history = newDealEvents(previous, current);
  const steps = animate ? planDeal(previous, current, history) : [];
  const dealEvents = history ?? [];

  const { chat, finale, nonDealEvents, table } = readRoomFeedback(
    previous,
    current,
    viewerId,
    dealCues(dealEvents)
  );

  const cards = steps.map((step, index) =>
    cardBeat(step, steps[index - 1], index < steps.length - 1, viewerId)
  );

  const settle = animate
    ? trailingSettle(dealEvents, nonDealEvents, steps, current)
    : null;

  const tableSound = finale ?? table;

  const endCue =
    tableSound !== null && !cueStaged(tableSound, cards) ? tableSound : null;

  const outcome =
    viewerId === null
      ? null
      : settledHaptic(previous, current, viewerId, steps);

  const beats: DealBeats = {
    cards,
    end: endFeedback({
      cues: [endCue, chat].filter((cue) => cue !== null),
      finale,
      outcome,
      settle,
      viewerId,
    }),
    holdsOtherChoice:
      animate &&
      current.choice !== null &&
      steps.some((step) => step.to.kind === "choice") &&
      availableMoves(current, viewerId).choice === null,
    newRound: roundStarted(previous, current),
    settle: settle && {
      cues: [...(settle.cue ? [settle.cue] : []), ...(chat ? [chat] : [])],
      duration: settle.duration,
      haptic: celebratesAtEnd(settle, finale, outcome, viewerId)
        ? null
        : outcome,
      moment: settle.moment,
    },
  };

  return beats;
};
