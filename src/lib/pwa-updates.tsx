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
  let requested: WaitingUpdate | undefined;
  let reloading = false;

  const registry: RoomHoldRegistry = {
    register: (hold) => {
      setRoomHold(() => hold);
    },
    release: (hold) => {
      setRoomHold((current) => (current === hold ? undefined : current));
    },
  };

  createEffect(
    () => {
      const holdingRoom = Boolean(roomRoute()) && (roomHold()?.() ?? true);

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
        reloading = true;
        update.browser.reload();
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
