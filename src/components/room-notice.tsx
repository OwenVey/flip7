import type { JSX } from "@solidjs/web";
import { Button } from "@ui-sdk/solid/button";
import { Show } from "solid-js";

import { paths } from "../router";
import CardBackMark from "./card-back-mark";
import StatusScreen from "./status-screen";

const RoomNotice = (props: {
  title: string;
  code?: string;
  card: "deck" | "empty";
  children: JSX.Element;
  onReload?: () => void;
  onReturn?: () => void;
  onRetry?: () => void;
}) => (
  <StatusScreen
    title={props.title}
    code={props.code}
    art={
      props.card === "deck" ? (
        <span class="card-back">
          <CardBackMark />
        </span>
      ) : (
        <span class="card-back" data-empty="" />
      )
    }
  >
    <p class="muted status-screen-message">{props.children}</p>
    <div class="status-screen-actions">
      <Show when={props.onReturn}>
        <Button onClick={() => props.onReturn?.()}>Return to room</Button>
      </Show>
      <Show when={props.onRetry}>
        <Button onClick={() => props.onRetry?.()}>Try again</Button>
      </Show>
      <Show when={props.onReload}>
        <Button data-variant="solid" onClick={() => props.onReload?.()}>
          Reload
        </Button>
      </Show>
      <Button
        data-variant={props.onReload ? undefined : "solid"}
        render={(buttonProps) => (
          <a {...buttonProps} href={paths()}>
            {buttonProps.children}
          </a>
        )}
      >
        Back to home
      </Button>
    </div>
  </StatusScreen>
);

export default RoomNotice;
