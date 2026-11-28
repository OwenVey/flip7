import * as v from "valibot";

import { normalizeCode } from "../game/protocol";
import type { ItemStorage } from "./browser-storage";

export const NAME_KEY = "flip7:name";
export const AVATAR_KEY = "flip7:avatar";

const TOKEN_PREFIX = "flip7:token:";
const RECENT_KEY = "flip7:recent";

/** How many Recent Rooms the home page shows. */
export const RECENT_LIMIT = 5;

const SAVED_LIMIT = 50;

export const tokenKey = (code: string) => `${TOKEN_PREFIX}${code}`;

/** A room this browser holds a seat in. */
export interface RecentRoom {
  code: string;
  joinedAt: number;
}

const RecentTimesSchema = v.pipe(
  v.string(),
  v.parseJson(),
  v.record(v.string(), v.number())
);

const readTimes = (storage: ItemStorage) => {
  const result = v.safeParse(
    RecentTimesSchema,
    storage.getItem(RECENT_KEY) ?? "{}"
  );

  return result.success ? result.output : {};
};

const writeTimes = (storage: ItemStorage, times: Record<string, number>) => {
  storage.setItem(RECENT_KEY, JSON.stringify(times));
};

/** Every room with a saved rejoin token and join time, most recently joined first. */
export const readRecentRooms = (storage: ItemStorage) =>
  Object.entries(readTimes(storage))
    .flatMap(([code, joinedAt]) =>
      normalizeCode(code) === code &&
      (storage.getItem(tokenKey(code)) ?? "") !== ""
        ? [{ code, joinedAt } satisfies RecentRoom]
        : []
    )
    .toSorted((a, b) => b.joinedAt - a.joinedAt);

export const rememberRoom = (
  storage: ItemStorage,
  code: string,
  now: number
) => {
  const newestFirst = Object.entries({
    ...readTimes(storage),
    [code]: now,
  }).toSorted(([, a], [, b]) => b - a);

  for (const [dropped] of newestFirst.slice(SAVED_LIMIT)) {
    storage.removeItem(tokenKey(dropped));
  }

  writeTimes(storage, Object.fromEntries(newestFirst.slice(0, SAVED_LIMIT)));
};

/** Drops the room's join time and rejoin token, for a room that is gone or a seat that was lost. */
export const forgetRoom = (storage: ItemStorage, code: string) => {
  storage.removeItem(tokenKey(code));
  const { [code]: _forgotten, ...rest } = readTimes(storage);

  writeTimes(storage, rest);
};
