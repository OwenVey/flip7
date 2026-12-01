import { Title } from "@solidjs/meta";
import type { RouteSectionProps } from "@solidjs/router";
import { createRouter, memoryHistory } from "@solidjs/router";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { flush } from "solid-js";
import type { ComponentProps } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import faviconUrl from "../../assets/favicon.svg?url";
import { parseClientMessage } from "../../game/client-message";
import {
  addPlayer,
  chat,
  createGame,
  hit,
  reactToChat,
  startGame,
} from "../../game/engine";
import { waitingOn } from "../../game/moves";
import type { ServerMessage } from "../../game/protocol";
import {
  PROTOCOL_VERSION,
  RELOAD_REQUIRED_CLOSE_CODE,
  ROOM_REMOVED_CLOSE_CODE,
  toRoomPreview,
  toStateMessage,
} from "../../game/protocol";
import { MOTION_PREFERENCE_QUERY } from "../../lib/motion";
import { PwaUpdates } from "../../lib/pwa-updates";
import { NAME_KEY, tokenKey } from "../../lib/recent-rooms";
import { gameAtFirstTurn, random } from "../../test/deal-game";
import RoomPage from "./[code]";

class TestSocket extends EventTarget {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static current: TestSocket | undefined;
  readyState: number = TestSocket.OPEN;
  readonly sent: string[] = [];

  constructor() {
    super();
    TestSocket.current = this;
  }

  close() {
    this.readyState = TestSocket.CLOSED;
  }

  send(frame: string) {
    this.sent.push(frame);
  }
}

const roomCode = "ABCDE";
const roomTitle = `Room ${roomCode} · Flip 7`;
const moveTitle = `Your move · ${roomTitle}`;
const iconSelector = 'link[rel="icon"][type="image/svg+xml"]';

const receive = (socket: EventTarget, message: ServerMessage) => {
  socket.dispatchEvent(
    new MessageEvent("message", { data: JSON.stringify(message) })
  );
};

const advanceTime = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  flush();
};

const stubRoomBrowser = (animate = false) => {
  vi.useFakeTimers();
  // oxlint-disable-next-line landmines-testing/no-test-doubles -- jsdom lacks matchMedia.
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), {
      matches: animate && query === MOTION_PREFERENCE_QUERY,
    })
  );
  // oxlint-disable-next-line landmines-testing/no-test-doubles -- Supply Worker frames at the browser transport boundary in jsdom.
  vi.stubGlobal("WebSocket", TestSocket);
};

type UpdateBrowser = NonNullable<ComponentProps<typeof PwaUpdates>["browser"]>;

const renderRoom = (
  history: ReturnType<typeof memoryHistory>,
  browser?: UpdateBrowser
) => {
  const Router = createRouter({
    history,
    routes: [
      {
        component: (props: Omit<RouteSectionProps, "children">) => (
          <RoomPage {...props} params={{ code: props.params.code ?? "" }} />
        ),
        path: "/room/:code",
      },
      { component: () => <Title>Home</Title>, path: "/" },
    ],
  });

  render(() => (
    <Router>
      {(props) => <PwaUpdates browser={browser}>{props.children}</PwaUpdates>}
    </Router>
  ));
};

const pwaUpdateBrowser = () => {
  let subscribed: Parameters<UpdateBrowser["watch"]>[0] | undefined;
  const reload = vi.fn<() => void>();
  const apply = vi.fn<() => Promise<void>>();

  const browser: UpdateBrowser = {
    checkForUpdate: async () => await Promise.resolve(true),
    reload,
    watch: (events) => {
      subscribed = events;

      return () => {
        subscribed = undefined;
      };
    },
  };

  return {
    apply,
    browser,
    checkForUpdate: vi.spyOn(browser, "checkForUpdate"),
    reload,
    activate: () => {
      subscribed?.activated();
      flush();
    },
    announce: () => {
      subscribed?.waiting(apply);
      flush();
    },
  };
};

