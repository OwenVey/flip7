import { createRoot, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createCopy, createInvite } from "./invite";

const setClipboardWrite = (writeText: Clipboard["writeText"]) => {
  // oxlint-disable-next-line landmines-testing/no-test-doubles -- jsdom has no clipboard API.
  vi.stubGlobal("navigator", { clipboard: { writeText } });
};

describe("copy feedback", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    [
      "room code",
      () => {
        const { copied, copy } = createCopy();

        return {
          copied,
          copy: async () => {
            await copy("ABCDE");
          },
        };
      },
    ],
    [
      "room link",
      () => {
        const { copied, invite } = createInvite();

        return { copied, copy: invite };
      },
    ],
  ] as const)(
    "resets after the latest successful %s copy",
    async (_, create) => {
      vi.useFakeTimers();
      const writes: string[] = [];
      setClipboardWrite(async (text) => {
        writes.push(await Promise.resolve(text));
      });

      const { copied, copy, dispose } = createRoot((cleanup) => ({
        ...create(),
        dispose: cleanup,
      }));

      try {
        await copy();
        flush();
        expect(copied()).toBeTruthy();
        await vi.advanceTimersByTimeAsync(1500);

        await copy();
        flush();
        await vi.advanceTimersByTimeAsync(1999);
        expect(copied()).toBeTruthy();

        await vi.advanceTimersByTimeAsync(1);
        flush();
        expect(copied()).toBeFalsy();
        expect(writes).toHaveLength(2);
      } finally {
        dispose();
      }
    }
  );

  it("stays clear when the clipboard write fails", async () => {
    setClipboardWrite(async () => {
      await Promise.reject(
        new DOMException("Clipboard denied", "NotAllowedError")
      );
    });

    const { copied, copy, dispose } = createRoot((cleanup) => ({
      ...createCopy(),
      dispose: cleanup,
    }));

    try {
      await copy("ABCDE");
      flush();
      expect(copied()).toBeFalsy();
    } finally {
      dispose();
    }
  });
});
