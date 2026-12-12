import Eye from "@lucide/solid/icons/eye";
import LogOut from "@lucide/solid/icons/log-out";
import UserPlus from "@lucide/solid/icons/user-plus";
import { AlertDialogTrigger } from "@ui-sdk/solid/alert-dialog";
import { Button } from "@ui-sdk/solid/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@ui-sdk/solid/dialog";
import { Show } from "solid-js";

import { MAX_PLAYERS } from "../game/engine";
import { rejectWatchInstead } from "../game/moves";
import type { RoomView } from "../game/protocol";
import { DialogCloseButton } from "./close-button";
import ConfirmDialog from "./confirm-dialog";
import JoinForm from "./join-form";
import type { JoinFormProps } from "./join-form";
import ScrollFade from "./scroll-fade";
import Tooltip from "./tooltip";

/** How many spectators are watching. Players only see it once someone is. */
export const WatcherCount = (props: { count: number; watching: boolean }) => (
  <Show when={props.watching || props.count > 0}>
    <span class="watcher-count">
      <Eye size={16} aria-hidden="true" />
      <span class="button-label">{props.count} watching</span>
      <span class="watcher-count-short" aria-hidden="true">
        {props.count}
      </span>
    </span>
  </Show>
);

/** A seated player's way to give up their seat and keep watching. */
export const WatchInstead = (props: {
  room: RoomView;
  playerId: string;
  disabled?: boolean;
  pending?: boolean;
  onWatch: () => void;
}) => {
  const blocked = () =>
    rejectWatchInstead(props.room, props.playerId, props.room.spectatorCount) ??
    "";

  const unavailable = () =>
    blocked() !== "" || props.disabled === true || props.pending === true;

  return (
    <ConfirmDialog
      disabled={unavailable()}
      title="Give up your seat and watch?"
      description={
        <>
          You leave the player list in every tab and keep watching.
          {props.room.hostId === props.playerId
            ? " Another player becomes the host."
            : ""}{" "}
          You can take a seat again while there's room.
        </>
      }
      confirmVariant="solid"
      confirmAgent="Gives up your seat in this room and keeps watching"
      confirmLabel={
        <>
          <Eye size={16} aria-hidden="true" />
          <span>Give up seat and watch</span>
        </>
      }
      onConfirm={props.onWatch}
      trigger={
        <Tooltip
          content={blocked() || "Watch instead"}
          type={blocked() ? "description" : "label"}
          compactOnly={!blocked()}
          side="bottom"
          trigger={(hint) => (
            <AlertDialogTrigger
              {...hint}
              class="spectator-action"
              aria-label="Watch instead"
              aria-disabled={unavailable() ? "true" : undefined}
              onClick={(event) => {
                if (unavailable()) {
                  event.preventDefault();
                }
              }}
            />
          )}
        >
          <Eye size={16} aria-hidden="true" />
          <span class="button-label" aria-hidden="true">
            {props.pending === true ? "Switching…" : "Watch instead"}
          </span>
        </Tooltip>
      }
    />
  );
};

/** What a Spectator's header controls need from the room connection. */
export interface Spectator {
  join: SpectatorJoin;
  onLeave: () => void;
}

type SpectatorJoin = Required<
  Pick<
    JoinFormProps,
    | "error"
    | "joining"
    | "onEdit"
    | "onJoin"
    | "savedAvatar"
    | "savedName"
    | "unavailable"
  >
>;

/** A spectator's header actions: take a seat in a dialog, or leave back to the room's join screen. */
export const SpectatorActions = (props: {
  room: RoomView;
  spectator?: Spectator;
}) => {
  const blocked = () => {
    if (props.room.players.length >= MAX_PLAYERS) {
      return `The table is full (${MAX_PLAYERS} players)`;
    }

    return props.room.settings.locked && props.room.players.length > 0
      ? "The host has locked the room"
      : "";
  };

  return (
    <Show when={props.spectator}>
      {(spectator) => (
        <>
          <Dialog
            onOpenChange={(open) => {
              if (open) {
                spectator().join.onEdit();
              }
            }}
          >
            <Tooltip
              content={blocked() || "Join as player"}
              type={blocked() ? "description" : "label"}
              compactOnly={!blocked()}
              side="bottom"
              trigger={(hint) => (
                <DialogTrigger
                  {...hint}
                  class="spectator-action"
                  data-variant="solid"
                  aria-label="Join as player"
                  aria-disabled={blocked() ? "true" : undefined}
                  onClick={(event) => {
                    if (blocked()) {
                      event.preventDefault();
                    }
                  }}
                />
              )}
            >
              <UserPlus size={16} aria-hidden="true" />
              <span class="button-label" aria-hidden="true">
                Join
              </span>
            </Tooltip>
            <DialogContent class="join-dialog">
              <header class="table-sheet-header">
                <DialogTitle>Take a seat</DialogTitle>
                <DialogCloseButton />
              </header>
              <ScrollFade viewportClass="table-sheet-body" label="Take a seat">
                <JoinForm
                  embedded
                  room={props.room}
                  locked={props.room.settings.locked}
                  savedName={spectator().join.savedName}
                  savedAvatar={spectator().join.savedAvatar}
                  onJoin={spectator().join.onJoin}
                  error={spectator().join.error}
                  joining={spectator().join.joining}
                  unavailable={spectator().join.unavailable}
                  onEdit={spectator().join.onEdit}
                />
              </ScrollFade>
            </DialogContent>
          </Dialog>
          <Tooltip
            content="Leave room"
            type="label"
            compactOnly
            side="bottom"
            trigger={(hint) => (
              <Button
                {...hint}
                class="spectator-action"
                data-tone="danger"
                aria-label="Leave room"
                aria-disabled={spectator().join.joining ? "true" : undefined}
                onClick={() => {
                  if (!spectator().join.joining) {
                    spectator().onLeave();
                  }
                }}
              />
            )}
          >
            <LogOut size={16} aria-hidden="true" />
            <span class="button-label" aria-hidden="true">
              Leave
            </span>
          </Tooltip>
        </>
      )}
    </Show>
  );
};
