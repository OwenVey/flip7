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
  const [openSheet, setOpenSheet] = createSignal<
    "scores" | { round: number | null } | null
  >(null);

  const sheetResultsRound = createMemo(() =>
    source.inSheet() ? (source.prompt()?.resultsRound ?? null) : null
  );

  const atTable = createMemo(() => source.prompt() !== null);

  createEffect(source.inSheet, (inSheet) => {
    if (!inSheet) {
      setOpenSheet(null);
    }
  });

  createEffect(sheetResultsRound, (round, previous) => {
    if (round !== null) {
      setOpenSheet("scores");
    } else if (previous !== null && previous !== undefined) {
      setOpenSheet((sheet) => (sheet === "scores" ? null : sheet));
    }
  });

  createEffect(atTable, (shown) => {
    if (!shown) {
      setOpenSheet((sheet) => (sheet === "scores" ? null : sheet));
    }
  });

  return {
    chatOpen: () => {
      const sheet = openSheet();
      const round = sheetResultsRound();

      return (
        source.inSheet() &&
        sheet !== null &&
        sheet !== "scores" &&
        (round === null || sheet.round === round)
      );
    },
    inSheet: source.inSheet,
    scoresOpen: () => source.inSheet() && atTable() && openSheet() === "scores",
    setChatOpen: (open: boolean) => {
      if (open && source.inSheet()) {
        setOpenSheet({ round: sheetResultsRound() });
      } else {
        setOpenSheet((sheet) => (sheet === "scores" ? sheet : null));
      }
    },
    setScoresOpen: (open: boolean) => {
      if (open && source.inSheet() && atTable()) {
        setOpenSheet("scores");
      } else {
        setOpenSheet((sheet) => (sheet === "scores" ? null : sheet));
      }
    },
  };
};

export type TableSheets = ReturnType<typeof createTableSheets>;
