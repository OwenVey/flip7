import type { ClientMessage } from "./client-message";
import type { Player } from "./player";

export const REQUEST_LIMIT_WINDOW_MS = 5000;
const REQUEST_LIMITS = { chat: 4, react: 12, sync: 3 } as const;

interface Window {
  count: number;
  endsAt: number;
}

const take = (window: Window | undefined, now: number) => {
  if (window && now < window.endsAt) {
    window.count += 1;

    return window;
  }

  return { count: 1, endsAt: now + REQUEST_LIMIT_WINDOW_MS };
};

/** The windows are short-lived and do not require Room storage writes. */
export const createRoomRequestLimits = () => {
  const byPlayer = new Map<string, Partial<Record<"chat" | "react", Window>>>();

  const syncByConnection = new Map<string, Window>();

  return {
    exceeded(
      type: ClientMessage["type"],
      connectionId: string,
      admitted: boolean,
      player: Player | undefined,
      now: number
    ) {
      if (
        type === "sync" ||
        (admitted && (type === "join" || type === "watch"))
      ) {
        const window = take(syncByConnection.get(connectionId), now);
        syncByConnection.set(connectionId, window);

        return window.count > REQUEST_LIMITS.sync ? "sync" : null;
      }

      if (!player || (type !== "chat" && type !== "react")) {
        return null;
      }

      for (const [playerId, windows] of byPlayer) {
        if (Object.values(windows).every((window) => now >= window.endsAt)) {
          byPlayer.delete(playerId);
        }
      }

      const windows = byPlayer.get(player.id) ?? {};
      const window = take(windows[type], now);
      windows[type] = window;
      byPlayer.set(player.id, windows);

      return window.count > REQUEST_LIMITS[type] ? type : null;
    },
    disconnect(connectionId: string) {
      syncByConnection.delete(connectionId);
    },
  };
};
