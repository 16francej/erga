// The shared parts as the build makes them (client/build.ts): the files of templates/shared/, which every Erga gives
// out at /erga/<path> (server/pages/shared.ts). A folder is an address: templates/shared/erga.css is /erga/erga.css,
// on Erga and on any plain server that holds the folder as `erga`. Nothing here changes a file's bytes.
//
//   text (what a document holds as text: document/model/content.ts)   .build/erga/<path>, as written: the server
//                                                                      answers /erga/<path> with it, checked on each visit
//   any other file (a typeface, an engine)                             .build/_erga/shared/<sha-256>/<name>: its exact
//                                                                      build, kept for a year; /erga/<path> sends there
//   index.json                                                         the list of them all, for agents and scripts
//
// The built libraries that a page imports (the text editor, the steps) are parts too, at their addresses (LIBRARIES);
// the build adds them to the list.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mimeOf } from "../document/api/view";
import { isTextPath } from "../document/model/content";
import { LIBRARIES, SHARED_BUILDS, SHARED_PREFIX, type SharedPart } from "../shared/assets";

/**
 * What a file says it is: the first line of the comment that it starts with (a block comment, lines of //, or an
 * HTML comment), without the comment's marks. "": it starts with none.
 */
export function aboutOf(text: string): string {
  const t = text.replace(/^﻿/, "").trimStart();
  const body = t.startsWith("/*")
    ? t.slice(2, t.indexOf("*/") < 0 ? undefined : t.indexOf("*/"))
    : t.startsWith("<!--")
      ? t.slice(4, t.indexOf("-->") < 0 ? undefined : t.indexOf("-->"))
      : t.startsWith("//")
        ? (/^(?:[ \t]*\/\/.*(?:\n|$))+/.exec(t)?.[0] ?? "")
        : "";
  for (const line of body.split("\n")) {
    const said = line.replace(/^[ \t]*(?:\/\/+|\*+)?[ \t]*/, "").trim();
    if (said) return said.length > 200 ? `${said.slice(0, 199)}…` : said;
  }
  return "";
}

/** Every file under `dir`, by its path there, dotfiles left out, in order. */
function filesUnder(dir: string, under = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(dir, under), { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const rel = under ? `${under}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...filesUnder(dir, rel));
    else if (e.isFile()) out.push(rel);
  }
  return out.sort();
}

/**
 * The libraries that a page imports, by their addresses (LIBRARIES), each with what it is. (Room sync is Erga's to add:
 * no page imports it, and it is not in the list.) No file of the folder may take a library's address.
 */
export const LIBRARY_PATHS: Record<string, string> = {
  "text.js":
    "Erga's text editor (erga/text). Erga adds it by itself to a page that has no editor of its own. A page whose script calls ergaEditor.register() for its own editor imports this to have the text editor too.",
  "steps.js": "A presentation's steps (erga/steps): the bar and the list of steps, for a page that defines window.ergaSteps.",
};

/**
 * The files of `dir` (templates/shared) as shared parts: each one's entry, the text files' bytes by path (for
 * .build/erga/), and the other files' bytes by the name of their exact build under /_erga/ ("shared/<sha-256>/<name>").
 */
export function sharedParts(dir: string): {
  parts: Record<string, SharedPart>;
  text: Map<string, Uint8Array>;
  builds: Map<string, Uint8Array>;
} {
  const parts: Record<string, SharedPart> = {};
  const text = new Map<string, Uint8Array>(),
    builds = new Map<string, Uint8Array>();
  for (const path of filesUnder(dir)) {
    // TypeScript library sources (templates/shared/text/, templates/shared/steps/) are bundled into /erga/text.js and /erga/steps.js, not served raw.
    if (path.endsWith(".ts")) continue;
    if (path == "index.json" || path in LIBRARIES) throw new Error(`templates/shared/${path}: the build makes that address itself`);
    if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(path))
      throw new Error(`templates/shared/${path}: a shared part's path has only letters, digits, ., - and _`);
    const bytes = new Uint8Array(readFileSync(join(dir, path)));
    const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    const type = mimeOf(path) ?? "application/octet-stream";
    if (isTextPath(path)) {
      parts[path] = { size: bytes.length, type, about: aboutOf(new TextDecoder().decode(bytes.subarray(0, 4000))), sha256 };
      text.set(path, bytes);
    } else {
      const name = `shared/${sha256}/${path.split("/").pop()}`;
      parts[path] = { size: bytes.length, type, about: "", sha256, at: SHARED_BUILDS + name.slice("shared/".length) };
      builds.set(name, bytes);
    }
  }
  return { parts, text, builds };
}

/**
 * /erga/index.json: every part with its address, size and what it is. For an agent or a script that has only HTTP;
 * an agent with Erga's tools reads the same list as the document /erga/shared.
 */
export function indexJson(parts: Record<string, SharedPart>): string {
  return `${JSON.stringify(
    {
      about:
        "Erga's shared parts for pages. Link a part at its address: every Erga serves it there, and the address always gives the newest version. To change a part, or to keep one version, copy the file into the document's folder and link the copy. A plain server serves the same pages when it holds these files in a folder named erga at its root.",
      parts: Object.entries(parts)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([path, p]) => ({
          path,
          address: SHARED_PREFIX + path,
          size: p.size,
          type: p.type,
          ...(p.about ? { about: p.about } : {}),
          ...(p.library ? { built: true } : {}),
        })),
    },
    null,
    1
  )}\n`;
}
