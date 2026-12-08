import * as v from "valibot";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ClientMessage } from "../src/game/client-message";
import {
  PROTOCOL_VERSION,
  ROOM_UPDATING_CLOSE_CODE,
} from "../src/game/protocol";
import type { ServerMessage, StateMessage } from "../src/game/protocol";
import { createRoom } from "../src/game/room";
import type { StoredRoom } from "../src/game/stored-room";
import {
  ABSENT_GRACE_MS,
  BOT_DELAY_MS,
  HOST_GRACE_MS,
  IDLE_EXPIRY_MS,
} from "../src/game/timers";
import {
  closesOf,
  framesOf,
  memoryConnections,
} from "../src/test/room-adapters";
import { fakeStorage } from "./fake-room-storage";
import {
  FIXTURE_ANA_ID,
  FIXTURE_ANA_TOKEN,
  FIXTURE_BEN_ID,
  FIXTURE_BEN_TOKEN,
  FIXTURE_BOT_ID,
  FIXTURE_SAVED_AT,
  storedRoomV1,
} from "./fixtures/stored-room-v1";
import { createRoomStore, ROOM_KEY, UNSUPPORTED_SINCE_KEY } from "./room-store";
import type { RoomStoreOptions } from "./room-store";
import { StoredRoomSchema } from "./stored-room-schema";

type WelcomeMessage = Extract<ServerMessage, { type: "welcome" }>;

const DEPLOY_AT = FIXTURE_SAVED_AT + 60_000;

const format2Schema = v.looseObject({
  ...StoredRoomSchema.entries,
  format: v.literal(2),
}) satisfies v.GenericSchema<unknown, StoredRoom>;

const savedRoom = (
  fake: ReturnType<typeof fakeStorage>,
  schema: v.GenericSchema<unknown, StoredRoom> = StoredRoomSchema
) => v.parse(schema, fake.peek(ROOM_KEY));

const deployRoom = async (
  fake: ReturnType<typeof fakeStorage>,
  {
    now: initialNow = DEPLOY_AT,
    storeOptions = {},
  }: { now?: number; storeOptions?: RoomStoreOptions } = {}
) => {
  let currentNow = initialNow;
  let nextId = 1;
  const now = () => currentNow;
  const net = memoryConnections();
  const store = createRoomStore(fake.storage, storeOptions);

  const room = createRoom({
    connections: net.adapter(),
    deps: {
      newId: () => {
        const id = `generated-${nextId}`;
        nextId += 1;

        return id;
      },
      now,
      random: () => 0,
      report: () => {},
    },
    store,
  });

  await room.load();
  await room.start();

  const connect = (id: string, protocol: number | null = PROTOCOL_VERSION) => {
    const socket = net.open(id, currentNow);
    void room.connect(id, protocol);

    return socket;
  };

  const send = async (id: string, message: ClientMessage) => {
    await room.receive(id, JSON.stringify(message));
  };

  return {
    advance: (ms: number) => {
      currentNow += ms;
    },
    alarm: async () => {
      fake.fireAlarm();
      await store.refreshAlarm();
      await room.alarm();
    },
    connect,
    net,
    now,
    ping: (id: string) => {
      net.ping(id, currentNow);
    },
    room,
    send,
    store,
  };
};

