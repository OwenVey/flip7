import { MAX_PLAYERS, MAX_SPECTATORS } from "./moves";
import type { OpenConnection } from "./room-plan";

const TABS_PER_PLAYER = 4;

/** Visitors a Room holds at once: enough for a full table and its Spectators arriving together. */
export const MAX_VISITORS = MAX_PLAYERS + MAX_SPECTATORS;

/**
 * Connections a Room holds at once, Visitors included: every player's tabs,
 * every Spectator and a full set of Visitors.
 */
export const MAX_CONNECTIONS =
  MAX_PLAYERS * TABS_PER_PLAYER + MAX_SPECTATORS + MAX_VISITORS;

/**
 * Whether a Room can take one more connection, given the ones already open.
 * When it is at either limit, it makes room by closing its longest-waiting
 * Visitor, so visitors can't lock out a player rejoining by token, whose new
 * connection is a Visitor until its join arrives. It turns the connection
 * away when no Visitor can be closed.
 */
export const roomForConnection = (
  open: readonly OpenConnection[],
  rejoining: ReadonlySet<string>
) => {
  let oldest: OpenConnection | null = null;
  let visitors = 0;

  for (const connection of open) {
    if (connection.admission === null) {
      visitors += 1;

      if (
        !rejoining.has(connection.id) &&
        (!oldest || connection.connectedAt < oldest.connectedAt)
      ) {
        oldest = connection;
      }
    }
  }

  if (open.length < MAX_CONNECTIONS && visitors < MAX_VISITORS) {
    return { closeVisitorId: null, kind: "room" } as const;
  }

  return oldest
    ? ({ closeVisitorId: oldest.id, kind: "room" } as const)
    : ({ kind: "full" } as const);
};
