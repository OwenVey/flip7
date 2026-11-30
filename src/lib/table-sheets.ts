import { createEffect, createMemo, createSignal } from "solid-js";

import type { TablePrompt } from "./table-prompt";

interface TableSheetsSource {
  /** The layout puts Chat & Log and Scores in sheets instead of beside the table. */
  inSheet: () => boolean;
  /** The Table prompt, or null while there's no table (in the lobby). */
  prompt: () => Pick<TablePrompt, "resultsRound"> | null;
}

/**
 * Which sheet is open on a small screen: Chat & Log, Scores or neither.
 * When a round's results show, Scores takes the sheet and Chat & Log makes
 * way; Chat & Log reopens during those results only if the viewer opens it.
 * Scores closes when the results end or the table gives way to the lobby.
 * Create it once per Room, next to the Room's Chat & Log.
 */
export const createTableSheets = (source: TableSheetsSource) => {
  const sheetResultsRound = createMemo(() =>
    source.inSheet() ? (source.prompt()?.resultsRound ?? null) : null
  );

  const latestResultsRound = createMemo<number | null>(
    (previous) => sheetResultsRound() ?? previous ?? null
  );

  const atTable = createMemo(() => source.prompt() !== null);

  const [choice, setChoice] = createSignal<{
    sheet: "chat" | "scores" | null;
    round: number | null;
    latestResults: number | null;
  }>({ latestResults: null, round: null, sheet: null });

  const choose = (sheet: "chat" | "scores" | null) => {
    setChoice({
      latestResults: latestResultsRound(),
      round: sheetResultsRound(),
      sheet,
    });
  };

  // WARNING: derive the open sheet; opening a ui-sdk Drawer from an effect overflows the stack in ui-sdk 0.1.0-beta.18 to beta.20.
  const openSheet = createMemo(() => {
    const chosen = choice();
    const round = sheetResultsRound();

    if (!source.inSheet()) {
      return null;
    }

    if (chosen.latestResults !== latestResultsRound()) {
      return round !== null && atTable() ? "scores" : null;
    }

    if (chosen.sheet === "scores") {
      return atTable() && chosen.round === round ? "scores" : null;
    }

    return chosen.sheet;
  });

  createEffect(
    () => (source.inSheet() ? undefined : latestResultsRound()),
    (latestResults) => {
      if (latestResults !== undefined) {
        setChoice({ latestResults, round: null, sheet: null });
      }
    }
  );

  return {
    chatOpen: () => openSheet() === "chat",
    inSheet: source.inSheet,
    scoresOpen: () => openSheet() === "scores",
    setChatOpen: (open: boolean) => {
      if (open && source.inSheet()) {
        choose("chat");
      } else if (openSheet() === "chat") {
        choose(null);
      }
    },
    setScoresOpen: (open: boolean) => {
      if (open && source.inSheet() && atTable()) {
        choose("scores");
      } else if (openSheet() === "scores") {
        choose(null);
      }
    },
  };
};

export type TableSheets = ReturnType<typeof createTableSheets>;
