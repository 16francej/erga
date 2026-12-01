// A failed release is said (deploy/cli/flow.ts, observe.ts, merge.ts). On 2026-12-01, GitHub's release run had failed
// on main's last three commits, the three instances stayed on b18e82a for a day, and `bun erga status` said only
// "3 commits behind main; health ok". The first cases are that day's, with its commits, runs and failed tests.

import { expect, test } from "bun:test";
import { failedTests, type Instance, type ReleaseRun, stateOf, statusText, type Unreleased } from "../deploy/cli/flow";
import { watchRelease } from "../deploy/cli/merge";
import { unreleasedOf } from "../deploy/cli/observe";

const NOW = Date.parse("2026-12-01T15:30:00Z");
const REPO = "github.com/koomen/erga";
const RUNS = "https://github.com/koomen/erga/actions/runs";
const HEAD = "39954c7e69b06222da7cb453f29ab1f4c2d0fd68";
const SECOND = "45e6d82ce122e6b0c021b7427e2944d1c2efce97";
const THIRD = "be11de41d860dbb9d60cffb46f3bd3809f4ac63c";
const GOOD = "b18e82a54a3e5ad7c31580dd8b0c0e773663aa63";
const LIVE = "e2e/viewer/live.e2e.ts > viewing, a drag of the agent pane's inner edge resizes it, and the document …";
const ROLLBACKS = "rollbacks > an unhealthy release fails at the live step and says what failed; a rollback puts the …";
const TURN = "e2e/agent/turn.e2e.ts > no key: panel off; local bridge opens terminal, switches space, auto-expands …";

const failed = (id: number, started: string, ended: string, tests: string[]): Extract<ReleaseRun, { at: "failed" }> => ({
  at: "failed",
  url: `${RUNS}/${id}`,
  started: Date.parse(started),
  ended: Date.parse(ended),
  conclusion: "failure",
  tests,
});
const HEAD_RUN = failed(46597308802, "2026-12-01T07:18:42Z", "2026-12-01T07:28:37Z", [LIVE, ROLLBACKS]);
const GOOD_RUN: ReleaseRun = {
  at: "passed",
  url: `${RUNS}/46396521521`,
  started: Date.parse("2026-11-30T10:04:30Z"),
  ended: Date.parse("2026-11-30T10:12:44Z"),
};
/** main on that day: no release of its last three commits. */
const TODAY: Unreleased = {
  repo: REPO,
  branch: "main",
  waiting: [
    { sha: HEAD, run: HEAD_RUN },
    { sha: SECOND, run: failed(46558008610, "2026-12-01T02:02:20Z", "2026-12-01T02:10:09Z", [LIVE]) },
    { sha: THIRD, run: failed(46484049052, "2026-11-30T18:25:04Z", "2026-11-30T18:34:48Z", [TURN]) },
  ],
  released: GOOD,
};
const HOSTS = ["example.com", "notes.example.com", "staging.example.com"];
const on = (host: string, sha: string, behind: number, more: Partial<Instance> = {}): Instance => ({
  host,
  repo: REPO,
  branch: "main",
  version: sha.slice(0, 12),
  healthy: true,
  behind,
  deploys: { mode: "commits", last: { sha, at: "done" }, latest: null },
  ...more,
});
const status = (instances: Instance[], unreleased: Unreleased[]) =>
  statusText(
    stateOf({
      main: HEAD,
      instances,
      branches: [],
      github: true,
      waiting: [],
      log: [{ sha: HEAD, subject: "On main" }],
      tags: [],
      unreleased,
    }),
    () => true,
    NOW
  );

