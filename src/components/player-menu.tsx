import ChevronDown from "@lucide/solid/icons/chevron-down";
import Crown from "@lucide/solid/icons/crown";
import UserX from "@lucide/solid/icons/user-x";
import { createAlertDialogController } from "@ui-sdk/solid/alert-dialog";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuItemIcon,
  MenuTrigger,
} from "@ui-sdk/solid/menu";
import { Show } from "solid-js";

import type { Player } from "../game/engine";
import type { AvailableMoves } from "../game/moves";
import ConfirmDialog from "./confirm-dialog";
import PlayerAvatar from "./player-avatar";

type MenuPlayer = Pick<Player, "avatar" | "bot" | "id" | "name">;

export interface PlayerMenuActions {
  host: Pick<AvailableMoves["host"], "kick" | "makeHost">;
  onRemove: (playerId: string) => void;
  onMakeHost: (playerId: string) => void;
}

/**
 * A player's avatar. For the host it opens the actions they can take on that
 * player: hand over hosting, or remove them. Everyone else sees a plain avatar.
 */
export default function PlayerMenu(
  props: PlayerMenuActions & { player: MenuPlayer; disabled?: boolean }
) {
  const confirmRemove = createAlertDialogController();
  const canKick = () => props.host.kick.includes(props.player.id);
  const canMakeHost = () => props.host.makeHost.includes(props.player.id);

  const remove = () => {
    if (props.player.bot) {
      props.onRemove(props.player.id);
    } else {
      void confirmRemove.open();
    }
  };

  return (
    <Show
      when={canKick() || canMakeHost()}
      fallback={<PlayerAvatar player={props.player} />}
    >
      <Menu>
        <MenuTrigger
          class="player-menu-trigger"
          aria-label={`Options for ${props.player.name}`}
        >
          <PlayerAvatar player={props.player} />
          <span class="player-menu-badge" aria-hidden="true">
            <ChevronDown size={10} stroke-width={3} />
          </span>
        </MenuTrigger>
        <MenuContent side="bottom" align="start">
          <Show when={!props.player.bot}>
            <MenuItem
              disabled={props.disabled === true || !canMakeHost()}
              onSelect={() => {
                props.onMakeHost(props.player.id);
              }}
            >
              <MenuItemIcon>
                <Crown size={16} />
              </MenuItemIcon>
              Make host
              <Show when={props.disabled !== true && !canMakeHost()}>
                <span class="menu-item-note">Offline</span>
              </Show>
            </MenuItem>
          </Show>
          <Show when={canKick()}>
            <MenuItem
              data-tone="danger"
              disabled={props.disabled}
              onSelect={remove}
            >
              <MenuItemIcon>
                <UserX size={16} />
              </MenuItemIcon>
              Remove from room
            </MenuItem>
          </Show>
        </MenuContent>
      </Menu>
      <Show when={!props.player.bot}>
        <ConfirmDialog
          controller={confirmRemove}
          disabled={props.disabled}
          title={`Remove ${props.player.name}?`}
          description="They lose their seat and points. They can come back with the room code as a new player."
          confirmVariant="destructive"
          confirmAgent={`Removes ${props.player.name} from the room`}
          confirmLabel="Remove from room"
          onConfirm={() => {
            props.onRemove(props.player.id);
          }}
        />
      </Show>
    </Show>
  );
}
