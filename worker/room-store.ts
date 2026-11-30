import { isDeepStrictEqual } from "node:util";

import { getDotPath, safeParse } from "valibot";

import type { StoredRoom } from "../src/game/stored-room";
import { StoredRoomSchema } from "./stored-room-schema";

const ROOM_KEY = "room";

interface RoomWrites {
  put: (key: string, value: StoredRoom) => Promise<void>;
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

/**
 * Saves the room and its alarm, skipping writes that wouldn't change what's
 * stored. Durable Objects bill every `put` and `setAlarm` as a row written,
 * and most heartbeat alarms change nothing.
 */
export const createRoomStore = (storage: RoomStorage) => {
  let savedSnapshot: StoredRoom | null = null;
  let pendingAlarm: number | null = null;

  return {
    async load() {
      const [record, alarm] = await Promise.all([
        storage.get(ROOM_KEY),
        storage.getAlarm(),
      ]);

      pendingAlarm = alarm;

      const result = safeParse(StoredRoomSchema, record, { abortEarly: true });

      if (!result.success) {
        if (record !== undefined) {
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

          await storage.deleteAll();
          pendingAlarm = null;
        }

        savedSnapshot = null;

        return null;
      }

      savedSnapshot = structuredClone(result.output);

      return result.output;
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
