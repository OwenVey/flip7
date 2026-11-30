import * as v from "valibot";

import { HELD_ACTION_KINDS, HIGHEST_NUMBER } from "./cards";
import { nonNegativeInteger } from "./schema";
import { RoomSettingsSchema } from "./settings";
import { NAME_TEXT_LIMIT } from "./text";

export const logPlayerFields = {
  id: v.pipe(v.string(), v.nonEmpty()),
  name: v.pipe(
    v.string(),
    v.nonEmpty(),
    v.maxGraphemes(NAME_TEXT_LIMIT.graphemes)
  ),
};

export const LogPlayerSchema = v.object(logPlayerFields);

const LoggedScoreSchema = v.object({
  ...logPlayerFields,
  points: nonNegativeInteger,
});

export const WinnerSchema = v.nullable(LoggedScoreSchema);

const OptionalLogPlayerSchema = v.nullable(LogPlayerSchema);
const LoggedScoresSchema = v.array(LoggedScoreSchema);
export const HeldActionKindSchema = v.picklist(HELD_ACTION_KINDS);

export const NumberCardValueSchema = v.pipe(
  nonNegativeInteger,
  v.maxValue(HIGHEST_NUMBER)
);

const OfflineMoverSchema = v.variant("kind", [
  v.object({ host: LogPlayerSchema, kind: v.literal("host") }),
  v.object({ kind: v.literal("game") }),
]);

const MoverSchema = v.variant("kind", [
  v.object({ kind: v.literal("player") }),
  ...OfflineMoverSchema.options,
]);

export const eventOf = <
  const T extends string,
  const E extends v.ObjectEntries,
>(
  type: T,
  entries: E
) => v.object({ ...entries, type: v.literal(type) });

export const GameEventSchema = v.variant("type", [
  eventOf("joined", {
    player: LogPlayerSchema,
    waitsFor: v.nullable(v.picklist(["round", "game"])),
  }),
  eventOf("botAdded", { player: LogPlayerSchema }),
  eventOf("evicted", {
    how: v.picklist(["kicked", "left", "leftToWatch"]),
    player: LogPlayerSchema,
  }),
  v.variant("how", [
    eventOf("hostChanged", {
      how: v.literal("auto"),
      player: LogPlayerSchema,
    }),
    eventOf("hostChanged", {
      by: LogPlayerSchema,
      how: v.literal("given"),
      player: LogPlayerSchema,
    }),
  ]),
  eventOf("targetScoreSet", {
    targetScore: RoomSettingsSchema.entries.targetScore,
  }),
  eventOf("botSpeedSet", { botSpeed: RoomSettingsSchema.entries.botSpeed }),
  eventOf("lockSet", { locked: RoomSettingsSchema.entries.locked }),
  eventOf("gameAbandoned", {}),
  eventOf("roundStarted", { dealer: OptionalLogPlayerSchema }),
  eventOf("deckReshuffled", {}),
  eventOf("outOfCards", {}),
  eventOf("stayed", {
    by: MoverSchema,
    player: LogPlayerSchema,
    points: nonNegativeInteger,
  }),
  eventOf("movedForOffline", {
    by: OfflineMoverSchema,
    move: v.picklist(["hit", "choose"]),
    player: LogPlayerSchema,
  }),
  eventOf("busted", { card: NumberCardValueSchema, player: LogPlayerSchema }),
  eventOf("flipSeven", { player: LogPlayerSchema }),
  eventOf("secondChanceKept", { player: LogPlayerSchema }),
  eventOf("secondChanceUsed", {
    card: NumberCardValueSchema,
    player: LogPlayerSchema,
  }),
  eventOf("secondChanceGiven", {
    by: OptionalLogPlayerSchema,
    target: LogPlayerSchema,
  }),
  eventOf("secondChanceDiscarded", { player: LogPlayerSchema }),
  eventOf("frozen", {
    by: OptionalLogPlayerSchema,
    points: nonNegativeInteger,
    target: LogPlayerSchema,
  }),
  eventOf("flipThreeStarted", {
    by: OptionalLogPlayerSchema,
    target: LogPlayerSchema,
  }),
  eventOf("actionAssigned", {
    by: OptionalLogPlayerSchema,
    card: HeldActionKindSchema,
    target: OptionalLogPlayerSchema,
  }),
  eventOf("heldActionsDiscarded", {
    cards: v.pipe(v.array(HeldActionKindSchema), v.nonEmpty()),
  }),
  eventOf("actionDiscarded", {
    card: HeldActionKindSchema,
    target: OptionalLogPlayerSchema,
  }),
  eventOf("roundOver", {
    scores: LoggedScoresSchema,
    tiedAt: v.nullable(nonNegativeInteger),
  }),
  eventOf("gameWon", {
    player: LogPlayerSchema,
    points: nonNegativeInteger,
    scores: LoggedScoresSchema,
  }),
]);

/** A player as the log names them, with their name at the time. */
export type LogPlayer = v.InferOutput<typeof LogPlayerSchema>;

/** A player's recorded score, at round end or when they win the game. */
export type LoggedScore = v.InferOutput<typeof LoggedScoreSchema>;

/** Who made a move for an offline player. */
export type OfflineMover = v.InferOutput<typeof OfflineMoverSchema>;

/** Who made a move: the player, or the host or the game for an offline player. */
export type Mover = v.InferOutput<typeof MoverSchema>;

/**
 * Something that happened in the room, as the facts the engine knew when it
 * happened. The Chat & Log decides how to word and show it.
 *
 * `by` is null when the player who played a card has left the room.
 */
export type GameEvent = v.InferOutput<typeof GameEventSchema>;

export type GameEventType = GameEvent["type"];

const moverPlayer = (by: Mover | LogPlayer | null) => {
  if (by === null || !("kind" in by)) {
    return by;
  }

  return by.kind === "host" ? by.host : null;
};

/** The players an event is about: whoever moved or played a card first, then whom it happened to. */
export const eventPlayers = (event: GameEvent) => {
  const named = [
    "by" in event ? moverPlayer(event.by) : null,
    "player" in event ? event.player : null,
    "target" in event ? event.target : null,
    "dealer" in event ? event.dealer : null,
  ].filter((player) => player !== null);

  return named.filter(
    (player, index) =>
      named.findIndex((other) => other.id === player.id) === index
  );
};

/** Whether an event ends a round, settling what each player scored. */
export const settlesRound = (event: GameEvent) =>
  event.type === "roundOver" || event.type === "gameWon";
