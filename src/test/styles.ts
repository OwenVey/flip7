import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const stylesDir = path.resolve(import.meta.dirname, "../styles");

export const readWithoutComments = async (file: string) => {
  const css = await readFile(path.join(stylesDir, file), "utf-8");

  return css.replaceAll(/\/\*[\s\S]*?\*\//gu, "");
};

export const readStyles = async () => {
  const entries = await readdir(stylesDir);
  const files = entries.filter((file) => file.endsWith(".css"));

  return await Promise.all(
    files.map(async (file) => ({ file, css: await readWithoutComments(file) }))
  );
};
