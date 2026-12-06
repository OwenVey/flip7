import { describe, expect, it } from "vite-plus/test";

import { discardCards, measureHeader, openSlot } from "./fly-card";

describe("mini-card slots", () => {
  it("retargets a mini-card slide from its visible position and cancels it on abort", async () => {
    document.body.insertAdjacentHTML(
      "beforeend",
      '<article id="slot-test-seat"><header class="seat-header"><ul class="seat-extras"></ul></header></article>'
    );
    const seat = document.querySelector("#slot-test-seat");
    const row = seat?.querySelector(".seat-extras");

    if (!(seat && row)) {
      throw new Error("Expected a mini-card row.");
    }

    const piece = document.createElement("li");
    row.replaceChildren(piece);
    const first = document.createElement("li");
    const second = document.createElement("li");
    const slides: (Keyframe[] | PropertyIndexedKeyframes | null)[] = [];
    const signal = new AbortController();
    let left = 100;
    let translation = 0;
    let cancellations = 0;

    Object.defineProperties(piece, {
      animate: {
        value: (keyframes: Keyframe[] | PropertyIndexedKeyframes | null) => {
          slides.push(keyframes);
          const { promise, reject } = Promise.withResolvers<undefined>();

          return {
            cancel: () => {
              cancellations += 1;
              translation = 0;
              reject(new DOMException("Animation canceled", "AbortError"));
            },
            finished: promise,
          };
        },
      },
      getBoundingClientRect: {
        value: () => new DOMRect(left + translation, 0, 20, 30),
      },
    });

    try {
      const beforeFirst = measureHeader(seat);
      row.replaceChildren(piece, first);
      left = 80;
      openSlot(first, beforeFirst, signal.signal);
      expect(slides[0]).toStrictEqual([
        { translate: "20px 0px" },
        { translate: "0 0" },
      ]);

      translation = 8;
      const beforeSecond = measureHeader(seat);
      row.replaceChildren(piece, first, second);
      left = 60;
      openSlot(second, beforeSecond, signal.signal);
      expect(cancellations).toBe(1);
      expect(slides[1]).toStrictEqual([
        { translate: "28px 0px" },
        { translate: "0 0" },
      ]);

      await Promise.resolve();
      signal.abort();
      expect(cancellations).toBe(2);
    } finally {
      signal.abort();
      seat.remove();
    }
  });
});

const leavingCard = (finished: Promise<unknown>) => {
  document.body.insertAdjacentHTML(
    "beforeend",
    '<article class="seat" id="discard-test-seat"><header class="seat-header"><ul class="seat-extras"><li style="position: relative"></li></ul></header></article>'
  );
  const seat = document.querySelector("#discard-test-seat");
  const card = seat?.querySelector("li");

  if (!(seat && card)) {
    throw new Error("Expected a mini card.");
  }

  let cancellations = 0;
  void finished.catch(() => {});
  Object.defineProperty(card, "animate", {
    value: () => ({
      cancel: () => {
        cancellations += 1;
      },
      finished,
    }),
  });

  return {
    card,
    get cancellations() {
      return cancellations;
    },
    remove: () => {
      seat.remove();
    },
  };
};

describe(discardCards, () => {
  it("treats a lift canceled elsewhere as finished", async () => {
    const lift = leavingCard(
      Promise.reject(new DOMException("Animation canceled", "AbortError"))
    );

    try {
      await expect(
        discardCards([lift.card], 100, new AbortController().signal)
      ).resolves.toBeUndefined();
    } finally {
      lift.remove();
    }
  });

  it("restores the card and rethrows when a lift fails", async () => {
    const failure = new Error("Lift failed");
    const lift = leavingCard(Promise.reject(failure));

    try {
      await expect(
        discardCards([lift.card], 100, new AbortController().signal)
      ).rejects.toBe(failure);
      expect({
        cancellations: lift.cancellations,
        leaving: lift.card.dataset.leaving,
        position: lift.card.style.position,
      }).toStrictEqual({
        cancellations: 1,
        leaving: undefined,
        position: "relative",
      });
    } finally {
      lift.remove();
    }
  });

  it("leaves a discarded card alone when the run aborts afterwards", async () => {
    const lift = leavingCard(Promise.resolve());
    const run = new AbortController();

    try {
      await discardCards([lift.card], 100, run.signal);
      run.abort();
      expect({
        cancellations: lift.cancellations,
        leaving: lift.card.dataset.leaving,
        position: lift.card.style.position,
      }).toStrictEqual({
        cancellations: 0,
        leaving: "",
        position: "absolute",
      });
    } finally {
      lift.remove();
    }
  });
});
