/* oxlint-disable eslint/no-await-in-loop -- Moves reach the room one at a time, in order. */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { parseClientMessage } from "../game/client-message";
import { DEAL_HISTORY_LIMIT } from "../game/engine";
import { isChat } from "../game/game-log";
import type { LogEntry } from "../game/game-log";
import {
  PROTOCOL_VERSION,
  RECEIPT_LIMIT,
  REJOIN_TOKEN_PATTERN,
  RELOAD_REQUIRED_CLOSE_CODE,
  ROOM_BUSY_CLOSE_CODE,
  ROOM_MISSING_CLOSE_CODE,
  ROOM_REMOVED_CLOSE_CODE,
  ROOM_UPDATING_CLOSE_CODE,
  TYPING_SEND_MS,
  TYPING_SHOWN_MS,
  VISITOR_EXPIRED_CLOSE_CODE,
} from "../game/protocol";
import type { ServerMessage } from "../game/protocol";
import type { StoredRoom } from "../game/stored-room";
import { isMessage, memoryRoom } from "../test/room-adapters";
import { createRoomClient } from "./room-client";
import type { RoomClientDeps, RoomClientState } from "./room-client";

const shownMoveSeq = (player: { client: { state: RoomClientState } }) =>
  player.client.state.room?.moveSeq ?? 0;

const chatText = (entry: LogEntry | undefined) =>
  entry !== undefined && isChat(entry) ? entry.text : undefined;

const START = 1_000_000;
const REPLY_TIMEOUT_MS = 6000;
const RESYNC_TIMEOUT_MS = 10_000;
const DROPPED_CLOSE_CODE = 1006;

type Delivery = ServerMessage | { closeCode: number };

interface Link {
  id: string;
  open: boolean;
  toServer: string[];
  toClient: Delivery[];
}

const hasTraffic = (links: Map<string, Link>) =>
  [...links.values()].some(
    (link) => link.toServer.length > 0 || link.toClient.length > 0
  );

const network = async () => {
  let linkCount = 0;
  let idCount = 0;
  const links = new Map<string, Link>();
  const players: TestPlayer[] = [];
  const syncs: string[] = [];

  const {
    net: sockets,
    restart,
    room,
    store,
  } = memoryRoom({
    newId: () => {
      idCount += 1;

      return `id-${idCount}`;
    },
    now: () => START,
    random: () => 0.5,
    report: () => {},
  });

  await room().load();
  await room().create("ABCDE");

  const collect = () => {
    for (const link of links.values()) {
      for (const delivery of sockets.socket(link.id).deliveries.splice(0)) {
        link.toClient.push(
          isMessage(delivery) ? delivery : { closeCode: delivery.close }
        );
      }
    }
  };

  const flushToServer = async () => {
    for (const link of links.values()) {
      for (const frame of link.toServer.splice(0)) {
        if (parseClientMessage(frame)?.type === "sync") {
          syncs.push(link.id);
        }

        await room().receive(link.id, frame);
      }
    }

    collect();
  };

  const flushToClients = async () => {
    for (const player of players) {
      const { link } = player;

      for (const delivery of link?.toClient.splice(0) ?? []) {
        if (player.link !== link || !link) {
          break;
        }

        if ("closeCode" in delivery) {
          link.open = false;
          links.delete(link.id);
          player.link = null;
          await room().closed(link.id);
          player.client.closed(delivery.closeCode, 0);
        } else {
          player.client.received(delivery);
        }
      }
    }

    collect();
  };

  const flush = async () => {
    while (hasTraffic(links)) {
      await flushToServer();
      await flushToClients();
    }
  };

  const connect = (player: TestPlayer) => {
    linkCount += 1;

    const id = `conn-${linkCount}`;

    const link: Link = { id, open: true, toClient: [], toServer: [] };

    links.set(link.id, link);
    sockets.open(id, START);
    void room().connect(id, PROTOCOL_VERSION);
    collect();
    player.link = link;
    player.client.opened();
  };

  const drop = async (player: TestPlayer, retryCount = 0) => {
    const { link } = player;

    if (!link) {
      return;
    }

    link.open = false;
    links.delete(link.id);
    player.link = null;
    sockets.drop(link.id);
    await room().closed(link.id);
    collect();
    player.client.closed(DROPPED_CLOSE_CODE, retryCount);
  };

  const join = async (name: string) => {
    const player = testPlayer(players);
    connect(player);
    await flush();
    player.client.join(name);
    await flush();

    return player;
  };

  const stored = () => {
    const record = store.record();

    if (!record) {
      throw new Error("Expected a saved Room");
    }

    return record;
  };

  const edit = async (change: (saved: StoredRoom) => void) => {
    store.edit(change);
    await restart();
    collect();
  };

  return {
    connect,
    drop,
    flush,
    flushToServer,
    join,
    edit,
    players,
    stored,
    syncs,
    testPlayer: () => testPlayer(players),
  };
};

interface TestPlayer {
  client: ReturnType<typeof createRoomClient>;
  link: Link | null;
  replacements: number;
  token: string | null;
  watching: boolean;
}

const testPlayer = (players: TestPlayer[]) => {
  const player: TestPlayer = {
    client: createRoomClient({
      newId: () => crypto.randomUUID(),
      roomExists: async () => await Promise.resolve(true),
      socket: {
        close: () => {
          player.link = null;
        },
        isOpen: () => player.link?.open === true,
        reconnect: () => {},
        replace: () => {
          player.replacements += 1;
        },
        send: (frame) => {
          if (player.link?.open !== true) {
            return false;
          }

          player.link.toServer.push(frame);

          return true;
        },
      },
      watchPreference: {
        get: () => player.watching,
        set: (watching) => {
          player.watching = watching;
        },
      },
      token: {
        claim: (candidate) => {
          player.token ??= candidate;

          return player.token;
        },
        clear: () => {
          player.token = null;
        },
        get: () => player.token,
      },
    }),
    link: null,
    replacements: 0,
    token: null,
    watching: false,
  };

  players.push(player);

  return player;
};

