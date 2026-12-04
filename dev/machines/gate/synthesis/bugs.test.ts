// One test for each bug of bugs.ts: a known failure. Its body says that the suite sees nothing of the bug, which is
// false while the bug is in the gate, so `test.failing` passes. Fix the bug and its test fails ("this test is marked
// as failing but it passed"): then the fix takes the bug from bugs.ts and its rows from DIFFERENCES in conform.ts,
// its checks join the held list of synthesis.test.ts, and tests/unit/gate/ gets the regression test.
//
//   bun test dev/machines/gate/synthesis/bugs.test.ts                       every bug: all known failures
//   bun test dev/machines/gate/synthesis/bugs.test.ts -t ticket-replay      one
//
// It is not part of `bun run test` (tests/).

import { expect, test } from "bun:test";
import { BUGS } from "./bugs.ts";
import { evidence, suite } from "./suite.ts";

for (const b of BUGS)
  test.failing(`${b.id} (${b.severity}): ${b.title}`, async () => {
    const s = await suite();
    expect(b.by.flatMap((by) => evidence(by, s))).toEqual([]);
  }, 120_000);