describe("Room deployment preservation", () => {
  it("keeps the frozen format-1 fixture deeply equal after schema parsing", () => {
    const fixture = storedRoomV1();
    const parsed = v.parse(StoredRoomSchema, fixture);

    expect(parsed).toStrictEqual(fixture);
  });

  it("restarts clocks from reconnect instead of replaying stale timers after a deploy", async () => {
    const fixture = storedRoomV1();
    const fake = fakeStorage({ alarm: FIXTURE_SAVED_AT + 500, room: fixture });
    const h = await deployRoom(fake);

    const afterStart = savedRoom(fake);

    expect({
      botTurn: afterStart.botTurn,
      hostLeftAt: afterStart.hostLeftAt,
      stall: afterStart.stall,
    }).toStrictEqual({
      botTurn: null,
      hostLeftAt: null,
      stall: null,
    });
    await expect(fake.storage.getAlarm()).resolves.toBe(
      FIXTURE_SAVED_AT + IDLE_EXPIRY_MS
    );

    h.connect("ben-tab");

    await h.send("ben-tab", {
      name: "",
      token: FIXTURE_BEN_TOKEN,
      type: "join",
    });

    const afterBen = savedRoom(fake);

    expect({
      hostLeftAt: afterBen.hostLeftAt,
      stall: afterBen.stall,
    }).toStrictEqual({
      hostLeftAt: DEPLOY_AT,
      stall: { playerId: FIXTURE_ANA_ID, since: DEPLOY_AT },
    });

    h.advance(HOST_GRACE_MS - 1);
    h.ping("ben-tab");
    await h.alarm();
    const hostBeforeGrace = savedRoom(fake).game.hostId;

    h.advance(1);
    h.ping("ben-tab");
    await h.alarm();
    const hostAfterGrace = savedRoom(fake).game.hostId;

    h.advance(ABSENT_GRACE_MS - HOST_GRACE_MS);
    h.ping("ben-tab");
    await h.alarm();
    const turnAfterStall = savedRoom(fake).game.turnId;

    expect({
      hostAfterGrace,
      hostBeforeGrace,
      turnAfterStall,
    }).toStrictEqual({
      hostAfterGrace: FIXTURE_BEN_ID,
      hostBeforeGrace: FIXTURE_ANA_ID,
      turnAfterStall: FIXTURE_BEN_ID,
    });

    await h.send("ben-tab", {
      moveSeq: savedRoom(fake).game.moveSeq,
      requestId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      type: "stay",
    });

    const turnForBot = savedRoom(fake).game.turnId;
    const dealSeqBeforeBot = savedRoom(fake).game.dealSeq;

    h.advance(BOT_DELAY_MS - 1);
    h.ping("ben-tab");
    await h.alarm();
    const dealSeqJustBeforeBot = savedRoom(fake).game.dealSeq;

    h.advance(1);
    h.ping("ben-tab");
    await h.alarm();
    const dealSeqAfterBot = savedRoom(fake).game.dealSeq;

    expect({
      dealSeqAfterBot,
      dealSeqJustBeforeBot,
      turnForBot,
    }).toStrictEqual({
      dealSeqAfterBot: dealSeqBeforeBot + 1,
      dealSeqJustBeforeBot: dealSeqBeforeBot,
      turnForBot: FIXTURE_BOT_ID,
    });
  });

  it("preserves an unsupported format untouched, replaces short alarms with 24h retention, and prefers 4003 over 4004", async () => {
    using warn = vi.spyOn(console, "warn");
    const v2Record = { ...storedRoomV1(), extraField: "keep-me", format: 2 };
    const fake = fakeStorage({ alarm: DEPLOY_AT + 500, room: v2Record });
    const h = await deployRoom(fake);

    expect({
      exists: h.room.exists(),
      record: fake.peek(ROOM_KEY),
      unsupportedSince: fake.peek(UNSUPPORTED_SINCE_KEY),
    }).toStrictEqual({
      exists: true,
      record: v2Record,
      unsupportedSince: DEPLOY_AT,
    });
    await expect(fake.storage.getAlarm()).resolves.toBe(
      DEPLOY_AT + IDLE_EXPIRY_MS
    );
    await expect(h.room.create("ABCDE")).resolves.toBeFalsy();
    expect(warn).toHaveBeenCalledWith({
      event: "stored_room_unsupported",
      format: 2,
    });

    const mismatchSocket = h.connect("v2-browser", PROTOCOL_VERSION + 1);

    fake.takeWrites();
    await deployRoom(fake, { now: DEPLOY_AT + 60_000 });

    expect({
      closes: closesOf(mismatchSocket),
      secondWakeWrites: fake.takeWrites(),
      unsupportedSince: fake.peek(UNSUPPORTED_SINCE_KEY),
    }).toStrictEqual({
      closes: [ROOM_UPDATING_CLOSE_CODE],
      secondWakeWrites: [],
      unsupportedSince: DEPLOY_AT,
    });
  });

  it("survives a rollback and resumes when rolled forward again", async () => {
    using warn = vi.spyOn(console, "warn");
    const v2Record = { ...storedRoomV1(), extraField: "keep-me", format: 2 };
    const fake = fakeStorage({ alarm: FIXTURE_SAVED_AT + 500, room: v2Record });

    await deployRoom(fake, {
      now: DEPLOY_AT,
      storeOptions: { currentFormat: 2, schema: format2Schema },
    });

    const rolledBack = await deployRoom(fake, { now: DEPLOY_AT + 10_000 });

    expect({
      exists: rolledBack.room.exists(),
      unsupportedSince: fake.peek(UNSUPPORTED_SINCE_KEY),
    }).toStrictEqual({
      exists: true,
      unsupportedSince: DEPLOY_AT + 10_000,
    });
    expect(warn).toHaveBeenCalledWith({
      event: "stored_room_unsupported",
      format: 2,
    });

    const recovered = await deployRoom(fake, {
      now: DEPLOY_AT + 20_000,
      storeOptions: { currentFormat: 2, schema: format2Schema },
    });

    const ana = recovered.connect("ana-tab");

    await recovered.send("ana-tab", {
      name: "",
      token: FIXTURE_ANA_TOKEN,
      type: "join",
    });

    const welcome = framesOf(ana).find(
      (frame): frame is WelcomeMessage => frame.type === "welcome"
    );

    const state = framesOf(ana).findLast(
      (frame): frame is StateMessage => frame.type === "state"
    );

    expect({
      dealSeq: state?.lists.dealHistory.seq,
      playerId: welcome?.playerId,
      turnId: state?.room.turnId,
      unsupportedSince: fake.peek(UNSUPPORTED_SINCE_KEY),
    }).toStrictEqual({
      dealSeq: 3,
      playerId: FIXTURE_ANA_ID,
      turnId: FIXTURE_ANA_ID,
      unsupportedSince: undefined,
    });
  });

  it("deletes an unsupported record after 24 hours and logs expiration", async () => {
    using warn = vi.spyOn(console, "warn");
    const v2Record = { ...storedRoomV1(), format: 2 };
    const fake = fakeStorage({ alarm: DEPLOY_AT + 500, room: v2Record });
    const h = await deployRoom(fake, { now: DEPLOY_AT });

    h.advance(IDLE_EXPIRY_MS - 1);
    await h.alarm();

    expect({
      exists: h.room.exists(),
      record: fake.peek(ROOM_KEY),
    }).toStrictEqual({
      exists: true,
      record: v2Record,
    });
    await expect(fake.storage.getAlarm()).resolves.toBe(
      DEPLOY_AT + IDLE_EXPIRY_MS
    );

    h.advance(1);
    await h.alarm();

    expect({
      exists: h.room.exists(),
      record: fake.peek(ROOM_KEY),
      unsupportedSince: fake.peek(UNSUPPORTED_SINCE_KEY),
    }).toStrictEqual({
      exists: false,
      record: undefined,
      unsupportedSince: undefined,
    });
    expect(warn).toHaveBeenCalledWith({
      event: "stored_room_expired_unsupported",
      format: 2,
    });
  });

  it("still deletes corrupt records with missing or non-integer format", async () => {
    using warn = vi.spyOn(console, "warn");
    const { format: _omitted, ...withoutFormat } = storedRoomV1();
    const fakeMissing = fakeStorage({ room: withoutFormat });

    await expect(
      createRoomStore(fakeMissing.storage).load(DEPLOY_AT)
    ).resolves.toStrictEqual({
      kind: "missing",
    });

    const fakeFloat = fakeStorage({
      room: { ...storedRoomV1(), format: 1.5 },
    });

    await expect(
      createRoomStore(fakeFloat.storage).load(DEPLOY_AT)
    ).resolves.toStrictEqual({
      kind: "missing",
    });
    expect({
      floatRecord: fakeFloat.peek(ROOM_KEY),
      missingRecord: fakeMissing.peek(ROOM_KEY),
      warnings: warn.mock.calls.length,
    }).toStrictEqual({
      floatRecord: undefined,
      missingRecord: undefined,
      warnings: 2,
    });
  });
});