test("the failed tests of GitHub's run, from its log: a journey by its file and its title, a unit test by its title", () => {
  const at = (line: string) => `test\tUNKNOWN STEP\t2026-12-01T07:25:23.9151420Z ${line}`;
  const log = [
    at(
      " ^[[31m❯^[[39m ^[[30m^[[103m web ^[[49m^[[39m e2e/viewer/live.e2e.ts ^[[2m(^[[22m^[[2m14 tests^[[22m^[[2m | ^[[22m^[[31m1 failed^[[39m^[[2m)^[[22m"
    ),
    at(
      "^[[1m^[[41m FAIL ^[[49m^[[22m ^[[30m^[[103m web ^[[49m^[[39m e2e/viewer/live.e2e.ts^[[2m > ^[[22ma document's page loads one time, for a reader and in the editor > viewing, a drag of the agent pane's inner edge resizes it, and the document and the bars move with it on every frame; a reload and the editor keep the width, and the document stays where it is"
    ),
    at("== browser tests: FAILED (372 s)"),
    at(
      "(fail) rollbacks > an unhealthy release fails at the live step and says what failed; a rollback puts the version before it back, in one call [5093.90ms]"
    ),
    at("== unit tests: FAILED (188 s)"),
  ].join("\n");
  expect(failedTests(log)).toEqual([LIVE, ROLLBACKS]);
  // The escapes as they are, and a journey with no group around it.
  expect(
    failedTests(
      "\x1b[1m\x1b[41m FAIL \x1b[49m\x1b[22m \x1b[30m web \x1b[39m e2e/agent/turn.e2e.ts\x1b[2m > \x1b[22mno key: panel off; local bridge opens terminal, switches space, auto-expands on blocked, syncs edits"
    )
  ).toEqual([TURN]);
  // No test's name: the step that failed. Nothing at all: the job.
  expect(failedTests(at("== typecheck: FAILED (40 s)"))).toEqual(["typecheck failed"]);
  expect(failedTests("build\tRun bun deploy/pipeline/build.ts bundle.json\t2026-12-01T07:19:00Z error: no such file")).toEqual([
    "the job build failed",
  ]);
  expect(failedTests("")).toEqual([]);
});

test("status on 2026-12-01: it opens with the three failed releases, their tests and their runs, and each instance says why it is behind", () => {
  const text = status(
    HOSTS.map((h) => on(h, GOOD, 3)),
    [TODAY]
  );
  expect(text.split("\n").slice(0, 13)).toEqual([
    "FAIL  GitHub has no release of main's last 3 commits: its run failed on each one.",
    "      example.com, notes.example.com and staging.example.com stay on b18e82a54a3e.",
    `      39954c7 release FAILED 8 h ago: ${RUNS}/46597308802`,
    `          ${LIVE}`,
    `          ${ROLLBACKS}`,
    `      45e6d82 release FAILED 13 h ago: ${RUNS}/46558008610`,
    `          ${LIVE}`,
    `      be11de4 release FAILED 21 h ago: ${RUNS}/46484049052`,
    `          ${TURN}`,
    "      b18e82a released: the newest commit with a release.",
    "",
    "main 39954c7e69b0 (as this clone knows it)",
    "",
  ]);
  for (const h of HOSTS)
    expect(text).toContain(
      `- ${h}: tracks ${REPO} main; runs b18e82a54a3e, 3 commits behind main: none of them has a release (FAIL above); health ok`
    );
});

test("status after a release that passed: what it said before, with no line about a release", () => {
  const text = status(
    HOSTS.map((h) => on(h, HEAD, 0)),
    []
  );
  expect(text.split("\n")[0]).toBe("main 39954c7e69b0 (as this clone knows it)");
  expect(text).toContain(`- example.com: tracks ${REPO} main; runs 39954c7e69b0, main's head; health ok`);
  expect(text).not.toMatch(/FAIL|NOTE|release (FAILED|runs)/);
});

