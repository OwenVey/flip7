import * as v from "valibot";

import { HELD_ACTION_KINDS, HIGHEST_NUMBER } from "./cards";
import { nonNegativeInteger, ofType } from "./schema";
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

const LogPlayerSchema = v.object(logPlayerFields);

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

export const GameEventSchema = v.variant("type", [
  ofType("joined", {
    player: LogPlayerSchema,
    /** What a player who joins mid-game waits for before they play. */
    waitsFor: v.nullable(v.picklist(["round", "game"])),
  }),
  ofType("botAdded", { player: LogPlayerSchema }),
  ofType("evicted", {
    how: v.picklist(["kicked", "left", "leftToWatch"]),
    player: LogPlayerSchema,
  }),
  v.variant("how", [
    ofType("hostChanged", {
      /** The room handed hosting over after the host went offline. */
      how: v.literal("auto"),
      player: LogPlayerSchema,
    }),
    ofType("hostChanged", {
      /** The former host who handed hosting over. */
      by: LogPlayerSchema,
      how: v.literal("given"),
      player: LogPlayerSchema,
    }),
  ]),
  ofType("targetScoreSet", {
    targetScore: RoomSettingsSchema.entries.targetScore,
  }),
  ofType("botSpeedSet", { botSpeed: RoomSettingsSchema.entries.botSpeed }),
  ofType("lockSet", { locked: RoomSettingsSchema.entries.locked }),
  ofType("gameAbandoned", {}),
  ofType("roundStarted", { dealer: OptionalLogPlayerSchema }),
  ofType("deckReshuffled", {}),
  ofType("outOfCards", {}),
  ofType("stayed", {
    by: MoverSchema,
    player: LogPlayerSchema,
    /** What the player's hand scored when they stayed. */
    points: nonNegativeInteger,
  }),
  ofType("movedForOffline", {
    by: OfflineMoverSchema,
    move: v.picklist(["hit", "choose"]),
    player: LogPlayerSchema,
  }),
  ofType("busted", { card: NumberCardValueSchema, player: LogPlayerSchema }),
  ofType("flipSeven", { player: LogPlayerSchema }),
  ofType("secondChanceKept", { player: LogPlayerSchema }),
  ofType("secondChanceUsed", {
    card: NumberCardValueSchema,
    player: LogPlayerSchema,
  }),
  ofType("secondChanceGiven", {
    by: OptionalLogPlayerSchema,
    target: LogPlayerSchema,
  }),
  ofType("secondChanceDiscarded", { player: LogPlayerSchema }),
  ofType("frozen", {
    by: OptionalLogPlayerSchema,
    /** What the target's hand scored when they were frozen. */
    points: nonNegativeInteger,
    target: LogPlayerSchema,
  }),
  ofType("flipThreeStarted", {
    by: OptionalLogPlayerSchema,
    target: LogPlayerSchema,
  }),
  ofType("actionAssigned", {
    by: OptionalLogPlayerSchema,
    card: HeldActionKindSchema,
    /** Null when the target has left the room. */
    target: OptionalLogPlayerSchema,
  }),
  ofType("heldActionsDiscarded", {
    cards: v.pipe(v.array(HeldActionKindSchema), v.nonEmpty()),
  }),
  ofType("actionDiscarded", {
    card: HeldActionKindSchema,
    /** Null when the target has left the room. */
    target: OptionalLogPlayerSchema,
  }),
  ofType("roundOver", {
    scores: LoggedScoresSchema,
    /** The score the leaders tied at when the round would otherwise have won the game. */
    tiedAt: v.nullable(nonNegativeInteger),
  }),
  ofType("gameWon", {
    player: LogPlayerSchema,
    points: nonNegativeInteger,
    scores: LoggedScoresSchema,
  }),
]);

/** A player as the log names them, with their name at the time. */
export type LogPlayer = v.InferOutput<typeof LogPlayerSchema>;

/** A player as the log names them now. */
export const named = ({ id, name }: LogPlayer) =>
  ({ id, name }) satisfies LogPlayer;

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
  const players = [
    "by" in event ? moverPlayer(event.by) : null,
    "player" in event ? event.player : null,
    "target" in event ? event.target : null,
    "dealer" in event ? event.dealer : null,
  ].filter((player) => player !== null);

  return players.filter(
    (player, index) =>
      players.findIndex((other) => other.id === player.id) === index
  );
};

/** Whether an event ends a round, settling what each player scored. */
export const settlesRound = (event: GameEvent) =>
  event.type === "roundOver" || event.type === "gameWon";