describe("joining through the room client", () => {
  it("asks a new player for a name, then seats them", async () => {
    const net = await network();
    const ana = net.testPlayer();
    net.connect(ana);
    await net.flush();

    expect(ana.client.state).toMatchObject({
      needsName: true,
      ready: false,
      status: "open",
    });

    ana.client.join("Ana");
    await net.flush();

    expect(ana.client.state).toMatchObject({
      canAct: true,
      needsName: false,
      playerId: "id-1",
      ready: true,
    });
    expect(net.stored().tokens).toStrictEqual({ "id-1": ana.token });
    expect(ana.client.state.room?.players.map((p) => p.name)).toStrictEqual([
      "Ana",
    ]);
  });

  it("rejoins with the saved token after a dropped connection", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.join("Ben");
    await net.drop(ana);

    expect(ana.client.state).toMatchObject({
      canAct: false,
      status: "reconnecting",
    });

    net.connect(ana);
    await net.flush();

    expect(ana.client.state).toMatchObject({
      playerId: "id-1",
      ready: true,
      status: "open",
    });
    expect(net.stored().game.players).toHaveLength(2);
  });

  it("resumes the first join the Room saved when its welcome was lost, without adding a player", async () => {
    const net = await network();
    const ana = net.testPlayer();
    net.connect(ana);
    await net.flush();

    ana.client.join("Ana");
    const { token } = ana;
    await net.flushToServer();
    await net.drop(ana);

    expect(net.stored().game.players).toMatchObject([
      { connected: false, name: "Ana" },
    ]);
    expect(ana.client.state).toMatchObject({
      joinError: "Connection lost while joining. Reconnecting…",
      joining: false,
      playerId: null,
    });

    net.connect(ana);
    await net.flush();

    expect(ana.client.state).toMatchObject({
      joinError: "",
      needsName: false,
      playerId: "id-1",
      ready: true,
    });
    expect({
      hostId: net.stored().game.hostId,
      players: net.stored().game.players,
      token: ana.token,
    }).toMatchObject({
      hostId: "id-1",
      players: [{ connected: true, id: "id-1", name: "Ana" }],
      token,
    });
  });

  it("lets a player correct a rejected name and retry", async () => {
    const net = await network();
    await net.join("Ana");
    const guest = net.testPlayer();
    net.connect(guest);
    await net.flush();

    guest.client.join("Ana");
    guest.client.join("Ben");
    expect(guest.client.state.joining).toBeTruthy();
    await net.flush();

    expect(guest.client.state).toMatchObject({
      joinError: "Someone here is already called Ana.",
      joining: false,
      needsName: true,
      notice: null,
    });

    guest.client.join("Ben");
    await net.flush();
    expect(guest.client.state).toMatchObject({
      joinError: "",
      joining: false,
      needsName: false,
      ready: true,
    });
  });
});

const logIds = (player: TestPlayer) =>
  player.client.state.room?.log.map((entry) => entry.id);

const serverLogIds = (net: Awaited<ReturnType<typeof network>>) =>
  net.stored().game.log.map((entry) => entry.id);

describe("typing through the room client", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows a player typing to everyone else until they send", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");

    ana.client.typing(true);
    await net.flush();

    expect(ben.client.state.typing).toStrictEqual([ana.client.state.playerId]);
    expect(ana.client.state.typing).toStrictEqual([]);

    ana.client.chat("hi");
    await net.flush();

    expect(ben.client.state.typing).toStrictEqual([]);
  });

  it("stops showing a player typing when they clear their draft", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");

    ana.client.typing(true);
    ana.client.typing(false);
    ana.client.typing(false);

    expect(
      ana.link?.toServer
        .map(parseClientMessage)
        .filter((message) => message?.type === "typing")
    ).toStrictEqual([
      { active: true, type: "typing" },
      { active: false, type: "typing" },
    ]);

    await net.flush();

    expect(ben.client.state.typing).toStrictEqual([]);
  });

  it("stops showing a player typing when they go quiet", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");

    ana.client.typing(true);
    await net.flush();
    vi.advanceTimersByTime(TYPING_SHOWN_MS);

    expect(ben.client.state.typing).toStrictEqual([]);
  });

  it("keeps the typing start cooldown across a chat send", async () => {
    const net = await network();
    const ana = await net.join("Ana");

    const sent = () =>
      ana.link?.toServer.filter((frame) => frame.includes('"typing"')).length;

    ana.client.typing(true);
    ana.client.typing(true);

    expect(sent()).toBe(1);

    vi.advanceTimersByTime(TYPING_SEND_MS);
    ana.client.typing(true);

    expect(sent()).toBe(2);

    ana.client.chat("hi");
    ana.client.typing(true);

    expect(sent()).toBe(2);

    vi.advanceTimersByTime(TYPING_SEND_MS);
    ana.client.typing(true);

    expect(sent()).toBe(3);
  });
});

describe("the log through the room client", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("updates reactions in place and treats a player's Seats as one reactor", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");
    const otherSeat = net.testPlayer();
    otherSeat.token = ana.token;
    const spectator = net.testPlayer();
    net.connect(otherSeat);
    net.connect(spectator);
    await net.flush();
    spectator.client.watch();
    await net.flush();
    ana.client.chat("hello");
    await net.flush();
    const { logSeq: messageId } = net.stored().game;
    const before = ben.client.state.room?.log;

    const first = ana.client.react(messageId, "👍");
    await net.flush();
    await expect(first).resolves.toBeTruthy();
    expect(ben.client.state.room?.log).toBe(before);
    const anaId = ana.client.state.playerId ?? "";
    expect(
      [ben, spectator, otherSeat].map(
        ({ client }) => client.state.room?.reactions
      )
    ).toStrictEqual(
      Array.from({ length: 3 }, () => ({ [messageId]: { [anaId]: "👍" } }))
    );

    const replacement = otherSeat.client.react(messageId, "❤️");

    await net.flush();
    await replacement;
    expect(spectator.client.state.room?.reactions).toStrictEqual({
      [messageId]: { [anaId]: "❤️" },
    });
  });

  it("restores confirmed reactions after reconnecting without replaying offline taps", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");
    ben.client.chat("hello");
    await net.flush();
    const { logSeq: messageId } = net.stored().game;
    const initial = ana.client.react(messageId, "❤️");
    await net.flush();
    await initial;

    await net.drop(ana);
    await expect(ana.client.react(messageId, "🎉")).resolves.toBeFalsy();
    net.connect(ana);
    await net.flush();
    expect(ana.client.state).toMatchObject({
      notice: null,
      room: {
        reactions: { [messageId]: { [ana.client.state.playerId ?? ""]: "❤️" } },
      },
    });

    const removal = ana.client.react(messageId, null);
    await net.flush();
    await expect(removal).resolves.toBeTruthy();
    expect(ben.client.state.room?.reactions).toStrictEqual({});
  });

  it("adds each broadcast's new entries to the log it has", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");
    const before = ben.client.state.room?.log;

    ana.client.chat("hi Ben");
    await net.flush();

    expect(logIds(ben)).toStrictEqual(serverLogIds(net));
    expect(ben.client.state.room?.log.slice(0, -1)).toStrictEqual(before);
    expect(chatText(ben.client.state.room?.log.at(-1))).toBe("hi Ben");
    expect(net.syncs).toStrictEqual([]);
  });

  it("keeps the same log when a broadcast adds nothing", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");
    net.connect(net.testPlayer());
    const before = ana.client.state.room?.log;

    await net.drop(ben);
    await net.flush();

    expect(ana.client.state.room?.log).toBe(before);
  });

  it("replaces the log when a game starts", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");
    ben.client.chat("lobby chat");
    await net.flush();

    const sent = ana.client.send({ moveSeq: shownMoveSeq(ana), type: "start" });
    await net.flush();
    await sent;

    for (const player of [ana, ben]) {
      expect(logIds(player)).toStrictEqual(serverLogIds(net));
      expect(
        player.client.state.room?.log.some(
          (entry) => isChat(entry) && entry.text === "lobby chat"
        )
      ).toBeFalsy();
    }
  });

  it("catches up on entries missed while reconnecting", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");
    const sent = ana.client.send({ moveSeq: shownMoveSeq(ana), type: "start" });
    await net.flushToServer();
    await net.drop(ana);
    ben.client.chat("you there?");
    await net.flush();

    net.connect(ana);
    await net.flush();

    await expect(sent).resolves.toBeTruthy();
    expect(logIds(ana)).toStrictEqual(serverLogIds(net));
    expect(chatText(ana.client.state.room?.log.at(-1))).toBe("you there?");
    expect(net.syncs).toStrictEqual([]);
  });

  it("asks for the whole log when it misses a broadcast, then carries on", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");

    ben.client.chat("one");
    await net.flushToServer();
    ana.link?.toClient.splice(0);
    ben.client.chat("two");
    await net.flush();

    expect(net.syncs).toStrictEqual([ana.link?.id]);
    expect(logIds(ana)).toStrictEqual(serverLogIds(net));

    ben.client.chat("three");
    await net.flush();

    expect(logIds(ana)).toStrictEqual(serverLogIds(net));
    expect(net.syncs).toHaveLength(1);
  });

  it("asks only once while waiting for the whole log", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");

    ben.client.chat("one");
    await net.flushToServer();
    ana.link?.toClient.splice(0);
    ben.client.chat("two");
    ben.client.chat("three");
    await net.flushToServer();
    const queued = ana.link?.toClient.splice(0) ?? [];

    for (const delivery of queued) {
      if (!("closeCode" in delivery)) {
        ana.client.received(delivery);
      }
    }

    expect(
      ana.link?.toServer.filter((frame) => frame.includes("sync"))
    ).toHaveLength(1);
    expect(
      ana.client.state.room?.log.some(
        (entry) => isChat(entry) && entry.text === "two"
      )
    ).toBeFalsy();

    await net.flush();
    expect(logIds(ana)).toStrictEqual(serverLogIds(net));
  });
});

