import type { JSX } from "@solidjs/web";
import { createUniqueId, Show } from "solid-js";

const StatusScreen = (props: {
  title: string;
  code?: string;
  art: JSX.Element;
  delayed?: boolean;
  children: JSX.Element;
}) => {
  const titleId = createUniqueId();

  return (
    <section
      class="status-screen"
      data-delayed={props.delayed === true ? "" : undefined}
      aria-labelledby={titleId}
    >
      <div class="status-screen-art" aria-hidden="true">
        {props.art}
      </div>
      <div class="panel status-screen-panel">
        <h1 class="panel-title" id={titleId}>
          {props.title}
        </h1>
        <Show when={props.code}>
          {(code) => <p class="room-code">{code()}</p>}
        </Show>
        {props.children}
      </div>
    </section>
  );
};

export default StatusScreen;
