import { normalizeCode, ROOM_PARTY } from "../src/game/protocol";

const PARTY_PATH = `/parties/${ROOM_PARTY}/`;

interface Routes {
  fetchApp: (request: Request) => Promise<Response> | Response;
  fetchRoom: (request: Request) => Promise<Response | null> | Response | null;
}

export const routeRequest = async (
  request: Request,
  { fetchApp, fetchRoom }: Routes
) => {
  const url = new URL(request.url);
  const { pathname } = url;

  if (!pathname.startsWith(PARTY_PATH)) {
    const response = await fetchApp(request);
    const headers = new Headers(response.headers);
    headers.append("Content-Security-Policy", "frame-ancestors 'none'");
    headers.set("X-Frame-Options", "DENY");

    return new Response(response.body, {
      headers,
      status: response.status,
      statusText: response.statusText,
    });
  }

  const code = normalizeCode(pathname.slice(PARTY_PATH.length));

  if (code !== null) {
    if (
      request.headers.get("Upgrade")?.toLowerCase() === "websocket" &&
      request.headers.get("Origin") !== url.origin
    ) {
      return new Response("Forbidden", { status: 403 });
    }

    url.pathname = `${PARTY_PATH}${code}`;

    const routed = new Request(url, request);
    routed.headers.delete("x-partykit-props");

    const response = await fetchRoom(routed);

    if (response) {
      return response;
    }
  }

  return new Response("Not found", { status: 404 });
};
