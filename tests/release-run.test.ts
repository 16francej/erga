// GitHub's run of a commit's release, as a commit's row of the Deploy page says it (shared/release-run.ts): what
// GitHub's list of a commit's jobs means, the row's words and its link, and when the page asks GitHub again.

import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import {
  askAgain,
  checksApi,
  type CommitRun,
  githubRepo,
  RELEASE_JOBS,
  releaseCell,
  releaseSays,
  runOf,
  runSays,
} from "../shared/release-run";

const NOW = Date.parse("2026-12-01T20:29:00Z");
const RUN = "https://github.com/example/erga/actions/runs/46597308802";
const SHA = "4".repeat(40);
/** One job of a commit, as GitHub's API lists it (with more fields, which the page does not read). */
const job = (name: string, status: string, conclusion: string | null, started_at: string, n = 1) => ({
  name,
  status,
  conclusion,
  started_at,
  completed_at: status == "completed" ? started_at : null,
  html_url: `${RUN}/job/${n}`,
  app: { slug: "github-actions" },
});
const runs = (...check_runs: unknown[]) => ({ total_count: check_runs.length, check_runs });

test("GitHub's jobs of a commit say where its release is: it failed (the first job that did), it runs, it passed, or it has no run", () => {
  // GitHub's answer on 2026-12-01 for a commit whose test job failed: publish is skipped, and build passed.
  const failed = runs(
    job("publish", "completed", "skipped", "2026-12-01T07:28:37Z", 3),
    job("build", "completed", "success", "2026-12-01T07:18:44Z", 2),
    job("test", "completed", "failure", "2026-12-01T07:18:45Z", 1)
  );
  expect(runOf(failed)).toEqual({ at: "failed", job: "test", url: `${RUN}/job/1` });
  // A job that failed says so while another one still runs: no release comes of this run.
  expect(
    runOf(runs(job("build", "in_progress", null, "2026-12-01T07:18:44Z", 2), job("test", "completed", "timed_out", "2026-12-01T07:18:45Z")))
  ).toEqual({ at: "failed", job: "test", url: `${RUN}/job/1` });
  // It runs since the first of its jobs that run now started; its link is the run's page. publish is not listed before test and build end.
  const running = runs(
    job("build", "completed", "success", "2026-12-01T20:26:05Z", 2),
    job("test", "in_progress", null, "2026-12-01T20:26:07Z")
  );
  expect(runOf(running)).toEqual({ at: "running", since: Date.parse("2026-12-01T20:26:07Z"), url: RUN });
  // Between test's end and publish's start it still runs: only publish makes the release.
  const between = runs(
    job("build", "completed", "success", "2026-12-01T20:26:05Z", 2),
    job("test", "completed", "success", "2026-12-01T20:26:07Z")
  );
  expect(runOf(between)).toMatchObject({ at: "running" });
  expect(runOf(runs(job("test", "queued", null, "2026-12-01T20:26:07Z")))).toMatchObject({ at: "running" });
  expect(runOf({ check_runs: [...between.check_runs, job("publish", "completed", "success", "2026-12-01T20:34:00Z", 3)] })).toEqual({
    at: "passed",
    url: RUN,
  });
  // A run of the commit again, after one that failed: the old run's publish, which was skipped, does not say "failed".
  expect(
    runOf(runs(job("publish", "completed", "skipped", "2026-12-01T07:28:37Z", 3), job("test", "in_progress", null, "2026-12-01T20:26:07Z")))
  ).toEqual({ at: "running", since: Date.parse("2026-12-01T20:26:07Z"), url: RUN });
  // No job of the release's workflow: another workflow's job is not the release.
  expect(runOf(runs())).toEqual({ at: "none" });
  expect(runOf(runs(job("lint", "completed", "failure", "2026-12-01T20:26:07Z")))).toEqual({ at: "none" });
  // No such answer (GitHub's limit, a private repository, no network): nothing is known.
  expect(runOf(null)).toBeNull();
  expect(runOf({ message: "API rate limit exceeded" })).toBeNull();
  expect(runOf({ check_runs: [{ name: 1 }] })).toBeNull();
});

