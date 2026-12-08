import { describe, expect, it, vi } from "vite-plus/test";

import {
  CLIENT_MESSAGE_BYTE_LIMIT,
  parseClientMessage,
} from "./client-message";
import { CHAT_TEXT_LIMIT } from "./game-log";

const singleGrapheme = (units: number) => `a${"\u0301".repeat(units - 1)}`;

describe(parseClientMessage, () => {
  it("accepts a full-length chat with six JSON bytes per code unit", () => {
    const text = singleGrapheme(CHAT_TEXT_LIMIT.units);
    const escaped = `\\u0061${"\\u0301".repeat(CHAT_TEXT_LIMIT.units - 1)}`;

    expect(
      parseClientMessage(`{"type":"chat","text":"${escaped}"}`)
    ).toStrictEqual({
      text,
      type: "chat",
    });
  });

  it.each(["界".repeat(CLIENT_MESSAGE_BYTE_LIMIT / 3)])(
    "rejects messages over the byte limit before JSON parsing (%#)",
    (prefix) => {
      const parsed = (() => {
        using parse = vi.spyOn(JSON, "parse");

        const value = parseClientMessage(
          `{"type":"sync","ignored":"${prefix}"}`
        );

        return { calls: parse.mock.calls.length, value };
      })();

      expect(parsed).toStrictEqual({ calls: 0, value: null });
    }
  );
});
