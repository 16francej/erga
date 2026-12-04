// A machine's rows, and the types that hold its code to them (AGENTS.md, rule 6). No dependency, no Effect: browser
// code, the bridge and the servers use it as it is. Its only code is `fits` and `machine`, a few lines; the rest is
// types, which cost a build no bytes.
//
// Every machine is declared one time, as a list of rows. A row says: at this state, on this event, the state after
// and the effects. The first row that fits answers; where no row fits, nothing changes.
//
//   export const TURN = [
//     { id: "idle.prompt",   at: "idle",    on: "prompt", to: "running", do: ["steer", "start"] },
//     { id: "running.again", at: "running", on: { on: "ended", steered: true }, do: ["start"] },
//     { id: "running.ended", at: "running", on: "ended",  to: "idle" },
//   ] as const satisfies Rows<Turn, TurnEvent, TurnEffect>;
//
//   id     the row's name: its code, its tests and its diagram say it
//   for    the setups that the row is for (a machine with a fixed setup: the gate's configuration)
//   at     the states that the row is for: a state's name, some names, or a pattern over the state's values
//   on     the events, in the same way
//   to     the state after. None: the state stays as it is
//   do     the effects, in their order
//   when   a condition that no pattern can say (two values are equal), in words: the code has its test
//
// Two kinds of machine have these rows, and differ only in who keeps the state:
//
//   the code keeps it     (agents/turn.ts) `machine` makes the rows into `step`, and the compiler holds each row's
//                         code to its row.
//   the client keeps it   (the gate's table) the gate reads the state from each request: the cookies and tokens that
//                         open. A row's `at` is a pattern over what the request shows, its `to` is what the answer sets
//                         and ends, and the gate's code stays as it is: each `return` names its row.
//
// What the compiler refuses (tests/unit/shared/machine.test.ts shows each one):
//
//   in the rows   a state, an event or an effect that the machine's types do not have
//   in the code   a row with a `when` and no test for it; a row with no code, where the row alone can't say the
//                 answer (a state that carries data, an effect that carries data); code for a row that the list has
//                 not; code that gives a state or effects that its row does not name, or in another order
//
// What a test enumerates (dev/machines/check.ts): each sample state with each sample event against the code, that the
// code gave what a row says, and that each row is taken. The rows are also the data of the machine's picture.

// ---------------------------------------------------------------- the parts

/** A state: a name (`at`), and any data that goes with it. */
export type AnyState = { readonly at: string };
/** An event: a name (`on`), and any data that goes with it. */
export type AnyEvent = { readonly on: string };
/** An effect: a word, or a name (`do`) with data. */
export type AnyEffect = string | { readonly do: string };

/** A pattern over a value's fields: for each field, one value or a list of values. A field it leaves out fits anything. */
export type Match<T> = T extends unknown ? { readonly [K in keyof T]?: T[K] | readonly T[K][] } : never;
/** What `at` and `on` take: a name, a list of names, or a `Match`. (N is "at" for states and "on" for events.) */
export type Pattern<T, N extends string> = ([T] extends [{ readonly [K in N]: infer A }] ? A | readonly A[] : never) | Match<T>;

/** One row. S: the states. E: the events. To: what `to` holds. Do: what `do` holds. C: the settings, if the machine has any. */
export interface Row<S, E, To, Do, C = never> {
  /** The row's name. */
  readonly id: string;
  /** The settings the row applies to. Left out: every setting. */
  readonly for?: Match<C>;
  /** The states the row applies to. Left out: every state. */
  readonly at?: Pattern<S, "at">;
  /** The events the row applies to. Left out: every event. */
  readonly on?: Pattern<E, "on">;
  /** The state afterwards. Left out: the state stays as it is. */
  readonly to?: To;
  /** The effects, in order. Left out: none. */
  readonly do?: Do;
  /** One more condition, in words. The code holds its test. */
  readonly when?: string;
}

/** An effect's name: the word itself, or its `do`. */
export type EffectName<F> = F extends string ? F : F extends { readonly do: infer D extends string } ? D : never;
/** A machine: a list of rows whose `to` is a state's name and whose `do` is a list of effect names. */
export type Rows<S extends AnyState, E extends AnyEvent, F extends AnyEffect = never> = readonly Row<
  S,
  E,
  S["at"],
  readonly EffectName<F>[]
>[];
/** The function that runs a machine: a state and an event in, the new state and the effects out. */
export type Step<S, E, F> = (state: S, event: E) => readonly [S, readonly F[]];

// ---------------------------------------------------------------- what reads rows

