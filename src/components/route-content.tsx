import { useLocation } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { Button } from "@ui-sdk/solid/button";
import { Errored, Loading, Show } from "solid-js";

import CardBackMark from "./card-back-mark";
import StatusScreen from "./status-screen";

const RouteRecovery = (props: { home: string; retry: () => void }) => {
  const location = useLocation();

  return (
    <main>
      <StatusScreen
        title="Something went wrong"
        art={
          <span class="card-back">
            <CardBackMark />
          </span>
        }
      >
        <p class="muted status-screen-message">
          Try opening this page again. If it still fails, reload the page.
        </p>
        <div class="status-screen-actions">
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
          <Show when={location.pathname !== props.home}>
            <a class="link" href={props.home}>
              Back to home
            </a>
          </Show>
        </div>
      </StatusScreen>
    </main>
  );
};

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
