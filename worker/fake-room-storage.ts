import { ROOM_KEY, UNSUPPORTED_SINCE_KEY } from "./room-store";
import type { RoomStorage } from "./room-store";

export interface FakeStorageInit {
  alarm?: number;
  room?: unknown;
  unsupportedSince?: unknown;
}

export const fakeStorage = (initial: FakeStorageInit = {}) => {
  const writes: string[] = [];
  const entries = new Map<string, unknown>();

  if (initial.room !== undefined) {
    entries.set(ROOM_KEY, structuredClone(initial.room));
  }

  if (initial.unsupportedSince !== undefined) {
    entries.set(
      UNSUPPORTED_SINCE_KEY,
      structuredClone(initial.unsupportedSince)
    );
  }

  let alarm = initial.alarm ?? null;
  let failedWrite: string | undefined;

  const write = (label: string) => {
    if (label === failedWrite) {
      failedWrite = undefined;
      throw new Error("Storage unavailable");
    }

    writes.push(label);
  };

  const storage: RoomStorage = {
    delete: async (key) => {
      await Promise.resolve();
      write(`delete ${key}`);

      return entries.delete(key);
    },
    deleteAll: async () => {
      await Promise.resolve();
      write("deleteAll");
      entries.clear();
      alarm = null;
    },
    get: async (key) => {
      await Promise.resolve();
      const value = entries.get(key);

      return value === undefined ? undefined : structuredClone(value);
    },
    getAlarm: async () => {
      await Promise.resolve();

      return alarm;
    },
    put: async (key, value) => {
      await Promise.resolve();
      write(key === ROOM_KEY ? "put" : `put ${key}`);
      entries.set(key, structuredClone(value));
    },
    setAlarm: async (scheduledTime) => {
      await Promise.resolve();
      write(`setAlarm ${scheduledTime}`);
      alarm = scheduledTime;
    },
    transaction: async (run) => {
      const originalEntries = new Map(
        Array.from(entries, ([key, value]) => [key, structuredClone(value)])
      );

      const originalAlarm = alarm;
      const writeCount = writes.length;

      try {
        await run(storage);
      } catch (error) {
        entries.clear();

        for (const [key, value] of originalEntries) {
          entries.set(key, value);
        }

        alarm = originalAlarm;
        writes.length = writeCount;
        throw error;
      }
    },
  };

  return {
    alarm: () => alarm,
    failNextWrite: (label = "put") => {
      failedWrite = label;
    },
    fireAlarm: () => {
      alarm = null;
    },
    peek: (key: string) => {
      const value = entries.get(key);

      return value === undefined ? undefined : structuredClone(value);
    },
    storage,
    takeWrites: () => writes.splice(0),
  };
};
