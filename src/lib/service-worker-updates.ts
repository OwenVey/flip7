export type ApplyUpdate = () => Promise<void>;

export interface UpdateEvents {
  /** A newer service worker took control of this tab. */
  activated: () => void;
  /** A newer service worker is installed and waits for `apply`. */
  waiting: (apply: ApplyUpdate) => void;
}

export interface PwaUpdateBrowser {
  /** Asks the server for a newer service worker; true when one is installing or waiting. */
  checkForUpdate?: () => Promise<boolean>;
  watch: (events: UpdateEvents) => (() => void) | undefined;
  reload: () => void;
}

type RegisterSW = typeof import("virtual:pwa-register").registerSW;

/**
 * Reports service worker updates without reloading. The tab may have loaded
 * without a controller (a hard refresh), so a controller change counts as an
 * update once a worker has waited, not only when a controller was replaced.
 */
export const watchServiceWorker = (
  events: UpdateEvents,
  loadRegister: () => Promise<RegisterSW> = async () => {
    const plugin = await import("virtual:pwa-register");

    return plugin.registerSW;
  }
) => {
  const { serviceWorker } = navigator;
  let previousController = serviceWorker.controller;
  let updateSeen = false;

  const controllerChanged = () => {
    const current = serviceWorker.controller;

    if (
      current &&
      current !== previousController &&
      (previousController || updateSeen)
    ) {
      events.activated();
    }

    previousController = current;
  };

  serviceWorker.addEventListener("controllerchange", controllerChanged);
  let disposed = false;

  const register = async () => {
    let registerSW: RegisterSW;

    try {
      registerSW = await loadRegister();
    } catch {
      // WARNING: a failed chunk load only skips updates; the next page load registers again.
      return;
    }

    if (disposed) {
      return;
    }

    const apply = registerSW({
      immediate: true,
      onNeedRefresh: () => {
        updateSeen = true;
        events.waiting(apply);
      },
      // WARNING: the plugin reloads unless this is set; controllerChanged is idempotent, so it only replaces that reload.
      onNeedReload: controllerChanged,
    });
  };

  void register();

  return () => {
    disposed = true;
    serviceWorker.removeEventListener("controllerchange", controllerChanged);
  };
};

export const browserUpdates: PwaUpdateBrowser = {
  checkForUpdate: async () => {
    if (!import.meta.env.PROD || !("serviceWorker" in navigator)) {
      return false;
    }

    try {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();

      return Boolean(registration?.installing ?? registration?.waiting);
    } catch {
      // WARNING: Update checks fail offline; reloading then serves the cached release.
      return false;
    }
  },
  reload: () => {
    window.location.reload();
  },
  watch: (events) =>
    import.meta.env.PROD && "serviceWorker" in navigator
      ? watchServiceWorker(events)
      : undefined,
};
