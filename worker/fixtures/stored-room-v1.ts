import type { StoredRoom } from "../../src/game/stored-room";

/**
 * Frozen format-1 Room saved mid-round (round 2, Ana's turn). Never regenerate
 * this fixture when changing the schema; add a new fixture for the new format
 * and keep this one to test migrations.
 */
export const FIXTURE_SAVED_AT = 1_700_000_000_000;
export const FIXTURE_ANA_ID = "11111111-1111-4111-8111-111111111111";
export const FIXTURE_BEN_ID = "22222222-2222-4222-8222-222222222222";
export const FIXTURE_BOT_ID = "33333333-3333-4333-8333-333333333333";
export const FIXTURE_ANA_TOKEN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const FIXTURE_BEN_TOKEN = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const FIXTURE_ANA_LAST_REQUEST = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

export const storedRoomV1 = () =>
  ({
    botTurn: { at: FIXTURE_SAVED_AT + 500, playerId: FIXTURE_BOT_ID },
    broadcastSeqs: { dealHistory: 3, log: 2 },
    code: "ABCDE",
    format: 1,
    game: {
      actionQueue: [],
      assignment: null,
      atOpeningSlot: false,
      chatReactions: new Map([[2, new Map([[FIXTURE_ANA_ID, "👍"]])]]),
      choice: null,
      dealHistory: [
        {
          card: { id: 1, kind: "number", value: 4 },
          flip: null,
          outcome: "kept",
          playerId: FIXTURE_ANA_ID,
          seq: 1,
          type: "draw",
        },
        {
          card: { id: 2, kind: "number", value: 7 },
          flip: null,
          outcome: "kept",
          playerId: FIXTURE_BEN_ID,
          seq: 2,
          type: "draw",
        },
        {
          card: { id: 3, kind: "number", value: 3 },
          flip: null,
          outcome: "kept",
          playerId: FIXTURE_BOT_ID,
          seq: 3,
          type: "draw",
        },
      ],
      dealSeq: 3,
      dealerIndex: 0,
      deck: [
        { id: 11, kind: "number", value: 9 },
        { id: 10, kind: "number", value: 5 },
      ],
      discard: [{ id: 20, kind: "number", value: 12 }],
      drawSeq: 3,
      evictedCards: [],
      flipSequences: [],
      flipThreeTargetIds: [],
      games: 0,
      hostId: FIXTURE_ANA_ID,
      log: [
        {
          at: FIXTURE_SAVED_AT - 20_000,
          event: {
            player: { id: FIXTURE_BOT_ID, name: "Flipbot" },
            type: "botAdded",
          },
          game: 1,
          id: 1,
          round: 2,
        },
        {
          at: FIXTURE_SAVED_AT - 10_000,
          from: {
            avatar: 2,
            id: FIXTURE_BEN_ID,
            name: "Ben",
          },
          game: 1,
          id: 2,
          round: 2,
          text: "Good luck!",
        },
      ],
      logClearedAt: 0,
      logSeq: 2,
      openingSlots: [],
      outOfCards: false,
      phase: "playing",
      players: [
        {
          avatar: 1,
          bot: false,
          bustCard: null,
          connected: true,
          hand: [{ id: 1, kind: "number", value: 4 }],
          id: FIXTURE_ANA_ID,
          lastRound: {
            doubled: false,
            flipSeven: false,
            modifiers: 0,
            numbers: 18,
            total: 18,
          },
          name: "Ana",
          score: 18,
          status: "active",
        },
        {
          avatar: 2,
          bot: false,
          bustCard: null,
          connected: true,
          hand: [
            { id: 2, kind: "number", value: 7 },
            { id: 4, kind: "modifier", value: 2 },
          ],
          id: FIXTURE_BEN_ID,
          lastRound: {
            doubled: false,
            flipSeven: false,
            modifiers: 0,
            numbers: 14,
            total: 14,
          },
          name: "Ben",
          score: 14,
          status: "active",
        },
        {
          avatar: 3,
          bot: true,
          bustCard: null,
          connected: true,
          hand: [{ id: 3, kind: "number", value: 3 }],
          id: FIXTURE_BOT_ID,
          lastRound: {
            doubled: false,
            flipSeven: false,
            modifiers: 0,
            numbers: 9,
            total: 9,
          },
          name: "Flipbot",
          score: 9,
          status: "active",
        },
      ],
      round: 2,
      settings: {
        botSpeed: "normal",
        locked: false,
        targetScore: 200,
      },
      turnAnchor: 0,
      turnId: FIXTURE_ANA_ID,
      winner: null,
      winnerIds: [],
    },
    hostLeftAt: FIXTURE_SAVED_AT - 10_000,
    lastActiveAt: FIXTURE_SAVED_AT,
    lastRequests: { [FIXTURE_ANA_ID]: FIXTURE_ANA_LAST_REQUEST },
    stall: { playerId: FIXTURE_ANA_ID, since: FIXTURE_SAVED_AT - 3_600_000 },
    tokens: {
      [FIXTURE_ANA_ID]: FIXTURE_ANA_TOKEN,
      [FIXTURE_BEN_ID]: FIXTURE_BEN_TOKEN,
    },
  }) satisfies StoredRoom;
