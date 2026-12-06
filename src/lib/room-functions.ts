import { fetch, FetchError } from "void/client";

import { normalizeCode } from "../game/protocol";
import {
  ROOM_CREATE_FAILED_MESSAGE,
  ROOM_CREATE_RATE_LIMITED_MESSAGE,
  ROOM_CREATE_RATE_LIMITED_STATUS,
} from "./room-creation-contract";

class RoomCreateStatusError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "RoomCreateStatusError";
    this.status = status;
  }
}

export const createRoom = async () => {
  try {
    const { code } = await fetch("/api/rooms", { method: "POST" });

    return code;
  } catch (error) {
    if (
      error instanceof FetchError &&
      error.status === ROOM_CREATE_RATE_LIMITED_STATUS
    ) {
      throw new RoomCreateStatusError(
        ROOM_CREATE_RATE_LIMITED_MESSAGE,
        ROOM_CREATE_RATE_LIMITED_STATUS
      );
    }

    throw new Error(ROOM_CREATE_FAILED_MESSAGE, { cause: error });
  }
};

export const roomExists = async (rawCode: string) => {
  const code = normalizeCode(rawCode);

  if (code === null) {
    return false;
  }

  try {
    const { exists } = await fetch("/api/rooms/[code]", {
      params: { code },
    });

    return exists;
  } catch {
    return false;
  }
};
