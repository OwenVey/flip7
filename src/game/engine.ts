import {
  advanceActionCards,
  chooseActionCard,
  discardActionCards,
  evictFromActionCards,
  initialActionCards,
  dealCard,
} from "./action-card-resolution";
import type { ActionCardState } from "./action-card-resolution";
import { decideBotMove } from "./bot";
import { buildDeck, calculateRoundScore, shuffle } from "./cards";
import type { Card, Random, RoundScore } from "./cards";
import type { ReactionEmoji } from "./chat-reactions";
import type { DealEvent } from "./deal-events";
import { GameError } from "./game-error";
import { named } from "./game-events";
import type {
  GameEvent,
  LoggedScore,
  Mover,
  OfflineMover,
} from "./game-events";
import {
  appendChat,
  clearGameLog,
  initialGameLog,
  recordGameEvent,
  removeChatReactions,
  setChatReaction,
} from "./game-log";
import type { GameLogState } from "./game-log";
import {
  MAX_PLAYERS,
  MIN_PLAYERS,
  awaitedMove,
  nextHost,
  nextOnlineHost,
  rejectMove,
  rejectStaleMove,
  sameAwaitedMove,
  waitingOn,
} from "./moves";
import type { Move, PlayMove, SequencedMove } from "./moves";
import { nameKey, sameName } from "./names";
import type { Player, RoundStatus } from "./player";
import { DEFAULT_SETTINGS } from "./settings";
import type { RoomSettings } from "./settings";

export { MAX_PLAYERS } from "./moves";

export { FLIP_THREE_COUNT } from "./action-card-resolution";

export type { ActionCardChoice, HeldCard } from "./action-card-resolution";

export { GameError } from "./game-error";

export { named } from "./game-events";

export type { Player, RoundStatus } from "./player";

export { DEAL_HISTORY_LIMIT } from "./deal-events";

export const PHASES = ["lobby", "playing", "roundOver", "gameOver"] as const;

export type Phase = (typeof PHASES)[number];

interface RoundState extends ActionCardState {
  turnId: string | null;
  openingSlots: string[];
  flipThreeTargetIds: string[];
  atOpeningSlot: boolean;
  outOfCards: boolean;
}

export interface GameState extends RoundState, GameLogState {
  phase: Phase;
  hostId: string | null;
  players: Player[];
  deck: Card[];
  discard: Card[];
  /** Table cards from evicted players, held until round cleanup. */
  evictedCards: Card[];
  round: number;
  /** Games started in this room. */
  games: number;
  dealerIndex: number;
  turnAnchor: number;
  winnerIds: string[];
  winner: LoggedScore | null;
  /** Counts cards drawn for the life of the room. */
  drawSeq: number;
  /** The newest Deal playback event's sequence, never reset. */
  dealSeq: number;
  /** Recent Deal events in execution order. */
  dealHistory: DealEvent[];
  /** How the host set up the room. */
  settings: RoomSettings;
  /**
   * The Move sequence: moves on whenever the Move the table waits on is made
   * or replaced, so a command names the Move it was meant for.
   */
  moveSeq: number;
}

const initialRoundProgress = () => ({
  atOpeningSlot: false,
  flipThreeTargetIds: [],
  openingSlots: [],
  outOfCards: false,
  turnId: null,
});

const initialRound = () =>
  ({
    ...initialActionCards(),
    ...initialRoundProgress(),
  }) satisfies RoundState;

export const createGame = () => {
  const state: GameState = {
    ...initialRound(),
    ...initialGameLog(),
    dealerIndex: -1,
    deck: [],
    discard: [],
    dealHistory: [],
    dealSeq: 0,
    drawSeq: 0,
    evictedCards: [],
    games: 0,
    hostId: null,
    moveSeq: 0,
    phase: "lobby",
    players: [],
    round: 0,
    settings: { ...DEFAULT_SETTINGS },
    turnAnchor: 0,
    winner: null,
    winnerIds: [],
  };

  return state;
};

export const findPlayer = (state: GameState, id: string) =>
  state.players.find((player) => player.id === id);

const getPlayer = (state: GameState, id: string) => {
  const player = findPlayer(state, id);

  if (player === undefined) {
    throw new GameError("That player isn't in this room.");
  }

  return player;
};

export const chat = (state: GameState, playerId: string, raw: string) => {
  appendChat(state, getPlayer(state, playerId), raw);
};