describe(RoomPage, () => {
  afterEach(() => {
    cleanup();
    document.head.querySelector(iconSelector)?.remove();
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("checks for a service worker after a protocol mismatch and reloads once on activation", async () => {
    stubRoomBrowser();
    const update = pwaUpdateBrowser();
    renderRoom(memoryHistory(`/room/${roomCode}`), update.browser);
    await advanceTime(0);

    TestSocket.current?.dispatchEvent(
      new CloseEvent("close", { code: RELOAD_REQUIRED_CLOSE_CODE })
    );
    flush();

    expect(update.checkForUpdate).toHaveBeenCalledOnce();
    update.announce();
    expect(update.apply).toHaveBeenCalledOnce();
    expect(update.reload).not.toHaveBeenCalled();
    update.activate();
    await advanceTime(3000);
    expect(update.reload).toHaveBeenCalledOnce();
  });

  it.each(["guard active", "storage denied"])(
    "holds the service worker update until manual reload when %s",
    async (scenario) => {
      stubRoomBrowser();
      const update = pwaUpdateBrowser();

      if (scenario === "guard active") {
        sessionStorage.setItem(
          "flip7:protocol-reload",
          String(PROTOCOL_VERSION)
        );
      } else {
        // oxlint-disable-next-line landmines-testing/no-test-doubles -- Simulate the browser denying writes at the storage boundary.
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
          throw new DOMException("Storage denied", "QuotaExceededError");
        });
      }

      renderRoom(memoryHistory(`/room/${roomCode}`), update.browser);
      await advanceTime(0);
      update.announce();

      TestSocket.current?.dispatchEvent(
        new CloseEvent("close", { code: RELOAD_REQUIRED_CLOSE_CODE })
      );
      await advanceTime(3000);

      expect(update.apply).not.toHaveBeenCalled();
      expect(update.reload).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Reload" }));
      flush();
      expect(update.apply).toHaveBeenCalledOnce();
      update.activate();
      expect(update.reload).toHaveBeenCalledOnce();
    }
  );

  it.each(["playing", "reconnecting"])(
    "keeps the tab and chat draft while %s, then applies the update once on leaving",
    async (state) => {
      stubRoomBrowser();
      const update = pwaUpdateBrowser();
      const history = memoryHistory(`/room/${roomCode}`);
      renderRoom(history, update.browser);
      await advanceTime(0);
      const socket = TestSocket.current;

      if (socket === undefined) {
        throw new Error("Expected the room to connect");
      }

      socket.dispatchEvent(new Event("open"));
      receive(socket, {
        playerId: "a",
        receipts: [],
        type: "welcome",
      });
      receive(socket, toStateMessage(roomCode, gameAtFirstTurn()));
      await advanceTime(0);

      const input = screen.getByPlaceholderText("Say something…");
      fireEvent.input(input, { target: { value: "unsent chat" } });
      flush();

      if (state === "reconnecting") {
        socket.dispatchEvent(new CloseEvent("close", { code: 1006 }));
        flush();
      }

      expect(
        Boolean(screen.queryByText("Connection lost. Reconnecting…"))
      ).toBe(state === "reconnecting");
      update.announce();
      expect({
        activationRequests: update.apply.mock.calls.length,
        reloads: update.reload.mock.calls.length,
      }).toStrictEqual({ activationRequests: 0, reloads: 0 });
      expect(screen.getByPlaceholderText("Say something…")).toBe(input);
      expect(input).toHaveValue("unsent chat");

      if (state === "playing") {
        socket.dispatchEvent(
          new CloseEvent("close", { code: ROOM_REMOVED_CLOSE_CODE })
        );
      } else {
        history.set({ replace: false, scroll: false, value: "/" });
      }

      flush();

      const requestsAfterLeaving = update.apply.mock.calls.length;
      flush();
      const requestsAfterSettling = update.apply.mock.calls.length;
      update.announce();
      update.activate();
      update.activate();
      expect({
        requestsAfterLeaving,
        requestsAfterSettling,
        requestsAfterNewerWorker: update.apply.mock.calls.length,
        reloads: update.reload.mock.calls.length,
      }).toStrictEqual({
        requestsAfterLeaving: 1,
        requestsAfterSettling: 1,
        requestsAfterNewerWorker: 2,
        reloads: 1,
      });
    }
  );

  it("holds an update while a half-typed name waits on the join screen", async () => {
    stubRoomBrowser();
    const update = pwaUpdateBrowser();
    renderRoom(memoryHistory(`/room/${roomCode}`), update.browser);
    await advanceTime(0);
    const socket = TestSocket.current;

    if (socket === undefined) {
      throw new Error("Expected the room to connect");
    }

    socket.dispatchEvent(new Event("open"));
    receive(socket, toRoomPreview(roomCode, createGame(), 0));
    await advanceTime(0);

    const input = screen.getByPlaceholderText("What should we call you?");
    fireEvent.input(input, { target: { value: "Half a na" } });
    flush();
    update.announce();

    expect({
      activationRequests: update.apply.mock.calls.length,
      sameInput:
        screen.getByPlaceholderText("What should we call you?") === input,
    }).toStrictEqual({ activationRequests: 0, sameInput: true });
    expect(input).toHaveValue("Half a na");
  });

  it("applies a held update once the next Room is removed after a Room-to-Room navigation", async () => {
    stubRoomBrowser();
    const update = pwaUpdateBrowser();
    const history = memoryHistory(`/room/${roomCode}`);
    renderRoom(history, update.browser);
    await advanceTime(0);
    update.announce();

    history.set({ replace: false, scroll: false, value: "/room/FGHJK" });
    await advanceTime(0);
    const held = update.apply.mock.calls.length;
    TestSocket.current?.dispatchEvent(
      new CloseEvent("close", { code: ROOM_REMOVED_CLOSE_CODE })
    );
    flush();

    expect({
      held,
      afterRemoval: update.apply.mock.calls.length,
    }).toStrictEqual({ afterRemoval: 1, held: 0 });
  });

  it("restores the PWA update hold after leaving a Room that requested a forced reload", async () => {
    stubRoomBrowser();
    const update = pwaUpdateBrowser();
    const history = memoryHistory(`/room/${roomCode}`);
    renderRoom(history, update.browser);
    await advanceTime(0);

    TestSocket.current?.dispatchEvent(
      new CloseEvent("close", { code: RELOAD_REQUIRED_CLOSE_CODE })
    );
    await advanceTime(0);

    history.set({ replace: false, scroll: false, value: "/room/FGHJK" });
    await advanceTime(0);
    update.announce();

    expect({
      activationRequests: update.apply.mock.calls.length,
      reloads: update.reload.mock.calls.length,
    }).toStrictEqual({ activationRequests: 0, reloads: 0 });
  });

  it("applies an update immediately on the home page and reloads after activation", () => {
    const update = pwaUpdateBrowser();
    renderRoom(memoryHistory("/"), update.browser);
    flush();

    update.announce();

    expect(update.apply).toHaveBeenCalledOnce();
    expect(update.reload).not.toHaveBeenCalled();
    update.activate();
    expect(update.reload).toHaveBeenCalledOnce();
  });

  it("ignores a corrupt saved token and asks for a name", async () => {
    stubRoomBrowser();
    localStorage.setItem(tokenKey(roomCode), "not-a-token");
    renderRoom(memoryHistory(`/room/${roomCode}`));
    await advanceTime(0);
    const socket = TestSocket.current;

    if (socket === undefined) {
      throw new Error("Expected the room to connect");
    }

    socket.dispatchEvent(new Event("open"));
    receive(socket, toRoomPreview(roomCode, createGame(), 0));
    flush();

    expect(socket.sent).toStrictEqual([]);
    expect(screen.getByRole("button", { name: "Join room" })).toBeVisible();
  });

  it.each([tokenKey(roomCode), "flip7:recent", `flip7:watch:${roomCode}`])(
    "handles a write failure for %s and reconnects after joining",
    async (blockedKey) => {
      stubRoomBrowser();
      localStorage.setItem(NAME_KEY, "Ada");
      let refuseWrites = false;

      const setLocalItem = localStorage.setItem.bind(localStorage);
      const setSessionItem = sessionStorage.setItem.bind(sessionStorage);
      // oxlint-disable-next-line landmines-testing/no-test-doubles -- jsdom needs a simulated quota failure for the admission write.
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(
        function setItem(this: Storage, key, value) {
          if (refuseWrites && key === blockedKey) {
            throw new DOMException(
              "Storage quota exceeded",
              "QuotaExceededError"
            );
          }

          const write = this === localStorage ? setLocalItem : setSessionItem;
          write(key, value);
        }
      );

      renderRoom(memoryHistory(`/room/${roomCode}`));
      await advanceTime(0);
      const socket = TestSocket.current;

      if (socket === undefined) {
        throw new Error("Expected the room to connect");
      }

      socket.dispatchEvent(new Event("open"));
      const game = createGame();
      receive(socket, toRoomPreview(roomCode, game, 0));
      flush();

      refuseWrites = true;
      screen.getByRole("button", { name: "Join room" }).click();
      flush();

      const tokenWriteBlocked = blockedKey === tokenKey(roomCode);
      expect(socket.sent).toHaveLength(tokenWriteBlocked ? 0 : 1);
      expect(
        screen.queryByText(
          "Allow this browser to save site data before joining."
        ) !== null
      ).toBe(tokenWriteBlocked);

      if (tokenWriteBlocked) {
        refuseWrites = false;
        screen.getByRole("button", { name: "Join room" }).click();
        flush();
      }

      const joined = parseClientMessage(socket.sent.at(-1) ?? "");

      if (joined?.type !== "join") {
        throw new Error("Expected a join");
      }

      addPlayer(game, "ada", "Ada", 1);
      addPlayer(game, "ben", "Ben", 2);
      receive(socket, {
        playerId: "ada",
        receipts: [],
        type: "welcome",
      });
      receive(socket, toStateMessage(roomCode, game));
      await advanceTime(0);
      expect(screen.getByRole("button", { name: "Start game" })).toBeVisible();
      expect(localStorage.getItem(tokenKey(roomCode))).toBe(joined.token);

      socket.close();
      socket.dispatchEvent(new CloseEvent("close", { code: 1006 }));
      await advanceTime(1500);
      const reconnected = TestSocket.current;

      if (reconnected === undefined || reconnected === socket) {
        throw new Error("Expected the room to reconnect");
      }

      reconnected.dispatchEvent(new Event("open"));
      expect(parseClientMessage(reconnected.sent.at(-1) ?? "")).toStrictEqual({
        name: "",
        token: joined.token,
        type: "join",
      });
    }
  );

  it("reuses a token saved by another tab and preserves a newer token on rejection", async () => {
    stubRoomBrowser();
    localStorage.setItem(NAME_KEY, "Ada");
    renderRoom(memoryHistory(`/room/${roomCode}`));
    await advanceTime(0);
    const socket = TestSocket.current;

    if (socket === undefined) {
      throw new Error("Expected the room to connect");
    }

    socket.dispatchEvent(new Event("open"));
    receive(socket, toRoomPreview(roomCode, createGame(), 0));
    flush();

    const token = crypto.randomUUID();
    localStorage.setItem(tokenKey(roomCode), token);
    screen.getByRole("button", { name: "Join room" }).click();
    flush();
    expect(parseClientMessage(socket.sent.at(-1) ?? "")).toMatchObject({
      token,
      type: "join",
    });
    expect(localStorage.getItem(tokenKey(roomCode))).toBe(token);

    const newerToken = crypto.randomUUID();
    localStorage.setItem(tokenKey(roomCode), newerToken);
    receive(socket, { message: "This room is locked.", type: "error" });
    flush();

    expect(localStorage.getItem(tokenKey(roomCode))).toBe(newerToken);
  });

  it("keeps the room title and favicon in sync as the move alert blinks", async () => {
    stubRoomBrowser();
    const visibility = vi.spyOn(document, "visibilityState", "get");

    const setVisibility = (state: DocumentVisibilityState) => {
      // oxlint-disable-next-line landmines-testing/no-test-doubles -- jsdom has no tab switch to change document visibility.
      visibility.mockReturnValue(state);
      document.dispatchEvent(new Event("visibilitychange"));
      flush();
    };

    setVisibility("visible");
    document.head.insertAdjacentHTML(
      "beforeend",
      `<link rel="icon" type="image/svg+xml" href="${faviconUrl}" />`
    );
    const icon = document.head.querySelector(iconSelector);

    const expectAlert = (title: string, hasDot: boolean) => {
      expect(document.title).toBe(title);
      const favicon = decodeURIComponent(icon?.getAttribute("href") ?? "");
      expect(favicon).toMatch(/^data:image\/svg\+xml,<svg/u);
      expect(favicon.includes("<circle")).toBe(hasDot);
    };

    const history = memoryHistory(`/room/${roomCode}`);
    renderRoom(history);
    flush();

    await advanceTime(0);
    const socket = TestSocket.current;

    if (socket === undefined) {
      throw new Error("Expected the room to connect");
    }

    socket.dispatchEvent(new Event("open"));

    const game = createGame();
    addPlayer(game, "ada", "Ada", 1);
    addPlayer(game, "ben", "Ben", 2);
    startGame(game, "ada", () => 0.5);
    const playerId = waitingOn(game)?.playerId;

    if (playerId === undefined) {
      throw new Error("Expected a player to move");
    }

    receive(socket, {
      playerId,
      receipts: [],
      type: "welcome",
    });
    receive(socket, toStateMessage(roomCode, game));
    await advanceTime(0);
    expectAlert(moveTitle, true);

    setVisibility("hidden");
    await advanceTime(0);
    expectAlert("⚡ Your move!", true);
    await advanceTime(1000);
    expectAlert(moveTitle, false);
    await advanceTime(1000);
    expectAlert("⚡ Your move!", true);

    setVisibility("visible");
    await advanceTime(1000);
    expectAlert(moveTitle, true);

    setVisibility("hidden");
    history.set({ replace: false, scroll: false, value: "/" });
    await advanceTime(1000);
    expect(document.title).toBe("Home");
    expect(icon?.getAttribute("href")).toBe(faviconUrl);
  });

  it("keeps the chat draft when the host starts the game", async () => {
    stubRoomBrowser();

    renderRoom(memoryHistory(`/room/${roomCode}`));
    flush();
    await advanceTime(0);
    const socket = TestSocket.current;

    if (socket === undefined) {
      throw new Error("Expected the room to connect");
    }

    socket.dispatchEvent(new Event("open"));

    const game = createGame();
    addPlayer(game, "ada", "Ada", 1);
    addPlayer(game, "ben", "Ben", 2);
    receive(socket, {
      playerId: "ada",
      receipts: [],
      type: "welcome",
    });
    receive(socket, toStateMessage(roomCode, game));
    await advanceTime(0);

    fireEvent.input(screen.getByPlaceholderText("Say something…"), {
      target: { value: "good luck" },
    });
    flush();
    expect(screen.getByPlaceholderText("Say something…")).toHaveValue(
      "good luck"
    );

    startGame(game, "ada", () => 0.5);
    receive(socket, toStateMessage(roomCode, game));
    await advanceTime(0);

    expect(screen.getByPlaceholderText("Say something…")).toHaveValue(
      "good luck"
    );
  });

  it("keeps a confirmed reaction visible during Deal playback", async ({
    onTestFinished,
  }) => {
    stubRoomBrowser(true);
    Object.defineProperty(Element.prototype, "animate", {
      configurable: true,
      value: () => ({ cancel: () => {}, finished: Promise.resolve() }),
    });
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, "animate");
    });

    renderRoom(memoryHistory(`/room/${roomCode}`));
    flush();
    await advanceTime(0);
    const socket = TestSocket.current;

    if (socket === undefined) {
      throw new Error("Expected the room to connect");
    }

    socket.dispatchEvent(new Event("open"));
    const game = gameAtFirstTurn();
    chat(game, "a", "Nice!");
    const messageId = game.logSeq;
    reactToChat(game, "b", messageId, "👍");
    receive(socket, {
      playerId: "b",
      receipts: [],
      type: "welcome",
    });
    receive(socket, toStateMessage(roomCode, game));
    await advanceTime(0);

    game.deck.push({ id: 1003, kind: "number", value: 7 });
    hit(game, "a", random);
    receive(socket, toStateMessage(roomCode, game));
    await advanceTime(0);

    fireEvent.click(screen.getByRole("button", { name: "Thumbs up: 1" }));
    flush();
    expect(screen.queryByRole("button", { name: "Thumbs up: 1" })).toBeNull();

    const command = parseClientMessage(socket.sent.at(-1) ?? "");

    if (command?.type !== "react" || command.requestId === undefined) {
      throw new Error("Expected a reaction command with a request ID");
    }

    reactToChat(game, "b", messageId, null);
    receive(socket, toStateMessage(roomCode, game));
    receive(socket, { requestId: command.requestId, type: "accepted" });
    await advanceTime(0);

    expect(screen.getByText("Ada hits…")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Thumbs up: 1" })).toBeNull();
  });
});
