import { makePersisted } from "@solid-primitives/storage";
import { PartySocket } from "partysocket";
import { createMemo, createSignal, onSettled, untrack } from "solid-js";

import { parseSavedAvatar } from "../game/avatars";
import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_PING,
  parseServerMessage,
  PROTOCOL_QUERY_PARAM,
  PROTOCOL_VERSION,
  REJOIN_SUBPROTOCOL_PREFIX,
  REJOIN_TOKEN_PATTERN,
  ROOM_SUBPROTOCOL,
  RELOAD_REQUIRED_CLOSE_CODE,
  ROOM_BUSY_CLOSE_CODE,
  ROOM_MISSING_CLOSE_CODE,
  ROOM_PARTY,
  ROOM_REMOVED_CLOSE_CODE,
} from "../game/protocol";
import { browserStorage } from "./browser-storage";
import { makeSteadyHeartbeat } from "./heartbeat";
import {
  AVATAR_KEY,
  forgetRoom,
  NAME_KEY,
  rememberRoom,
  tokenKey,
} from "./recent-rooms";
import { createRoomClient } from "./room-client";
import { roomExists } from "./room-functions";

const RETRY_DELAY_MS = 1500;

const HEARTBEAT = {
  interval: HEARTBEAT_INTERVAL_MS,
  message: HEARTBEAT_PING,
  wait: 5000,
};

const FRESH_PARAM = "fresh";
const PROTOCOL_RELOAD_KEY = "flip7:protocol-reload";

