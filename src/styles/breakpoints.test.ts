import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { readStyles, readWithoutComments } from "../test/styles";

const tableSource = path.resolve(
  import.meta.dirname,
  "../components/table-common.ts"
);

const allowedBreakpoints =
  /\(\s*(?:width\s*(?:<|>=)\s*(?:40|64)rem|height\s*(?:<=|>)\s*30rem)\s*\)/giu;

const sizeFeature =
  /(?<![\w-])(?:min-|max-)?(?:device-)?(?:width|height)(?![\w-])/iu;

describe("breakpoints", () => {
  it("use only the three sizes: Tailwind's sm and lg widths and 30rem height", async () => {
    const styles = await readStyles();

    const mediaQueries = styles.flatMap(({ file, css }) =>
      [...css.matchAll(/@media\b[^{]+/giu)].map(([query]) => ({
        file,
        query: query.trim(),
      }))
    );

    expect(
      mediaQueries.some(({ query }) => sizeFeature.test(query))
    ).toBeTruthy();

    const offScale = mediaQueries
      .filter(({ query }) =>
        sizeFeature.test(query.replaceAll(allowedBreakpoints, ""))
      )
      .map(({ file, query }) => `${file}: ${query}`);

    expect(offScale).toStrictEqual([]);
  });

  it("keep the table's sheet query in step with narrow.css", async () => {
    const narrow = await readWithoutComments("narrow.css");
    const table = await readFile(tableSource, "utf-8");

    const query = /const SHEET_TABLE_QUERY = "(?<query>[^"]+)";/u.exec(table)
      ?.groups?.query;

    expect(query).toBeDefined();
    expect(narrow).toContain(`@media ${query} {`);
  });
});
