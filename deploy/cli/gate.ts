// The gate before main and each instance: the tests (bun run test: the one suite, about a minute) must pass on the tree
// that a merge would make, before the merge. It is the suite's one run for a change: no push runs it (push.ts), and
// GitHub runs no test (.github/workflows/release.yml). Pure: test-run.ts runs the suite and keeps each run's record,
// .erga/tests/<tree>.json, under the git tree it tested, so the same code never runs twice (a branch's status, its merge
// and the deploy of its commit share one run). `bun erga test`, `bun erga merge` and `bun erga deploy` run a tree that
// has no record themselves. No retry hides a failure.

import { plural } from "../../shared/time";

/** A run of the tests on a tree: its record. */
export interface TestRun {
  /** The git tree it tested: the record's key. */
  tree: string;
  /** What the tree is, in words: "merge-gate on main a3fe9b2", or a commit. */
  what: string;
  /** The feature branch whose merge it is, when it is one's. */
  branch?: string;
  state: "running" | "passed" | "failed";
  started: string;
  ended?: string;
  pid: number;
  pidStart: string | null;
  /** Each failed browser test: its file and its title. */
  failed: string[];
  /** The run's whole output, as it comes. */
  log: string;
  /** A failed run: the end of the step that failed (the format check, the typecheck, a unit test, the browser tests). */
  note?: string;
}

/** A branch's test: none (nothing to merge, or a conflict), in the queue, or its tree's run. */
export type Test =
  | { at: "none" }
  /** `before`: the branch's last run, on a tree that is no longer its merge: the branch or main changed since. */
  | { at: "waiting"; before: "passed" | "failed" | null }
  | { at: "running" | "passed" | "failed"; run: TestRun };

/** The test of a branch whose merge makes `tree` (null: it makes none), from the records. */
export function testOf(b: { name: string; tree: string | null }, runs: TestRun[]): Test {
  if (!b.tree) return { at: "none" };
  const run = runs.find((r) => r.tree == b.tree);
  if (run) return { at: run.state, run };
  const old = runs.filter((r) => r.branch == b.name && r.state != "running").sort((x, y) => y.started.localeCompare(x.started))[0];
  return { at: "waiting", before: (old?.state as "passed" | "failed" | undefined) ?? null };
}

/** A run's wall time in seconds, from its record: to its end, or to now while it runs. */
export const secondsOf = (r: TestRun, now: number) =>
  Math.max(0, Math.round(((r.ended ? Date.parse(r.ended) : now) - Date.parse(r.started)) / 1000));

/** A test in one line, which ends with a run's time: what the branch's row and `bun erga status` say. */
export function testText(t: Test, now: number): string {
  switch (t.at) {
    case "none":
      return "";
    case "waiting":
      return `Tests wait in the queue${t.before ? ` (the last run, ${t.before}, is stale)` : ""}`;
    case "running":
      return `Tests run, ${secondsOf(t.run, now)} s`;
    case "passed":
      return `Tests passed in ${secondsOf(t.run, now)} s`;
    case "failed":
      return `${t.run.failed.length ? `${plural(t.run.failed.length, "test")} failed` : "Tests failed"} in ${secondsOf(t.run, now)} s`;
  }
}

/** Why a merge or a deploy of the tree must stop, or null: only a passed run opens the gate. */
export function gateRefusal(r: TestRun | null, what: string): string | null {
  if (r?.state == "passed") return null;
  if (!r) return `The tests did not run on ${what}.`;
  if (r.state == "running") return `The tests run on ${what} now. Wait for them to end.`;
  const head = r.failed.length ? `${plural(r.failed.length, "test")} failed on ${what}.` : `The tests failed on ${what}.`;
  return [head, ...r.failed.map((t) => `  ${t}`), ...(r.note ? [r.note] : []), `The log: ${r.log}`].join("\n");
}