type Network = Awaited<ReturnType<typeof network>>;

const serverDealHistory = (net: Network) => ({
  dealSeq: net.stored().game.dealSeq,
  drawSeq: net.stored().game.drawSeq,
  dealHistory: net.stored().game.dealHistory,
});

const dealHistoryOf = (player: TestPlayer) => ({
  dealSeq: player.client.state.room?.dealSeq,
  drawSeq: player.client.state.room?.drawSeq,
  dealHistory: player.client.state.room?.dealHistory,
});

const sendNextMove = async (net: Network) => {
  const { game } = net.stored();

  const byId = (id: string | null | undefined) =>
    net.players.find(
      (player) => player.link !== null && player.client.state.playerId === id
    );

  const host = byId(game.hostId);

  if (!host) {
    throw new Error("Expected the host to be online");
  }

  if (game.phase === "roundOver") {
    return await host.client.send({
      moveSeq: shownMoveSeq(host),
      type: "nextRound",
    });
  }

  if (game.phase === "lobby" || game.phase === "gameOver") {
    return await host.client.send({
      moveSeq: shownMoveSeq(host),
      type: "start",
    });
  }

  const moverId = game.choice?.chooserId ?? game.turnId ?? undefined;
  const mover = byId(moverId);
  const forId = mover ? undefined : moverId;

  const { moveSeq } = game;

  return game.choice
    ? await (mover ?? host).client.send({
        forId,
        moveSeq,
        targetId: game.choice.options[0] ?? "",
        type: "choose",
      })
    : await (mover ?? host).client.send({ forId, moveSeq, type: "hit" });
};

const moveTableOn = async (net: Network) => {
  const sent = sendNextMove(net);
  await net.flush();

  if (!(await sent)) {
    throw new Error("The room didn't accept the move");
  }
};

const deliverQueued = (
  player: TestPlayer,
  keep: (message: ServerMessage) => boolean = () => true
) => {
  for (const delivery of player.link?.toClient.splice(0) ?? []) {
    if (!("closeCode" in delivery) && keep(delivery)) {
      player.client.received(delivery);
    }
  }
};

const missABroadcastWithDraws = async () => {
  const net = await network();
  const ana = await net.join("Ana");
  await net.join("Ben");
  await moveTableOn(net);
  const shown = ana.client.state.room;

  const missed = sendNextMove(net);
  await net.flushToServer();
  deliverQueued(ana, (message) => message.type !== "state");
  await net.flush();

  if (!(await missed) || net.stored().game.drawSeq === shown?.drawSeq) {
    throw new Error("Expected the missed move to draw");
  }

  const next = sendNextMove(net);
  await net.flushToServer();
  deliverQueued(ana);

  return { ana, net, next, shown };
};