export const reactToChat = (
  state: GameState,
  playerId: string,
  messageId: number,
  emoji: ReactionEmoji | null
) => {
  getPlayer(state, playerId);
  setChatReaction(state, playerId, messageId, emoji);
};

const isActive = (state: GameState, id: string) =>
  findPlayer(state, id)?.status === "active";

const activePlayers = (state: GameState) =>
  state.players.filter((player) => player.status === "active");

const clearTable = (cards: Card[], player: Player) => {
  cards.push(...player.hand);

  if (player.bustCard) {
    cards.push(player.bustCard);
  }

  player.hand = [];
  player.bustCard = null;
};

const clearRoundTable = (state: GameState, status: RoundStatus) => {
  state.discard.push(...state.evictedCards);
  state.evictedCards = [];

  for (const player of state.players) {
    clearTable(state.discard, player);
    player.status = status;
  }
};

const nextActiveAfter = (state: GameState, index: number) => {
  const count = state.players.length;

  for (let step = 1; step <= count; step += 1) {
    const candidate = state.players[(index + step) % count];

    if (candidate?.status === "active") {
      return candidate;
    }
  }

  return null;
};

const roundIsOver = (state: GameState) =>
  state.outOfCards ||
  state.players.some((player) => player.status === "flipSeven") ||
  activePlayers(state).length === 0;

const closeRound = (state: GameState) => {
  discardActionCards(state);
  Object.assign(state, initialRoundProgress());
};

const finishRound = (state: GameState) => {
  closeRound(state);

  for (const player of state.players) {
    if (player.status === "out") {
      player.lastRound = null;
      continue;
    }

    const score: RoundScore =
      player.status === "busted"
        ? {
            doubled: false,
            flipSeven: false,
            modifiers: 0,
            numbers: 0,
            total: 0,
          }
        : calculateRoundScore(player.hand);

    player.lastRound = score;
    player.score += score.total;
  }

  const scores = state.players.flatMap((player) =>
    player.lastRound === null
      ? []
      : [{ id: player.id, name: player.name, points: player.lastRound.total }]
  );

  const best = Math.max(...state.players.map((player) => player.score));
  const leaders = state.players.filter((player) => player.score === best);
  const [winner] = leaders;
  const { targetScore } = state.settings;

  if (best >= targetScore && leaders.length === 1 && winner !== undefined) {
    state.phase = "gameOver";
    state.winnerIds = [winner.id];
    state.winner = { ...named(winner), points: best };
    recordGameEvent(state, {
      player: named(winner),
      points: best,
      scores,
      type: "gameWon",
    });

    return;
  }

  state.phase = "roundOver";
  recordGameEvent(state, {
    scores,
    tiedAt: best >= targetScore ? best : null,
    type: "roundOver",
  });
};

const stepDeal = (state: GameState, random: Random) => {
  const id = state.openingSlots.shift();

  if (id === undefined) {
    return false;
  }

  const player = findPlayer(state, id);

  if (player?.status !== "active") {
    return true;
  }

  if (state.flipThreeTargetIds.includes(player.id)) {
    state.turnId = player.id;
    state.atOpeningSlot = true;

    return true;
  }

  dealCard(state, player, random);

  return true;
};

const advance = (state: GameState, random: Random) => {
  while (state.phase === "playing" && !state.choice) {
    if (roundIsOver(state)) {
      finishRound(state);

      return;
    }

    if (advanceActionCards(state, random)) {
      continue;
    }

    if (state.atOpeningSlot) {
      if (state.turnId !== null && isActive(state, state.turnId)) {
        return;
      }

      state.atOpeningSlot = false;
      state.turnId = null;
    }

    if (stepDeal(state, random)) {
      continue;
    }

    if (state.turnId !== null && isActive(state, state.turnId)) {
      return;
    }

    const next = nextActiveAfter(state, state.turnAnchor);
    state.turnId = next?.id ?? null;

    return;
  }
};

const assertCurrentMove = (state: GameState, moveSeq: number | undefined) => {
  const stale = rejectStaleMove(state, moveSeq);

  if (stale !== null) {
    throw new GameError(stale, { stale: true });
  }
};

const assertMove = (
  state: GameState,
  playerId: string,
  move: Move,
  moveSeq?: number
) => {
  assertCurrentMove(state, moveSeq);

  const reason = rejectMove(state, playerId, move);

  if (reason !== null) {
    throw new GameError(reason);
  }
};

const moveOn = (state: GameState) => {
  state.moveSeq += 1;
};

