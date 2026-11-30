import { createSheetTable } from "../components/table-common";
import type { RoomView } from "../game/protocol";
import { createRoomChatLog } from "../lib/room-chat-log";
import type { ChatControls } from "../lib/room-connection";
import type { TablePrompt } from "../lib/table-prompt";
import { createTableSheets } from "../lib/table-sheets";
import type { TableSheets } from "../lib/table-sheets";

/** Props a screen test passes in place of a Chat & Log the room route would create. */
export interface ChatLogTestProps {
  room: RoomView;
  playerId: string | null;
  chat: ChatControls;
  typing: readonly string[];
}

/** Table sheets for a screen rendered on its own, with the layout read from `matchMedia`. */
export const sheetsFor = (
  prompt: () => Pick<TablePrompt, "resultsRound"> | null
) => createTableSheets({ inSheet: createSheetTable(), prompt });

/** The room's Chat & Log for a screen rendered on its own, in the lobby's sheets unless a test passes the table's. */
export const chatLogFor = (
  props: ChatLogTestProps,
  sheets: TableSheets = sheetsFor(() => null)
) =>
  createRoomChatLog({
    chat: props.chat,
    log: () => props.room.log,
    reactions: () => props.room.reactions,
    playerId: () => props.playerId,
    players: () => props.room.players,
    round: () => props.room.round,
    sheets,
    typing: () => props.typing,
  });