describe("Deal playback history through the room client", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("appends each broadcast's Deal playback events in order", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");
    await moveTableOn(net);

    for (let move = 0; move < 12; move += 1) {
      const before = ben.client.state.room?.dealHistory ?? [];
      await moveTableOn(net);
      const after = ben.client.state.room?.dealHistory ?? [];
      const kept = before.filter((draw) => after.includes(draw));

      expect({
        ana: dealHistoryOf(ana),
        ben: dealHistoryOf(ben),
        keptInOrder: after.slice(0, kept.length),
      }).toStrictEqual({
        ana: serverDealHistory(net),
        ben: serverDealHistory(net),
        keptInOrder: kept,
      });
    }

    expect(net.syncs).toStrictEqual([]);
  });

  it("matches the room's draws across new rounds and a new game", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");

    const secondRoundOfSecondGame = () => {
      const { game } = net.stored();

      return game.games === 2 && game.round >= 2;
    };

    await moveTableOn(net);

    for (let move = 0; move < 1000 && !secondRoundOfSecondGame(); move += 1) {
      const { game } = net.stored();

      if (
        game.games === 1 &&
        game.phase === "roundOver" &&
        game.dealSeq > DEAL_HISTORY_LIMIT
      ) {
        await net.edit((saved) => {
          saved.game.phase = "gameOver";
        });
      }

      await moveTableOn(net);

      expect([dealHistoryOf(ana), dealHistoryOf(ben)]).toStrictEqual([
        serverDealHistory(net),
        serverDealHistory(net),
      ]);
    }

    expect({
      dealHistory: ben.client.state.room?.dealHistory.length,
      games: net.stored().game.games,
      syncs: net.syncs,
    }).toStrictEqual({ dealHistory: DEAL_HISTORY_LIMIT, games: 2, syncs: [] });
  });

  it("catches up on draws made while reconnecting", async () => {
    const net = await network();
    await net.join("Ben");
    const ana = await net.join("Ana");
    await moveTableOn(net);
    const seen = ana.client.state.room?.drawSeq ?? 0;

    await net.drop(ana);
    await net.flush();

    while (net.stored().game.drawSeq < seen + 3) {
      await moveTableOn(net);
    }

    expect(ana.client.state.room?.drawSeq).toBe(seen);

    net.connect(ana);
    await net.flush();

    expect(dealHistoryOf(ana)).toStrictEqual(serverDealHistory(net));
    expect(net.syncs).toStrictEqual([]);
  });

  it("publishes complete Deal history while Chat & Log catches up", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");
    await moveTableOn(net);
    const before = ana.client.state.room;

    ben.client.chat("missed broadcast");
    await net.flushToServer();
    deliverQueued(ana, (message) => message.type !== "state");
    await net.flush();

    const next = sendNextMove(net);
    await net.flushToServer();
    deliverQueued(ana);
    expect(dealHistoryOf(ana)).toStrictEqual(serverDealHistory(net));
    expect(ana.client.state.room?.drawSeq).toBeGreaterThan(
      before?.drawSeq ?? 0
    );
    expect(ana.client.state.room?.log).toStrictEqual(before?.log);

    await net.flush();
    await expect(next).resolves.toBeTruthy();
    expect({
      history: dealHistoryOf(ana),
      log: logIds(ana),
      syncs: net.syncs,
    }).toStrictEqual({
      history: serverDealHistory(net),
      log: serverLogIds(net),
      syncs: [ana.link?.id],
    });
  });

  it("keeps showing the room it has while draws it missed are on the way", async () => {
    const { ana, shown } = await missABroadcastWithDraws();

    expect(ana.client.state.room).toBe(shown);
    expect(
      ana.link?.toServer.filter((frame) => frame.includes("sync"))
    ).toHaveLength(1);
  });

  it("shows the room with every kept draw once they arrive, then carries on", async () => {
    const { ana, net, next, shown } = await missABroadcastWithDraws();
    await net.flush();
    await expect(next).resolves.toBeTruthy();

    expect({ ...dealHistoryOf(ana), syncs: net.syncs }).toStrictEqual({
      ...serverDealHistory(net),
      syncs: [ana.link?.id],
    });
    expect(ana.client.state.room?.drawSeq).toBeGreaterThan(shown?.drawSeq ?? 0);

    await moveTableOn(net);

    expect({ ...dealHistoryOf(ana), syncs: net.syncs }).toStrictEqual({
      ...serverDealHistory(net),
      syncs: [ana.link?.id],
    });
  });
});

describe("a room that goes back to an older save", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("replaces draws and log it has that the room no longer does", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");
    await moveTableOn(net);
    const older = structuredClone(net.stored());
    await moveTableOn(net);
    await moveTableOn(net);
    ben.client.chat("lost");
    await net.flush();

    await net.edit((saved) => {
      saved.game = older.game;
      saved.broadcastSeqs = older.broadcastSeqs;
    });
    ben.client.chat("after the restore");
    await net.flush();

    expect({
      ...dealHistoryOf(ana),
      log: ana.client.state.room?.log,
      syncs: net.syncs,
    }).toStrictEqual({
      ...serverDealHistory(net),
      log: net.stored().game.log,
      syncs: [ana.link?.id, ben.link?.id],
    });
  });
});

describe("recovering a stuck connection", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("replaces the socket on a return to visibility only while reconnecting", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const hidden = { online: true, visible: false };
    const visible = { online: true, visible: true };

    ana.client.browserStateChanged(hidden);
    ana.client.browserStateChanged(visible);
    expect(ana.replacements).toBe(0);

    await net.drop(ana);
    ana.client.browserStateChanged(visible);
    expect(ana.replacements).toBe(0);

    ana.client.browserStateChanged(hidden);
    ana.client.browserStateChanged(visible);
    ana.client.browserStateChanged(visible);
    expect(ana.replacements).toBe(1);
  });

  it("starts over when the connection stays down", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.drop(ana);
    vi.advanceTimersByTime(RESYNC_TIMEOUT_MS / 2);
    ana.client.closed(DROPPED_CLOSE_CODE, 1);
    vi.advanceTimersByTime(RESYNC_TIMEOUT_MS / 2);

    expect(ana.replacements).toBe(1);
    expect(ana.client.state.status).toBe("reconnecting");

    vi.advanceTimersByTime(RESYNC_TIMEOUT_MS);

    expect(ana.replacements).toBe(2);
  });

  it("starts over when a rejoin gets no reply", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.drop(ana);
    vi.advanceTimersByTime(RESYNC_TIMEOUT_MS - 1);
    net.connect(ana);
    vi.advanceTimersByTime(RESYNC_TIMEOUT_MS - 1);

    expect(ana.replacements).toBe(0);

    vi.advanceTimersByTime(1);

    expect(ana.replacements).toBe(1);
    expect(ana.client.state.status).toBe("reconnecting");
  });

  it("stops watching once the table is back in sync", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.drop(ana);
    net.connect(ana);
    await net.flush();
    vi.advanceTimersByTime(RESYNC_TIMEOUT_MS * 3);

    expect(ana.replacements).toBe(0);
    expect(ana.client.state.status).toBe("open");
  });

  it("doesn't start over while waiting for a new player's name", async () => {
    const net = await network();
    const ana = net.testPlayer();
    net.connect(ana);
    await net.flush();
    vi.advanceTimersByTime(RESYNC_TIMEOUT_MS * 3);

    expect(ana.replacements).toBe(0);
    expect(ana.client.state.needsName).toBeTruthy();
  });
});