const startRound = (state: GameState, random: Random) => {
  clearRoundTable(state, "active");

  state.round += 1;
  state.dealerIndex = (state.dealerIndex + 1) % state.players.length;
  state.turnAnchor = state.dealerIndex;
  Object.assign(state, initialRound());
  moveOn(state);
  state.phase = "playing";
  state.openingSlots = state.players.map(
    (_, offset) =>
      state.players[(state.dealerIndex + 1 + offset) % state.players.length]
        ?.id ?? ""
  );
  const dealer = state.players[state.dealerIndex];
  recordGameEvent(state, {
    dealer: dealer === undefined ? null : named(dealer),
    type: "roundStarted",
  });
  advance(state, random);
};

const newPlayer = (
  id: string,
  name: string,
  avatar: number | null,
  bot: boolean
) =>
  ({
    avatar,
    bot,
    bustCard: null,
    connected: true,
    hand: [],
    id,
    lastRound: null,
    name,
    score: 0,
    status: "out",
  }) satisfies Player;

export const addPlayer = (
  state: GameState,
  id: string,
  name: string,
  avatar: number
) => {
  if (state.players.length >= MAX_PLAYERS) {
    throw new GameError(`This room is full (${MAX_PLAYERS} players).`);
  }

  if (state.settings.locked && state.players.length > 0) {
    throw new GameError("This room is locked. Ask the host to unlock it.");
  }

  const taken = state.players.some((player) => sameName(player.name, name));

  if (taken) {
    throw new GameError(`Someone here is already called ${name}.`);
  }

  state.players.push(newPlayer(id, name, avatar, false));
  state.hostId ??= id;

  const next = state.phase === "gameOver" ? "game" : "round";
  recordGameEvent(state, {
    player: { id, name },
    type: "joined",
    waitsFor: state.phase === "lobby" ? null : next,
  });
};

const BOT_NAMES = [
  "Ember",
  "Blaze",
  "Cinder",
  "Flare",
  "Sparky",
  "Ash",
  "Torch",
  "Kindle",
  "Scorch",
  "Fuse",
  "Wick",
  "Flint",
  "Pyro",
  "Smolder",
  "Glow",
  "Sizzle",
] as const;

const botName = (state: GameState, random: Random) => {
  const taken = new Set(state.players.map((player) => nameKey(player.name)));

  const free = BOT_NAMES.filter((name) => !taken.has(nameKey(name)));
  const picked = free[Math.floor(random() * free.length)];

  if (picked !== undefined) {
    return picked;
  }

  let number = 1;

  while (taken.has(`bot ${number}`)) {
    number += 1;
  }

  return `Bot ${number}`;
};

/** The host seats a bot, which the room plays itself. */
export const addBot = (
  state: GameState,
  hostId: string,
  id: string,
  random: Random
) => {
  assertMove(state, hostId, { type: "addBot" });

  const name = botName(state, random);

  state.players.push(newPlayer(id, name, null, true));
  recordGameEvent(state, { player: { id, name }, type: "botAdded" });

  return name;
};

const announceSettings = (
  state: GameState,
  before: RoomSettings,
  after: RoomSettings
) => {
  if (after.targetScore !== before.targetScore) {
    recordGameEvent(state, {
      targetScore: after.targetScore,
      type: "targetScoreSet",
    });
  }

  if (after.botSpeed !== before.botSpeed) {
    recordGameEvent(state, { botSpeed: after.botSpeed, type: "botSpeedSet" });
  }

  if (after.locked !== before.locked) {
    recordGameEvent(state, { locked: after.locked, type: "lockSet" });
  }
};

/** The host changes how the room is set up. */
export const configure = (
  state: GameState,
  hostId: string,
  changes: Partial<RoomSettings>
) => {
  assertMove(state, hostId, {
    targetScore: changes.targetScore,
    type: "configure",
  });

  const before = state.settings;
  const after: RoomSettings = { ...before, ...changes };
  state.settings = after;
  announceSettings(state, before, after);
};

/** Whether anyone in the room is a person rather than a bot. */
export const hasHumans = (state: GameState) =>
  state.players.some((player) => !player.bot);

export const startGame = (
  state: GameState,
  playerId: string,
  random: Random,
  moveSeq?: number
) => {
  assertMove(state, playerId, { type: "start" }, moveSeq);

  clearGameLog(state);

  for (const player of state.players) {
    player.score = 0;
    player.hand = [];
    player.bustCard = null;
    player.lastRound = null;
  }

  state.deck = shuffle(buildDeck(), random);
  state.discard = [];
  state.evictedCards = [];
  state.games += 1;
  state.round = 0;
  state.winner = null;
  state.winnerIds = [];
  state.dealerIndex = Math.floor(random() * state.players.length) - 1;
  startRound(state, random);
};