test("status names each other reason that an instance is behind its branch", () => {
  const line = (i: Instance, u: Unreleased[]) =>
    status([i], u)
      .split("\n")
      .find((l) => l.startsWith(`- ${i.host}:`))!
      .replace(`- ${i.host}: tracks ${REPO} main; runs ${i.version}, `, "");
  // The head's run still runs: a note, no failure.
  const running: Unreleased = {
    ...TODAY,
    waiting: [{ sha: HEAD, run: { at: "running", url: `${RUNS}/1`, started: NOW - 4 * 60_000 } }],
  };
  const text = status([on("example.com", GOOD, 1)], [running]);
  expect(text.split("\n").slice(0, 4)).toEqual([
    "NOTE  GitHub has no release of main's last commit yet: its run still runs.",
    "      example.com stays on b18e82a54a3e.",
    `      39954c7 release runs (4 min): ${RUNS}/1`,
    "      b18e82a released: the newest commit with a release.",
  ]);
  expect(line(on("example.com", GOOD, 1), [running])).toBe("1 commit behind main: the release of 39954c7 still runs (4 min); health ok");

  // The head has its release, and the instance does not run it.
  const released: Unreleased = { ...TODAY, waiting: [], released: HEAD };
  const record = (last: NonNullable<Instance["deploys"]>["last"]) =>
    on("example.com", GOOD, 1, { deploys: { mode: "commits", last, latest: null } });
  expect(status([record(null)], [released]).split("\n")[0]).toBe("main 39954c7e69b0 (as this clone knows it)");
  expect(line(record({ sha: HEAD, at: "failed", why: "the release was unhealthy" }), [released])).toBe(
    "1 commit behind main: 39954c7 has its release, and the instance's deploy of it failed: the release was unhealthy; health ok"
  );
  expect(line(record({ sha: HEAD, at: "running" }), [released])).toBe(
    "1 commit behind main: 39954c7 has its release, and the instance's deploy of it runs; health ok"
  );
  expect(line(record({ sha: GOOD, at: "done" }), [released])).toBe(
    "1 commit behind main: 39954c7 has its release, and the instance has not deployed it; health ok"
  );

  // An instance that does not deploy every commit is behind for its own reason, whatever the releases are.
  const off = on("example.com", GOOD, 3, { deploys: { mode: "off", last: null, latest: null } });
  expect(line(off, [TODAY])).toBe("3 commits behind main: auto-deploy is off (bun erga deploy example.com); health ok");
  const tagged = (sha: string) => on("example.com", GOOD, 3, { deploys: { mode: "releases", last: null, latest: { tag: "v0.2.0", sha } } });
  expect(line(tagged(GOOD), [TODAY])).toBe(
    "3 commits behind main: it deploys tagged releases only, and runs the newest, v0.2.0; health ok"
  );
  expect(line(tagged(THIRD), [TODAY])).toBe(
    "3 commits behind main: it deploys tagged releases only, and does not run the newest, v0.2.0; health ok"
  );
  // Only the instances that deploy every commit stay for a release.
  expect(status([off], [TODAY]).split("\n")[1]).toBe(`      39954c7 release FAILED 8 h ago: ${RUNS}/46597308802`);
  // Its record gave no answer: the releases say why.
  expect(line(on("example.com", GOOD, 3, { deploys: null }), [TODAY])).toBe(
    "3 commits behind main: none of them has a release (FAIL above); health ok"
  );
  // The registry gave no answer: a note, and no reason.
  const silent: Unreleased = { repo: REPO, branch: "main", waiting: [], released: null, error: "GitHub's registry answered 503" };
  expect(status([on("example.com", GOOD, 3)], [silent]).split("\n")[0]).toBe(
    "NOTE  GitHub's registry did not say which of main's commits have a release: GitHub's registry answered 503"
  );
  expect(line(on("example.com", GOOD, 3), [silent])).toBe("3 commits behind main; health ok");
  // GitHub started no run, a run that was stopped, and no answer of gh.
  const mixed: Unreleased = {
    ...TODAY,
    waiting: [
      { sha: HEAD, run: { at: "none" } },
      { sha: SECOND, run: { ...HEAD_RUN, conclusion: "cancelled", tests: [] } as ReleaseRun },
      { sha: THIRD, run: { at: "unknown", why: "gh: not signed in" } },
    ],
    released: null,
  };
  expect(status([], [mixed]).split("\n").slice(0, 5)).toEqual([
    "FAIL  GitHub has no release of main's last 3 commits.",
    "      39954c7 no release: GitHub started no run for it.",
    `      45e6d82 release FAILED (cancelled) 8 h ago: ${RUNS}/46597308802`,
    "      be11de4 no release (gh: not signed in)",
    "      None of main's last 3 commits has a release.",
  ]);
});

