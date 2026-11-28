import { routePartykitRequest } from "partyserver";
import app from "virtual:solid-ssr-handler";

import { routeRequest } from "./route-request";

export { GameRoom } from "./room";

export default {
  async fetch(request, env) {
    return await routeRequest(request, {
      fetchApp: async (routed) => await app.fetch(routed),
      fetchRoom: async (routed) => await routePartykitRequest(routed, env),
    });
  },
} satisfies ExportedHandler<Env>;