export const nextRound = (
  state: GameState,
  playerId: string,
  random: Random,
  moveSeq?: number
) => {
  assertMove(state, playerId, { type: "nextRound" }, moveSeq);

  startRound(state, random);
};

const endTurn = (state: GameState, player: Player) => {
  if (state.atOpeningSlot) {
    state.atOpeningSlot = false;
  } else {
    state.turnAnchor = state.players.indexOf(player);
  }

  state.turnId = null;
};

export const hit = (state: GameState, playerId: string, random: Random) => {
  assertMove(state, playerId, { type: "hit" });
  const player = getPlayer(state, playerId);
  moveOn(state);
  endTurn(state, player);
  dealCard(state, player, random, { hit: true });

  advance(state, random);
};

const stayAndBankPoints = (
  state: GameState,
  player: Player,
  random: Random,
  by: Mover
) => {
  player.status = "stayed";
  moveOn(state);
  recordGameEvent(state, {
    by,
    player: named(player),
    points: calculateRoundScore(player.hand).total,
    type: "stayed",
  });
  endTurn(state, player);
  advance(state, random);
};

export const stay = (state: GameState, playerId: string, random: Random) => {
  assertMove(state, playerId, { type: "stay" });
  const player = getPlayer(state, playerId);
  stayAndBankPoints(state, player, random, { kind: "player" });
};

export const choose = (
  state: GameState,
  playerId: string,
  targetId: string,
  random: Random
) => {
  assertMove(state, playerId, { targetId, type: "choose" });
  moveOn(state);

  chooseActionCard(state, targetId);
  advance(state, random);
};

const shiftIndex = (index: number, removed: number, count: number) => {
  if (count === 0) {
    return -1;
  }

  return index >= removed ? (index - 1 + count) % count : index;
};

const removePlayer = (state: GameState, playerId: string, random: Random) => {
  const index = state.players.findIndex((player) => player.id === playerId);
  const player = state.players[index];

  if (player === undefined) {
    return;
  }

  const awaited = awaitedMove(state);
  state.players.splice(index, 1);
  removeChatReactions(state, playerId);

  const tableCards =
    state.phase === "lobby" ? state.discard : state.evictedCards;

  clearTable(tableCards, player);

  const count = state.players.length;
  state.dealerIndex = shiftIndex(state.dealerIndex, index, count);
  state.turnAnchor = shiftIndex(state.turnAnchor, index, count);
  state.openingSlots = state.openingSlots.filter((id) => id !== playerId);
  evictFromActionCards(state, playerId);

  if (state.turnId === playerId) {
    state.turnId = null;
    state.atOpeningSlot = false;
  }

  if (state.hostId === playerId) {
    state.hostId = nextHost(state)?.id ?? null;
  }

  const playing = state.phase === "playing" || state.phase === "roundOver";

  if (playing && count < MIN_PLAYERS) {
    state.phase = "lobby";
    closeRound(state);
    clearRoundTable(state, "out");

    recordGameEvent(state, { type: "gameAbandoned" });
    state.round = 0;
    moveOn(state);

    return;
  }

  advance(state, random);

  if (!sameAwaitedMove(awaitedMove(state), awaited)) {
    moveOn(state);
  }
};

/**
 * How a player leaves the room: kicked by the host, or by their own choice,
 * either leaving entirely or staying on to watch.
 */
export type Eviction =
  | { how: "kicked"; by: string }
  | { how: Exclude<Extract<GameEvent, { type: "evicted" }>["how"], "kicked"> };

/**
 * Removes a player from the room and records how they went. A kick must come
 * from the host, and is checked before anything changes.
 */
export const evict = (
  state: GameState,
  playerId: string,
  eviction: Eviction,
  random: Random
) => {
  if (eviction.how === "kicked") {
    assertMove(state, eviction.by, { playerId, type: "kick" });
  }

  const player = findPlayer(state, playerId);

  if (!player) {
    throw new GameError("That player already left.");
  }

  recordGameEvent(state, {
    how: eviction.how,
    player: named(player),
    type: "evicted",
  });
  removePlayer(state, playerId, random);
};

