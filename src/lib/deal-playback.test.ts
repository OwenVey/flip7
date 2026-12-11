import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { choose, hit, nextRound } from "../game/engine";
import type { RoomView } from "../game/protocol";
import {
  dealRound,
  finishedRound,
  flipThree,
  freeze,
  num,
  random,
  rig,
  secondChance,
  view,
} from "../test/deal-game";
import type { DealStep } from "./deal-plan";
import { createDealPlayback } from "./deal-playback";
import type { DealMotion } from "./deal-playback";

const FLIGHT_MS = 280;
const HURRIED_FLIGHT_MS = 140;

interface RecordedFlight {
  duration: number;
  kind: DealStep["card"]["kind"];
  flip: DealStep["flip"];
  from: DealStep["from"];
}

const settleNow = async () => {
  await Promise.resolve();
};

const flightsInto = async (rooms: readonly RoomView[]) => {
  const flights: RecordedFlight[] = [];

  const motion: DealMotion = {
    allowed: () => true,
    captureFlight: (step, duration) => {
      flights.push({
        duration,
        flip: step.flip,
        from: step.from,
        kind: step.card.kind,
      });

      return settleNow;
    },
    land: settleNow,
    reshuffle: settleNow,
    sweep: settleNow,
  };

  const playback = createDealPlayback(
    motion,
    () => {},
    () => {},
    () => {}
  );

  for (const [index, room] of rooms.entries()) {
    if (index === rooms.length - 1) {
      flights.length = 0;
    }

    playback.update({
      canAct: true,
      hapticsVisible: true,
      playerId: "a",
      room,
      syncId: 1,
    });
    await vi.runAllTimersAsync();
  }

  playback.dispose();

  return flights;
};

const durationsOf = (
  flights: readonly RecordedFlight[],
  keep: (flight: RecordedFlight) => boolean
) => flights.flatMap((flight) => (keep(flight) ? [flight.duration] : []));

const numberFlights = (flights: readonly RecordedFlight[]) =>
  durationsOf(
    flights,
    (flight) =>
      flight.from === "deck" && flight.flip === null && flight.kind === "number"
  );

const openRound = (
  ids: readonly string[],
  draws: Parameters<typeof rig>[1]
) => {
  const game = finishedRound(ids);
  const before = view(game);
  rig(game, draws);
  nextRound(game, "a", random);

  return { before, game };
};

describe(createDealPlayback, () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("hurries the cards dealt after an opening Flip Three is played", async () => {
    vi.useFakeTimers();

    const game = dealRound(
      ["a", "b", "c", "d", "e", "f", "g"],
      [
        flipThree(),
        num(1),
        num(2),
        num(3),
        num(4),
        num(5),
        num(6),
        num(7),
        num(8),
        num(9),
      ]
    );

    const paused = view(game);
    choose(game, "a", "a", random);

    const flights = await flightsInto([paused, view(game)]);

    const flips = durationsOf(
      flights,
      (flight) => flight.from === "choice" || flight.flip !== null
    );

    expect(flips).toStrictEqual([FLIGHT_MS, FLIGHT_MS, FLIGHT_MS, FLIGHT_MS]);
    expect(numberFlights(flights)).toStrictEqual(
      Array.from({ length: 6 }, () => HURRIED_FLIGHT_MS)
    );
  });

  it("hurries both halves of an opening deal split by a Freeze", async () => {
    vi.useFakeTimers();

    const { before, game } = openRound(
      ["a", "b", "c", "d", "e", "f"],
      [num(1), num(2), freeze(), num(4), num(5), num(6)]
    );

    const paused = view(game);

    expect(numberFlights(await flightsInto([before, paused]))).toStrictEqual([
      HURRIED_FLIGHT_MS,
      HURRIED_FLIGHT_MS,
    ]);

    choose(game, "c", "c", random);
    const resumed = await flightsInto([before, paused, view(game)]);

    expect(numberFlights(resumed)).toStrictEqual([
      HURRIED_FLIGHT_MS,
      HURRIED_FLIGHT_MS,
      HURRIED_FLIGHT_MS,
    ]);
    expect(
      durationsOf(resumed, (flight) => flight.kind === "freeze")
    ).toStrictEqual([FLIGHT_MS]);
  });

  it("hurries the Numbers of an opening deal that includes a Second Chance", async () => {
    vi.useFakeTimers();

    const { before, game } = openRound(
      ["a", "b", "c", "d", "e"],
      [num(1), secondChance(), num(3), num(4), num(5)]
    );

    const flights = await flightsInto([before, view(game)]);

    expect(numberFlights(flights)).toStrictEqual(
      Array.from({ length: 4 }, () => HURRIED_FLIGHT_MS)
    );
    expect(
      durationsOf(flights, (flight) => flight.kind === "secondChance")
    ).toStrictEqual([FLIGHT_MS]);
  });

  it("deals at normal speed at a table smaller than a bulk deal", async () => {
    vi.useFakeTimers();

    const { before, game } = openRound(
      ["a", "b", "c", "d"],
      [num(1), num(2), num(3), num(4)]
    );

    expect(
      numberFlights(await flightsInto([before, view(game)]))
    ).toStrictEqual(Array.from({ length: 4 }, () => FLIGHT_MS));
  });

  it("plays Hits at normal speed when one update holds several", async () => {
    vi.useFakeTimers();

    const game = dealRound(
      ["a", "b", "c", "d", "e", "f"],
      [
        num(1),
        num(2),
        num(3),
        num(4),
        num(5),
        num(6),
        num(7),
        num(8),
        num(9),
        num(10),
        num(11),
      ]
    );

    const opened = view(game);

    for (let move = 0; move < 5; move += 1) {
      hit(game, game.turnId ?? "", random);
    }

    expect(
      numberFlights(await flightsInto([opened, view(game)]))
    ).toStrictEqual(Array.from({ length: 5 }, () => FLIGHT_MS));
  });
});
