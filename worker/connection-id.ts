import { PROTOCOL_QUERY_PARAM } from "../src/game/protocol";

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
