import LogOut from "@lucide/solid/icons/log-out";
import { AlertDialogTrigger } from "@ui-sdk/solid/alert-dialog";
import type { AlertDialogController } from "@ui-sdk/solid/alert-dialog";

import ConfirmDialog from "./confirm-dialog";
import Tooltip from "./tooltip";

export default function LeaveRoom(props: {
  disabled?: boolean;
  /** Lets another control, like the table's phone menu, open the confirmation. */
  controller?: AlertDialogController;
  /** Hides the button on narrow screens, where the table's menu offers Leave instead. */
  collapsible?: boolean;
  onLeave: () => void;
}) {
  return (
    <ConfirmDialog
      controller={props.controller}
      disabled={props.disabled}
      title="Leave this room?"
      description="You give up your seat and your points. If you're the host, another player takes over if anyone remains."
      confirmVariant="destructive"
      confirmAgent="Gives up your seat and points in this room"
      confirmLabel={
        <>
          <LogOut size={16} aria-hidden="true" />
          <span>Leave</span>
        </>
      }
      onConfirm={() => {
        props.onLeave();
      }}
      trigger={
        <Tooltip
          content={
            props.disabled === true
              ? "You can leave once you're back online"
              : "Leave room"
          }
          type={props.disabled === true ? "description" : "label"}
          compactOnly={props.disabled !== true}
          trigger={(hint) => (
            <AlertDialogTrigger
              {...hint}
              aria-label="Leave room"
              data-tone="danger"
              data-collapsible={props.collapsible === true ? "" : undefined}
              aria-disabled={props.disabled === true ? "true" : undefined}
              onClick={(event) => {
                if (props.disabled === true) {
                  event.preventDefault();
                }
              }}
            />
          )}
        >
          <LogOut size={16} aria-hidden="true" />
          <span class="button-label">Leave</span>
        </Tooltip>
      }
    />
  );
}
