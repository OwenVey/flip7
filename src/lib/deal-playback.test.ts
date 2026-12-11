import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { choose } from "../game/engine";
import { dealRound, flipThree, num, random, view } from "../test/deal-game";
import type { DealStep } from "./deal-plan";
import { createDealPlayback } from "./deal-playback";
import type { DealMotion } from "./deal-playback";

interface RecordedFlight {
  cardId: number;
  duration: number;
  flip: DealStep["flip"];
  from: DealStep["from"];
}

const settleNow = async () => {
  await Promise.resolve();
};

const createRecordingMotion = () => {
  const flights: RecordedFlight[] = [];

  const motion: DealMotion = {
    allowed: () => true,
    captureFlight: (step, duration) => {
      flights.push({
        cardId: step.card.id,
        duration,
        flip: step.flip,
        from: step.from,
      });

      return settleNow;
    },
    land: settleNow,
    reshuffle: settleNow,
    sweep: settleNow,
  };

  return { flights, motion };
};

describe(createDealPlayback, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses bulk-deal flight speed when an opening deal resumes after an action choice", async () => {
    vi.useFakeTimers();

    const openingAction = flipThree();
    const flipCards = [num(1), num(2), num(3)];
    const resumedOpening = [num(4), num(5), num(6), num(7), num(8), num(9)];

    const game = dealRound(
      ["a", "b", "c", "d", "e", "f", "g"],
      [openingAction, ...flipCards, ...resumedOpening]
    );

    const paused = view(game);

    choose(game, "a", "a", random);
    const resumed = view(game);

    const { flights, motion } = createRecordingMotion();

    const playback = createDealPlayback(
      motion,
      () => {},
      () => {},
      () => {}
    );

    playback.update({
      canAct: true,
      hapticsVisible: true,
      playerId: "a",
      room: paused,
      syncId: 1,
    });
    await vi.runAllTimersAsync();
    flights.length = 0;

    playback.update({
      canAct: true,
      hapticsVisible: true,
      playerId: "a",
      room: resumed,
      syncId: 1,
    });
    await vi.runAllTimersAsync();

    const flipDurations = flights
      .filter((flight) => flight.from === "choice" || flight.flip !== null)
      .map((flight) => flight.duration);

    const resumedDurations = flights
      .filter((flight) => flight.from === "deck" && flight.flip === null)
      .map((flight) => flight.duration);

    expect(flipDurations).toStrictEqual([280, 280, 280, 280]);
    expect(resumedDurations).toStrictEqual([140, 140, 140, 140, 140, 140]);

    playback.dispose();
  });
});
