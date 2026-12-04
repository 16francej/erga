// What each input gives the comparison: its table's answer to a situation, said in the shared vocabulary.
//
// A view reads the table's own rows (the first row that fits answers) and nothing else. It never asks the gate, and it
// never guesses what the author would have wanted where the table is silent:
//
//   answer    the table has a row for the situation: the row, and what it gives
//   gap       the table models the situation's kind of thing and no row fits
//   outside   the situation has a value that the table has no word for (a deployment, a method, a proof, a phase), so
//             the table says nothing of it
import type { Gives, Situation } from "../vocabulary.ts";

export type Answer = { row: string; gives: Gives } | { none: "gap" | "outside"; why: string };
export type View = (s: Situation) => Answer;