describe("watching a room", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows live updates, keeps watching after a failed join, then takes a Seat", async () => {
    const net = await network();
    const host = await net.join("Ana");
    await net.join("Ben");
    const guest = net.testPlayer();
    net.connect(guest);
    await net.flush();

    guest.client.watch();
    await net.flush();
    expect(guest.client.state).toMatchObject({
      canAct: false,
      needsName: false,
      playerId: null,
      room: { spectatorCount: 1 },
      watching: true,
    });

    const started = host.client.send({
      moveSeq: shownMoveSeq(host),
      type: "start",
    });

    await net.flush();
    await started;
    host.client.chat("Good luck");
    await net.flush();
    const live = guest.client.state.room;
    expect({
      phase: live?.phase,
      chat: chatText(live?.log.at(-1)),
    }).toStrictEqual({
      chat: "Good luck",
      phase: "playing",
    });

    guest.client.join("Ana");
    await net.flush();
    expect(guest.client.state).toMatchObject({
      joinError: "Someone here is already called Ana.",
      room: { spectatorCount: 1 },
      watching: true,
    });
    guest.client.join("Cara");
    await net.flush();
    expect(guest.client.state).toMatchObject({
      ready: true,
      room: { spectatorCount: 0 },
      watching: false,
    });
    expect({
      newestPlayer: guest.client.state.room?.players.at(-1),
      savedPlayer: guest.token !== null,
      watchPreference: guest.watching,
    }).toMatchObject({
      newestPlayer: { name: "Cara", status: "out" },
      savedPlayer: true,
      watchPreference: false,
    });
  });

  it("resumes watching after reconnect until the room is locked", async () => {
    const net = await network();
    const host = await net.join("Ana");
    const guest = net.testPlayer();
    net.connect(guest);
    guest.client.watch();
    await net.flush();
    await net.drop(guest);
    net.connect(guest);
    await net.flush();
    expect(guest.client.state.watching).toBeTruthy();

    const locked = host.client.send({ locked: true, type: "configure" });
    await net.flush();
    await expect(locked).resolves.toBeTruthy();
    expect(guest.client.state).toMatchObject({
      room: { settings: { locked: true } },
      watching: true,
    });

    await net.drop(guest);
    net.connect(guest);
    await net.flush();
    expect(guest.client.state).toMatchObject({
      needsName: true,
      preview: { locked: true },
      room: null,
      watchError: "This room is locked. Ask the host to unlock it.",
      watching: false,
    });
    expect(guest.watching).toBeFalsy();
  });

  it("returns to the join preview and stops resuming Watch after leaving Watch", async () => {
    const net = await network();
    const host = await net.join("Ana");
    const guest = net.testPlayer();
    net.connect(guest);
    guest.client.watch();
    await net.flush();
    guest.client.stopWatching();
    await net.flush();

    expect(host.client.state.room?.spectatorCount).toBe(0);
    expect(guest.client.state).toMatchObject({
      needsName: true,
      preview: { spectatorCount: 0 },
      room: null,
      watching: false,
    });
    await net.drop(guest);
    net.connect(guest);
    await net.flush();
    expect(guest.client.state.watching).toBeFalsy();
  });

  it("gives up a seat to watch, forgets the token, and resumes watching after a reconnect", async () => {
    const net = await network();
    const host = await net.join("Ana");
    const ben = await net.join("Ben");

    ben.client.watchInstead();
    expect(ben.client.state.watchPending).toBeTruthy();
    await net.flush();

    expect(ben.token).toBeNull();
    expect(ben.client.state).toMatchObject({
      canAct: false,
      needsName: false,
      playerId: null,
      room: { players: [{ name: "Ana" }], spectatorCount: 1 },
      watchPending: false,
      watching: true,
    });
    expect(host.client.state.room?.players).toHaveLength(1);

    await net.drop(ben);
    net.connect(ben);
    await net.flush();
    expect(ben.client.state.watching).toBeTruthy();
  });

  it("keeps the seat and explains why when watching isn't allowed", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    void ana.client.send({ type: "addBot" });
    await net.flush();

    ana.client.watchInstead();
    await net.flush();

    expect(ana.token).not.toBeNull();
    expect(ana.client.state.notice?.message).toContain("only person playing");
    expect(ana.client.state.playerId).not.toBeNull();
    expect(ana.client.state).toMatchObject({
      watchPending: false,
      watching: false,
    });
  });
});

