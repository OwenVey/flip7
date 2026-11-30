import Ellipsis from "@lucide/solid/icons/ellipsis";
import LogOut from "@lucide/solid/icons/log-out";
import SlidersHorizontal from "@lucide/solid/icons/sliders-horizontal";
import type { AlertDialogController } from "@ui-sdk/solid/alert-dialog";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuItemIcon,
  MenuSeparator,
  MenuTrigger,
} from "@ui-sdk/solid/menu";
import type { PopoverController } from "@ui-sdk/solid/popover";
import { Show } from "solid-js";

import { createInvite } from "../lib/invite";
import { InviteIcon } from "./invite-button";
import Tooltip from "./tooltip";

/** On narrow screens, the table header's occasional actions share one menu so the header fits. */
export default function TableMoreMenu(props: {
  leave: AlertDialogController;
  leaveDisabled?: boolean;
  settings?: PopoverController;
}) {
  const { copied, invite, label, shares } = createInvite();

  return (
    <Menu>
      <Tooltip
        content="More"
        type="label"
        side="bottom"
        trigger={(hint) => (
          <MenuTrigger
            {...hint}
            class="table-more-trigger"
            data-table-more-trigger=""
            aria-label="More"
          />
        )}
      >
        <Ellipsis size={16} aria-hidden="true" />
      </Tooltip>
      <MenuContent side="bottom" align="end">
        <MenuItem closeOnSelect={shares()} onSelect={invite}>
          <MenuItemIcon>
            <InviteIcon copied={copied()} shares={shares()} />
          </MenuItemIcon>
          {label()}
        </MenuItem>
        <Show when={props.settings}>
          {(settings) => (
            <MenuItem
              onSelect={() => {
                const anchor = document.querySelector<HTMLElement>(
                  "[data-table-more-trigger]"
                );

                void settings().open({ anchor: anchor ?? undefined });
              }}
            >
              <MenuItemIcon>
                <SlidersHorizontal size={16} />
              </MenuItemIcon>
              Room settings
            </MenuItem>
          )}
        </Show>
        <MenuSeparator />
        <MenuItem
          data-tone="danger"
          disabled={props.leaveDisabled}
          onSelect={() => {
            void props.leave.open();
          }}
        >
          <MenuItemIcon>
            <LogOut size={16} />
          </MenuItemIcon>
          Leave room
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
