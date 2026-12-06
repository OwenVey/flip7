import { defineDurableObject } from "void/durable";

import { GameRoom as GameRoomClass } from "../worker/room";

export default defineDurableObject({
  class: GameRoomClass,
  name: "game-room",
});