export const backToLobby = (
  state: GameState,
  playerId: string,
  moveSeq?: number
) => {
  assertMove(state, playerId, { type: "lobby" }, moveSeq);

  moveOn(state);
  state.phase = "lobby";
  state.round = 0;

  clearRoundTable(state, "out");
};

/** The host hands hosting to another connected human. */
export const makeHost = (
  state: GameState,
  hostId: string,
  playerId: string
) => {
  assertMove(state, hostId, { playerId, type: "makeHost" });

  const host = findPlayer(state, hostId);
  const next = findPlayer(state, playerId);

  if (!host || !next) {
    throw new GameError("That player already left.");
  }

  state.hostId = next.id;
  recordGameEvent(state, {
    by: named(host),
    how: "given",
    player: named(next),
    type: "hostChanged",
  });
};

/** Hands hosting to the first connected human once the host has been offline too long. */
export const handOffHost = (state: GameState) => {
  const host =
    state.hostId === null ? undefined : findPlayer(state, state.hostId);

  if (host?.connected === true) {
    return false;
  }

  const next = nextOnlineHost(state, state.hostId ?? undefined);

  if (!next) {
    return false;
  }

  state.hostId = next.id;
  recordGameEvent(state, {
    how: "auto",
    player: named(next),
    type: "hostChanged",
  });

  return true;
};

const sayMovedFor = (
  state: GameState,
  player: Player,
  move: "hit" | "choose",
  by: OfflineMover
) => {
  recordGameEvent(state, {
    by,
    move,
    player: named(player),
    type: "movedForOffline",
  });
};

/**
 * Plays a Hit, Stay or Choose for `playerId`, made for the Move sequence it
 * names. `by` says who moved for them while they were offline; a caller
 * passing it has already checked the move.
 */
export const playMove = (
  state: GameState,
  playerId: string,
  move: SequencedMove,
  random: Random,
  by?: OfflineMover
) => {
  if (by) {
    const player = getPlayer(state, playerId);

    if (move.type === "stay") {
      stayAndBankPoints(state, player, random, by);

      return;
    }

    sayMovedFor(state, player, move.type, by);
  } else {
    assertCurrentMove(state, move.moveSeq);
  }

  if (move.type === "choose") {
    choose(state, playerId, move.targetId, random);
  } else if (move.type === "hit") {
    hit(state, playerId, random);
  } else {
    stay(state, playerId, random);
  }
};

/**
 * Moves the game on for a player who went offline while it waited on them:
 * Plays their Action card on another active player when possible.
 * On a regular turn, chooses Stay if they have a card in front of them and Hit otherwise.
 */
export const playForAbsent = (state: GameState, random: Random) => {
  const waiting = waitingOn(state);

  if (waiting?.offline !== true) {
    return false;
  }

  const player = getPlayer(state, waiting.playerId);
  const { choice } = state;

  let move: PlayMove;

  if (choice) {
    const others = choice.options.filter((option) => option !== player.id);
    const pool = others.length > 0 ? others : choice.options;
    const targetId = pool[Math.floor(random() * pool.length)];

    if (targetId === undefined) {
      return false;
    }

    move = { targetId, type: "choose" };
  } else {
    move = waiting.canStay ? { type: "stay" } : { type: "hit" };
  }

  playMove(state, player.id, { ...move, moveSeq: state.moveSeq }, random, {
    kind: "game",
  });

  return true;
};

/** Makes the move a bot owes. Returns false when the game isn't waiting on a bot. */
export const playForBot = (state: GameState, random: Random) => {
  const waiting = waitingOn(state);

  const player =
    waiting === null ? undefined : findPlayer(state, waiting.playerId);

  if (player?.bot !== true) {
    return false;
  }

  const move = decideBotMove(
    {
      choice: state.choice,
      players: state.players,
      targetScore: state.settings.targetScore,
    },
    player.id
  );

  if (!move) {
    return false;
  }

  playMove(state, player.id, { ...move, moveSeq: state.moveSeq }, random);

  return true;
};

/**
 * Lets the host make the move an offline player owes, so a table that can
 * still reach them (on a call, in the same room) needn't wait for the grace
 * period or accept the automatic move.
 */
export const playFor = (
  state: GameState,
  hostId: string,
  playerId: string,
  move: SequencedMove,
  random: Random
) => {
  assertMove(state, hostId, { ...move, forId: playerId }, move.moveSeq);

  playMove(state, playerId, move, random, {
    host: named(getPlayer(state, hostId)),
    kind: "host",
  });
};
