import { afterEach, describe, expect, it } from "vite-plus/test";

import { CODE_ALPHABET } from "../game/protocol";
import {
  forgetRoom,
  readRecentRooms,
  rememberRoom,
  tokenKey,
} from "./recent-rooms";

const seat = (code: string) => {
  localStorage.setItem(tokenKey(code), `token-${code}`);
};

describe(readRecentRooms, () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("lists rooms with a saved token, newest join first", () => {
    seat("ABCDE");
    seat("FGHJK");
    rememberRoom(localStorage, "ABCDE", 1000);
    rememberRoom(localStorage, "FGHJK", 2000);

    expect(readRecentRooms(localStorage)).toStrictEqual([
      { code: "FGHJK", joinedAt: 2000 },
      { code: "ABCDE", joinedAt: 1000 },
    ]);
  });

  it("skips join times whose token is gone, and tokens without a join time", () => {
    rememberRoom(localStorage, "ABCDE", 1000);
    expect(readRecentRooms(localStorage)).toStrictEqual([]);

    seat("FGHJK");
    expect(readRecentRooms(localStorage)).toStrictEqual([]);
  });

  it("ignores corrupt join times", () => {
    seat("ABCDE");
    rememberRoom(localStorage, "ABCDE", 1000);
    localStorage.setItem("flip7:recent", "not json");

    expect(readRecentRooms(localStorage)).toStrictEqual([]);
  });

  it("keeps the rejoin token for a room outside the five most recent rooms", () => {
    const codes = ["ABCDE", "FGHJK", "KLMNP", "PQRST", "UVWXY", "XYZAB"];

    for (const [index, code] of codes.entries()) {
      seat(code);
      rememberRoom(localStorage, code, index);
    }

    expect(readRecentRooms(localStorage).map(({ code }) => code)).toStrictEqual(
      codes.toReversed()
    );
    expect(localStorage.getItem(tokenKey("ABCDE"))).toBe("token-ABCDE");
  });

  it("drops the oldest join time and token past fifty saved rooms", () => {
    const codes = Array.from(
      { length: 51 },
      (_, index) =>
        `AAA${CODE_ALPHABET[Math.floor(index / 24)]}${CODE_ALPHABET[index % 24]}`
    );

    for (const [index, code] of codes.entries()) {
      seat(code);
      rememberRoom(localStorage, code, index);
    }

    expect(readRecentRooms(localStorage)).toHaveLength(50);
    expect(localStorage.getItem(tokenKey("AAAAA"))).toBeNull();
    expect(localStorage.getItem(tokenKey("AAAAB"))).toBe("token-AAAAB");
  });

  it("forgets a room's join time and token together", () => {
    seat("ABCDE");
    rememberRoom(localStorage, "ABCDE", 1000);
    forgetRoom(localStorage, "ABCDE");

    expect(localStorage.getItem(tokenKey("ABCDE"))).toBeNull();
    expect(readRecentRooms(localStorage)).toStrictEqual([]);
  });
});
