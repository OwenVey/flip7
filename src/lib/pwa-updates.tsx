import { useMatch } from "@solidjs/router";
import {
  createContext,
  createEffect,
  createSignal,
  onSettled,
  useContext,
} from "solid-js";
import type { Accessor, ParentProps } from "solid-js";

import { normalizeCode } from "../game/protocol";
import { browserUpdates } from "./service-worker-updates";
import type { ApplyUpdate, PwaUpdateBrowser } from "./service-worker-updates";

/** Reports whether the open Room has state an update reload would lose. */
type RoomHold = Accessor<boolean>;

interface RoomHoldRegistry {
  forceReload: () => void;
  register: (hold: RoomHold) => void;
  release: (hold: RoomHold) => void;
}

const FORCE_RELOAD_FALLBACK_MS = 3000;

const RoomHolds = createContext<RoomHoldRegistry>();

/** Holds PWA updates while `hold` is true and the Room is mounted. */
export const holdUpdatesInRoom = (hold: RoomHold) => {
  const registry = useContext(RoomHolds);

  onSettled(() => {
    registry?.register(hold);

    return () => {
      registry?.release(hold);
    };
  });
};

/**
 * Returns a callback that bypasses any Room update hold, checks for and applies
 * a waiting service worker, and reloads once it activates (or after a short
 * fallback timeout).
 */
export const useForceReload = () => {
  const registry = useContext(RoomHolds);

  return () => {
    if (registry === undefined) {
      browserUpdates.reload();
    } else {
      registry.forceReload();
    }
  };
};

interface WaitingUpdate {
  apply: ApplyUpdate;
}

export const PwaUpdates = (
  props: ParentProps<{ browser?: PwaUpdateBrowser }>
) => {
  const roomRoute = useMatch(() => "/room/:code", {
    code: (value) => normalizeCode(value) !== null,
  });

  const [roomHold, setRoomHold] = createSignal<RoomHold>();
  const [waiting, setWaiting] = createSignal<WaitingUpdate>();
  const [activated, setActivated] = createSignal(false);
  const [forcingReload, setForcingReload] = createSignal(false);
  let requested: WaitingUpdate | undefined;
  let reloading = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined;

  const clearFallback = () => {
    if (fallbackTimer !== undefined) {
      clearTimeout(fallbackTimer);
      fallbackTimer = undefined;
    }
  };

  const triggerReload = (browser: PwaUpdateBrowser) => {
    if (reloading) {
      return;
    }

    clearFallback();
    reloading = true;
    browser.reload();
  };

  const registry: RoomHoldRegistry = {
    forceReload: () => {
      if (reloading) {
        return;
      }

      const browser = props.browser ?? browserUpdates;
      setForcingReload(true);

      if (activated()) {
        triggerReload(browser);

        return;
      }

      const pending = waiting();

      if (pending) {
        if (pending !== requested) {
          requested = pending;
          void pending.apply();
        }

        fallbackTimer ??= setTimeout(() => {
          triggerReload(browser);
        }, FORCE_RELOAD_FALLBACK_MS);

        return;
      }

      if (!browser.checkForUpdate) {
        triggerReload(browser);

        return;
      }

      fallbackTimer ??= setTimeout(() => {
        triggerReload(browser);
      }, FORCE_RELOAD_FALLBACK_MS);

      const check = browser.checkForUpdate;

      void (async () => {
        const hasRegistration = await check();

        if (!hasRegistration && !waiting() && !activated()) {
          triggerReload(browser);
        }
      })();
    },
    register: (hold) => {
      setRoomHold(() => hold);
    },
    release: (hold) => {
      setRoomHold((current) => (current === hold ? undefined : current));
    },
  };

  createEffect(
    () => {
      const holdingRoom =
        !forcingReload() && Boolean(roomRoute()) && (roomHold()?.() ?? true);

      return {
        activated: activated(),
        browser: props.browser ?? browserUpdates,
        held: holdingRoom,
        waiting: waiting(),
      };
    },
    (update) => {
      if (update.held || reloading) {
        return;
      }

      if (update.activated) {
        triggerReload(update.browser);
      } else if (update.waiting && update.waiting !== requested) {
        requested = update.waiting;
        void update.waiting.apply();
      }
    }
  );

  onSettled(() => {
    const stop = (props.browser ?? browserUpdates).watch({
      activated: () => {
        setActivated(true);
      },
      waiting: (apply) => {
        setWaiting({ apply });
      },
    });

    return () => {
      clearFallback();
      stop?.();
    };
  });

  return <RoomHolds value={registry}>{props.children}</RoomHolds>;
};
