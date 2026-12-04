// The example machine: a door with a code lock. It shows every part of a machine's rows (shared/machine.ts) in five
// rows; its tests (tests/unit/shared/machine.test.ts) and its drawing (door-diagram.js, door.diagram.ts) are checked as any machine's.

import { machine, type Rows } from "../../shared/machine.ts";

export type Door = { readonly at: "open" } | { readonly at: "shut" } | { readonly at: "locked"; readonly code: string };
export type DoorEvent =
  | { readonly on: "push" }
  | { readonly on: "pull" }
  | { readonly on: "lock"; readonly code: string }
  | { readonly on: "key"; readonly code: string };
export type DoorEffect = "click" | { readonly do: "ring"; readonly times: number };

export const DOOR = [
  // Pushing an open door shuts it, and the latch clicks.
  { id: "open.push", at: "open", on: "push", to: "shut", do: ["click"] },
  // Pulling a shut door opens it.
  { id: "shut.pull", at: "shut", on: "pull", to: "open" },
  // Locking a shut door. The door remembers the code it was locked with.
  { id: "shut.lock", at: "shut", on: "lock", to: "locked", do: ["click"] },
  // The right code unlocks the door.
  { id: "locked.key", at: "locked", on: "key", when: "the code is the lock's", to: "shut", do: ["click"] },
  // Any other code: the door stays locked and the alarm rings.
  { id: "locked.ring", at: "locked", on: "key", do: ["ring"] },
] as const satisfies Rows<Door, DoorEvent, DoorEffect>;

/** The door's code: only what a row can't say by itself. */
export const step = machine<Door, DoorEvent, DoorEffect>()(DOOR, {
  "shut.lock": { go: (_door, ev) => [{ at: "locked", code: ev.code }, ["click"]] },
  "locked.key": { when: (door, ev) => ev.code == door.code },
  "locked.ring": { go: (door) => [door, [{ do: "ring", times: 3 }]] },
});
