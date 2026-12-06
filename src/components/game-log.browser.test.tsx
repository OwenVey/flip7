import "../app.css";
import "@ui-sdk/core/web.css";
import "../styles/index.css";
import { cleanup, render } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import type { LogEntry } from "../game/game-log";
import type { RoomView } from "../game/protocol";
import { createRoomChatLog } from "../lib/room-chat-log";
import { createTableSheets } from "../lib/table-sheets";
import { chatControls } from "../test/chat";
import ChatLogPanel from "./game-log";

const ana = { avatar: 1, id: "a", name: "Ana" };

const LOG: LogEntry[] = [
  { at: 0, from: ana, game: 1, id: 1, round: 1, text: "test 2!" },
  { at: 0, from: ana, game: 1, id: 2, round: 1, text: "test 3!" },
  {
    at: 0,
    event: {
      by: { kind: "player" },
      player: { id: ana.id, name: ana.name },
      points: 6,
      type: "stayed",
    },
    game: 1,
    id: 3,
    round: 1,
  },
];

const Log = (props: { reactions: RoomView["reactions"] }) => {
  const chatLog = createRoomChatLog({
    chat: chatControls(),
    log: () => LOG,
    playerId: () => ana.id,
    players: () => [ana],
    reactions: () => props.reactions,
    round: () => 1,
    sheets: createTableSheets({ inSheet: () => false, prompt: () => null }),
    typing: () => [],
  });

  return (
    <div style={{ "inline-size": "18rem" }}>
      <ChatLogPanel chatLog={chatLog} />
    </div>
  );
};

describe(ChatLogPanel, () => {
  afterEach(cleanup);

  it("lays reaction chips over a chat bubble without moving the rows around it", async () => {
    const [reactions, setReactions] = createSignal<RoomView["reactions"]>({});

    render(() => <Log reactions={reactions()} />);
    const row = page.getByRole("listitem").filter({ hasText: "test 3!" });
    await expect.element(row).toBeVisible();

    const bubble = row.element();

    const next = page
      .getByRole("listitem")
      .filter({ hasText: "stayed" })
      .element();

    const layout = () => ({
      bubble: bubble.getBoundingClientRect().height,
      nextTop: next.getBoundingClientRect().top,
    });

    const before = layout();

    setReactions({ 2: { a: "👍" } });
    flush();
    await expect
      .element(page.getByRole("button", { name: "Thumbs up: 1" }))
      .toBeVisible();

    expect(layout()).toStrictEqual(before);
  });
});
