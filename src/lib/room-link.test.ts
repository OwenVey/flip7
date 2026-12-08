import { describe, expect, it } from "vite-plus/test";

import { codeFromRoomLink } from "./room-link";

describe(codeFromRoomLink, () => {
  it("takes the room code from a pasted room link", () => {
    expect(codeFromRoomLink("https://flip7.example/room/ABCDE")).toBe("ABCDE");
    expect(codeFromRoomLink("flip7.example/room/abcde/")).toBe("ABCDE");
    expect(codeFromRoomLink("https://flip7.example/room/ABCDE?x=1#top")).toBe(
      "ABCDE"
    );
    expect(
      codeFromRoomLink("Join me: https://flip7.example/room/FGHJK \n")
    ).toBe("FGHJK");
  });
});
