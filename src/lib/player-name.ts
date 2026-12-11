import type { RoomView } from "../game/protocol";

export const nameOf = (
  room: Pick<RoomView, "players">,
  id: string | null,
  fallback = "Someone"
) => room.players.find((player) => player.id === id)?.name ?? fallback;

/** The host's name for waiting messages, or "the host" if they have left. */
export const hostName = (room: Pick<RoomView, "hostId" | "players">) =>
  nameOf(room, room.hostId, "the host");
