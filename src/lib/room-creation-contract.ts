export const ROOM_CREATE_RATE_LIMITED_STATUS = 429;

export const ROOM_CREATE_RATE_LIMITED_MESSAGE =
  "Too many rooms created recently. Wait a moment and try again.";

export const ROOM_CREATE_FAILED_MESSAGE = "Couldn't create a room. Try again.";

/** Room creations allowed per client IP (IPv6 by /64) in each period, in seconds. */
export const ROOM_CREATE_RATE_LIMIT = { limit: 20, period: 60 } as const;
