/**
 * PartyServer names a connection after the `_pk` query parameter the client
 * sends. Replacing it with an ID the server picks means no socket can share
 * another's admission. PartyServer stores the rewritten URL in the socket
 * attachment, so discard the rest of the query string.
 */
export const withServerConnectionId = (request: Request, id: string) => {
  const url = new URL(request.url);
  url.search = new URLSearchParams({ _pk: id }).toString();

  return new Request(url, request);
};