/** Opens the Room. `reload` reloads the page onto the current release. */
export const createRoomConnection = (code: string, reload: () => void) => {
  const profileStorage = browserStorage(() => localStorage);
  const tabStorage = browserStorage(() => sessionStorage);

  const [savedName, setSavedName] = makePersisted(
    createSignal("", { ownedWrite: true }),
    {
      deserialize: (name) => name,
      name: NAME_KEY,
      serialize: (name) => name,
      storage: profileStorage,
    }
  );

  const [savedAvatar, setSavedAvatar] = makePersisted(
    createSignal<number | null>(null, { ownedWrite: true }),
    {
      deserialize: parseSavedAvatar,
      name: AVATAR_KEY,
      serialize: (avatar: number | null) => String(avatar ?? ""),
      storage: profileStorage,
    }
  );

  const fresh =
    import.meta.env.DEV &&
    new URLSearchParams(globalThis.location?.search).has(FRESH_PARAM);

  const tokenStorage = fresh ? tabStorage : profileStorage;

  const roomTokenKey = tokenKey(code);

  const readToken = () => {
    const saved = tokenStorage.getItem(roomTokenKey);

    return saved !== null && REJOIN_TOKEN_PATTERN.test(saved) ? saved : null;
  };

  let token = readToken();

  const [watchPreference, setWatchPreference] = makePersisted(
    createSignal(false, { ownedWrite: true }),
    {
      deserialize: (data) => data === "watch",
      name: `flip7:watch:${code}`,
      serialize: (watching) => (watching ? "watch" : ""),
      storage: tabStorage,
    }
  );

  let socket: PartySocket | null = null;

  const client = createRoomClient({
    newId: () => crypto.randomUUID(),
    // WARNING: Reload once per protocol version, so a tab served stale assets can't loop.
    reloadRequired: () => {
      const version = String(PROTOCOL_VERSION);

      if (tabStorage.getItem(PROTOCOL_RELOAD_KEY) === version) {
        return;
      }

      tabStorage.setItem(PROTOCOL_RELOAD_KEY, version);

      if (tabStorage.getItem(PROTOCOL_RELOAD_KEY) === version) {
        reload();
      }
    },
    roomExists: async () => await roomExists(code),
    socket: {
      close: () => {
        const closing = socket;
        socket = null;
        closing?.close();
      },
      isOpen: () => socket?.readyState === PartySocket.OPEN,
      reconnect: () => {
        socket?.reconnect();
      },
      // WARNING: a PartySocket that sat through iOS backgrounding can stop retrying, so build a new one.
      replace: () => {
        const stale = socket;
        socket = null;
        stale?.close();
        connect();
      },
      send: (frame) => {
        if (socket?.readyState !== PartySocket.OPEN) {
          return false;
        }

        socket.send(frame);

        return true;
      },
    },
    watchPreference: {
      get: () => untrack(watchPreference),
      set: (watching) => {
        setWatchPreference(watching);
      },
    },
    token: {
      // WARNING: Recheck storage before minting a token, or this tab can overwrite another tab’s seat.
      claim: (candidate) => {
        const saved = readToken();

        if (saved !== null) {
          token = saved;
          rememberRoom(tokenStorage, code, Date.now());

          return saved;
        }

        tokenStorage.setItem(roomTokenKey, candidate);

        if (readToken() !== candidate) {
          return null;
        }

        token = candidate;
        rememberRoom(tokenStorage, code, Date.now());

        return candidate;
      },
      clear: () => {
        if (token !== null && token === readToken()) {
          forgetRoom(tokenStorage, code);
        }

        token = null;
      },
      get: () => (token ??= readToken()),
    },
  });

  const [state, setState] = createSignal(client.state, { ownedWrite: true });
  client.subscribe((next) => {
    setState(next);
  });

  const connect = () => {
    const ws = new PartySocket({
      host: location.host,
      maxEnqueuedMessages: 0,
      minReconnectionDelay: RETRY_DELAY_MS,
      party: ROOM_PARTY,
      protocol: location.protocol === "https:" ? "wss" : "ws",
      protocols: () =>
        token !== null && REJOIN_TOKEN_PATTERN.test(token)
          ? [ROOM_SUBPROTOCOL, REJOIN_SUBPROTOCOL_PREFIX + token]
          : null,
      query: { [PROTOCOL_QUERY_PARAM]: String(PROTOCOL_VERSION) },
      room: code,
      shouldReconnectOnClose: ({ code: closeCode }) =>
        closeCode !== ROOM_REMOVED_CLOSE_CODE &&
        closeCode !== ROOM_MISSING_CLOSE_CODE &&
        closeCode !== RELOAD_REQUIRED_CLOSE_CODE &&
        closeCode !== ROOM_BUSY_CLOSE_CODE,
    });

    socket = ws;
    makeSteadyHeartbeat(ws, HEARTBEAT, () => {
      if (ws === socket) {
        client.heartbeatMissed();
      }
    });

    ws.addEventListener("open", () => {
      if (ws === socket) {
        client.opened();
      }
    });
    ws.addEventListener("message", (event: MessageEvent<string>) => {
      if (ws !== socket || ws.readyState !== PartySocket.OPEN) {
        return;
      }

      const message = parseServerMessage(event.data);

      if (message) {
        client.received(message);
      }
    });
    ws.addEventListener("close", (event) => {
      if (ws === socket) {
        client.closed(event.code, ws.retryCount);
      }
    });
  };

  const reportBrowserState = () => {
    client.browserStateChanged({
      online: navigator.onLine,
      visible: document.visibilityState === "visible",
    });
  };

  onSettled(() => {
    reportBrowserState();
    window.addEventListener("online", reportBrowserState);
    window.addEventListener("offline", reportBrowserState);
    document.addEventListener("visibilitychange", reportBrowserState);
    connect();

    return () => {
      window.removeEventListener("online", reportBrowserState);
      window.removeEventListener("offline", reportBrowserState);
      document.removeEventListener("visibilitychange", reportBrowserState);
      client.stop();
    };
  });

  return {
    canAct: createMemo(() => state().canAct),
    chat: {
      react: client.react,
      send: client.chat,
      typing: client.typing,
    },
    clearJoinError: client.clearJoinError,
    join: (name: string, avatar: number) => {
      setSavedName(name);
      setSavedAvatar(avatar);
      client.join(name, avatar);
    },
    joinError: () => state().joinError,
    joining: () => state().joining,
    needsName: createMemo(() => state().needsName),
    notice: () => state().notice,
    online: createMemo(() => state().online),
    playerId: createMemo(() => state().playerId),
    room: createMemo(() => state().room),
    preview: createMemo(() => state().preview),
    retry: client.retry,
    returnToRoom: client.returnToRoom,
    savedAvatar,
    savedName,
    send: client.send,
    status: createMemo(() => state().status),
    staysInRoom: createMemo(() => state().staysInRoom),
    typing: createMemo(() => state().typing),
    stopWatching: client.stopWatching,
    syncId: createMemo(() => state().syncId),
    watch: client.watch,
    watchError: () => state().watchError,
    watchInstead: client.watchInstead,
    watchPending: () => state().watchPending,
    watching: createMemo(() => state().watching),
  };
};

export type RoomConnection = ReturnType<typeof createRoomConnection>;

export type ChatControls = RoomConnection["chat"];
