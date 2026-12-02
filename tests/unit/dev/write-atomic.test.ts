// A linked document's file on disk is written whole, and never over a change that came since the writer looked
// (dev/write-atomic.ts; the mirror of dev/vite-plugin.ts).
import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeAtomic } from "../../../dev/write-atomic";

const file = () => join(mkdtempSync(join(tmpdir(), "erga-write-")), "index.html");

test("the file is in place when the write answers, with no temporary file left; a no at the last moment leaves it as it is", async () => {
  const f = file();
  writeFileSync(f, "old");
  expect(await writeAtomic(f, "new")).toBe(true);
  expect(readFileSync(f, "utf8")).toBe("new");
  // An editor saved the file since the writer looked: the writer's look says so, and nothing is written.
  writeFileSync(f, "the editor's");
  expect(await writeAtomic(f, "newer", () => readFileSync(f, "utf8") == "new")).toBe(false);
  expect(readFileSync(f, "utf8")).toBe("the editor's");
  expect(readdirSync(join(f, ".."))).toEqual(["index.html"]);
});

// Was a flake of tests/e2e/editor/steady.e2e.ts ("typing and a disk edit at once" timed out): the look was some waits
// before the write, and an edit on disk that came between the two was written over.
test("an editor that saves at the first chance after the look comes after the write: its save is the file", async () => {
  const f = file();
  writeFileSync(f, "old");
  const wrote = await writeAtomic(f, "the document's", () => {
    queueMicrotask(() => writeFileSync(f, "the editor's"));
    return true;
  });
  expect(wrote).toBe(true);
  expect(readFileSync(f, "utf8")).toBe("the editor's");
});
