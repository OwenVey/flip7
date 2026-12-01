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
 * Returns a callback that releases any Room update hold, so a waiting service
 * worker applies and reloads the page. With no update on the way it reloads
 * at once, and a second call always reloads.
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
  let activeHold: RoomHold | undefined;
  let requested: WaitingUpdate | undefined;
  let reloading = false;

  const reload = (browser: PwaUpdateBrowser) => {
    if (!reloading) {
      reloading = true;
      browser.reload();
    }
  };

  const registry: RoomHoldRegistry = {
    forceReload: () => {
      const browser = props.browser ?? browserUpdates;

      if (forcingReload()) {
        reload(browser);

        return;
      }

      setForcingReload(true);

      if (!waiting() && !activated()) {
        void (async () => {
          if ((await browser.checkForUpdate?.()) !== true) {
            reload(browser);
          }
        })();
      }
    },
    register: (hold) => {
      activeHold = hold;
      setRoomHold(() => hold);
    },
    release: (hold) => {
      if (activeHold === hold) {
        activeHold = undefined;
        setRoomHold(undefined);
        setForcingReload(false);
      }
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
        reload(update.browser);
      } else if (update.waiting && update.waiting !== requested) {
        requested = update.waiting;
        void update.waiting.apply();
      }
    }
  );

  onSettled(() =>
    (props.browser ?? browserUpdates).watch({
      activated: () => {
        setActivated(true);
      },
      waiting: (apply) => {
        setWaiting({ apply });
      },
    })
  );

  return <RoomHolds value={registry}>{props.children}</RoomHolds>;
};
