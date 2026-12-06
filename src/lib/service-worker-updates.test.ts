import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { watchServiceWorker } from "./service-worker-updates";

type RegisterSW = NonNullable<Parameters<typeof watchServiceWorker>[1]>;

type RegisterOptions = Parameters<Awaited<ReturnType<RegisterSW>>>[0];

interface FakeWorker {
  scriptURL: string;
}

const fakeServiceWorkers = (controller: FakeWorker | null) => {
  const container = Object.assign(new EventTarget(), { controller });
  // oxlint-disable-next-line landmines-testing/no-test-doubles -- jsdom has no service workers.
  vi.stubGlobal("navigator", { serviceWorker: container });
  let options: RegisterOptions;
  const apply = vi.fn<() => Promise<void>>();

  const loadRegister: RegisterSW = async () => {
    await Promise.resolve();

    return (registerOptions) => {
      options = registerOptions;

      return apply;
    };
  };

  return {
    apply,
    loadRegister,
    takeControl: () => {
      container.controller = { scriptURL: "/sw.js?next" };
      container.dispatchEvent(new Event("controllerchange"));
      options?.onNeedReload?.();
    },
    waiting: () => {
      options?.onNeedRefresh?.();
    },
  };
};

const watch = async (controller: FakeWorker | null) => {
  const workers = fakeServiceWorkers(controller);
  const activated = vi.fn<() => void>();
  const waiting = vi.fn<(apply: () => Promise<void>) => void>();
  watchServiceWorker({ activated, waiting }, workers.loadRegister);

  await vi.waitFor(() => {
    workers.waiting();
    expect(waiting).toHaveBeenCalledWith(workers.apply);
  });

  return { activated, workers };
};

describe(watchServiceWorker, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports an update taking control of a controlled tab once", async () => {
    const { activated, workers } = await watch({ scriptURL: "/sw.js" });

    workers.takeControl();
    expect(activated).toHaveBeenCalledOnce();
  });

  it("reports an update taking control after a hard refresh left no controller", async () => {
    const { activated, workers } = await watch(null);

    workers.takeControl();
    expect(activated).toHaveBeenCalledOnce();
  });

  it("ignores the first install claiming a tab with no update waiting", () => {
    const workers = fakeServiceWorkers(null);
    const activated = vi.fn<() => void>();
    const waiting = vi.fn<(apply: () => Promise<void>) => void>();
    watchServiceWorker({ activated, waiting }, workers.loadRegister);

    workers.takeControl();
    expect(activated).not.toHaveBeenCalled();
  });
});
