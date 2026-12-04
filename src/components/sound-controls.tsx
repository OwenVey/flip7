import Disc3 from "@lucide/solid/icons/disc-3";
import Vibrate from "@lucide/solid/icons/vibrate";
import Volume2 from "@lucide/solid/icons/volume-2";
import VolumeX from "@lucide/solid/icons/volume-x";
import type { JSX } from "@solidjs/web";
import { Button } from "@ui-sdk/solid/button";
import { Field, FieldLabel } from "@ui-sdk/solid/field";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/solid/popover";
import {
  Slider,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
} from "@ui-sdk/solid/slider";
import { Switch, SwitchThumb } from "@ui-sdk/solid/switch";
import { Show } from "solid-js";

import ScrollFade from "./scroll-fade";
import Tooltip from "./tooltip";

const VolumeControl = (props: {
  icon: JSX.Element;
  label: string;
  value: number;
  onValueChange: (value: number) => void;
}) => (
  <Field>
    <Slider
      thumbAlignment="edge"
      class="volume-control"
      value={props.value}
      onValueChange={props.onValueChange}
    >
      <span class="setting-icon" aria-hidden="true">
        {props.icon}
      </span>
      <FieldLabel>
        {props.label} <span class="sr-only">volume</span>
      </FieldLabel>
      <span class="volume-value" aria-hidden="true">
        {props.value}%
      </span>
      <SliderControl>
        <SliderTrack>
          <SliderIndicator />
          <SliderThumb />
        </SliderTrack>
      </SliderControl>
    </Slider>
  </Field>
);

export default function SoundControls(props: {
  muted: boolean;
  effectsVolume: number;
  musicVolume: number;
  onEffectsVolumeChange: (value: number) => void;
  onMusicVolumeChange: (value: number) => void;
  onToggle: () => void;
  hapticsEnabled?: boolean;
  onHapticsChange?: (enabled: boolean) => void;
}) {
  const title = () =>
    props.hapticsEnabled === undefined ? "Audio settings" : "Audio and haptics";

  const silent = () =>
    props.muted || (props.effectsVolume === 0 && props.musicVolume === 0);

  return (
    <Popover>
      <Tooltip
        content={title()}
        type="label"
        side="bottom"
        trigger={(hint) => (
          <PopoverTrigger
            {...hint}
            aria-label={title()}
            data-icon=""
            data-tone={props.muted ? "danger" : undefined}
          />
        )}
      >
        {silent() ? (
          <VolumeX size={18} aria-hidden="true" />
        ) : (
          <Volume2 size={18} aria-hidden="true" />
        )}
      </Tooltip>
      <PopoverContent class="audio-settings" side="bottom" align="end">
        <ScrollFade>
          <div
            class="audio-settings-body"
            data-muted={props.muted ? "" : undefined}
          >
            <div class="audio-settings-header">
              <PopoverTitle>Audio</PopoverTitle>
              <Button
                data-size="sm"
                data-variant={props.muted ? "solid" : undefined}
                onClick={props.onToggle}
              >
                {props.muted ? "Unmute all" : "Mute all"}
              </Button>
            </div>
            <VolumeControl
              icon={<Disc3 size={18} />}
              label="Music"
              value={props.musicVolume}
              onValueChange={props.onMusicVolumeChange}
            />
            <VolumeControl
              icon={<Volume2 size={18} />}
              label="Sound effects"
              value={props.effectsVolume}
              onValueChange={props.onEffectsVolumeChange}
            />
            <Show when={props.hapticsEnabled !== undefined}>
              <Field class="haptics-setting">
                <span class="setting-icon" aria-hidden="true">
                  <Vibrate size={18} />
                </span>
                <FieldLabel>Gameplay haptics</FieldLabel>
                <Switch
                  checked={props.hapticsEnabled === true}
                  onCheckedChange={props.onHapticsChange}
                >
                  <SwitchThumb />
                </Switch>
              </Field>
            </Show>
          </div>
        </ScrollFade>
      </PopoverContent>
    </Popover>
  );
}