describe("a pending move", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves true once the room accepts it", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.join("Ben");

    const sent = ana.client.send({ moveSeq: shownMoveSeq(ana), type: "start" });
    expect(ana.client.state).toMatchObject({ canAct: false, sending: true });
    await net.flush();

    await expect(sent).resolves.toBeTruthy();
    expect(ana.client.state.sending).toBeFalsy();
    expect(ana.client.state.room?.phase).toBe("playing");
  });

  it("confirms a pending move after returning to a visible, online page", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.join("Ben");
    const visibleAndOnline = { online: true, visible: true };
    ana.client.browserStateChanged(visibleAndOnline);

    const sent = ana.client.send({ moveSeq: shownMoveSeq(ana), type: "start" });
    await net.flushToServer();
    ana.client.browserStateChanged({ online: true, visible: false });
    await net.drop(ana);
    ana.client.browserStateChanged({ online: false, visible: true });
    expect(ana.replacements).toBe(0);

    ana.client.browserStateChanged(visibleAndOnline);
    ana.client.browserStateChanged(visibleAndOnline);
    expect(ana.replacements).toBe(1);
    expect(ana.client.state).toMatchObject({ canAct: false, sending: true });

    net.connect(ana);
    await net.flush();
    ana.client.browserStateChanged(visibleAndOnline);

    await expect(sent).resolves.toBeTruthy();
    expect({
      replacements: ana.replacements,
      state: ana.client.state,
    }).toMatchObject({
      replacements: 1,
      state: {
        canAct: true,
        notice: {
          confirmed: true,
          message: "Reconnected. Your last move counted.",
        },
        sending: false,
      },
    });
  });

  it("confirms a move that counted even after another Seat of the same player moved", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");
    const phone = net.testPlayer();
    phone.token = ana.token;
    net.connect(phone);
    await net.flush();

    const started = ana.client.send({
      moveSeq: shownMoveSeq(ana),
      type: "start",
    });

    await net.flushToServer();
    await net.drop(ana);
    await net.flush();

    if (net.stored().game.turnId !== phone.client.state.playerId) {
      const benMoved = ben.client.send({
        moveSeq: shownMoveSeq(ben),
        type: "stay",
      });

      await net.flush();
      await benMoved;
    }

    const phoneMoved = phone.client.send({
      moveSeq: shownMoveSeq(phone),
      type: "hit",
    });

    await net.flush();
    await expect(phoneMoved).resolves.toBeTruthy();

    net.connect(ana);
    await net.flush();

    await expect(started).resolves.toBeTruthy();
    expect(ana.client.state.notice).toMatchObject({
      confirmed: true,
      message: "Reconnected. Your last move counted.",
    });
  });

  it("reports a committed move whose receipt fell off the list as unconfirmed, not rejected", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.join("Ben");
    const phone = net.testPlayer();
    phone.token = ana.token;
    net.connect(phone);
    await net.flush();

    const started = ana.client.send({
      moveSeq: shownMoveSeq(ana),
      type: "start",
    });

    await net.flushToServer();
    await net.drop(ana);
    await net.flush();

    for (let step = 0; step < RECEIPT_LIMIT; step += 1) {
      await net.edit((saved) => {
        saved.game.phase = "roundOver";
      });

      const next = phone.client.send({
        moveSeq: shownMoveSeq(phone),
        type: "nextRound",
      });

      await net.flush();
      await expect(next).resolves.toBeTruthy();
    }

    net.connect(ana);
    await net.flush();

    await expect(started).resolves.toBeFalsy();
    expect(ana.client.state.notice).toMatchObject({
      confirmed: false,
      message: "Couldn't confirm your last move. The table is up to date.",
    });
    expect(net.stored().game.round).toBe(RECEIPT_LIMIT + 1);
  });

  it("settles quietly when the table moved on before the move arrived", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.join("Ben");

    const started = ana.client.send({
      moveSeq: shownMoveSeq(ana),
      type: "start",
    });

    await net.flush();
    await started;

    const late = ana.client.send({
      moveSeq: shownMoveSeq(ana) - 1,
      type:
        net.stored().game.turnId === ana.client.state.playerId
          ? "hit"
          : "nextRound",
    });

    await net.flush();

    await expect(late).resolves.toBeFalsy();
    expect(ana.client.state).toMatchObject({
      canAct: true,
      notice: null,
      sending: false,
    });
  });

  it("confirms a pending move after retrying a busy Room", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.join("Ben");

    const sent = ana.client.send({ moveSeq: shownMoveSeq(ana), type: "start" });
    await net.flushToServer();
    await net.drop(ana);
    ana.client.closed(ROOM_BUSY_CLOSE_CODE, 0);

    expect(ana.client.state).toMatchObject({ sending: true, status: "busy" });

    ana.client.returnToRoom();
    net.connect(ana);
    await net.flush();

    await expect(sent).resolves.toBeTruthy();
  });

  it("can't confirm a move lost with the connection", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.join("Ben");

    const sent = ana.client.send({ moveSeq: shownMoveSeq(ana), type: "start" });
    await net.drop(ana);
    net.connect(ana);
    await net.flush();

    await expect(sent).resolves.toBeFalsy();
    expect(ana.client.state.notice?.message).toBe(
      "Couldn't confirm your last move. The table is up to date."
    );
    expect(net.stored().game.phase).toBe("lobby");
  });

  it("reconnects when no reply comes in time", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.join("Ben");

    const sent = ana.client.send({ moveSeq: shownMoveSeq(ana), type: "start" });
    await net.flushToServer();
    ana.link?.toClient.splice(0);
    vi.advanceTimersByTime(REPLY_TIMEOUT_MS);

    expect(ana.client.state.status).toBe("reconnecting");
    expect(ana.replacements).toBe(1);

    await net.drop(ana);
    net.connect(ana);
    await net.flush();

    await expect(sent).resolves.toBeTruthy();
  });

  it("allows only one at a time", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.join("Ben");

    const first = ana.client.send({
      moveSeq: shownMoveSeq(ana),
      type: "start",
    });

    await expect(
      ana.client.send({ moveSeq: shownMoveSeq(ana), type: "start" })
    ).resolves.toBeFalsy();
    await net.flush();
    await expect(first).resolves.toBeTruthy();
  });

  it("says why the room rejected it", async () => {
    const net = await network();
    await net.join("Ana");
    const ben = await net.join("Ben");

    const sent = ben.client.send({ moveSeq: shownMoveSeq(ben), type: "start" });
    await net.flush();

    await expect(sent).resolves.toBeFalsy();
    expect(ben.client.state.notice?.message).toBe("Only the host can do that.");
  });

  it("isn't sent while offline", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    ana.client.browserStateChanged({ online: false, visible: true });

    expect(ana.client.state.canAct).toBeFalsy();
    await expect(
      ana.client.send({ moveSeq: shownMoveSeq(ana), type: "start" })
    ).resolves.toBeFalsy();
    expect(ana.client.state.notice?.message).toBe(
      "Reconnecting. Try again in a moment."
    );
  });
});

describe("room commands", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("change settings without holding up the player's moves", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.join("Ben");

    const configured = ana.client.send({ botSpeed: "fast", type: "configure" });
    expect(ana.client.state).toMatchObject({ canAct: true, sending: false });

    const started = ana.client.send({
      moveSeq: shownMoveSeq(ana),
      type: "start",
    });

    expect(ana.client.state).toMatchObject({ canAct: false, sending: true });
    await net.flush();

    await expect(configured).resolves.toBeTruthy();
    await expect(started).resolves.toBeTruthy();
    expect(ana.client.state.room).toMatchObject({
      phase: "playing",
      settings: { botSpeed: "fast" },
    });
  });

  it("remove a player while a move waits for the room", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.join("Ben");
    const cara = await net.join("Cara");
    const caraId = cara.client.state.playerId ?? "";

    const started = ana.client.send({
      moveSeq: shownMoveSeq(ana),
      type: "start",
    });

    const kicked = ana.client.send({ playerId: caraId, type: "kick" });
    await net.flush();

    await expect(started).resolves.toBeTruthy();
    await expect(kicked).resolves.toBeTruthy();
    expect(
      net.stored().game.players.map((player) => player.name)
    ).toStrictEqual(["Ana", "Ben"]);
  });

  it("don't stop a move sent before them from being confirmed after a reconnect", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.join("Ben");

    const started = ana.client.send({
      moveSeq: shownMoveSeq(ana),
      type: "start",
    });

    const configured = ana.client.send({ locked: true, type: "configure" });
    await net.flushToServer();
    await net.drop(ana);
    net.connect(ana);
    await net.flush();

    await expect(configured).resolves.toBeFalsy();
    await expect(started).resolves.toBeTruthy();
    expect(ana.client.state.notice?.message).toBe(
      "Reconnected. Your last move counted."
    );
  });

  it("say why the room rejected them", async () => {
    const net = await network();
    await net.join("Ana");
    const ben = await net.join("Ben");

    const sent = ben.client.send({ locked: true, type: "configure" });
    await net.flush();

    await expect(sent).resolves.toBeFalsy();
    expect(ben.client.state.notice?.message).toBe("Only the host can do that.");
  });

  it("settles a room command whose reply never arrives", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const sent = ana.client.send({ locked: true, type: "configure" });

    await net.flushToServer();
    ana.link?.toClient.splice(0);
    vi.advanceTimersByTime(REPLY_TIMEOUT_MS);

    await expect(sent).resolves.toBeFalsy();
    expect(ana.client.state).toMatchObject({
      canAct: true,
      notice: { message: "The room couldn't confirm your request." },
      status: "open",
    });
  });

  it("settles all outstanding room commands and clears their timers on stop", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");
    const configured = ana.client.send({ locked: true, type: "configure" });

    const kicked = ana.client.send({
      playerId: ben.client.state.playerId ?? "",
      type: "kick",
    });

    ana.client.stop();

    await expect(Promise.all([configured, kicked])).resolves.toStrictEqual([
      false,
      false,
    ]);
    vi.advanceTimersByTime(REPLY_TIMEOUT_MS);
    expect(ana.client.state.notice).toBeNull();
  });
});

