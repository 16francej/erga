// A machine's rows (shared/machine.ts), with the example's door (dev/demos/door.ts): what `machine` does with them,
// and what the compiler refuses. Each
// `@ts-expect-error` is a refusal: the typecheck fails when the line under it compiles.

import { expect, test } from "bun:test";
import { DOOR, type Door, type DoorEffect, type DoorEvent, step } from "../../../dev/demos/door.ts";
import { enumerate, rowsFor } from "../../../dev/machines/check.ts";
import { fits, machine, type Rows } from "../../../shared/machine.ts";

test("a row with no code goes as it says; an event with no row changes nothing", () => {
  expect(step({ at: "open" }, { on: "push" })).toEqual([{ at: "shut" }, ["click"]]);
  const open: Door = { at: "open" };
  expect(step(open, { on: "pull" })[0]).toBe(open);
  expect(step({ at: "shut" }, { on: "lock", code: "7" })).toEqual([{ at: "locked", code: "7" }, ["click"]]);
  expect(step({ at: "locked", code: "7" }, { on: "key", code: "7" })).toEqual([{ at: "shut" }, ["click"]]);
  expect(step({ at: "locked", code: "7" }, { on: "key", code: "1" })).toEqual([{ at: "locked", code: "7" }, [{ do: "ring", times: 3 }]]);
});

test("a pattern is a name, some names, or the values of some keys", () => {
  const locked: Door = { at: "locked", code: "7" };
  expect(fits("locked", locked, "at")).toBe(true);
  expect(fits(["open", "locked"], locked, "at")).toBe(true);
  expect(fits({ at: "locked", code: ["1", "7"] }, locked, "at")).toBe(true);
  expect(fits({ at: "locked", code: "1" }, locked, "at")).toBe(false);
  expect(fits(undefined, locked, "at")).toBe(true);
  // The rows that may answer: through the first that has no `when`.
  expect(rowsFor(DOOR, locked, { on: "key", code: "7" }).map((r) => r.id)).toEqual(["locked.key", "locked.ring"]);
  expect(rowsFor(DOOR, locked, { on: "push" })).toEqual([]);
});

test("the enumeration: the code gives what a row says, and each row is taken and reached", async () => {
  const states: Door[] = [{ at: "open" }, { at: "shut" }, { at: "locked", code: "7" }];
  const events: DoorEvent[] = [
    { on: "push" },
    { on: "pull" },
    { on: "lock", code: "7" },
    { on: "key", code: "7" },
    { on: "key", code: "1" },
  ];
  expect(await enumerate(DOOR, step, { states, events, start: { at: "open" } })).toEqual({
    problems: [],
    pairs: 15,
    rows: 5,
    taken: 5,
    reached: 3,
  });
  // A row that no sample takes is a problem: a row that the code can't reach, or a test that misses it.
  const few = await enumerate(DOOR, step, { states, events: [{ on: "push" }, { on: "key", code: "7" }] });
  expect(few.problems).toContain("no sample took locked.ring");
  expect(few.problems).toContain("no sample took shut.pull");
  // Code that gives what no row says is a problem.
  const off = (door: Door, ev: DoorEvent): readonly [Door, readonly DoorEffect[]] =>
    ev.on == "pull" ? [{ at: "open" }, ["click"]] : step(door, ev);
  const wrong = await enumerate(DOOR, off, { states, events });
  expect(wrong.problems).toContain("shut on pull gave open [click], which shut.pull does not say");
});

test("what the compiler refuses", () => {
  // The rows: a state that the machine has not.
  // @ts-expect-error "ajar" is no state of Door
  const a = [{ id: "open.push", at: "open", on: "push", to: "ajar" }] as const satisfies Rows<Door, DoorEvent, DoorEffect>;
  // The rows: an event that the machine has not.
  // @ts-expect-error "kick" is no event of Door
  const b = [{ id: "open.kick", at: "open", on: "kick", to: "shut" }] as const satisfies Rows<Door, DoorEvent, DoorEffect>;
  // The rows: an effect that the machine has not.
  // @ts-expect-error "bang" is no effect
  const c = [{ id: "open.push", at: "open", on: "push", to: "shut", do: ["bang"] }] as const satisfies Rows<Door, DoorEvent, DoorEffect>;

  const make = machine<Door, DoorEvent, DoorEffect>();
  const lock = { go: (_d: Door, ev: { code: string }) => [{ at: "locked", code: ev.code }, ["click"]] as const };
  const key = { when: (door: { code: string }, ev: { code: string }) => ev.code == door.code };
  const ring = { go: (door: Extract<Door, { at: "locked" }>) => [door, [{ do: "ring", times: 3 }]] as const };
  // The code: a row that can't say its answer alone has its code (shut.lock carries the code into the state).
  // @ts-expect-error shut.lock needs its code
  make(DOOR, { "locked.key": key, "locked.ring": ring });
  // The code: a row with a `when` has its test.
  // @ts-expect-error locked.key needs the test of its `when`
  make(DOOR, { "shut.lock": lock, "locked.ring": ring });
  // The code: none for a row that the list has not.
  make(DOOR, {
    // @ts-expect-error no row has this name
    "open.pull": { go: () => [{ at: "shut" }, []] },
    "shut.lock": lock,
    "locked.key": key,
    "locked.ring": ring,
  });
  // The code: a state that the row does not name.
  make(DOOR, {
    // @ts-expect-error shut.lock goes to "locked", never to "open"
    "shut.lock": { go: () => [{ at: "open" }, ["click"]] },
    "locked.key": key,
    "locked.ring": ring,
  });
  // The code: the row's effects, but not all of them.
  make(DOOR, {
    // @ts-expect-error shut.lock does ["click"]
    "shut.lock": { go: (_d, ev) => [{ at: "locked", code: ev.code }, []] },
    "locked.key": key,
    "locked.ring": ring,
  });
  // The code: a row's state is the row's, not any state's.
  make(DOOR, {
    "shut.lock": lock,
    // @ts-expect-error locked.key is at "locked": an open door has no code
    "locked.key": { when: (door: Extract<Door, { at: "open" }>) => door.at == "open" },
    "locked.ring": ring,
  });
  expect([a, b, c].length).toBe(3);
});
