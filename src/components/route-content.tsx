import type { JSX } from "@solidjs/web";
import { Button } from "@ui-sdk/solid/button";
import { Errored, Loading } from "solid-js";

import CardBackMark from "./card-back-mark";
import RoomStatus from "./room-status";

const RouteRecovery = (props: { home: string; retry: () => void }) => (
  <main>
    <RoomStatus
      title="Something went wrong"
      art={
        <span class="card-back">
          <CardBackMark />
        </span>
      }
    >
      <p class="muted room-notice-message">
        Try opening this page again. If it still fails, reload the page.
      </p>
      <div class="room-status-actions">
        <Button
          data-variant="solid"
          onClick={() => {
            props.retry();
          }}
        >
          Try again
        </Button>
        <Button
          onClick={() => {
            window.location.reload();
          }}
        >
          Reload page
        </Button>
        <a class="link" href={props.home}>
          Back to home
        </a>
      </div>
    </RoomStatus>
  </main>
);

export default function RouteContent(props: {
  children: JSX.Element;
  home: string;
}) {
  return (
    <Errored
      fallback={(_error, reset) => (
        <RouteRecovery home={props.home} retry={reset} />
      )}
    >
      <Loading fallback={<main>Loading…</main>}>{props.children}</Loading>
    </Errored>
  );
}