describe("leaving the room", () => {
  it("lets a player leave while a move waits for the room", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    await net.join("Ben");

    const started = ana.client.send({
      moveSeq: shownMoveSeq(ana),
      type: "start",
    });

    const left = ana.client.send({ type: "leave" });
    await net.flush();

    await expect(started).resolves.toBeTruthy();
    await expect(left).resolves.toBeTruthy();
    expect(ana.client.state).toMatchObject({
      playerId: null,
      status: "removed",
    });
    expect(ana.token).toBeNull();
    expect(
      net.stored().game.players.map((player) => player.name)
    ).toStrictEqual(["Ben"]);
  });

  it("forgets a kicked player and stops", async () => {
    const net = await network();
    const ana = await net.join("Ana");
    const ben = await net.join("Ben");
    const benId = ben.client.state.playerId ?? "";

    const sent = ana.client.send({ playerId: benId, type: "kick" });
    await net.flush();

    await expect(sent).resolves.toBeTruthy();
    expect(ben.client.state).toMatchObject({
      playerId: null,
      status: "removed",
    });
    expect(ben.token).toBeNull();
  });
});

const scripted = (overrides: Partial<RoomClientDeps> = {}) => {
  const frames: string[] = [];
  let token: string | null = "saved-token";
  let closed = false;
  let replacements = 0;
  let retries = 0;

  const client = createRoomClient({
    newId: () => crypto.randomUUID(),
    roomExists: async () => await Promise.resolve(true),
    socket: {
      close: () => {
        closed = true;
      },
      isOpen: () => !closed,
      reconnect: () => {
        retries += 1;
      },
      replace: () => {
        replacements += 1;
      },
      send: (frame) => {
        frames.push(frame);

        return !closed;
      },
    },
    token: {
      claim: (candidate) => {
        token ??= candidate;

        return token;
      },
      clear: () => {
        token = null;
      },
      get: () => token,
    },
    watchPreference: { get: () => false, set: () => {} },
    ...overrides,
  });

  return {
    client,
    frames,
    isClosed: () => closed,
    replacements: () => replacements,
    retries: () => retries,
    token: () => token,
  };
};

const firstJoin = () => {
  let saved: string | null = null;

  const room = scripted({
    token: {
      claim: (candidate) => {
        saved ??= candidate;

        return saved;
      },
      clear: () => {
        saved = null;
      },
      get: () => saved,
    },
  });

  room.client.opened();

  return { ...room, saved: () => saved };
};

const staysInRoomAfterClose = (code: number) => {
  const { client } = scripted();
  client.opened();
  client.closed(code, 0);

  return client.state.staysInRoom;
};

