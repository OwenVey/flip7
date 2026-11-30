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
  class?: string;
  "data-icon": "";
  "data-size": "sm";
};

interface CloseButtonProps {
  class?: string;
  label?: string;
}

const CloseButton = (props: {
  class: string | undefined;
  label: string | undefined;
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
          ...(props.class !== undefined && { class: props.class }),
          "data-icon": "",
          "data-size": "sm",
        })
      }
    >
      <X size={16} aria-hidden="true" />
    </Tooltip>
  );
};

export const DialogCloseButton = (props: CloseButtonProps) => (
  <CloseButton
    class={props.class}
    label={props.label}
    render={(closeProps) => <DialogClose {...closeProps} />}
  />
);

export const DrawerCloseButton = (props: CloseButtonProps) => (
  <CloseButton
    class={props.class}
    label={props.label}
    render={(closeProps) => <DrawerClose {...closeProps} />}
  />
);
