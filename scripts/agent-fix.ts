import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { text } from "node:stream/consumers";

import * as v from "valibot";

const PATCH_FILE =
  /\*\*\* (?:Add File|Update File|Move to): (?<file>[^\\"\n]+)/gu;

const EditedFile = v.looseObject({
  file_path: v.optional(v.string()),
  filePath: v.optional(v.string()),
  path: v.optional(v.string()),
});

const HookPayload = v.looseObject({
  tool_info: v.optional(EditedFile),
  tool_input: v.optional(EditedFile),
  toolArgs: v.optional(v.pipe(v.string(), v.parseJson(), EditedFile)),
});

const raw = await text(process.stdin);
const parsed = v.safeParse(v.pipe(v.string(), v.parseJson(), HookPayload), raw);

const edited = parsed.success
  ? [parsed.output.tool_info, parsed.output.tool_input, parsed.output.toolArgs]
  : [];

const files = [
  ...new Set([
    ...edited.flatMap((file) => [file?.file_path, file?.filePath, file?.path]),
    ...[...raw.matchAll(PATCH_FILE)].map((match) => match.groups?.file?.trim()),
  ]),
].filter(
  (file): file is string =>
    file !== undefined && file !== "" && existsSync(file)
);

if (files.length > 0) {
  const result = spawnSync(
    "pnpm",
    [
      "exec",
      "vp",
      "check",
      "--fix",
      "--no-error-on-unmatched-pattern",
      ...files,
    ],
    { encoding: "utf-8" }
  );

  if (result.status !== 0) {
    process.stderr.write(result.stdout + result.stderr);
    process.exit(2);
  }
}
