import { createAgent } from "@ui-sdk/solid/agent";
import { createMemo } from "solid-js";
import type { ComponentProps } from "solid-js";

import TableView from "../components/table";
import { roundPointsFor } from "../lib/deal-playback";
import { tablePrompt } from "../lib/table-prompt";
import type { PromptPlayback } from "../lib/table-prompt";
import { chatLogFor, sheetsFor } from "./chat-log";
import type { ChatLogTestProps } from "./chat-log";

/** Lets the test agent take steps that need a person to confirm them. */
export const agentApproval = { approve: false };

/** Drives the table the way an assistant would, through its labelled controls. */
export const agent = createAgent({
  allow: (step) => (step.confirm ?? "") === "" || agentApproval.approve,
});

/**
 * The table with its own Table prompt, sheets and Chat & Log, as the Room
 * table would give them. Deal playback has finished unless a test sets it, and
 * round points are worked out from the room unless a test sets them.
 */
export const Table = (
  props: Omit<
    ComponentProps<typeof TableView>,
    "playback" | "chatLog" | "prompt" | "sheets"
  > &
    ChatLogTestProps & { playback?: Partial<PromptPlayback> }
) => {
  const playback = createMemo(() => {
    const shown: PromptPlayback = {
      dealing: props.playback?.dealing ?? false,
      moment: props.playback?.moment ?? null,
      roundPoints: props.playback?.roundPoints ?? roundPointsFor(props.room),
      step: props.playback?.step ?? null,
    };

    return shown;
  });

  const prompt = createMemo(() =>
    tablePrompt(props.room, props.playerId, playback())
  );

  const sheets = sheetsFor(prompt);

  const chatLog = chatLogFor(
    {
      get chat() {
        return props.chat;
      },
      get playerId() {
        return props.playerId;
      },
      get room() {
        return props.room;
      },
      get typing() {
        return props.typing;
      },
    },
    sheets
  );

  return (
    <TableView
      {...props}
      chatLog={chatLog}
      playback={playback()}
      prompt={prompt()}
      sheets={sheets}
    />
  );
};