test("the commits with no release: from the head down to the newest one that has its release, each with its run", async () => {
  const asked: string[] = [];
  const u = await unreleasedOf({
    repo: REPO,
    branch: "main",
    commits: [HEAD, SECOND, THIRD, GOOD, "c2ff9ec440f21d75515533239514dc46bf5a9953"],
    released: async (sha) => (asked.push(`release ${sha.slice(0, 7)}`), sha == GOOD),
    runOf: async (sha) => (asked.push(`run ${sha.slice(0, 7)}`), sha == HEAD ? HEAD_RUN : { at: "none" }),
  });
  expect(u).toEqual({
    repo: REPO,
    branch: "main",
    waiting: [
      { sha: HEAD, run: HEAD_RUN },
      { sha: SECOND, run: { at: "none" } },
      { sha: THIRD, run: { at: "none" } },
    ],
    released: GOOD,
  });
  // No commit after the newest release is asked for, and no run of a commit that has its release.
  expect(asked).toEqual([
    "release 39954c7",
    "release 45e6d82",
    "release be11de4",
    "release b18e82a",
    "run 39954c7",
    "run 45e6d82",
    "run be11de4",
  ]);
  // The head has its release: one question.
  expect(await unreleasedOf({ repo: REPO, branch: "main", commits: [GOOD], released: async () => true })).toMatchObject({
    waiting: [],
    released: GOOD,
  });
  // The registry gave no answer: that is said, and nothing is guessed.
  const none = await unreleasedOf({ repo: REPO, branch: "main", commits: [HEAD], released: () => Promise.reject(new Error("no answer")) });
  expect(none).toEqual({ repo: REPO, branch: "main", waiting: [], released: null, error: "no answer" });
});

/** A watch whose pauses take no time: what it said, and its result. `from`: its clock's start. */
async function watch(
  o: Partial<Parameters<typeof watchRelease>[0]> & Pick<Parameters<typeof watchRelease>[0], "sha" | "runOf">,
  from = NOW
) {
  const said: string[] = [];
  let now = from;
  const ok = await watchRelease({
    branch: "main",
    instances: HOSTS.map((host) => ({ host, mode: "commits" as const })),
    ask: async () => ({ version: o.sha.slice(0, 12), healthy: true }),
    waiting: async () => 1,
    log: (l) => said.push(l),
    now: () => now,
    pause: async (ms) => void (now += ms),
    ...o,
  });
  return { said, ok };
}

test("merge on 2026-12-01: the watch of GitHub's run ends with FAIL, the failed tests, and the instances that stay", async () => {
  const looks: ReleaseRun[] = [{ at: "none" }, { at: "running", url: HEAD_RUN.url, started: HEAD_RUN.started }, HEAD_RUN];
  const r = await watch(
    {
      sha: HEAD,
      runOf: async () => looks.shift() ?? HEAD_RUN,
      ask: async () => ({ version: GOOD.slice(0, 12), healthy: true }),
      waiting: async () => 3,
    },
    HEAD_RUN.started
  );
  expect(r.ok).toBe(false);
  expect(r.said).toEqual([
    `      GitHub tests and builds 39954c7e69b0: ${RUNS}/46597308802`,
    "FAIL  GitHub has no release of 39954c7e69b0: its run failed after 9 min 55 s.",
    `          ${LIVE}`,
    `          ${ROLLBACKS}`,
    "FAIL  example.com, notes.example.com and staging.example.com stay on b18e82a54a3e: main's last 3 commits have no release.",
    "      The merge stays on main. Fix the test on a new branch: the next merge whose release passes deploys all of it.",
  ]);
});