/** Any row: what the tools that read rows take. */
export interface AnyRow {
  readonly id: string;
  readonly for?: unknown;
  readonly at?: unknown;
  readonly on?: unknown;
  readonly to?: unknown;
  readonly do?: unknown;
  readonly when?: string;
}

/** Whether a pattern fits a value. `name`: the key that a bare word is the value of ("at", "on"). */
export const fits = (pattern: unknown, value: unknown, name?: string): boolean => {
  if (pattern === undefined) return true;
  if (Array.isArray(pattern)) return pattern.some((p) => fits(p, value, name));
  const v = value as Record<string, unknown> | null | undefined;
  if (pattern && typeof pattern == "object") return Object.entries(pattern).every(([k, p]) => fits(p, v == null ? v : v[k]));
  return (name && v && typeof v == "object" ? v[name] : value) === pattern;
};

// ---------------------------------------------------------------- a machine whose code keeps the state: `machine`

type Names<P, N extends string> = P extends string
  ? P
  : P extends readonly (infer X)[]
    ? X
    : P extends { readonly [K in N]: infer V }
      ? V extends readonly (infer X)[]
        ? X
        : V
      : unknown;
/** The states (K: "at") or the events (K: "on") that a row is for. */
type Fit<T, R, K extends "at" | "on"> = R extends { readonly [P in K]: infer Pat }
  ? unknown extends Names<Pat, K>
    ? T
    : Extract<T, { readonly [P in K]: Names<Pat, K> }>
  : T;
type Named<F, N> = F extends string ? Extract<F, N> : Extract<F, { readonly do: N }>;
type Effects<D, F> = D extends readonly [infer H, ...infer R] ? readonly [Named<F, H>, ...Effects<R, F>] : readonly [];
/** What a row's code gives: the row's state (the state it was at, where the row names none) and its effects in order. */
export type Next<R, S, F> = readonly [
  R extends { readonly to: infer T } ? Extract<S, { readonly at: T }> : Fit<S, R, "at">,
  R extends { readonly do: infer D } ? Effects<D, F> : readonly [],
];

/** Whether the row says all of its answer: it stays or goes to a state with no data, with effects that are words. */
type Plain<R, S, F> = (
  R extends { readonly to: infer T }
    ? { readonly at: T } extends Extract<S, { readonly at: T }>
      ? true
      : false
    : true
) extends true
  ? R extends { readonly do: readonly (infer D)[] }
    ? [D] extends [Extract<F, string>]
      ? true
      : false
    : true
  : false;

type Test<R, S, E> = (state: Fit<S, R, "at">, event: Fit<E, R, "on">) => boolean;
type Go<R, S, E, F> = (state: Fit<S, R, "at">, event: Fit<E, R, "on">) => Next<R, S, F>;
/** A row's code: the test of its `when`, and what it gives (`go`) where the row can't say it alone. */
type Code<R, S, E, F> = (R extends { readonly when: string } ? { readonly when: Test<R, S, E> } : { readonly when?: never }) &
  (Plain<R, S, F> extends true ? { readonly go?: Go<R, S, E, F> } : { readonly go: Go<R, S, E, F> });
type Must<R, S, F> = R extends { readonly when: string } ? true : Plain<R, S, F> extends true ? false : true;

/** The code of a machine's rows, by their names. A row that says all of its answer needs none; no other name is taken. */
export type Handlers<T extends readonly AnyRow[], S, E, F> = {
  readonly [R in T[number] as Must<R, S, F> extends true ? R["id"] : never]: Code<R, S, E, F>;
} & {
  readonly [R in T[number] as Must<R, S, F> extends true ? never : R["id"]]?: Code<R, S, E, F>;
};

/**
 * The `step` of a machine's rows: the first row that fits the state and the event, and whose test passes. A row with
 * no `go` goes as it says: to its state (a row that stays keeps the state as it is), with its effects.
 */
export const machine =
  <S extends AnyState, E extends AnyEvent, F extends AnyEffect = never>() =>
  <const T extends Rows<S, E, F>>(rows: T, code: NoInfer<Handlers<T, S, E, F>>): Step<S, E, F> => {
    const codes = code as { [id: string]: { when?: (s: S, e: E) => boolean; go?: Step<S, E, F> } | undefined };
    return (state, event) => {
      for (const row of rows as readonly AnyRow[]) {
        const c = codes[row.id];
        if (!fits(row.at, state, "at") || !fits(row.on, event, "on") || (c && c.when && !c.when(state, event))) continue;
        if (c && c.go) return c.go(state, event);
        return [row.to == null || row.to == state.at ? state : ({ at: row.to } as S), (row.do || []) as F[]];
      }
      return [state, []];
    };
  };
