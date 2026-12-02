// What the page's editor keeps of itself in this tab, for the page that loads in its place (a reload: its own, or the
// viewer's): frame.ts writes it as the page goes, and takes it as its editor starts. The page's first script reads
// its `focus` before that (page-runtime/reader/reader.ts: it holds the keys for the editor).

import type { HeldInput } from "../../contracts/page/editor";

export interface Carry {
  path: string;
  state: unknown;
  view: { pos: number; top: number } | null;
  held?: HeldInput[];
  focus?: boolean;
  /** Everything its replica held of the room (Collab.held), merged in case an edit hadn't reached it. */
  room?: { epoch: string; update: string } | null;
}

const key = () => `erga:carry:${location.pathname}`;

/** What the page before this one kept, taken one time; null if it was not the page at `path`, or kept nothing. */
export function carried(path: string | undefined): Carry | null {
  try {
    const c = JSON.parse(sessionStorage.getItem(key()) ?? "null") as Carry | null;
    sessionStorage.removeItem(key());
    return c && c.path == path ? c : null;
  } catch {
    return null;
  }
}

/** Keeps `c` for the page that comes. */
export function carry(c: Carry): void {
  try {
    sessionStorage.setItem(key(), JSON.stringify(c));
  } catch {
    /* private mode: the page starts afresh */
  }
}
