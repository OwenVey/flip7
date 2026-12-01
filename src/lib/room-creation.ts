import { respond } from "@solidjs/web";

import { CODE_ALPHABET, CODE_LENGTH } from "../game/protocol";

const MAX_CREATE_ATTEMPTS = 5;

const UNBIASED_BYTE_LIMIT = 256 - (256 % CODE_ALPHABET.length);

const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/u;
const IPV6_HEX_GROUP_PATTERN = /^[0-9a-f]{1,4}$/u;
const IPV6_GROUP_COUNT = 8;
const IPV6_PREFIX_GROUPS = 4;
const IPV6_MAPPED_IPV4_PREFIX = 0xff_ff;
const OCTET_BASE = 256;
const MAX_IPV4_OCTET = 255;

export const ROOM_CREATE_RATE_LIMIT_PERIOD_SECONDS = 60;

export const ROOM_CREATE_RATE_LIMITED_MESSAGE =
  "Too many rooms created recently. Wait a moment and try again.";

export const ROOM_CREATE_FAILED_MESSAGE = "Couldn't create a room. Try again.";

export interface RoomCreationRateLimiter {
  limit: (options: { key: string }) => Promise<{ success: boolean }>;
}

export interface RoomCreationDeps {
  createRoom: (code: string) => Promise<boolean>;
  generateCode?: () => string;
  rateLimiter: RoomCreationRateLimiter;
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

const unwrapIp = (raw: string) => {
  let value = raw.trim().toLowerCase();

  if (value.startsWith("[")) {
    const closing = value.indexOf("]");

    if (closing === -1) {
      return "";
    }

    const suffix = value.slice(closing + 1);

    if (suffix !== "" && !suffix.startsWith(":")) {
      return "";
    }

    value = value.slice(1, closing);
  }

  const zoneIndex = value.indexOf("%");

  return zoneIndex === -1 ? value : value.slice(0, zoneIndex);
};

const parseIpv4Octets = (value: string) => {
  if (!IPV4_PATTERN.test(value)) {
    return null;
  }

  const octets: number[] = [];

  for (const part of value.split(".")) {
    if (part.length > 1 && part.startsWith("0")) {
      return null;
    }

    const octet = Number(part);

    if (!Number.isInteger(octet) || octet < 0 || octet > MAX_IPV4_OCTET) {
      return null;
    }

    octets.push(octet);
  }

  return octets.length === 4 ? octets : null;
};

const ipv4OctetsToGroups = (part: string) => {
  const octets = parseIpv4Octets(part);

  if (!octets) {
    return null;
  }

  const [a = 0, b = 0, c = 0, d = 0] = octets;

  return [a * OCTET_BASE + b, c * OCTET_BASE + d] as const;
};

const parseIpv6Half = (segment: string, allowIpv4: boolean) => {
  if (segment === "") {
    return [];
  }

  const parts = segment.split(":");
  const groups: number[] = [];

  for (const [index, part] of parts.entries()) {
    if (part === "") {
      return null;
    }

    if (part.includes(".")) {
      if (!allowIpv4 || index !== parts.length - 1) {
        return null;
      }

      const mapped = ipv4OctetsToGroups(part);

      if (!mapped) {
        return null;
      }

      groups.push(mapped[0], mapped[1]);
      continue;
    }

    if (!IPV6_HEX_GROUP_PATTERN.test(part)) {
      return null;
    }

    groups.push(Number.parseInt(part, 16));
  }

  return groups;
};

const parseIpv6Groups = (value: string) => {
  if (!value.includes(":")) {
    return null;
  }

  const halves = value.split("::");

  if (halves.length > 2) {
    return null;
  }

  const left = parseIpv6Half(halves[0] ?? "", halves.length === 1);

  if (!left) {
    return null;
  }

  const right = halves.length === 2 ? parseIpv6Half(halves[1] ?? "", true) : [];

  if (!right) {
    return null;
  }

  const missing = IPV6_GROUP_COUNT - (left.length + right.length);

  if (halves.length === 1 ? missing !== 0 : missing < 1) {
    return null;
  }

  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
};

const ipv4FromMappedIpv6 = (groups: number[]) => {
  const [g6, g7] = groups.slice(6);

  const isMapped =
    groups.slice(0, 5).every((group) => group === 0) &&
    groups[5] === IPV6_MAPPED_IPV4_PREFIX;

  if (!isMapped || g6 === undefined || g7 === undefined) {
    return null;
  }

  return [
    Math.floor(g6 / OCTET_BASE),
    g6 % OCTET_BASE,
    Math.floor(g7 / OCTET_BASE),
    g7 % OCTET_BASE,
  ].join(".");
};

const formatIpv6Prefix64 = (groups: number[]) => {
  let end = IPV6_PREFIX_GROUPS;

  while (end > 0 && groups[end - 1] === 0) {
    end -= 1;
  }

  const prefix = groups
    .slice(0, end)
    .map((group) => group.toString(16))
    .join(":");

  return `${prefix}::/64`;
};

const normalizeClientIp = (raw: string) => {
  const ip = unwrapIp(raw);

  if (!ip) {
    return null;
  }

  const ipv4 = parseIpv4Octets(ip);

  if (ipv4) {
    return ipv4.join(".");
  }

  const ipv6 = parseIpv6Groups(ip);

  if (!ipv6) {
    return null;
  }

  return ipv4FromMappedIpv6(ipv6) ?? formatIpv6Prefix64(ipv6);
};

export const roomCreateRateLimitKey = (request: Request | undefined) => {
  const connectingIp = request?.headers.get("cf-connecting-ip") ?? "";

  const normalized =
    connectingIp === "" ? null : normalizeClientIp(connectingIp);

  return `room-create:${normalized ?? "unknown"}`;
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
        "Retry-After": String(ROOM_CREATE_RATE_LIMIT_PERIOD_SECONDS),
      },
      status: 429,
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
