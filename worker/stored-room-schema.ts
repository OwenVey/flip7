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
  RoomCodeSchema,
} from "../src/game/protocol";
import { integer, nonNegativeInteger } from "../src/game/schema";
import { RoomSettingsSchema } from "../src/game/settings";
import type { StoredRoom } from "../src/game/stored-room";

const idList = v.array(v.string());
const nullableId = v.nullable(v.string());
const cards = v.array(CardSchema);

const QueuedActionSchema = v.object({
  card: HeldActionCardSchema,
  ownerId: v.string(),
  targetId: v.string(),
});

const GameStateSchema: v.GenericSchema<unknown, GameState> = v.object({
  actionQueue: v.array(QueuedActionSchema),
  assignment: v.nullable(
    v.object({
      assigned: v.array(QueuedActionSchema),
      cards: v.array(HeldActionCardSchema),
      chooserId: v.string(),
    })
  ),
  atOpeningSlot: v.boolean(),
  chatReactions: v.map(
    v.pipe(integer, v.minValue(1)),
    v.map(v.string(), ReactionEmojiSchema)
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
      targetId: v.string(),
    })
  ),
  flipThreeTargetIds: idList,
  games: nonNegativeInteger,
  hostId: nullableId,
  log: v.array(LogEntrySchema),
  logClearedAt: nonNegativeInteger,
  logSeq: nonNegativeInteger,
  openingSlots: idList,
  outOfCards: v.boolean(),
  phase: v.picklist(PHASES),
  players: v.array(PlayerSchema),
  round: nonNegativeInteger,
  settings: RoomSettingsSchema,
  turnAnchor: integer,
  turnId: nullableId,
  winner: WinnerSchema,
  winnerIds: idList,
});

export const StoredRoomSchema: v.GenericSchema<unknown, StoredRoom> = v.object({
  botTurn: v.nullable(
    v.object({ at: nonNegativeInteger, playerId: v.string() })
  ),
  broadcastSeqs: v.object({
    dealHistory: nonNegativeInteger,
    log: nonNegativeInteger,
  }),
  code: RoomCodeSchema,
  game: GameStateSchema,
  hostLeftAt: v.nullable(nonNegativeInteger),
  lastActiveAt: nonNegativeInteger,
  lastRequests: v.record(v.string(), v.string()),
  stall: v.nullable(
    v.object({ playerId: v.string(), since: nonNegativeInteger })
  ),
  tokens: v.record(v.string(), v.string()),
});
