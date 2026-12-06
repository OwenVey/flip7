import { readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { readStyles, readWithoutComments } from "../test/styles";

const tableSource = path.resolve(
  import.meta.dirname,
  "../components/table-common.ts"
);

const allowedSizes = new Set([
  "width < 40rem",
  "width >= 40rem",
  "width < 64rem",
  "width >= 64rem",
  "height <= 30rem",
  "height > 30rem",
]);

describe("breakpoints", () => {
  it("use only the three sizes: Tailwind's sm and lg widths and 30rem height", async () => {
    const styles = await readStyles();

    const sizedMediaQueries = styles.flatMap(({ file, css }) =>
      [...css.matchAll(/@media[^{]+/gu)].flatMap((match) =>
        [
          ...match[0].matchAll(
            /\((?<size>[a-z-]+ [<>]=? [\d.]+(?:rem|em|px))\)/gu
          ),
        ].map((sizeMatch) => ({
          file,
          size: sizeMatch.groups?.size ?? "",
        }))
      )
    );

    expect(sizedMediaQueries.length).toBeGreaterThan(0);

    const offScale = sizedMediaQueries
      .filter(({ size }) => !allowedSizes.has(size))
      .map(({ file, size }) => `${file}: (${size})`);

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
