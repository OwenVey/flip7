import { describe, expect, it } from "vite-plus/test";

import { applyListUpdate, listUpdateSince } from "./sequenced-list";
import type { ReceivedList, SequencedList } from "./sequenced-list";

interface Entry {
  seq: number;
}

const spec = { limit: 3, seqOf: (entry: Entry) => entry.seq };

const entries = (...seqs: number[]) => seqs.map((seq) => ({ seq }));

const list = (seqs: number[], seq: number, clearedAt = 0) => {
  const made: SequencedList<Entry> = {
    clearedAt,
    entries: entries(...seqs),
    seq,
  };

  return made;
};

const afterOf = (since: number | undefined, from: SequencedList<Entry>) =>
  listUpdateSince(from, since, spec).after;

describe(listUpdateSince, () => {
  it.each([["at the last clear", 5, list([6], 6, 5)]])(
    "sends the whole list when `since` is %s",
    (_, since, from) => {
      expect(afterOf(since, from)).toBeNull();
    }
  );
});

describe(applyListUpdate, () => {
  const have: ReceivedList<Entry> = { entries: entries(1, 2), seq: 2 };

  it("skips entries it already has", () => {
    expect(
      applyListUpdate(
        have,
        { after: 1, entries: entries(2, 3), first: 1, seq: 3 },
        spec
      )
    ).toStrictEqual({ entries: entries(1, 2, 3), seq: 3 });
  });

  it("returns the same copy when nothing is new", () => {
    expect(
      applyListUpdate(have, { after: 2, entries: [], first: 1, seq: 2 }, spec)
    ).toBe(have);
  });

  it("drops trimmed entries even when the sequence has not advanced", () => {
    expect(
      applyListUpdate(have, { after: 2, entries: [], first: 2, seq: 2 }, spec)
    ).toStrictEqual({ entries: entries(2), seq: 2 });
  });
});
