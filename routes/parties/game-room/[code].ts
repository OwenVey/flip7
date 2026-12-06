import { routePartykitRequest } from "partyserver";
import { defineHandler } from "void";

import { routeRoomRequest } from "../../../worker/route-room-request";

export const GET = defineHandler(
  async (c) => await routeRoomRequest(c.req.raw, routePartykitRequest)
);