describe("the room client on its own", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("on a first join", () => {
    it("saves a new token before sending the join that carries it", () => {
      const events: string[] = [];
      let saved: string | null = null;
      const frames: string[] = [];

      const { client } = scripted({
        socket: {
          close: () => {},
          isOpen: () => true,
          reconnect: () => {},
          replace: () => {},
          send: (frame) => {
            frames.push(frame);
            events.push(`sent ${frame}`);

            return true;
          },
        },
        token: {
          claim: (candidate) => {
            saved ??= candidate;
            events.push(`saved ${saved}`);

            return saved;
          },
          clear: () => {
            saved = null;
          },
          get: () => saved,
        },
      });

      client.opened();
      client.join("Ana", 3);

      const join = parseClientMessage(frames.at(-1) ?? "");

      expect(join).toStrictEqual({
        avatar: 3,
        name: "Ana",
        token: saved,
        type: "join",
      });
      expect(saved).toMatch(REJOIN_TOKEN_PATTERN);
      expect(events).toStrictEqual([`saved ${saved}`, `sent ${frames.at(-1)}`]);
    });

    it("resends the join with the same token after the join times out", () => {
      const room = firstJoin();
      room.client.join("Ana", 3);
      const token = room.saved();

      vi.advanceTimersByTime(REPLY_TIMEOUT_MS);
      expect(room.replacements()).toBe(1);
      expect(room.saved()).toBe(token);

      room.client.opened();

      expect(parseClientMessage(room.frames.at(-1) ?? "")).toStrictEqual({
        avatar: 3,
        name: "Ana",
        token,
        type: "join",
      });

      room.client.received({ playerId: "ana", receipts: [], type: "welcome" });
      room.client.opened();

      expect(parseClientMessage(room.frames.at(-1) ?? "")).toStrictEqual({
        name: "",
        token,
        type: "join",
      });
    });

    it("forgets the token when the Room refuses the join", () => {
      const room = firstJoin();
      room.client.join("Ana");
      room.client.received({
        message: "This room is locked. Ask the host to unlock it.",
        type: "error",
      });

      expect(room.saved()).toBeNull();
      expect(room.client.state).toMatchObject({
        joinError: "This room is locked. Ask the host to unlock it.",
        needsName: true,
      });
    });

    it("shows the Room's refusal instead of a stale reconnect error after a join retry fails", () => {
      const room = firstJoin();
      room.client.join("Ana", 3);

      vi.advanceTimersByTime(REPLY_TIMEOUT_MS);
      expect(room.client.state).toMatchObject({
        joinError: "Connection lost while joining. Reconnecting…",
        joining: false,
      });

      room.client.opened();
      expect(room.client.state).toMatchObject({
        joinError: "",
        joining: true,
      });

      room.client.received({
        message: "Someone here is already called Ana.",
        type: "error",
      });

      expect(room.saved()).toBeNull();
      expect(room.client.state).toMatchObject({
        joinError: "Someone here is already called Ana.",
        joining: false,
        needsName: true,
        status: "open",
      });
    });

    it("clears a newly minted token when the join frame fails to send", () => {
      let saved: string | null = null;
      let canSend = false;
      const frames: string[] = [];

      const { client } = scripted({
        socket: {
          close: () => {},
          isOpen: () => true,
          reconnect: () => {},
          replace: () => {},
          send: (frame) => {
            if (!canSend) {
              return false;
            }

            frames.push(frame);

            return true;
          },
        },
        token: {
          claim: (candidate) => {
            saved ??= candidate;

            return saved;
          },
          clear: () => {
            saved = null;
          },
          get: () => saved,
        },
      });

      client.opened();
      client.join("Ana");

      expect(saved).toBeNull();
      expect(client.state).toMatchObject({
        joinError: "Not connected yet. Try again in a moment.",
        joining: false,
      });

      canSend = true;
      client.opened();
      expect(frames).toStrictEqual([]);
      expect(client.state.needsName).toBeTruthy();
    });

    it("keeps a token saved by another tab when the join frame fails to send", () => {
      const otherTabToken = crypto.randomUUID();
      let saved: string | null = null;

      const { client } = scripted({
        socket: {
          close: () => {},
          isOpen: () => true,
          reconnect: () => {},
          replace: () => {},
          send: () => false,
        },
        token: {
          claim: (candidate) => {
            saved ??= candidate;

            return saved;
          },
          clear: () => {
            saved = null;
          },
          get: () => saved,
        },
      });

      client.opened();
      saved = otherTabToken;
      client.join("Ana");

      expect(saved).toBe(otherTabToken);
      expect(client.state.joinError).toBe(
        "Not connected yet. Try again in a moment."
      );
    });
  });

  it("asks for a name again when the saved token is refused", () => {
    const { client, frames, token } = scripted();
    client.opened();

    expect(frames).toStrictEqual([
      JSON.stringify({ name: "", token: "saved-token", type: "join" }),
    ]);

    client.received({ message: "This room is full.", type: "error" });

    expect(client.state).toMatchObject({
      needsName: true,
      notice: { message: "This room is full." },
      playerId: null,
      status: "open",
    });
    expect(token()).toBeNull();
  });

  it("stops when a re-check finds the room gone", async () => {
    const { client, isClosed } = scripted({
      roomExists: async () => await Promise.resolve(false),
    });

    client.opened();
    client.closed(DROPPED_CLOSE_CODE, 1);
    await vi.advanceTimersByTimeAsync(0);

    expect(client.state.status).toBe("missing");
    expect(isClosed()).toBeTruthy();
  });

  it("doesn't re-check the room on every retry", async () => {
    let checks = 0;

    const { client } = scripted({
      roomExists: async () => {
        checks += 1;

        return await Promise.resolve(true);
      },
    });

    client.opened();

    for (const retryCount of [1, 2, 3, 4, 5, 6]) {
      client.closed(DROPPED_CLOSE_CODE, retryCount);
    }

    await vi.advanceTimersByTimeAsync(0);
    expect(checks).toBe(3);
  });

  it("retries the current socket after a missed heartbeat", () => {
    const { client, replacements, retries } = scripted();
    client.opened();
    client.heartbeatMissed();
    expect(retries()).toBe(1);
    expect(replacements()).toBe(0);

    client.stop();
    client.heartbeatMissed();
    expect(retries()).toBe(1);
  });

  it("starts a fresh connection on retry until the room is gone", () => {
    const { client, replacements } = scripted();
    client.retry();
    expect(replacements()).toBe(1);

    client.closed(ROOM_REMOVED_CLOSE_CODE, 0);
    client.retry();
    expect(replacements()).toBe(1);
  });

  it("stays in the room while reconnecting or updating, but not once the room is missing, removed or busy", () => {
    expect({
      busy: staysInRoomAfterClose(ROOM_BUSY_CLOSE_CODE),
      missing: staysInRoomAfterClose(ROOM_MISSING_CLOSE_CODE),
      reconnecting: staysInRoomAfterClose(DROPPED_CLOSE_CODE),
      removed: staysInRoomAfterClose(ROOM_REMOVED_CLOSE_CODE),
      updating: staysInRoomAfterClose(ROOM_UPDATING_CLOSE_CODE),
    }).toStrictEqual({
      busy: false,
      missing: false,
      reconnecting: true,
      removed: false,
      updating: true,
    });
  });

  it("keeps its token on 4005, stops reconnecting, and tries again when asked", () => {
    const { client, isClosed, replacements, token } = scripted();
    client.opened();
    client.closed(ROOM_BUSY_CLOSE_CODE, 0);
    vi.advanceTimersByTime(RESYNC_TIMEOUT_MS);

    expect({
      closed: isClosed(),
      replacements: replacements(),
      status: client.state.status,
      token: token(),
    }).toStrictEqual({
      closed: true,
      replacements: 0,
      status: "busy",
      token: "saved-token",
    });

    client.returnToRoom();

    expect(replacements()).toBe(1);
    expect(client.state.status).toBe("reconnecting");
  });

  it("reconnects a Visitor whose join window ran out while the page is showing", () => {
    const { client, isClosed } = scripted({
      token: { claim: () => null, clear: () => {}, get: () => null },
    });

    client.browserStateChanged({ online: true, visible: true });
    client.opened();
    client.closed(VISITOR_EXPIRED_CLOSE_CODE, 0);

    expect(client.state).toMatchObject({
      needsName: true,
      status: "reconnecting",
    });
    expect(isClosed()).toBeFalsy();
  });

  it("waits for a hidden page to show again before reconnecting a Visitor whose join window ran out", () => {
    const { client, isClosed, replacements } = scripted({
      token: { claim: () => null, clear: () => {}, get: () => null },
    });

    client.browserStateChanged({ online: true, visible: false });
    client.opened();
    client.closed(VISITOR_EXPIRED_CLOSE_CODE, 0);
    vi.advanceTimersByTime(RESYNC_TIMEOUT_MS * 3);

    expect({
      closed: isClosed(),
      replacements: replacements(),
      status: client.state.status,
    }).toStrictEqual({
      closed: true,
      replacements: 0,
      status: "reconnecting",
    });

    client.browserStateChanged({ online: true, visible: true });

    expect(replacements()).toBe(1);
  });

  it("keeps its token and shows updating status on 4003", async () => {
    let exists = true;

    const { client, isClosed, replacements, token } = scripted({
      roomExists: async () => await Promise.resolve(exists),
    });

    client.opened();
    client.closed(ROOM_UPDATING_CLOSE_CODE, 0);

    vi.advanceTimersByTime(RESYNC_TIMEOUT_MS);
    const statusAfterResync = client.state.status;
    const replacementsAfterResync = replacements();

    client.browserStateChanged({ online: true, visible: false });
    client.browserStateChanged({ online: true, visible: true });

    expect({
      closed: isClosed(),
      replacementsAfterReturn: replacements(),
      replacementsAfterResync,
      statusAfterResync,
      statusAfterReturn: client.state.status,
      token: token(),
    }).toStrictEqual({
      closed: false,
      replacementsAfterReturn: 2,
      replacementsAfterResync: 1,
      statusAfterResync: "updating",
      statusAfterReturn: "updating",
      token: "saved-token",
    });

    exists = false;
    client.closed(ROOM_UPDATING_CLOSE_CODE, 1);
    await vi.advanceTimersByTimeAsync(0);

    expect(client.state.status).toBe("missing");
  });

  it("keeps its token on 4004, stops reconnecting and asks for a reload", () => {
    let reloads = 0;

    const { client, isClosed, token } = scripted({
      reloadRequired: () => {
        reloads += 1;
      },
    });

    client.opened();
    client.closed(RELOAD_REQUIRED_CLOSE_CODE, 0);

    expect({
      closed: isClosed(),
      reloads,
      status: client.state.status,
      token: token(),
    }).toStrictEqual({
      closed: true,
      reloads: 1,
      status: "reloadRequired",
      token: "saved-token",
    });
  });
});
