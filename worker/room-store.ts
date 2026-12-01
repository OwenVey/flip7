import { isDeepStrictEqual } from "node:util";

import * as v from "valibot";
import { getDotPath, safeParse } from "valibot";
import type { GenericSchema } from "valibot";

import type { LoadRoomResult } from "../src/game/room";
import { integer, nonNegativeInteger } from "../src/game/schema";
import { STORED_ROOM_FORMAT } from "../src/game/stored-room";
import type { StoredRoom } from "../src/game/stored-room";
import { IDLE_EXPIRY_MS } from "../src/game/timers";
import { StoredRoomSchema } from "./stored-room-schema";

export const ROOM_KEY = "room";
export const UNSUPPORTED_SINCE_KEY = "unsupportedSince";

const VersionedRecordSchema = v.looseObject({ format: integer });

export type VersionedRecord = v.InferOutput<typeof VersionedRecordSchema>;

interface RoomWrites {
  delete: (key: string) => Promise<boolean>;
  put: (key: string, value: StoredRoom | number) => Promise<void>;
  setAlarm: (scheduledTime: number) => Promise<void>;
}

/** The part of Durable Object storage the room uses. */
export interface RoomStorage extends RoomWrites {
  // oxlint-disable-next-line anti-slop/no-unknown-returns -- Storage values are untrusted until load parses them.
  get: (key: string) => Promise<unknown>;
  deleteAll: () => Promise<void>;
  getAlarm: () => Promise<number | null>;
  transaction: (write: (txn: RoomWrites) => Promise<void>) => Promise<void>;
}

export type StoredRoomMigration = (record: VersionedRecord) => VersionedRecord;

export interface RoomStoreOptions {
  currentFormat?: number;
  migratePrevious?: StoredRoomMigration;
  now?: () => number;
  schema?: GenericSchema<unknown, StoredRoom>;
}

const warnRejected = (
  result: Extract<ReturnType<typeof safeParse>, { success: false }>
) => {
  const [issue] = result.issues;

  const [root, child] = issue.path ?? [];
  const recordKey = root?.key;

  const field =
    child && (recordKey === "tokens" || recordKey === "lastRequests")
      ? `${recordKey}.*`
      : getDotPath(issue);

  console.warn({
    event: "stored_room_rejected",
    field: field ?? "room",
    validation: issue.type,
  });
};

/**
 * Saves the room and its alarm, skipping writes that wouldn't change what's
 * stored. Durable Objects bill every `put` and `setAlarm` as a row written,
 * and most heartbeat alarms change nothing.
 */
export const createRoomStore = (
  storage: RoomStorage,
  options: RoomStoreOptions = {}
) => {
  const currentFormat = options.currentFormat ?? STORED_ROOM_FORMAT;
  const now = options.now ?? (() => Date.now());
  const schema = options.schema ?? StoredRoomSchema;

  let savedSnapshot: StoredRoom | null = null;
  let pendingAlarm: number | null = null;

  const deleteCorrupt = async () => {
    await storage.deleteAll();
    savedSnapshot = null;
    pendingAlarm = null;
  };

  return {
    async load() {
      const [record, storedUnsupportedSince, alarm] = await Promise.all([
        storage.get(ROOM_KEY),
        storage.get(UNSUPPORTED_SINCE_KEY),
        storage.getAlarm(),
      ]);

      pendingAlarm = alarm;

      if (record === undefined) {
        if (storedUnsupportedSince === undefined) {
          savedSnapshot = null;
        } else {
          await deleteCorrupt();
        }

        return { kind: "missing" } satisfies LoadRoomResult;
      }

      const header = safeParse(VersionedRecordSchema, record, {
        abortEarly: true,
      });

      if (!header.success) {
        const result = safeParse(schema, record, { abortEarly: true });

        if (!result.success) {
          warnRejected(result);
        }

        await deleteCorrupt();

        return { kind: "missing" } satisfies LoadRoomResult;
      }

      const { format } = header.output;

      const migrate =
        format === currentFormat - 1 ? options.migratePrevious : undefined;

      if (format !== currentFormat && !migrate) {
        const parsedSince = safeParse(
          nonNegativeInteger,
          storedUnsupportedSince
        );

        const existingSince = parsedSince.success ? parsedSince.output : null;
        const unsupportedSince = existingSince ?? now();
        const expireAt = unsupportedSince + IDLE_EXPIRY_MS;
        const sinceChanged = existingSince === null;
        const alarmChanged = pendingAlarm !== expireAt;

        if (sinceChanged && alarmChanged) {
          await storage.transaction(async (txn) => {
            await txn.put(UNSUPPORTED_SINCE_KEY, unsupportedSince);
            await txn.setAlarm(expireAt);
          });
        } else if (sinceChanged) {
          await storage.put(UNSUPPORTED_SINCE_KEY, unsupportedSince);
        } else if (alarmChanged) {
          await storage.setAlarm(expireAt);
        }

        pendingAlarm = expireAt;
        savedSnapshot = null;

        console.warn({
          event: "stored_room_unsupported",
          format,
        });

        return {
          expireAt,
          format,
          kind: "unsupported",
        } satisfies LoadRoomResult;
      }

      const candidate = migrate ? migrate(header.output) : header.output;
      const result = safeParse(schema, candidate, { abortEarly: true });

      if (!result.success) {
        warnRejected(result);
        await deleteCorrupt();

        return { kind: "missing" } satisfies LoadRoomResult;
      }

      if (storedUnsupportedSince !== undefined) {
        await storage.delete(UNSUPPORTED_SINCE_KEY);
      }

      savedSnapshot = migrate ? null : structuredClone(result.output);

      return { kind: "loaded", room: result.output } satisfies LoadRoomResult;
    },

    async refreshAlarm() {
      pendingAlarm = await storage.getAlarm();
    },

    async save(room: StoredRoom, alarmAt: number) {
      const snapshot = isDeepStrictEqual(room, savedSnapshot)
        ? null
        : structuredClone(room);

      const alarmChanged = alarmAt !== pendingAlarm;

      if (snapshot && alarmChanged) {
        await storage.transaction(async (txn) => {
          await txn.put(ROOM_KEY, snapshot);
          await txn.setAlarm(alarmAt);
        });
      } else if (snapshot) {
        await storage.put(ROOM_KEY, snapshot);
      } else if (alarmChanged) {
        await storage.setAlarm(alarmAt);
      }

      if (snapshot) {
        savedSnapshot = snapshot;
      }

      pendingAlarm = alarmAt;
    },

    async clear() {
      // WARNING: Clearing the alarm relies on delete_all_deletes_alarm, the default from compatibility date 2026-02-24.
      await storage.deleteAll();
      savedSnapshot = null;
      pendingAlarm = null;
    },
  };
};
