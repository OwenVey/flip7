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

const RoomUpdateProtection =
  createContext<(protect: Accessor<boolean> | undefined) => void>();

export const protectRoomFromUpdates = (protect: Accessor<boolean>) => {
  const setProtection = useContext(RoomUpdateProtection);

  onSettled(() => {
    setProtection?.(protect);

    return () => {
      setProtection?.(undefined);
    };
  });
};

type ApplyUpdate = () => Promise<void>;

interface PwaUpdateBrowser {
  watch: (events: {
    activated: () => void;
    waiting: (apply: ApplyUpdate) => void;
  }) => (() => void) | undefined;
  reload: () => void;
}

const watchServiceWorker = (
  events: Parameters<PwaUpdateBrowser["watch"]>[0]
) => {
  const { serviceWorker } = navigator;
  let previousController = serviceWorker.controller;

  const controllerChanged = () => {
    const current = serviceWorker.controller;

    if (previousController && current && current !== previousController) {
      events.activated();
    }

    previousController = current;
  };

  serviceWorker.addEventListener("controllerchange", controllerChanged);
  let disposed = false;

  const register = async () => {
    const { registerSW } = await import("virtual:pwa-register");

    if (!disposed) {
      const apply = registerSW({
        immediate: true,
        onNeedRefresh: () => {
          events.waiting(apply);
        },
        // WARNING: The plugin reloads by default when the update takes control.
        onNeedReload: controllerChanged,
      });
    }
  };

  void register();

  return () => {
    disposed = true;
    serviceWorker.removeEventListener("controllerchange", controllerChanged);
  };
};

const browserUpdates: PwaUpdateBrowser = {
  reload: () => {
    window.location.reload();
  },
  watch: (events) =>
    import.meta.env.PROD && "serviceWorker" in navigator
      ? watchServiceWorker(events)
      : undefined,
};

export const PwaUpdates = (
  props: ParentProps<{ browser?: PwaUpdateBrowser }>
) => {
  const roomRoute = useMatch(() => "/room/:code", {
    code: (value) => normalizeCode(value) !== null,
  });

  const [roomProtection, setRoomProtection] = createSignal<Accessor<boolean>>();
  const [waiting, setWaiting] = createSignal<ApplyUpdate>();
  const [activated, setActivated] = createSignal(false);
  let activationRequested = false;
  let reloading = false;

  createEffect(
    () => ({
      activated: activated(),
      browser: props.browser ?? browserUpdates,
      protected: Boolean(roomRoute()) && (roomProtection()?.() ?? true),
      waiting: waiting(),
    }),
    (update) => {
      if (update.protected || reloading) {
        return;
      }

      if (update.activated) {
        reloading = true;
        update.browser.reload();
      } else if (update.waiting && !activationRequested) {
        activationRequested = true;
        void update.waiting();
      }
    }
  );

  onSettled(() =>
    (props.browser ?? browserUpdates).watch({
      activated: () => {
        setActivated(true);
      },
      waiting: (apply) => {
        setWaiting(() => apply);
      },
    })
  );

  return (
    <RoomUpdateProtection
      value={(protect) => {
        setRoomProtection(() => protect);
      }}
    >
      {props.children}
    </RoomUpdateProtection>
  );
};
