import "../app.css";
import "@ui-sdk/core/web.css";
import "../styles/index.css";
import { cleanup, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser/context";

import SoundControls from "./sound-controls";

describe(SoundControls, () => {
  afterEach(cleanup);

  it("keeps the slider from capturing presses on its label", async () => {
    render(() => {
      const [effectsVolume, setEffectsVolume] = createSignal(50);

      return (
        <SoundControls
          muted={false}
          effectsVolume={effectsVolume()}
          musicVolume={50}
          onEffectsVolumeChange={(volume) => {
            setEffectsVolume(volume);
          }}
          onMusicVolumeChange={() => {}}
          onToggle={() => {}}
        />
      );
    });

    await page.getByRole("button", { name: "Audio settings" }).click();

    const label = page.getByText("Sound effects volume");
    await expect.element(label).toBeVisible();

    const { height } = label.element().getBoundingClientRect();
    await label.click({ position: { x: 24, y: height - 2 }, force: true });

    await expect
      .element(page.getByRole("slider", { name: "Sound effects volume" }))
      .toHaveValue("50");
  });
});
