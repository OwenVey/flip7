import { Show } from "solid-js";

import type { RoomView } from "../game/protocol";
import { createRoomChatLog } from "../lib/room-chat-log";
import type { RoomReaders } from "../lib/room-client";
import type { RoomConnection } from "../lib/room-connection";
import type { PromptPlayback, TablePrompt } from "../lib/table-prompt";
import { createTableSheets } from "../lib/table-sheets";
import Lobby from "./lobby";
import type { Spectator } from "./spectator-controls";
import Table from "./table";
import { createSheetTable } from "./table-common";

/** What a seated player or Spectator sees: the lobby, or the table once a game starts. */
export default function RoomStage(props: {
  /** The room as playback shows it. */
  room: RoomView;
  playerId: string | null;
  connection: Pick<RoomConnection, "chat" | "send" | "watchInstead"> &
    RoomReaders<"room" | "typing" | "watchPending">;
  /** The Table prompt, or null in the lobby. */
  prompt: TablePrompt | null;
  playback: PromptPlayback & { actionsDisabled?: boolean };
  unavailable?: boolean;
  spectator?: Spectator;
}) {
  const sheets = createTableSheets({
    inSheet: createSheetTable(),
    prompt: () => props.prompt,
  });

  const chatLog = createRoomChatLog({
    chat: props.connection.chat,
    log: () => props.room.log,
    reactions: () => props.connection.room()?.reactions ?? {},
    playerId: () => props.playerId,
    players: () => props.room.players,
    round: () => props.room.round,
    sheets,
    typing: () => props.connection.typing(),
  });

  return (
    <Show
      when={props.prompt}
      fallback={
        <Lobby
          room={props.room}
          playerId={props.playerId}
          send={props.connection.send}
          chatLog={chatLog}
          actionsDisabled={props.unavailable}
          spectator={props.spectator}
          onWatchInstead={props.connection.watchInstead}
          watchInsteadPending={props.connection.watchPending()}
        />
      }
    >
      {(prompt) => (
        <Table
          room={props.room}
          playerId={props.playerId}
          send={props.connection.send}
          prompt={prompt()}
          chatLog={chatLog}
          sheets={sheets}
          actionsDisabled={props.playback.actionsDisabled}
          offline={props.unavailable}
          latestRoom={props.connection.room()}
          playback={props.playback}
          spectator={props.spectator}
        />
      )}
    </Show>
  );
}
