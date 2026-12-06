import { createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it } from "vite-plus/test";

import { createTableSheets } from "./table-sheets";
import type { TableSheets } from "./table-sheets";

const settle = (change: () => void) => {
  change();
  flush();
};

const setup = (inSheetAtStart = true) => {
  const [inSheet, setInSheet] = createSignal(inSheetAtStart);
  const [resultsRound, setResultsRound] = createSignal<number | null>(null);
  const [atTable, setAtTable] = createSignal(true);

  const sheets = createRoot(() =>
    createTableSheets({
      inSheet,
      prompt: () => (atTable() ? { resultsRound: resultsRound() } : null),
    })
  );

  flush();

  return {
    enterTable: () => {
      settle(() => {
        setAtTable(true);
      });
    },
    leaveTable: () => {
      settle(() => {
        setAtTable(false);
      });
    },
    results: (round: number | null) => {
      settle(() => {
        setResultsRound(round);
      });
    },
    setInSheet: (next: boolean) => {
      settle(() => {
        setInSheet(next);
      });
    },
    sheets,
    toggle: (sheet: "chat" | "scores", open: boolean) => {
      settle(() => {
        if (sheet === "chat") {
          sheets.setChatOpen(open);
        } else {
          sheets.setScoresOpen(open);
        }
      });
    },
  };
};

const openSheets = (sheets: TableSheets) => ({
  chat: sheets.chatOpen(),
  scores: sheets.scoresOpen(),
});

describe(createTableSheets, () => {
  it("hands the sheet from Chat & Log to Scores when a round's results show", () => {
    const { results, sheets, toggle } = setup();
    toggle("chat", true);

    expect(openSheets(sheets)).toStrictEqual({ chat: true, scores: false });

    results(1);

    expect(openSheets(sheets)).toStrictEqual({ chat: false, scores: true });

    results(null);

    expect(openSheets(sheets)).toStrictEqual({ chat: false, scores: false });
  });

  it("keeps Chat & Log open when the viewer opens it during the results, until the next results show", () => {
    const { results, sheets, toggle } = setup();
    results(1);
    toggle("chat", true);

    expect(openSheets(sheets)).toStrictEqual({ chat: true, scores: false });

    results(null);

    expect(openSheets(sheets)).toStrictEqual({ chat: true, scores: false });

    results(2);

    expect(openSheets(sheets)).toStrictEqual({ chat: false, scores: true });
  });

  it("leaves both sheets closed when the layout puts Chat & Log beside the table", () => {
    const { results, sheets, toggle } = setup(false);
    toggle("chat", true);
    toggle("scores", true);
    results(1);

    expect(sheets.inSheet()).toBeFalsy();
    expect(openSheets(sheets)).toStrictEqual({ chat: false, scores: false });
  });

  it("closes Chat & Log when the layout stops using a sheet", () => {
    const { setInSheet, sheets, toggle } = setup();
    toggle("chat", true);
    setInSheet(false);
    setInSheet(true);

    expect(sheets.chatOpen()).toBeFalsy();
  });

  it("switches from Chat & Log to Scores and ignores a late chat close", () => {
    const { sheets, toggle } = setup();
    toggle("chat", true);
    toggle("scores", true);
    toggle("chat", false);

    expect(openSheets(sheets)).toStrictEqual({ chat: false, scores: true });
  });

  it("closes Scores when the table gives way to the lobby and keeps it closed on the next game", () => {
    const { enterTable, leaveTable, sheets, toggle } = setup();
    toggle("scores", true);

    expect(sheets.scoresOpen()).toBeTruthy();

    leaveTable();

    expect(sheets.scoresOpen()).toBeFalsy();

    enterTable();

    expect(sheets.scoresOpen()).toBeFalsy();
  });

  it("reopens Scores for round 1 results in a rematch after round 1 results were dismissed", () => {
    const { results, sheets, toggle } = setup();
    results(1);
    toggle("chat", true);

    expect(openSheets(sheets)).toStrictEqual({ chat: true, scores: false });

    results(null);
    results(1);

    expect(openSheets(sheets)).toStrictEqual({ chat: false, scores: true });
  });
});