test("a failed release with no answer of the registry: the commit itself has no release, and the line says one", async () => {
  for (const waiting of [async () => 0, () => Promise.reject(new Error("no answer"))]) {
    const r = await watch({
      sha: HEAD,
      runOf: async () => HEAD_RUN,
      ask: async () => ({ version: GOOD.slice(0, 12), healthy: true }),
      waiting,
    });
    expect(r.said.at(-2)).toBe(
      "FAIL  example.com, notes.example.com and staging.example.com stay on b18e82a54a3e: main's last commit has no release."
    );
  }
});

test("merge with a release that passes: PASS for the release, and PASS when each instance that deploys every commit runs it", async () => {
  // The instances take the release a moment after GitHub's run: the watch looks until they run it.
  let asks = 0;
  const r = await watch({
    sha: GOOD,
    runOf: async () => GOOD_RUN,
    instances: [
      ...HOSTS.map((host) => ({ host, mode: "commits" as const })),
      { host: "tagged.example.com", mode: "releases" },
      { host: "hand.example.com", mode: "off" },
    ],
    ask: async () => (asks++ < 6 ? { version: "c2ff9ec440f2", healthy: true } : { version: GOOD.slice(0, 12), healthy: true }),
  });
  expect(r.ok).toBe(true);
  expect(r.said).toEqual([
    `      GitHub tests and builds b18e82a54a3e: ${RUNS}/46396521521`,
    "PASS  GitHub released b18e82a54a3e in 8 min 14 s.",
    "NOTE  tagged.example.com deploys tagged releases only: it gets the commit with the next release (bun erga release).",
    "NOTE  hand.example.com has auto-deploy off: bun erga deploy hand.example.com",
    "PASS  example.com, notes.example.com and staging.example.com run b18e82a54a3e, healthy.",
  ]);
  expect(asks).toBe(9);
  // No instance deploys every commit: the release's PASS ends it.
  expect((await watch({ sha: GOOD, runOf: async () => GOOD_RUN, instances: [] })).said.at(-1)).toBe(
    "PASS  GitHub released b18e82a54a3e in 8 min 14 s."
  );
});

test("the watch fails when an instance does not run the commit 5 minutes after its release, or when GitHub runs nothing", async () => {
  const stuck = await watch({
    sha: GOOD,
    runOf: async () => GOOD_RUN,
    ask: async (host) =>
      host == "example.com"
        ? { version: GOOD.slice(0, 12), healthy: true }
        : host == "notes.example.com"
          ? { version: "c2ff9ec440f2", healthy: true }
          : { version: GOOD.slice(0, 12), healthy: false, health: "documents: a document didn't open" },
  });
  expect(stuck.ok).toBe(false);
  expect(stuck.said.slice(2)).toEqual([
    "PASS  example.com runs b18e82a54a3e, healthy.",
    "FAIL  notes.example.com does not run b18e82a54a3e, 5 minutes after its release: it runs c2ff9ec440f2. bun erga status says why.",
    "FAIL  staging.example.com does not run b18e82a54a3e, 5 minutes after its release: it is not healthy (documents: a document didn't open). bun erga status says why.",
  ]);
  const none = await watch({ sha: HEAD, runOf: async () => ({ at: "none" }) });
  expect([none.ok, none.said]).toEqual([false, ["FAIL  GitHub started no run for 39954c7e69b0 in 10 minutes: its release is not known."]]);
  const long = await watch({ sha: HEAD, runOf: async () => ({ at: "running", url: `${RUNS}/1`, started: NOW }) });
  expect(long.said.at(-1)).toBe(`FAIL  GitHub's run of 39954c7e69b0 did not end in an hour (${RUNS}/1): its release is not known.`);
  const silent = await watch({ sha: HEAD, runOf: async () => ({ at: "unknown", why: "gh: not signed in" }) });
  expect([silent.ok, silent.said]).toEqual([
    false,
    ["FAIL  GitHub's run of 39954c7e69b0 can't be read (gh: not signed in): its release is not known."],
  ]);
});
