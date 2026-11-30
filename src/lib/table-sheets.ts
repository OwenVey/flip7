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
  const [chatOpenedAt, setChatOpenedAt] = createSignal<number | null>();
  const [scoresOpen, setScoresOpen] = createSignal(false);

  const sheetResultsRound = createMemo(() =>
    source.inSheet() ? (source.prompt()?.resultsRound ?? null) : null
  );

  const atTable = createMemo(() => source.prompt() !== null);

  const chatOpen = () => {
    const at = chatOpenedAt();
    const round = sheetResultsRound();

    return (
      source.inSheet() && at !== undefined && (round === null || at === round)
    );
  };

  createEffect(
    () => ({ inSheet: source.inSheet(), round: sheetResultsRound() }),
    ({ inSheet, round }, previous) => {
      if ((!inSheet && previous?.inSheet === true) || round !== null) {
        setChatOpenedAt(undefined);
      }
    }
  );

  createEffect(sheetResultsRound, (round, previous) => {
    if (round !== null) {
      setScoresOpen(true);
    } else if (previous !== null && previous !== undefined) {
      setScoresOpen(false);
    }
  });

  createEffect(atTable, (shown) => {
    if (!shown) {
      setScoresOpen(false);
    }
  });

  return {
    chatOpen,
    inSheet: source.inSheet,
    scoresOpen,
    setChatOpen: (open: boolean) => {
      setChatOpenedAt(
        open && source.inSheet() ? sheetResultsRound() : undefined
      );
    },
    setScoresOpen: (open: boolean) => {
      setScoresOpen(open);
    },
  };
};

export type TableSheets = ReturnType<typeof createTableSheets>;
