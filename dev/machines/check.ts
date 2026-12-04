// What checks any machine's code against its rows (shared/machine.ts), for the tests and the diagrams:
//
//   rowsFor     the rows that may answer a state and an event
//   conform     samples against the code: the code gave what one of the sample's rows says, and each row is taken
//   enumerate   `conform` for a machine whose code keeps the state: each sample state with each sample event through
//               `step`, and (with a start) that a sequence of the events reaches each row
//   reach       every state from a start, and every way between two: the walk
//   apart       two rows that nothing fits both: rows of two groups that are read alone
//   taken       one step of the code, and the row that it took (a diagram's frame)
//
// The gate's tests use the same `conform` and `reach` (dev/machines/gate/synthesis/).

import { type AnyRow, fits } from "../../shared/machine.ts";

/** The rows that may answer: each row that fits, in order, through the first that has no `when`. */
export function rowsFor<R extends AnyRow>(rows: readonly R[], state: unknown, event: unknown, setup?: unknown): R[] {
  const out: R[] = [];
  for (const row of rows) {
    if (!fits(row.for, setup) || !fits(row.at, state, "at") || !fits(row.on, event, "on")) continue;
    out.push(row);
    if (!row.when) break;
  }
  return out;
}

/**
 * Two rows that no setup, state and event fit both: they name one field, with no value in common. (Rows that this
 * does not tell apart may still never meet; it says yes only where the rows themselves show it.)
 */
export function apart(a: AnyRow, b: AnyRow): boolean {
  const list = (v: unknown) => (Array.isArray(v) ? v : [v]);
  const fields = (pattern: unknown, name: string) =>
    pattern && typeof pattern == "object" && !Array.isArray(pattern)
      ? (pattern as Record<string, unknown>)
      : pattern === undefined
        ? {}
        : { [name]: pattern };
  const parts = (r: AnyRow) => [fields(r.for, "for"), fields(r.at, "at"), fields(r.on, "on")];
  const [x, y] = [parts(a), parts(b)];
  return x.some((mine, i) => Object.keys(mine).some((k) => k in y[i] && !list(mine[k]).some((v) => list(y[i][k]).includes(v))));
}

export interface Conformance {
  problems: string[];
  samples: number;
  rows: number;
  taken: number;
}
/**
 * Each sample through the code. The problems: an answer that none of the sample's rows says; a row that no sample
 * took; two rows with one name. `got` and `said` give an answer as text, in one form. `none`: the answer when no row
 * answers (nothing changes); without it, a sample with no row is a problem.
 */
export async function conform<R extends AnyRow, X>(
  rows: readonly R[],
  samples: Iterable<X>,
  o: {
    rows: (sample: X) => readonly R[];
    got: (sample: X, rows: readonly R[]) => string | Promise<string>;
    said: (row: R, sample: X) => string;
    none?: (sample: X) => string;
    name: (sample: X) => string;
    /** The most problems to keep. */
    most?: number;
  }
): Promise<Conformance> {
  const problems: string[] = [];
  const taken = new Set<string>();
  const most = o.most ?? 12;
  let n = 0;
  for (const sample of samples) {
    n++;
    const may = o.rows(sample);
    const got = await o.got(sample, may);
    const row = may.find((r) => o.said(r, sample) == got);
    if (row) taken.add(row.id);
    else if (o.none && !may.some((r) => !r.when) && o.none(sample) == got) continue;
    else if (problems.length < most)
      problems.push(
        `${o.name(sample)} gave ${got}, which ${may.length ? `${may.map((r) => r.id).join(", ")} does not say` : "no row says"}`
      );
  }
  if (new Set(rows.map((r) => r.id)).size != rows.length) problems.push("two rows have one name");
  for (const r of rows)
    if (!taken.has(r.id) && problems.length < most) problems.push(`no sample took ${r.id}${r.when ? ` (${r.when})` : ""}`);
  return { problems: [...new Set(problems)], samples: n, rows: rows.length, taken: taken.size };
}

