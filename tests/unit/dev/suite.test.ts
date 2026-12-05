// The one suite keeps its design (tests/e2e/COVERAGE.md): each browser test file of the suite has a row with a budget, the
// budgets sum to no more than the suite's whole budget, and every file runs on the one kind of server, so that a
// worker starts one server and keeps it. tests/e2e/budget.ts reads the map; tests/e2e/run.ts holds each run to it.

import { expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MODEL, oracles } from "../../../dev/unit";
import { budgets, overBudget, TOTAL_S } from "../../e2e/budget";

const ROOT = resolve(import.meta.dir, "../../..");
/** The suite's files: every e2e file but the live checks, which run by name only. */
const suite = [...new Glob("tests/e2e/**/*.e2e.ts").scanSync(ROOT)].filter((f) => !f.startsWith("tests/e2e/live/")).sort();
const map = budgets(readFileSync(join(ROOT, "tests/e2e/COVERAGE.md"), "utf8"));

test("the map names each file of the suite, with a budget, and no file that is gone", () => {
  expect([...map.keys()].sort()).toEqual(suite);
});

// The unit tests are the files under tests/, the gate model's check (MODEL), and dev/oracles/ (oracles), in every run.
test("the suite runs every test file of the gate's model and oracles, and dev/ has no other", () => {
  expect([...MODEL, ...oracles(ROOT)].sort()).toEqual([...new Glob("dev/**/*.test.ts").scanSync(ROOT)].sort());
  expect(MODEL.length).toBe(3);
  expect(readFileSync(join(ROOT, "tests/e2e/run.ts"), "utf8")).toContain("const files = [...MODEL, ...oracles(ROOT), ");
});

test(`the budgets sum to at most ${TOTAL_S} s of test time`, () => {
  expect([...map.values()].reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(TOTAL_S);
});

test("the map's rows are read, and a file over its budget is named, the worst first", () => {
  const rows = budgets(
    "| Id | File | Risk | Budget (s) |\n|---|---|---|---|\n| E1 | `tests/e2e/editor/typing.e2e.ts` | Typed text is lost. | 12 |\n| V1 | `tests/e2e/viewer/open.e2e.ts` | A blank page. | 2.5 |\n"
  );
  expect([...rows]).toEqual([
    ["tests/e2e/editor/typing.e2e.ts", 12],
    ["tests/e2e/viewer/open.e2e.ts", 2.5],
  ]);
  const result = (file: string, ...ms: number[]) => ({ file, attempts: ms.map((durationMs) => ({ durationMs })) });
  const report = {
    run: {
      // A plain test's time is its own. A journey's is its group's: its steps have no time of their own here.
      results: [
        result("tests/e2e/editor/typing.e2e.ts", 3000),
        result("tests/e2e/editor/typing.e2e.ts"),
        result("tests/e2e/viewer/open.e2e.ts", 2000, 4000),
        result("tests/e2e/other.e2e.ts", 99_000),
      ],
      serialGroups: [result("tests/e2e/editor/typing.e2e.ts", 6000), result("tests/e2e/editor/typing.e2e.ts", 4500)],
    },
  };
  expect(overBudget(report, rows)).toEqual([
    { file: "tests/e2e/viewer/open.e2e.ts", seconds: 6, budget: 2.5 },
    { file: "tests/e2e/editor/typing.e2e.ts", seconds: 13.5, budget: 12 },
  ]);
});