test("the jobs' names are those of the release's workflow", () => {
  const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
  const jobs = workflow.slice(workflow.indexOf("\njobs:\n"));
  expect([...jobs.matchAll(/^ {2}([\w-]+):$/gm)].map((m) => m[1])).toEqual(RELEASE_JOBS);
});

test("a row's words: by GitHub's answer, and by the commit's age with none", () => {
  const says = (run: CommitRun) => runSays(run, NOW);
  expect(says({ at: "running", since: NOW - 185_000, url: RUN })).toEqual({
    text: "release running 3m",
    tip: "GitHub tests and builds this commit: its release is not there yet.",
    spin: true,
    href: RUN,
  });
  // In its first minute it has no time yet.
  expect(says({ at: "running", since: NOW - 59_000, url: RUN }).text).toBe("release running");
  expect(says({ at: "running", since: NOW - 3_700_000, url: RUN }).text).toBe("release running 1h");
  expect(says({ at: "failed", job: "test", url: `${RUN}/job/1` })).toEqual({
    text: "release failed: test",
    tip: "GitHub's job test failed for this commit, so it has no release. Auto-deploy waits for a commit with a release.",
    bad: true,
    href: `${RUN}/job/1`,
  });
  expect(says({ at: "none" })).toEqual({
    text: "no release",
    tip: "GitHub ran no release for this commit. Auto-deploy waits for a commit with a release.",
  });
  expect(says({ at: "passed", url: RUN })).toEqual({
    text: "released",
    tip: "GitHub released this commit. The deployer sees it at its next look.",
    href: RUN,
  });
  // With no answer the commit's age says it: no release yet, and failed an hour after the commit.
  expect(releaseSays({ at: NOW - 3_600_000 }, NOW).text).toBe("no release yet");
  expect(releaseSays({ at: NOW - 3_600_001 }, NOW)).toMatchObject({ text: "release failed", bad: true });
});

test("a row's cell: a link to the commit's run at GitHub, which carries what the page's script asks with", () => {
  const ask = { repo: "example/erga", sha: SHA, at: NOW - 60_000 };
  const data = `target="_blank" rel="noopener" data-release="example/erga" data-sha="${SHA}" data-at="${NOW - 60_000}"`;
  // By the commit's age: the link is the commit's checks.
  expect(releaseCell(releaseSays(ask, NOW), ask)).toBe(
    `<span class="deps" title="GitHub has no release of this commit yet: its tests and its build run."><a class="dep wait" href="https://github.com/example/erga/commit/${SHA}/checks" ${data}>no release yet</a></span>`
  );
  // By GitHub's answer: the link is the run, a run that runs has the spinner, and a failed one is red.
  expect(releaseCell(runSays({ at: "running", since: NOW - 185_000, url: RUN }, NOW), ask)).toContain(
    `<a class="dep wait" href="${RUN}" ${data}><i class="spin" aria-hidden="true"></i>release running 3m</a>`
  );
  expect(releaseCell(runSays({ at: "failed", job: 'te"st', url: `${RUN}/job/1` }, NOW), ask)).toContain(
    `<a class="dep wait bad" href="${RUN}/job/1" ${data}>release failed: te&quot;st</a>`
  );
  // A repository that is not at github.com has no link, and the page asks nothing.
  expect(releaseCell({ text: "refused", tip: "Why." })).toBe(
    '<span class="deps" title="Why."><span class="dep wait">refused</span></span>'
  );
  expect(githubRepo("github.com/example/erga")).toBe("example/erga");
  expect(githubRepo("git.example.com/example/erga")).toBeNull();
  expect(checksApi("example/erga", SHA)).toBe(`https://api.github.com/repos/example/erga/commits/${SHA}/check-runs?per_page=100`);
});

test("the page asks GitHub again each minute while a release can change soon, else each 10 minutes", () => {
  const young = 5 * 60_000;
  const old = 2 * 3_600_000;
  expect(askAgain({ at: "running", since: 0, url: RUN }, old)).toBe(60_000);
  // A young commit with no run can get one.
  expect(askAgain({ at: "none" }, young)).toBe(60_000);
  expect(askAgain({ at: "none" }, old)).toBe(600_000);
  expect(askAgain({ at: "failed", job: "test", url: RUN }, young)).toBe(600_000);
  // No answer: GitHub's limit for an address is 60 calls an hour.
  expect(askAgain(null, young)).toBe(600_000);
});