/**
 * Every state from a start, and every way between two (breadth first). `take`: the world after a move and what the
 * move did, or null where the move is not possible. `key`: what makes two worlds one state.
 */
export async function reach<W, M, V>(o: {
  start: W;
  key: (world: W) => string;
  moves: readonly M[];
  take: (from: W, move: M) => Promise<{ world: W; via: V } | null> | { world: W; via: V } | null;
  /** The most states to visit. */
  most?: number;
}) {
  const states = new Map<string, W>([[o.key(o.start), o.start]]);
  const ways: { from: string; move: M; via: V; to: string }[] = [];
  const queue = [o.key(o.start)];
  while (queue.length) {
    const from = queue.shift()!;
    for (const move of o.moves) {
      const went = await o.take(states.get(from)!, move);
      if (!went) continue;
      const to = o.key(went.world);
      if (!states.has(to)) {
        if (states.size >= (o.most ?? 100_000)) throw new Error("reach: too many states");
        states.set(to, went.world);
        queue.push(to);
      }
      ways.push({ from, move, via: went.via, to });
    }
  }
  return { states, ways };
}

const nameOf = (effect: unknown) => (typeof effect == "string" ? effect : (effect as { do: string }).do);
const text = (at: unknown, effects: readonly unknown[]) => `${at}${effects.length ? ` [${effects.map(nameOf).join(", ")}]` : ""}`;

/** One step of the code, and the row that it took: the first of the rows that may answer which says what the code gave. */
export function taken<S extends { at: string }, E extends { on: string }, F>(
  rows: readonly AnyRow[],
  step: (state: S, event: E) => readonly [S, readonly F[]],
  state: S,
  event: E
) {
  const may = rowsFor(rows, state, event);
  const [after, effects] = step(state, event);
  const got = text(after.at, effects);
  const row = may.find((r) => text(r.to ?? state.at, (r.do as readonly unknown[] | undefined) ?? []) == got);
  return { may, after, effects, got, row };
}

/**
 * A machine whose code keeps the state: each sample state with each sample event, through `step`. The problems are
 * `conform`'s, and an event with no row that changed the state. With a `start`: a row that no sequence of the sample
 * events reaches from it.
 */
export async function enumerate<S extends { at: string }, E extends { on: string }, F>(
  rows: readonly AnyRow[],
  step: (state: S, event: E) => readonly [S, readonly F[]],
  samples: { states: readonly S[]; events: readonly E[]; start?: S }
) {
  type Pair = { state: S; event: E };
  const said = (row: AnyRow, { state }: Pair) => text(row.to ?? state.at, (row.do as readonly unknown[] | undefined) ?? []);
  const extra: string[] = [];
  const which = (pair: Pair) => taken(rows, step, pair.state, pair.event);
  const pairs = samples.states.flatMap((state) => samples.events.map((event) => ({ state, event })));
  const all = await conform(rows, pairs, {
    rows: (pair) => rowsFor(rows, pair.state, pair.event),
    got: (pair, may) => {
      const { after, got } = which(pair);
      if (!may.length && after !== pair.state) extra.push(`${pair.state.at} has no row for ${pair.event.on}, but the state changed`);
      return got;
    },
    said,
    none: (pair) => pair.state.at,
    name: (pair) => `${pair.state.at} on ${pair.event.on}`,
    most: 40,
  });
  let reached: number | undefined;
  if (samples.start) {
    const found = new Set<string>();
    const walk = await reach({
      start: samples.start,
      key: (s) => JSON.stringify(s),
      moves: samples.events,
      take: (state, event) => {
        const { after, row } = which({ state, event });
        if (row) found.add(row.id);
        return { world: after, via: row?.id };
      },
      most: 10_000,
    });
    reached = walk.states.size;
    for (const r of rows) if (!found.has(r.id)) extra.push(`no sequence from the start reaches ${r.id}`);
  }
  return {
    problems: [...new Set([...all.problems, ...extra])],
    pairs: all.samples,
    rows: all.rows,
    taken: all.taken,
    ...(reached == null ? {} : { reached }),
  };
}
