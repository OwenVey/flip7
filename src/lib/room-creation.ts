import ipaddr from "ipaddr.js";

import { CODE_ALPHABET, CODE_LENGTH } from "../game/protocol";
import {
  ROOM_CREATE_FAILED_MESSAGE,
  ROOM_CREATE_RATE_LIMITED_MESSAGE,
  ROOM_CREATE_RATE_LIMITED_STATUS,
} from "./room-creation-contract";

const MAX_CREATE_ATTEMPTS = 5;

const UNBIASED_BYTE_LIMIT = 256 - (256 % CODE_ALPHABET.length);

const IPV6_PREFIX_LENGTH = 64;

const UNKNOWN_KEY = "room-create:unknown";

export interface RoomCreateRateLimiter {
  limit: (options: { key: string }) => Promise<{ success: boolean }>;
}

export interface RoomCreationDeps {
  createRoom: (code: string) => Promise<boolean>;
  generateCode?: () => string;
  rateLimiter: RoomCreateRateLimiter;
  retryAfter: string;
}

export class RoomCreateRateLimitedError extends Error {
  readonly status = ROOM_CREATE_RATE_LIMITED_STATUS;

  readonly retryAfter: string;

  constructor(retryAfter: string) {
    super(ROOM_CREATE_RATE_LIMITED_MESSAGE);
    this.name = "RoomCreateRateLimitedError";
    this.retryAfter = retryAfter;
  }
}

const randomCode = () => {
  let code = "";

  while (code.length < CODE_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(CODE_LENGTH))) {
      if (byte < UNBIASED_BYTE_LIMIT && code.length < CODE_LENGTH) {
        code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
      }
    }
  }

  return code;
};

export const roomCreateRateLimitKey = (request: Request | undefined) => {
  const ip = request?.headers.get("cf-connecting-ip") ?? "";

  if (ipaddr.IPv4.isValidFourPartDecimal(ip)) {
    return `room-create:${ip}`;
  }

  if (!ipaddr.IPv6.isValid(ip) || ip.includes("%")) {
    return UNKNOWN_KEY;
  }

  const address = ipaddr.IPv6.parse(ip);

  if (address.isIPv4MappedAddress()) {
    return `room-create:${address.toIPv4Address().toString()}`;
  }

  const network = ipaddr.IPv6.networkAddressFromCIDR(
    `${ip}/${IPV6_PREFIX_LENGTH}`
  );

  return `room-create:${network.toString()}/${IPV6_PREFIX_LENGTH}`;
};

export const createRoomWithLimiter = async (
  request: Request | undefined,
  deps: RoomCreationDeps
) => {
  const { success } = await deps.rateLimiter.limit({
    key: roomCreateRateLimitKey(request),
  });

  if (!success) {
    throw new RoomCreateRateLimitedError(deps.retryAfter);
  }

  const generateCode = deps.generateCode ?? randomCode;

  for (let attempt = 0; attempt < MAX_CREATE_ATTEMPTS; attempt += 1) {
    const code = generateCode();

    // oxlint-disable-next-line no-await-in-loop -- retry only after a code collision
    if (await deps.createRoom(code)) {
      return code;
    }
  }

  throw new Error(ROOM_CREATE_FAILED_MESSAGE);
};
