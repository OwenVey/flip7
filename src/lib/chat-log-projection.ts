import { createMemo } from "solid-js";

import { settlesRound } from "../game/game-events";
import { isChat } from "../game/game-log";
import type { LogEntry } from "../game/game-log";
import { continuesChat, groupLog, shownTimes } from "./game-log-entries";
import type { LogGroup } from "./game-log-entries";

interface Folds {
  /** The viewer's fold choice for a round, or undefined if they haven't made one. */
  chosen: (key: string) => boolean | undefined;
  choose: (key: string, open: boolean) => void;
}

interface RoundsSource {
  log: () => LogEntry[];
  visible: () => LogEntry[];
  newFrom: () => number | undefined;
  round: () => number;
  folds: Folds;
}

const roundRows = (entries: LogEntry[], continuations: Set<number>) => {
  const times = shownTimes(entries);

  return entries.map((entry, index) => ({
    continuation: continuations.has(entry.id),
    entry,
    previous: entries[index - 1],
    showTime: times.has(entry.id),
  }));
};

const projectRound = (
  { entries, heading, id }: LogGroup,
  current: boolean,
  continuations: Set<number>,
  source: Pick<RoundsSource, "folds" | "newFrom">
) => {
  const collapsible = entries.some(
    (entry) => !isChat(entry) && settlesRound(entry.event)
  );

  const [first] = entries;
  const key = first === undefined ? "" : `${first.game}:${first.round}`;

  const open = () => !collapsible || (source.folds.chosen(key) ?? current);

  const marked = createMemo(() => {
    const markerId = source.newFrom();

    return markerId === undefined
      ? undefined
      : entries.find((entry) => entry.id === markerId);
  });

  const newAboveHeading = () => {
    const entry = marked();

    return !open() && entry !== undefined && !isChat(entry);
  };

  let expandedRows: ReturnType<typeof roundRows> | undefined;
  let foldedRows: ReturnType<typeof roundRows> | undefined;

  return {
    collapsible,
    first,
    heading,
    id,
    last: entries.at(-1),
    newAboveHeading,
    newBeforeRow: () => (newAboveHeading() ? undefined : marked()?.id),
    open,
    rows: () =>
      open()
        ? (expandedRows ??= roundRows(entries, continuations))
        : (foldedRows ??= roundRows(
            entries.filter((entry) => isChat(entry)),
            continuations
          )),
    setOpen: (next: boolean) => {
      source.folds.choose(key, next);
    },
  };
};

/** Chat & Log's visible entries grouped into rounds, with their fold and New marker. */
export const createChatLogRounds = (source: RoundsSource) => {
  const continuations = createMemo(() => {
    const log = source.log();
    const ids = new Set<number>();

    for (const [index, entry] of log.entries()) {
      if (continuesChat(entry, log[index - 1])) {
        ids.add(entry.id);
      }
    }

    return ids;
  });

  const groups = createMemo(() => groupLog(source.visible()));

  return createMemo(() => {
    const visible = groups();
    const chatContinuations = continuations();
    const currentRound = source.round();

    return visible.map((group, index) =>
      projectRound(
        group,
        index === visible.length - 1 &&
          group.entries[0]?.round === currentRound,
        chatContinuations,
        source
      )
    );
  });
};

export type ChatLogRound = ReturnType<typeof projectRound>;
