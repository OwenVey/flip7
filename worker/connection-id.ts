import {
  PROTOCOL_QUERY_PARAM,
  REJOIN_SUBPROTOCOL_PREFIX,
  REJOIN_TOKEN_PATTERN,
  ROOM_SUBPROTOCOL,
} from "../src/game/protocol";

const PROTOCOL_VALUE = /^\d{1,6}$/u;

const protocolParam = (url: URL) => {
  const value = url.searchParams.get(PROTOCOL_QUERY_PARAM);

  return value !== null && PROTOCOL_VALUE.test(value) ? value : null;
};

export const protocolFromRequest = (request: Request) => {
  const value = protocolParam(new URL(request.url));

  return value === null ? null : Number(value);
};

/**
 * PartyServer names a connection after the `_pk` query parameter the client
 * sends. Replacing it with an ID the server picks means no socket can share
 * another's admission. PartyServer stores the rewritten URL in the socket
 * attachment, so keep only `_pk` and a numeric `protocol` version.
 */
export const withServerConnectionId = (request: Request, id: string) => {
  const url = new URL(request.url);
  const protocol = protocolParam(url);
  const params = new URLSearchParams({ _pk: id });

  if (protocol !== null) {
    params.set(PROTOCOL_QUERY_PARAM, protocol);
  }

  url.search = params.toString();

  return new Request(url, request);
};

const offeredProtocols = (request: Request) =>
  request.headers
    .get("Sec-WebSocket-Protocol")
    ?.split(",")
    .map((protocol) => protocol.trim()) ?? [];

export const roomSubprotocol = (request: Request) =>
  offeredProtocols(request).includes(ROOM_SUBPROTOCOL)
    ? ROOM_SUBPROTOCOL
    : null;

/** Read the credential from the handshake without putting it in the socket URL. */
export const rejoinTokenFromRequest = (request: Request) => {
  const [protocol, credential] = offeredProtocols(request);

  if (
    protocol !== ROOM_SUBPROTOCOL ||
    credential === undefined ||
    !credential.startsWith(REJOIN_SUBPROTOCOL_PREFIX)
  ) {
    return null;
  }

  const token = credential.slice(REJOIN_SUBPROTOCOL_PREFIX.length);

  return REJOIN_TOKEN_PATTERN.test(token) ? token : null;
};
