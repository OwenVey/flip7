import { normalizeCode, ROOM_PARTY } from "../src/game/protocol";

const PARTY_PATH = `/parties/${ROOM_PARTY}/`;

type FetchRoom = (
  request: Request
) => Promise<Response | null> | Response | null;

/**
 * Checks a request for a Room's party path and hands it to `fetchRoom` with
 * the normalized code. WebSocket upgrades must come from the app's own origin,
 * and the caller can't pass PartyServer props.
 */
export const routeRoomRequest = async (
  request: Request,
  fetchRoom: FetchRoom
) => {
  const url = new URL(request.url);

  const code = url.pathname.startsWith(PARTY_PATH)
    ? normalizeCode(url.pathname.slice(PARTY_PATH.length))
    : null;

  if (code === null) {
    return new Response("Not found", { status: 404 });
  }

  if (
    request.headers.get("Upgrade")?.toLowerCase() === "websocket" &&
    request.headers.get("Origin") !== url.origin
  ) {
    return new Response("Forbidden", { status: 403 });
  }

  url.pathname = `${PARTY_PATH}${code}`;

  const routed = new Request(url, request);
  routed.headers.delete("x-partykit-props");

  return (
    (await fetchRoom(routed)) ?? new Response("Not found", { status: 404 })
  );
};
