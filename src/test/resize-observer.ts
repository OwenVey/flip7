import { vi } from "vite-plus/test";

export const stubResizeObserver = () => {
  const resizeCallbacks = new Map<Element, () => void>();
  // oxlint-disable-next-line landmines-testing/no-test-doubles -- Deliver layout changes that jsdom cannot measure.
  vi.stubGlobal(
    "ResizeObserver",
    class extends ResizeObserver {
      // oxlint-disable-next-line promise/prefer-await-to-callbacks -- ResizeObserver delivers a callback.
      constructor(callback: ResizeObserverCallback) {
        super(callback);
        this.observe = (element) => {
          resizeCallbacks.set(element, () => {
            // oxlint-disable-next-line promise/prefer-await-to-callbacks -- Deliver the ResizeObserver notification.
            callback([], this);
          });
        };
      }
    }
  );

  return resizeCallbacks;
};
