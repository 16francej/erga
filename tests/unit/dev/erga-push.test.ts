// `bun erga push` (dev/workflow/push.ts), in a clone of a bare origin, with the steps' commands faked: it formats, builds
// and runs the quick check, and pushes the checked commit only when the check passes; else it says why and pushes
// nothing. It never runs the suite: that is the gate's, one time (tests/unit/dev/merge-batch.test.ts, tests/unit/dev/test-run.test.ts).

import { expect, test } from "bun:test";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pushBranch, type Run } from "../../../dev/workflow/push";
import { commit, gitWorld, sh } from "../../helpers/git-world.ts";

/** A clone on the branch `task`, one commit ahead of its origin's main. */
function clone(branch = "task") {
  const { origin, clone: root } = gitWorld("erga-push-");
  if (branch != "main") {
    sh(root, "git", "switch", "--quiet", "-c", branch);
    commit(root, "a.ts", "two");
  }
  const onOrigin = () =>
    Bun.spawnSync(["git", "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: origin })
      .stdout.toString()
      .trim();
  return { root, head: sh(root, "git", "rev-parse", "HEAD"), onOrigin };
}

const PASSING = "PASS  unit tests: 3 of 240 files, 12 tests (900 ms)\nnot run: the browser tests.\nquick check passed (1.2 s)";
const FAILING = "FAIL  unit tests: 3 of 240 files, 11 tests (900 ms)\nexpected 1, got 2\nquick check FAILED (1.2 s)";
const STEPS = ["node_modules/.bin/biome format --write .", "bun client/build.ts --inline", "bun dev/check.ts --no-limit"];

/** The steps' commands, faked: each is recorded, and `check` is the quick check's output. */
function steps(check: string, also: (cmd: string) => void = () => {}) {
  const ran: string[] = [];
  const run: Run = (cmd) => {
    ran.push(cmd.join(" "));
    also(cmd.join(" "));
    return cmd.includes("dev/check.ts") ? { ok: check == PASSING, out: check } : { ok: true, out: "" };
  };
  return { ran, run };
}

const push = (root: string, run: Run) => {
  const said: string[] = [];
  try {
    pushBranch({ root, run, log: (l) => said.push(l) });
  } catch (e) {
    said.push(`FAIL  ${(e as Error).message}`);
  }
  return said.join("\n");
};

test("formats, builds and runs the quick check, in that order, then pushes the checked commit; it never runs the suite", () => {
  const c = clone();
  const s = steps(PASSING);
  const said = push(c.root, s.run);
  // The quick check and no more: no `bun run test` (tests/e2e/run.ts), and no browser test.
  expect(s.ran).toEqual(STEPS);
  expect(c.onOrigin()).toBe(c.head);
  expect(said).toContain(`PASS  Pushed task at ${c.head.slice(0, 12)}`);
  expect(said.split("\n").at(-1)).toBe("NEXT  The suite runs one time, on the branch's merge onto main: bun erga test task");

  // An amended commit replaces the branch's earlier push.
  sh(c.root, "git", "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "--amend", "-m", "two, again");
  const amended = sh(c.root, "git", "rev-parse", "HEAD");
  expect(push(c.root, steps(PASSING).run)).toContain(`PASS  Pushed task at ${amended.slice(0, 12)}`);
  expect(c.onOrigin()).toBe(amended);
});

test("the push's own steps name no command of the suite", async () => {
  const text = await Bun.file(new URL("../../../dev/workflow/push.ts", import.meta.url)).text();
  const commands = [...text.matchAll(/^const [A-Z]+ = (\[.*\]);$/gm)].map((m) => (JSON.parse(m[1]) as string[]).join(" "));
  expect(commands).toEqual(STEPS);
});

test("a check that fails: its output, and no push", () => {
  const c = clone();
  const said = push(c.root, steps(FAILING).run);
  expect(c.onOrigin()).toBe("");
  expect(said).toContain("expected 1, got 2");
  expect(said).toContain("The quick check failed. Nothing is pushed.");
  expect(said).not.toContain("PASS  Pushed");
});

test("a change that no commit has (the formatter's too) stops it before the check", () => {
  const c = clone();
  const s = steps(PASSING, (cmd) => {
    if (cmd.includes("biome")) writeFileSync(join(c.root, "a.ts"), "formatted");
  });
  const said = push(c.root, s.run);
  expect(s.ran).toEqual(STEPS.slice(0, 2));
  expect(c.onOrigin()).toBe("");
  expect(said).toContain("a.ts");
  expect(said).toContain("Commit");
});

test("a commit with a link to the installed packages stops it before the check", () => {
  const c = clone();
  symlinkSync("../elsewhere/node_modules", join(c.root, "node_modules"));
  sh(c.root, "git", "add", "-A");
  sh(c.root, "git", "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "-m", "three");
  const s = steps(PASSING);
  const said = push(c.root, s.run);
  expect(s.ran).toEqual(STEPS.slice(0, 2));
  expect(c.onOrigin()).toBe("");
  expect(said).toContain("a link to the installed packages (node_modules)");
});

test("main is not pushed, and no step runs", () => {
  const c = clone("main");
  const s = steps(PASSING);
  expect(push(c.root, s.run)).toContain("main is not a feature branch");
  expect(s.ran).toEqual([]);
});
