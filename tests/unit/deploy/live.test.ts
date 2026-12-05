// `bun erga live` (deploy/live/): only a test instance gets a test issuer, and the setting that setup writes is one
// that the server reads as an issuer beside GitHub and Google.

import { expect, test } from "bun:test";
import { CHECKS } from "../../../deploy/live/checks.ts";
import { providerSetting, remove, setup, setupLine, test as isTest } from "../../../deploy/live/setup.ts";
import { signInOf } from "../../../server/identity/mode.ts";

test("only a host whose name starts with staging is a test instance; setup refuses any other before it asks anything", async () => {
  expect(["staging.erga.dev", "staging-members.example.com"].map(isTest)).toEqual([true, true]);
  expect(["erga.dev", "erga.example.com", "mystaging.example.com", "staging"].map(isTest)).toEqual([false, false, false, false]);
  await expect(setup("erga.example.com", { members: false }, "/nonexistent")).rejects.toThrow("is no test instance");
  expect(await remove("staging.example.com", "/nonexistent")).toEqual(["PASS  staging.example.com has no test sign-in."]);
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
