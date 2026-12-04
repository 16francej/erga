// The synthesized table, asked: the row that answers a situation, and what it gives. The first row that fits answers
// (no row has a `when`: the shared vocabulary says each fact that a row needs).

import { rowsFor } from "../../check.ts";
import { AFTER, type Change, type Does, GATE, givesOf, SIGNED } from "./table.ts";
import type { Gives, Situation } from "./vocabulary.ts";

type Change2 = { to?: Change; do?: Does };

export interface Answered {
  row: string;
  gives: Gives;
}

export function answer(s: Situation): Answered {
  const rows = s.phase == "request" ? GATE : s.phase == "signed" ? SIGNED : AFTER;
  const [row] = rowsFor(rows as readonly (Change2 & { id: string })[], s, s, s);
  if (!row) throw new Error(`no row answers ${JSON.stringify(s)}`);
  return { row: row.id, gives: givesOf(row) };
}
