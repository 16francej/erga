// `bun erga live` (deploy/live/): only a test instance gets a test issuer, and the setting that setup writes is one
// that the server reads as an issuer beside GitHub and Google. A test instance is one whose entry has the mark.
//
// Trap: `setup` with `mark: true`, and `remove` of a marked host that has a file in .erga/live/, go to Cloudflare with
// this machine's own login. A test calls them only where they refuse first.

import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Entry, entryOf, readConfig, withEntry, writeConfig } from "../../../deploy/cli/config.ts";
import { flagsOf, refusalOf } from "../../../deploy/cli/flags.ts";
import { CHECKS, liveChecks } from "../../../deploy/live/checks.ts";
import { mark, providerSetting, refusal, remove, setup, setupLine } from "../../../deploy/live/setup.ts";
import { signInOf } from "../../../server/identity/mode.ts";

const entry = (host: string): Entry => ({
  host,
  repo: "github.com/example/erga",
  branch: "main",
  account: "a1",
  worker: host.replace(/\./g, "-"),
  database: "d1",
  app: { kind: "workers.dev" },
  pages: { kind: "shared" },
  vars: {},
});
/** A clone's .erga/ with two instances: one that only has a test instance's name, and one that has the mark. */
function clone() {
  const dir = mkdtempSync(join(tmpdir(), "erga-live-"));
  writeConfig(dir, { instances: [entry("staging.example.com"), { ...entry("notes.example.com"), live: true }] });
  return dir;
}
const NOT = "is not marked as a test instance";

test("a test instance is one whose entry has the mark, by no name: setup, the checks and remove refuse any other before they ask anything", async () => {
  const dir = clone();
  expect(refusal("staging.example.com", dir)).toContain(`staging.example.com ${NOT}`);
  expect(refusal("nobody.example.com", dir)).toContain(NOT);
  expect(refusal("notes.example.com", dir)).toBeNull();
  // Each has a file of a test sign-in, which a marked instance's commands would act on.
  mkdirSync(join(dir, "live"));
  const file = join(dir, "live", "staging.example.com.json");
  writeFileSync(file, "{}");
  await expect(setup("staging.example.com", { members: false, mark: false }, dir)).rejects.toThrow(NOT);
  await expect(setup("nobody.example.com", { members: true, pages: "pages.example.com", mark: false }, dir)).rejects.toThrow(NOT);
  await expect(liveChecks("staging.example.com", { browsers: ["chromium"], only: null }, dir)).rejects.toThrow(NOT);
  await expect(remove("staging.example.com", dir)).rejects.toThrow(NOT);
  expect([existsSync(file), readConfig(dir)]).toEqual([
    true,
    { instances: [entry("staging.example.com"), { ...entry("notes.example.com"), live: true }] },
  ]);
  // The marked one goes on to the next question, whatever its name: it has no test sign-in yet.
  await expect(liveChecks("notes.example.com", { browsers: ["chromium"], only: null }, dir)).rejects.toThrow("has no test sign-in");
});

test("only bun erga live writes the mark: --test-instance is setup's, a write of the entry keeps it, and remove takes it away", async () => {
  const dir = clone();
  expect(refusalOf("live", flagsOf("live", ["setup", "staging.example.com", "--test-instance"]))).toBeNull();
  mark("staging.example.com", true, dir);
  expect(readConfig(dir).instances).toEqual([
    { ...entry("staging.example.com"), live: true },
    { ...entry("notes.example.com"), live: true },
  ]);
  expect(refusal("staging.example.com", dir)).toBeNull();
  // A command that writes the entry anew (register, setup) has no mark to give: the entry keeps its own.
  writeConfig(dir, withEntry(readConfig(dir), { ...entry("notes.example.com"), branch: "next" }));
  expect(entryOf(readConfig(dir), "notes.example.com")).toEqual({ ...entry("notes.example.com"), branch: "next", live: true });
  // And a new entry gets none.
  expect(entryOf(withEntry(readConfig(dir), entry("new.example.com")), "new.example.com")).toEqual(entry("new.example.com"));
  // Remove, with no test sign-in left to delete: the mark goes, and the rest of the entry stays.
  expect(await remove("notes.example.com", dir)).toEqual([
    "PASS  notes.example.com has no test sign-in, and its entry has no mark of a test instance now.",
  ]);
  expect(entryOf(readConfig(dir), "notes.example.com")).toEqual({ ...entry("notes.example.com"), branch: "next" });
  expect(await remove("nobody.example.com", dir)).toEqual(["PASS  nobody.example.com has no test sign-in."]);
});

test("setup's OIDC_PROVIDER is an issuer beside GitHub and Google, with the label Test issuer; setup's command names it", () => {
  const issuer = { worker: "erga-live-staging", url: "https://erga-live-staging.example.workers.dev" };
  const none = { clientId: "", secret: "" };
  const signIn = signInOf({
    gate: "",
    sso: "",
    ssoSecret: "",
    oidc: providerSetting({ issuer, client: "erga-live" }),
    oidcSecret: "s",
    apps: { github: none, google: none },
    origins: { github: null, google: null },
  });
  expect(signIn).toMatchObject({
    mode: "oauth",
    issuer: { label: "Test issuer", idp: { oidc: { authorize: `${issuer.url}/authorize`, client: "erga-live" } } },
  });
  const l = { host: "staging-members.example.com", issuer, client: "erga-live" } as Parameters<typeof setupLine>[0];
  expect(setupLine(l, "pages.example.com")).toBe(
    `bun erga setup staging-members.example.com --host cloudflare --deploys cloud --auto-deploy commits --sign-in sso --issuer ${issuer.url} --client erga-live --pages pages.example.com`
  );
  expect(CHECKS).toContain("removal");
});
