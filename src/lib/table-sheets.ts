import { createMemo, createSignal } from "solid-js";

import type { TablePrompt } from "./table-prompt";

interface TableSheetsSource {
  /** The layout puts Chat & Log and Scores in sheets instead of beside the table. */
  inSheet: () => boolean;
  /** The Table prompt, or null while there's no table (in the lobby). */
  prompt: () => Pick<TablePrompt, "resultsRound"> | null;
}

interface ViewerChoice {
  sheet: "chat" | "scores" | null;
  layoutVisit: number;
  tableVisit: number;
  resultsCount: number;
  openedDuringResults: boolean;
}

const trackEntries = (flag: () => boolean) =>
  createMemo<{ active: boolean; visit: number }>((previous) => {
    const active = flag();
    const visit = previous?.visit ?? 0;

    return {
      active,
      visit: active && previous?.active !== true ? visit + 1 : visit,
    };
  });

/**
 * Which sheet is open on a small screen: Chat & Log, Scores or neither.
 * When a round's results show, Scores takes the sheet and Chat & Log makes
 * way; Chat & Log reopens during those results only if the viewer opens it.
 * Scores closes when the results end or the table gives way to the lobby.
 * Create it once per Room, next to the Room's Chat & Log.
 */
export const createTableSheets = (source: TableSheetsSource) => {
  const sheetLayout = trackEntries(source.inSheet);
  const atTable = createMemo(() => source.prompt() !== null);
  const tableSession = trackEntries(atTable);

  const sheetResultsRound = createMemo(() =>
    source.inSheet() ? (source.prompt()?.resultsRound ?? null) : null
  );

  const sheetResults = createMemo<{ round: number | null; count: number }>(
    (previous) => {
      const round = sheetResultsRound();
      const count = previous?.count ?? 0;

      return {
        count: round !== null && round !== previous?.round ? count + 1 : count,
        round,
      };
    }
  );

  const [choice, setChoice] = createSignal<ViewerChoice>({
    layoutVisit: 0,
    openedDuringResults: false,
    resultsCount: 0,
    sheet: null,
    tableVisit: 0,
  });

  const choose = (sheet: "chat" | "scores" | null) => {
    setChoice({
      layoutVisit: sheetLayout().visit,
      openedDuringResults: sheetResults().round !== null,
      resultsCount: sheetResults().count,
      sheet,
      tableVisit: tableSession().visit,
    });
  };

  // WARNING: derive the open sheet; opening a ui-sdk Drawer from an effect overflows the stack in ui-sdk 0.1.0-beta.18 through beta.23 (https://github.com/vercel-labs/ui/issues/1694).
  const openSheet = createMemo<"chat" | "scores" | null>(() => {
    const layout = sheetLayout();
    const results = sheetResults();
    const table = tableSession();
    const chosen = choice();

    if (!layout.active) {
      return null;
    }

    if (chosen.resultsCount !== results.count) {
      return results.round !== null && table.active ? "scores" : null;
    }

    if (chosen.layoutVisit !== layout.visit) {
      return null;
    }

    if (chosen.sheet === "scores") {
      if (!table.active || chosen.tableVisit !== table.visit) {
        return null;
      }

      if (chosen.openedDuringResults && results.round === null) {
        return null;
      }

      return "scores";
    }

    return chosen.sheet;
  });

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
