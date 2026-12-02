import { FieldError } from "@ui-sdk/solid/field";
import type { ParentProps } from "solid-js";

/**
 * A button label that swaps to `busy` while `pending`. Both labels share one
 * grid cell, so the button keeps the wider one's width in either state.
 */
export const PendingLabel = (props: {
  pending: boolean;
  idle: string;
  busy: string;
}) => (
  <span class="pending-label">
    <span>{props.pending ? props.busy : props.idle}</span>
    <span class="pending-label-reserve" aria-hidden="true">
      {props.pending ? props.idle : props.busy}
    </span>
  </span>
);

/** A field's error line, with its space held while there is no error. */
export const FieldFeedback = (props: ParentProps) => (
  <div class="field-feedback">
    <FieldError role="alert">{props.children}</FieldError>
  </div>
);
