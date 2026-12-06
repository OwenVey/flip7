import { createAudio } from "@nkzw/audio";
import type { SoundOptions } from "@nkzw/audio";
import { createRoot, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createRoomSounds, pickVariant } from "./room-sounds";

const KEYS = [
  "flip7:sound-muted",
  "flip7:effects-volume",
  "flip7:music-volume",
];

const recordAudio = () => {
  let mixers = 0;
  const loaded: SoundOptions[] = [];

  const createMixer: typeof createAudio = (options) => {
    mixers += 1;
    const audio = createAudio(options);
    const createSound = audio.sound.bind(audio);

    audio.sound = (soundOptions) => {
      loaded.push(soundOptions);

      return createSound(soundOptions);
    };

    return audio;
  };

  return {
    createMixer,
    loaded,
    mixers: () => mixers,
  };
};

const setup = (createMixer?: typeof createAudio) =>
  createRoot((dispose) => {
    const sounds = createRoomSounds(createMixer);
    flush();

    return { ...sounds, dispose };
  });

describe(createRoomSounds, () => {
  afterEach(() => {
    vi.useRealTimers();

    for (const key of KEYS) {
      localStorage.removeItem(key);
    }
  });

  it("defaults both volumes to 50 without saved settings", () => {
    const sounds = setup();

    expect({
      effects: sounds.effectsVolume(),
      music: sounds.musicVolume(),
    }).toStrictEqual({ effects: 50, music: 50 });
    sounds.dispose();
  });

  it("restores saved settings and ignores ones out of range", () => {
    localStorage.setItem("flip7:sound-muted", "true");
    localStorage.setItem("flip7:effects-volume", "40");
    localStorage.setItem("flip7:music-volume", "250");
    const sounds = setup();

    expect({
      effects: sounds.effectsVolume(),
      music: sounds.musicVolume(),
      muted: sounds.muted(),
    }).toStrictEqual({ effects: 40, music: 50, muted: true });
    sounds.dispose();
  });

  it("saves changes and shares them with another view of the room", () => {
    const first = setup();
    const second = setup();

    first.toggle();
    first.changeEffectsVolume(60);
    first.changeMusicVolume(0);
    flush();

    expect({
      effects: second.effectsVolume(),
      music: second.musicVolume(),
      muted: second.muted(),
      saved: KEYS.map((key) => localStorage.getItem(key)),
    }).toStrictEqual({
      effects: 60,
      music: 0,
      muted: true,
      saved: ["true", "60", "0"],
    });
    first.dispose();
    second.dispose();
  });

  it("defers audio creation while muted and loads effects when unmuted", () => {
    vi.useFakeTimers();
    localStorage.setItem("flip7:sound-muted", "true");
    const recorder = recordAudio();
    const sounds = setup(recorder.createMixer);

    vi.runAllTimers();
    flush();

    expect(recorder.mixers()).toBe(0);
    expect(recorder.loaded).toHaveLength(0);

    sounds.toggle();
    flush();

    expect(recorder.mixers()).toBe(1);
    expect(recorder.loaded.flatMap(({ src }) => src)).toContain(
      "/sounds/turn.m4a"
    );

    sounds.dispose();
  });

  it("skips effect preloads when effects volume is zero and music is enabled", () => {
    vi.useFakeTimers();
    localStorage.setItem("flip7:effects-volume", "0");
    localStorage.setItem("flip7:music-volume", "25");
    const recorder = recordAudio();
    const sounds = setup(recorder.createMixer);

    vi.runAllTimers();
    flush();

    expect(recorder.mixers()).toBe(1);
    expect(recorder.loaded).toHaveLength(1);
    expect(recorder.loaded[0]).toMatchObject({ loop: true, preload: false });

    sounds.changeEffectsVolume(50);
    flush();

    expect(recorder.loaded.length).toBeGreaterThan(1);
    sounds.dispose();
  });

  it.each([0, 100])(
    "requests music on the first unmute with effects volume %i",
    (effectsVolume) => {
      localStorage.setItem("flip7:sound-muted", "true");
      localStorage.setItem("flip7:effects-volume", String(effectsVolume));
      const musicRequests: (() => number)[] = [];

      const sounds = setup((options) => {
        const audio = createAudio(options);
        const createSound = audio.sound.bind(audio);

        audio.sound = (soundOptions) => {
          const sound = createSound(soundOptions);

          if (soundOptions.loop === true) {
            const play = vi.spyOn(sound, "play");
            musicRequests.push(() => play.mock.calls.length);
          }

          return sound;
        };

        return audio;
      });

      sounds.setSeated(true, sounds.musicVolume(), true);
      expect(musicRequests).toHaveLength(0);
      sounds.toggle();

      expect(musicRequests.map((count) => count())).toStrictEqual([1]);
      sounds.dispose();
    }
  );
});

describe(pickVariant, () => {
  it("never repeats the recording played last", () => {
    const draws = [0, 0.3, 0.6, 0.99];

    expect(
      [0, 1, 2, 3].flatMap((last) =>
        draws.map((draw) => pickVariant(4, last, () => draw) === last)
      )
    ).not.toContain(true);
  });

  it("can reach every other recording and handles a single one", () => {
    const reached = new Set(
      [0, 0.4, 0.8].map((draw) => pickVariant(4, 2, () => draw))
    );

    expect({
      first: pickVariant(4, undefined, () => 0.99),
      reached: [...reached].toSorted((a, b) => a - b),
      single: pickVariant(1, 0, () => 0.5),
    }).toStrictEqual({ first: 3, reached: [0, 1, 3], single: 0 });
  });
});
