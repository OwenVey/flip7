import { PROTOCOL_QUERY_PARAM } from "../src/game/protocol";

const PROTOCOL_VALUE = /^\d{1,6}$/u;

/**
 * PartyServer names a connection after the `_pk` query parameter the client
 * sends. Replacing it with an ID the server picks means no socket can share
 * another's admission. PartyServer stores the rewritten URL in the socket
 * attachment, so keep only `_pk` and a numeric `protocol` version.
 */
export const withServerConnectionId = (request: Request, id: string) => {
  const url = new URL(request.url);
  const protocol = url.searchParams.get(PROTOCOL_QUERY_PARAM);
  const params = new URLSearchParams({ _pk: id });

  if (protocol !== null && PROTOCOL_VALUE.test(protocol)) {
    params.set(PROTOCOL_QUERY_PARAM, protocol);
  }

  url.search = params.toString();

  return new Request(url, request);
};
