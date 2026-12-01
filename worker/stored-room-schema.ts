import * as v from "valibot";

import { ReactionEmojiSchema } from "../src/game/chat-reactions";
import { PHASES } from "../src/game/engine";
import type { GameState } from "../src/game/engine";
import { WinnerSchema } from "../src/game/game-events";
import { LogEntrySchema } from "../src/game/game-log";
import {
  ActionCardSchema,
  CardSchema,
  ChoiceSchema,
  DealEventSchema,
  HeldActionCardSchema,
  PlayerSchema,
  RECEIPT_LIMIT,
  RoomCodeSchema,
} from "../src/game/protocol";
import {
  IdListSchema,
  IdSchema,
  integer,
  nonNegativeInteger,
  NullableIdSchema,
  RejoinTokenSchema,
  UuidSchema,
} from "../src/game/schema";
import { RoomSettingsSchema } from "../src/game/settings";
import { STORED_ROOM_FORMAT } from "../src/game/stored-room";
import type { StoredRoom } from "../src/game/stored-room";

const cards = v.array(CardSchema);

const QueuedActionSchema = v.object({
  card: HeldActionCardSchema,
  ownerId: IdSchema,
  targetId: IdSchema,
});

const GameStateSchema: v.GenericSchema<unknown, GameState> = v.object({
  actionQueue: v.array(QueuedActionSchema),
  assignment: v.nullable(
    v.object({
      assigned: v.array(QueuedActionSchema),
      cards: v.array(HeldActionCardSchema),
      chooserId: IdSchema,
    })
  ),
  atOpeningSlot: v.boolean(),
  chatReactions: v.map(
    v.pipe(integer, v.minValue(1)),
    // oxlint-disable-next-line unicorn/no-array-method-this-argument -- valibot map schema, not Array#map.
    v.map(IdSchema, ReactionEmojiSchema)
  ),
  choice: ChoiceSchema,
  dealHistory: v.array(DealEventSchema),
  dealSeq: nonNegativeInteger,
  dealerIndex: integer,
  deck: cards,
  discard: cards,
  drawSeq: nonNegativeInteger,
  evictedCards: cards,
  flipSequences: v.array(
    v.object({
      card: ActionCardSchema,
      deferred: v.array(HeldActionCardSchema),
      remaining: nonNegativeInteger,
      targetId: IdSchema,
    })
  ),
  flipThreeTargetIds: IdListSchema,
  games: nonNegativeInteger,
  hostId: NullableIdSchema,
  log: v.array(LogEntrySchema),
  logClearedAt: nonNegativeInteger,
  logSeq: nonNegativeInteger,
  moveSeq: nonNegativeInteger,
  openingSlots: IdListSchema,
  outOfCards: v.boolean(),
  phase: v.picklist(PHASES),
  players: v.array(PlayerSchema),
  round: nonNegativeInteger,
  settings: RoomSettingsSchema,
  turnAnchor: integer,
  turnId: NullableIdSchema,
  winner: WinnerSchema,
  winnerIds: IdListSchema,
});

export const StoredRoomSchema = v.object({
  botTurn: v.nullable(v.object({ at: nonNegativeInteger, playerId: IdSchema })),
  broadcastSeqs: v.object({
    dealHistory: nonNegativeInteger,
    log: nonNegativeInteger,
  }),
  code: RoomCodeSchema,
  format: v.literal(STORED_ROOM_FORMAT),
  game: GameStateSchema,
  hostLeftAt: v.nullable(nonNegativeInteger),
  lastActiveAt: nonNegativeInteger,
  receipts: v.record(
    IdSchema,
    v.pipe(v.array(UuidSchema), v.maxLength(RECEIPT_LIMIT))
  ),
  stall: v.nullable(
    v.object({ playerId: IdSchema, since: nonNegativeInteger })
  ),
  tokens: v.record(IdSchema, RejoinTokenSchema),
}) satisfies v.GenericSchema<unknown, StoredRoom>;
