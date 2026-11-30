import X from "@lucide/solid/icons/x";
import type { JSX } from "@solidjs/web";
import { DialogClose } from "@ui-sdk/solid/dialog";
import { DrawerClose } from "@ui-sdk/solid/drawer";

import Tooltip from "./tooltip";

type TooltipHint = Parameters<
  NonNullable<Parameters<typeof Tooltip>[0]["trigger"]>
>[0];

type CloseProps = TooltipHint & {
  "aria-label": string;
  "data-icon": "";
  "data-size": "sm";
};

const CloseButton = (props: {
  label?: string;
  render: (closeProps: CloseProps) => JSX.Element;
}) => {
  const label = () => props.label ?? "Close";

  return (
    <Tooltip
      content={label()}
      type="label"
      trigger={(hint) =>
        props.render({
          ...hint,
          "aria-label": label(),
          "data-icon": "",
          "data-size": "sm",
        })
      }
    >
      <X size={16} aria-hidden="true" />
    </Tooltip>
  );
};

export const DialogCloseButton = (props: { label?: string }) => (
  <CloseButton
    label={props.label}
    render={(closeProps) => <DialogClose {...closeProps} />}
  />
);

export const DrawerCloseButton = (props: { label?: string }) => (
  <CloseButton
    label={props.label}
    render={(closeProps) => <DrawerClose {...closeProps} />}
  />
);
