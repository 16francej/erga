// A file written whole: never half a file for another program to read, and never over a change that the writer has
// not seen (dev/vite-plugin.ts: a linked document's files on disk, where an editor or git writes too).

import { renameSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

let writes = 0;

/**
 * Writes `data` to a temporary file beside `file`, then puts it in its place. `still` is asked at the last moment:
 * false, and the file stays as it is (the answer). Between `still`'s yes and the file in place there is no wait: a
 * program that writes the file comes before the look, or after the write. (Was a bug: the look was some waits before
 * the write. On a busy machine an edit on disk came between the two, was written over, and the document never heard
 * of it.)
 */
export async function writeAtomic(file: string, data: string | Uint8Array, still: () => boolean = () => true): Promise<boolean> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${basename(file)}.erga-${process.pid}-${++writes}.tmp`);
  await writeFile(tmp, data);
  if (!still()) {
    await rm(tmp, { force: true });
    return false;
  }
  renameSync(tmp, file);
  return true;
}
