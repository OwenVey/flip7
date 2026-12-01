import { isIP } from "node:net";

import { respond } from "@solidjs/web";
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

export interface RoomCreationRateLimiter {
  limit: (options: { key: string }) => Promise<{ success: boolean }>;
}

export interface RoomCreationDeps {
  createRoom: (code: string) => Promise<boolean>;
  generateCode?: () => string;
  rateLimiter: RoomCreationRateLimiter;
  retryAfterSeconds: number;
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

  if (ip.includes("%")) {
    return "room-create:unknown";
  }

  const family = isIP(ip);

  if (family === 0) {
    return "room-create:unknown";
  }

  if (family === 4) {
    return `room-create:${ip}`;
  }

  const hexLiteral = URL.parse(`http://[${ip}]`)?.hostname.slice(1, -1);

  if (hexLiteral === undefined) {
    return "room-create:unknown";
  }

  const address = ipaddr.process(hexLiteral);

  if (address.kind() === "ipv4") {
    return `room-create:${address.toString()}`;
  }

  const network = ipaddr.IPv6.networkAddressFromCIDR(
    `${address.toString()}/${IPV6_PREFIX_LENGTH}`
  );

  return `room-create:${network.toString()}/${IPV6_PREFIX_LENGTH}`;
};

export const createRoomWithLimiter = async (
  request: Request | undefined,
  deps: RoomCreationDeps
) => {
  const key = roomCreateRateLimitKey(request);
  const { success } = await deps.rateLimiter.limit({ key });

  if (!success) {
    throw respond(new Error(ROOM_CREATE_RATE_LIMITED_MESSAGE), {
      headers: {
        "Retry-After": String(deps.retryAfterSeconds),
      },
      status: ROOM_CREATE_RATE_LIMITED_STATUS,
    });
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
