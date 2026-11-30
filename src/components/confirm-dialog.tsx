import type { JSX } from "@solidjs/web";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/solid/alert-dialog";
import type { AlertDialogController } from "@ui-sdk/solid/alert-dialog";

import ScrollFade from "./scroll-fade";

export default function ConfirmDialog(props: {
  controller?: AlertDialogController;
  trigger?: JSX.Element;
  title: JSX.Element;
  description: JSX.Element;
  confirmLabel: JSX.Element;
  confirmVariant: "solid" | "destructive";
  confirmAgent: string;
  /** Disables the confirm action, and skips it if this turns on while the dialog closes. */
  disabled?: boolean;
  onConfirm: () => void;
}) {
  let confirmed = false;

  return (
    <AlertDialog
      controller={props.controller}
      onOpenChange={(open, details) => {
        if (open && confirmed) {
          details.cancel();
        } else if (!open) {
          confirmed = details.returnValue === "confirm";
        }
      }}
      onOpenChangeComplete={(open) => {
        if (!open && confirmed) {
          confirmed = false;

          if (props.disabled !== true) {
            props.onConfirm();
          }
        }
      }}
    >
      {props.trigger}
      <AlertDialogBackdrop />
      <AlertDialogContent>
        <ScrollFade>
          <div class="alert-dialog-body">
            <div class="alert-dialog-copy">
              <AlertDialogTitle>{props.title}</AlertDialogTitle>
              <AlertDialogDescription>
                {props.description}
              </AlertDialogDescription>
            </div>
            <div data-slot="row">
              <AlertDialogClose>Cancel</AlertDialogClose>
              <AlertDialogClose
                disabled={props.disabled}
                value="confirm"
                data-variant={props.confirmVariant}
                data-agent-confirm={props.confirmAgent}
              >
                {props.confirmLabel}
              </AlertDialogClose>
            </div>
          </div>
        </ScrollFade>
      </AlertDialogContent>
    </AlertDialog>
  );
}
