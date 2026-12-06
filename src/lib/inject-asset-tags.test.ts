import { describe, expect, it } from "vite-plus/test";

import { injectAssetTags } from "./inject-asset-tags";

const TAGS = { body: "<B>", head: "<H>" };

const collect = (chunks: string[]) => {
  const written: string[] = [];

  const writer = injectAssetTags(
    {
      end: () => {
        written.push("|end");
      },
      write: (chunk) => {
        written.push(chunk);
      },
    },
    TAGS
  );

  for (const chunk of chunks) {
    writer.write(chunk);
  }

  writer.end();

  return written.join("");
};

describe(injectAssetTags, () => {
  it("puts head and body tags into the shell", () => {
    expect(
      collect(["<html><head><title>x</title></head><body>app</body></html>"])
    ).toBe(
      "<html><head><title>x</title><H></head><body>app<B></body></html>|end"
    );
  });

  it("injects each set of tags once across streamed chunks", () => {
    expect(
      collect([
        "<html><head></head>",
        "<body>shell</body></html>",
        "<template></head></body></template>",
      ])
    ).toBe(
      "<html><head><H></head><body>shell<B></body></html><template></head></body></template>|end"
    );
  });

  it("writes body tags before ending when the render has no </body>", () => {
    expect(collect(["<head></head>partial"])).toBe(
      "<head><H></head>partial<B>|end"
    );
  });
});
