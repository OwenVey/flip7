import Check from "@lucide/solid/icons/check";
import LinkHorizontal from "@lucide/solid/icons/link-horizontal";
import Share2 from "@lucide/solid/icons/share-2";
import { Button } from "@ui-sdk/solid/button";
import { Match, Show, Switch } from "solid-js";

import { createInvite } from "../lib/invite";
import Tooltip from "./tooltip";

export const InviteIcon = (props: { copied: boolean; shares: boolean }) => (
  <Switch fallback={<LinkHorizontal size={16} />}>
    <Match when={props.copied}>
      <Check size={16} />
    </Match>
    <Match when={props.shares}>
      <Share2 size={16} />
    </Match>
  </Switch>
);

/** `brief` shows just "Invite" for crowded headers; the tooltip and accessible name keep the full label. */
export default function InviteButton(props: {
  solid?: boolean;
  brief?: boolean;
  /** Hides the button on narrow screens, where the table's menu offers the invite instead. */
  collapsible?: boolean;
}) {
  const { copied, invite, label, shares, shortLabel } = createInvite();

  return (
    <Tooltip
      content={label()}
      type="label"
      compactOnly
      trigger={(hint) => (
        <Button
          {...hint}
          data-variant={props.solid === true ? "solid" : undefined}
          data-collapsible={props.collapsible === true ? "" : undefined}
          aria-label={label()}
          onClick={invite}
        />
      )}
    >
      <InviteIcon copied={copied()} shares={shares()} />
      <Show
        when={props.brief === true}
        fallback={
          <span class="button-label">
            <span class="label-long">{label()}</span>
            <span class="label-short" aria-hidden="true">
              {shortLabel()}
            </span>
          </span>
        }
      >
        <span class="button-label" aria-hidden="true">
          {copied() ? "Copied" : "Invite"}
        </span>
      </Show>
    </Tooltip>
  );
}
