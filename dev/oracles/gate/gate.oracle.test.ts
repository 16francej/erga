// Dual-target Erga Oracle suite for System 1: Gate & Sign-in (`gate/`).
// Verifies 5 behavioral laws across BOTH `real` (`gate/core.ts`, `gate/http.ts`, `gate/agents.ts`,
// `gate/access.ts`, `gate/oidc.ts`) and `toy` (`dev/oracles/gate/toy.ts`) with lockstep differential
// checks, reach-gated constructed histories, calibrations, and determinism.

import { Arbitrary } from "effect";
import { defineOracle, differs, pass, violation } from "../index.ts";
import {
  type AuthHistory,
  AuthHistorySchema,
  buildConfig,
  cookieNameOf,
  driveAuthRouting,
  driveHandoff,
  driveSignIn,
  ENGINES,
  expectedAuthStep,
  expectedSafeNext,
  type HandoffHistory,
  HandoffHistorySchema,
  schemeOf,
  shellMemberNameOf,
  type SignInHistory,
  SignInHistorySchema,
} from "./drivers-auth.ts";
import {
  driveOAuth,
  type HelperHistory,
  HelperHistorySchema,
  type OAuthHistory,
  OAuthHistorySchema,
  realHelperTarget,
  toyHelperTarget,
} from "./drivers-oauth.ts";

// ============================================================================
// Oracle 1: Auth Routing, Credential Precedence, CSRF, Framing & Revocation
// ============================================================================

const con = <H>(name: string, enters: readonly string[], build: () => H) => ({ name, bases: 1, enters, build });

const BASE_AUTH_STEP = {
  hostKind: "shell" as const,
  pathKind: "app" as const,
  method: "GET" as const,
  navKind: "document" as const,
  originKind: "sameOrigin" as const,
  credKind: "none" as const,
  denied: false,
  dropMember: false,
};

const mkAuth = (overrides: Partial<AuthHistory> & { steps: AuthHistory["steps"] }): AuthHistory => ({
  https: true,
  open: false,
  topology: "cross",
  idpMode: "single",
  withHealth: false,
  withTag: false,
  withChooser: false,
  ...overrides,
});

defineOracle<AuthHistory, AuthHistory, ReturnType<typeof expectedAuthStep>[]>({
  id: "gate.auth-routing-and-precedence",
  law: {
    id: "gate.auth-routing",
    statement:
      "Every request is routed and authenticated strictly by host class, mode, IdP, Bearer-over-cookie precedence, deny-list revocation, CSRF origin check, and framing rules.",
    authority: "gate/core.ts (gate, pass, callerOf, lacksMember, memberFor) + gate/http.ts (elsewhere, framed, isPage)",
  },
  arbitrary: Arbitrary.schema(AuthHistorySchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "shell-person-and-backfill",
        bases: 1,
        enters: ["shell-person-forward", "member-backfill-set"],
        build: () =>
          mkAuth({
            steps: [
              { ...BASE_AUTH_STEP, credKind: "person", dropMember: true },
              { ...BASE_AUTH_STEP, credKind: "personDupCookie", dropMember: false },
              { ...BASE_AUTH_STEP, pathKind: "signedOut", credKind: "person", dropMember: true },
              { ...BASE_AUTH_STEP, credKind: "person", navKind: "fetch", dropMember: true },
            ],
          }),
      },
      {
        name: "bearer-beats-cookie-and-invalid-token",
        bases: 1,
        enters: ["shell-agent-forward", "shell-401-invalid-token"],
        build: () =>
          mkAuth({
            topology: "same",
            steps: [
              { ...BASE_AUTH_STEP, credKind: "agentAndPerson" },
              { ...BASE_AUTH_STEP, credKind: "agentBad" },
            ],
          }),
      },
      {
        name: "unauth-redirect-framed-and-api",
        bases: 1,
        enters: ["shell-redirect-signin", "shell-framed-401", "shell-401-unauthorized"],
        build: () =>
          mkAuth({
            steps: [
              { ...BASE_AUTH_STEP, navKind: "document" },
              { ...BASE_AUTH_STEP, navKind: "emptyHtml" },
              { ...BASE_AUTH_STEP, navKind: "iframe" },
              { ...BASE_AUTH_STEP, navKind: "fetch" },
            ],
          }),
      },
      {
        name: "csrf-and-denied-removal",
        bases: 1,
        enters: ["shell-403-csrf", "shell-401-gone"],
        build: () =>
          mkAuth({
            topology: "same",
            withTag: true,
            steps: [
              { ...BASE_AUTH_STEP, method: "POST", credKind: "person", originKind: "crossSite" },
              { ...BASE_AUTH_STEP, credKind: "person", denied: true },
            ],
          }),
      },
      {
        name: "open-site-unknown-health",
        bases: 1,
        enters: ["shell-nobody-open", "site-forward-nobody", "unknown-host-404", "health-forward-nobody"],
        build: () =>
          mkAuth({
            https: false,
            open: true,
            topology: "same",
            withHealth: true,
            steps: [
              { ...BASE_AUTH_STEP, hostKind: "shell", pathKind: "app" },
              { ...BASE_AUTH_STEP, hostKind: "site", pathKind: "app" },
              { ...BASE_AUTH_STEP, hostKind: "unknown", pathKind: "app" },
              { ...BASE_AUTH_STEP, hostKind: "shell", pathKind: "health" },
            ],
          }),
      },
      {
        name: "closed-health-get-head-post",
        bases: 1,
        enters: ["health-forward-nobody", "shell-401-unauthorized"],
        build: () =>
          mkAuth({
            withHealth: true,
            steps: [
              { ...BASE_AUTH_STEP, pathKind: "health", method: "GET", navKind: "fetch" },
              { ...BASE_AUTH_STEP, pathKind: "health", method: "HEAD", navKind: "fetch" },
              { ...BASE_AUTH_STEP, pathKind: "health", method: "POST", navKind: "fetch" },
            ],
          }),
      },
      {
        name: "signed-out-nobody-closed",
        bases: 1,
        enters: ["signed-out-nobody-forward"],
        build: () => mkAuth({ steps: [{ ...BASE_AUTH_STEP, pathKind: "signedOut" }] }),
      },
      {
        name: "access-person-agent-logout-and-denied",
        bases: 1,
        enters: ["access-person-forward", "access-agent-forward", "access-signed-out-redirect", "shell-401-gone"],
        build: () =>
          mkAuth({
            idpMode: "access",
            steps: [
              { ...BASE_AUTH_STEP, credKind: "accessPerson" },
              { ...BASE_AUTH_STEP, credKind: "accessAgent" },
              { ...BASE_AUTH_STEP, pathKind: "signedOut", credKind: "accessPerson" },
              { ...BASE_AUTH_STEP, credKind: "accessPerson", denied: true },
            ],
          }),
      },
    ],
  },
  states: [
    "shell-person-forward",
    "shell-agent-forward",
    "shell-nobody-open",
    "shell-redirect-signin",
    "shell-401-unauthorized",
    "shell-401-invalid-token",
    "shell-401-gone",
    "shell-403-csrf",
    "shell-framed-401",
    "site-forward-nobody",
    "unknown-host-404",
    "health-forward-nobody",
    "access-person-forward",
    "access-agent-forward",
    "access-signed-out-redirect",
    "signed-out-nobody-forward",
    "member-backfill-set",
  ],
  targets: ENGINES.map(driveAuthRouting),
  model: (plan) => plan.steps.map((_, i) => expectedAuthStep(plan, i)),
  check: (plan, trace, expected) => {
    const cfg = buildConfig(plan);
    const steps = trace.filter((o) => o.checkpoint === "step").map((o) => o.value as Record<string, any>);
    if (steps.length !== expected.length)
      return violation("gate.auth-routing", "count", "step count mismatch", { actual: steps.length, expected: expected.length });
    for (let i = 0; i < expected.length; i++) {
      const act = steps[i]!;
      const exp = expected[i]!;
      const s = plan.steps[i]!;
      const d = differs("gate.auth-routing", `step[${i}].do`, act.do, exp.do, `wrong action at step ${i}`);
      if (d) return d;
      if (exp.do === "forward") {
        const dc = differs("gate.auth-routing", `step[${i}].caller`, act.caller?.kind, exp.callerKind, `wrong caller kind at step ${i}`);
        if (dc) return dc;
        if (exp.expectsMemberBackfill) {
          if (!act.m || !act.setCookies?.length)
            return violation("gate.auth-routing", `step[${i}].memberBackfill`, "expected member cookie backfill on shell page");
          const ma = act.setCookies[0]?.maxAge;
          if (typeof ma !== "number" || ma <= 0 || ma > 90 * 24 * 3600)
            return violation("gate.auth-routing", `step[${i}].memberMaxAge`, "member cookie Max-Age out of valid range", {
              actual: ma,
              expected: "1..7776000",
            });
        } else if (act.m || (act.setCookies?.length ?? 0) > 0) {
          return violation("gate.auth-routing", `step[${i}].unexpectedMember`, "unexpected member cookie backfill", {
            actual: act,
            expected: { m: false, setCookies: [] },
          });
        }
      } else {
        const ds = differs("gate.auth-routing", `step[${i}].status`, act.status, exp.status, `wrong status at step ${i}`);
        if (ds) return ds;
        if (!act.hasNoStore) return violation("gate.auth-routing", `step[${i}].noStore`, "gate response missing NO_STORE headers");
        if (exp.invalidToken !== undefined) {
          const di = differs(
            "gate.auth-routing",
            `step[${i}].invalidToken`,
            act.invalidToken,
            exp.invalidToken,
            "wrong invalid_token challenge"
          );
          if (di) return di;
        }
        if (exp.clearsCookies) {
          if (!(act.setCookies?.length > 0 && act.setCookies.every((c: any) => c.cleared)))
            return violation("gate.auth-routing", `step[${i}].clear`, "expected cleared cookies on denied user");
          if (s.hostKind === "shell") {
            const dcnt = differs(
              "gate.auth-routing",
              `step[${i}].clearCount`,
              act.setCookies.length,
              cfg.idp === "access" ? 1 : 2,
              "wrong cleared cookie count on shell denial"
            );
            if (dcnt) return dcnt;
          }
        }
        if (exp.locationPath) {
          const dl = differs("gate.auth-routing", `step[${i}].location`, act.locationPath, exp.locationPath, "wrong redirect path");
          if (dl) return dl;
        }
      }
    }
    return pass;
  },
  differential: {
    against: ["real", "toy"],
    allow: (plan) =>
      plan.topology === "same" &&
      !plan.open &&
      plan.idpMode === "multi" &&
      plan.withChooser &&
      plan.steps.some((s) => s.hostKind === "content")
        ? "Finding 3: real content() ignores c.chooser on same-site redirect"
        : null,
  },
  calibrations: [
    {
      name: "catches bearer fallback to person",
      law: "gate.auth-routing",
      history: "bearer-beats-cookie-and-invalid-token",
      corrupt: (trace) => {
        const s = trace.find((o) => o.checkpoint === "step" && (o.value as any).step === 0);
        if (s) (s.value as any).caller = { kind: "person", p: "sso", sub: "alice-1", hasSession: true };
        return trace;
      },
    },
    {
      name: "catches CSRF bypass on POST",
      law: "gate.auth-routing",
      history: "csrf-and-denied-removal",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "step" && (o.value as any).step === 0
            ? { checkpoint: o.checkpoint, value: { step: 0, do: "forward", caller: { kind: "person" }, setCookies: [], m: false } }
            : o
        ),
    },
    {
      name: "catches denied user not clearing cookies",
      law: "gate.auth-routing",
      history: "csrf-and-denied-removal",
      corrupt: (trace) => {
        const s = trace.find((o) => o.checkpoint === "step" && (o.value as any).step === 1);
        if (s) (s.value as any).setCookies = [];
        return trace;
      },
    },
  ],
  determinism: true,
});

// ============================================================================
// Oracle 2: Sign-in, Callback, signedIn, Access Sign-in, and Sign-out
// ============================================================================

const mkSignIn = (overrides: Partial<SignInHistory>): SignInHistory => ({
  https: true,
  open: false,
  topology: "cross",
  idpMode: "single",
  withChooser: false,
  withTag: false,
  scenario: "happy",
  nextKind: "local",
  xTag: "",
  ...overrides,
});

defineOracle<SignInHistory, SignInHistory, { expectedNext: string; expectedX: string }>({
  id: "gate.signin-callback-and-signout",
  law: {
    id: "gate.signin-lifecycle",
    statement:
      "Sign-in binds PKCE/state to the browser, sanitizes next redirects, rejects mismatched/denied identities in signedIn, and sign-out clears all gate cookies across shell and accept hosts.",
    authority: "gate/core.ts (signIn, callback, signedIn, signInCookies, accessIn, after, edge SIGN_OUT) + gate/http.ts (local, nextOf)",
  },
  arbitrary: Arbitrary.schema(SignInHistorySchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      con("happy-oidc-flow", ["signin-redirect-idp", "callback-exchange", "signedin-success"], () =>
        mkSignIn({ nextKind: "contentUrl", xTag: "probe" })
      ),
      con("happy-multi-idp-more-params", ["signin-redirect-idp", "callback-exchange", "signedin-success"], () =>
        mkSignIn({ idpMode: "multi", withChooser: true })
      ),
      con("join-inflight-and-out-prompt", ["signin-join-inflight", "signin-redirect-idp", "callback-exchange", "signedin-success"], () =>
        mkSignIn({ topology: "same", scenario: "joinInflight", nextKind: "localQuery" })
      ),
      con("out-cookie-triggers-select-account", ["signin-out-prompt", "signin-redirect-idp", "callback-exchange", "signedin-success"], () =>
        mkSignIn({ scenario: "outPrompt" })
      ),
      con("framed-and-unknown-idp", ["signin-framed-401"], () => mkSignIn({ scenario: "framed" })),
      con("unknown-idp-404", ["signin-unknown-idp-404"], () => mkSignIn({ idpMode: "multi", withChooser: true, scenario: "unknownIdp" })),
      con("callback-error-with-chooser", ["callback-error-chooser"], () =>
        mkSignIn({ idpMode: "multi", withChooser: true, scenario: "idpError", nextKind: "evilProtoRel" })
      ),
      con("callback-error-without-chooser", ["callback-error-403"], () => mkSignIn({ scenario: "missingCode", nextKind: "evilEdge" })),
      con("callback-expired-signedin", ["callback-expired-signedin-home"], () => mkSignIn({ scenario: "badStateSignedIn" })),
      con("callback-expired-400", ["callback-expired-400"], () => mkSignIn({ scenario: "badState" })),
      con("signedin-wrong-idp", ["signedin-wrong-idp-400"], () => mkSignIn({ scenario: "wrongIdp", nextKind: "evilOrigin" })),
      con("signedin-denied", ["signedin-denied-403"], () => mkSignIn({ scenario: "deniedUser" })),
      con("access-in-sets-member", ["access-in-sets-member"], () =>
        mkSignIn({ idpMode: "access", scenario: "accessIn", nextKind: "contentUrl" })
      ),
      con("signout-tab-and-end", ["signout-after-out", "signout-after-end", "signout-accept-tab"], () =>
        mkSignIn({ idpMode: "singleWithEnd", scenario: "signOutFull" })
      ),
      con("signout-frame-ok", ["signout-after-out", "signout-accept-frame-ok"], () => mkSignIn({ scenario: "signOutAcceptFrame" })),
      con("signout-frame-401", ["signout-after-out", "signout-accept-frame-401"], () =>
        mkSignIn({ scenario: "signOutAcceptFrameNoMember" })
      ),
    ],
  },
  states: [
    "signin-redirect-idp",
    "signin-join-inflight",
    "signin-out-prompt",
    "signin-framed-401",
    "signin-unknown-idp-404",
    "callback-exchange",
    "callback-error-chooser",
    "callback-error-403",
    "callback-expired-signedin-home",
    "callback-expired-400",
    "signedin-success",
    "signedin-wrong-idp-400",
    "signedin-denied-403",
    "access-in-sets-member",
    "signout-after-out",
    "signout-after-end",
    "signout-accept-tab",
    "signout-accept-frame-ok",
    "signout-accept-frame-401",
  ],
  targets: ENGINES.map(driveSignIn),
  model: (plan) => ({ expectedNext: expectedSafeNext(plan.nextKind, buildConfig(plan)), expectedX: plan.xTag === "probe" ? "probe" : "" }),
  check: (plan, trace, expected) => {
    const cfg = buildConfig(plan);
    const byName = (cp: string) => trace.find((o) => o.checkpoint === cp)?.value as Record<string, any> | undefined;
    if (plan.scenario === "accessIn") {
      const r = byName("result");
      if (!r) return violation("gate.signin-lifecycle", "accessIn", "missing result");
      if (plan.idpMode === "access") {
        return (
          differs("gate.signin-lifecycle", "accessIn.status", r.status, 302) ??
          differs("gate.signin-lifecycle", "accessIn.location", r.location, expected.expectedNext) ??
          differs("gate.signin-lifecycle", "accessIn.negOk", r.negOk, true, "accessIn failed negative guard") ??
          (r.cookies.length === 1 && !r.cookies[0].cleared
            ? pass
            : violation("gate.signin-lifecycle", "accessIn.cookies", "expected member cookie"))
        );
      }
      return pass;
    }
    if (plan.scenario === "signOutFull" || plan.scenario === "signOutAcceptFrame" || plan.scenario === "signOutAcceptFrameNoMember") {
      const out = byName("afterOut");
      if (!out?.ok) return violation("gate.signin-lifecycle", "afterOut", "after('out') must succeed on shell");
      const clearedNames = out.cookies.filter((c: any) => c.cleared).map((c: any) => c.name);
      if (!clearedNames.includes(cookieNameOf(cfg, "erga")) || !clearedNames.includes(shellMemberNameOf(cfg)))
        return violation("gate.signin-lifecycle", "afterOut.cookies", "after('out') must clear shell and member cookies");
      const end = byName("afterEnd");
      if (plan.idpMode === "singleWithEnd" && (!end?.triggered || end.status !== 302))
        return violation("gate.signin-lifecycle", "afterEnd", "expected 302 to IdP end");
      if (plan.idpMode !== "singleWithEnd" && end?.triggered)
        return violation("gate.signin-lifecycle", "afterEnd", "unexpected end redirect");
      return pass;
    }
    if (plan.idpMode === "access") return differs("gate.signin-lifecycle", "accessEdge", byName("accessEdge")?.status, 404) ?? pass;

    const si = byName("signIn");
    if (!si) return violation("gate.signin-lifecycle", "signIn", "missing signIn observation");
    if (plan.scenario === "unknownIdp") return differs("gate.signin-lifecycle", "unknownIdp", si.status, 404) ?? pass;
    if (plan.scenario === "framed") return differs("gate.signin-lifecycle", "framed", si.status, 401) ?? pass;
    if (si.status !== 302 || si.challengeMethod !== "S256")
      return violation("gate.signin-lifecycle", "signIn", "expected 302 with S256 PKCE");
    if (plan.idpMode === "multi" && plan.scenario === "happy" && si.moreParam !== "false")
      return violation("gate.signin-lifecycle", "signIn.more", "expected idp.more allow_signup=false");
    if (plan.scenario === "outPrompt" && si.prompt !== "select_account")
      return violation("gate.signin-lifecycle", "outPrompt", "OUT cookie must add prompt=select_account");
    const join = byName("joinInflight");
    if (plan.scenario === "joinInflight" && (!join?.sameState || !join?.sameChallenge))
      return violation("gate.signin-lifecycle", "joinInflight", "second tab must join in-flight state");

    const cb = byName("callback");
    if (!cb) return violation("gate.signin-lifecycle", "callback", "missing callback observation");
    if (plan.scenario === "badState") return differs("gate.signin-lifecycle", "badState", cb.status, 400) ?? pass;
    if (plan.scenario === "badStateSignedIn")
      return (
        differs("gate.signin-lifecycle", "badStateSignedIn.status", cb.status, 302) ??
        differs("gate.signin-lifecycle", "badStateSignedIn.loc", cb.locationPath, "/") ??
        pass
      );
    if (plan.scenario === "idpError" || plan.scenario === "missingCode") {
      return plan.withChooser
        ? (differs("gate.signin-lifecycle", "idpError.chooser", cb.status, 302) ??
            differs("gate.signin-lifecycle", "idpError.canceled", cb.canceled, true) ??
            pass)
        : (differs("gate.signin-lifecycle", "idpError.403", cb.status, 403) ?? pass);
    }
    if (cb.do !== "exchange" || !cb.pkceMatches)
      return violation("gate.signin-lifecycle", "exchange", "expected exchange with matching PKCE");
    const dnx =
      differs("gate.signin-lifecycle", "exchange.next", cb.next, expected.expectedNext) ??
      differs("gate.signin-lifecycle", "exchange.x", cb.x, expected.expectedX);
    if (dnx) return dnx;

    const done = byName("signedIn");
    if (!done) return violation("gate.signin-lifecycle", "signedIn", "missing signedIn observation");
    if (plan.scenario === "wrongIdp" || plan.scenario === "emptySub")
      return differs("gate.signin-lifecycle", "signedIn.badId", done.status, 400) ?? pass;
    if (plan.scenario === "deniedUser") return differs("gate.signin-lifecycle", "signedIn.denied", done.status, 403) ?? pass;
    return (
      differs("gate.signin-lifecycle", "signedIn.guards", done.signedInGuardsOk, true, "signedIn failed method/host/path/access guard") ??
      differs(
        "gate.signin-lifecycle",
        "signedIn.location",
        done.location,
        expected.expectedNext,
        "signedIn redirected to unsafe/wrong next"
      ) ??
      differs(
        "gate.signin-lifecycle",
        "postSignIn",
        byName("postSignIn")?.caller?.kind,
        "person",
        "signed-in cookies must authenticate on shell"
      ) ??
      pass
    );
  },
  differential: { against: ["real", "toy"] },
  calibrations: [
    {
      name: "catches unsafe open redirect in next",
      law: "gate.signin-lifecycle",
      history: "happy-oidc-flow",
      corrupt: (trace) => {
        const cb = trace.find((o) => o.checkpoint === "callback");
        if (cb) (cb.value as any).next = "https://evil.example.net/steal";
        return trace;
      },
    },
    {
      name: "catches signedIn accepting mismatched IdP",
      law: "gate.signin-lifecycle",
      history: "signedin-wrong-idp",
      corrupt: (trace) => {
        const s = trace.find((o) => o.checkpoint === "signedIn");
        if (s) (s.value as any).status = 302;
        return trace;
      },
    },
    {
      name: "catches after('out') failing to clear shell cookie",
      law: "gate.signin-lifecycle",
      history: "signout-tab-and-end",
      corrupt: (trace) => {
        const o = trace.find((o) => o.checkpoint === "afterOut");
        if (o) (o.value as any).cookies = [];
        return trace;
      },
    },
  ],
  determinism: true,
});

// ============================================================================
// Oracle 3: Content Access, Cross-Site Hand-off, and Cookie Security Attributes
// ============================================================================

const mkHandoff = (overrides: Partial<HandoffHistory>): HandoffHistory => ({
  https: true,
  open: false,
  topology: "cross",
  withTag: false,
  idpMode: "single",
  scenario: "fullHandoff",
  docLabel: "doc1",
  ...overrides,
});

defineOracle<HandoffHistory, HandoffHistory, { expectPartitioned: boolean; expectCsp: string }>({
  id: "gate.content-handoff-and-cookies",
  law: {
    id: "gate.content-handoff",
    statement:
      "Closed document hosts forward only verified non-denied members; cross-site hand-off binds gate-signed nonces to short-lived tickets, enforces frame-ancestors CSP and Partitioned HTTPS cookies, and stops loops cleanly.",
    authority: "gate/core.ts (content, vouch, accept) + gate/http.ts (cookie, hop, unsupported)",
  },
  arbitrary: Arbitrary.schema(HandoffHistorySchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      con(
        "full-cross-site-handoff-https",
        ["handoff-start-hop", "handoff-vouch-ticket", "handoff-accept-success", "content-member-forward"],
        () => mkHandoff({})
      ),
      con("open-mode-content-nobody", ["content-open-nobody"], () => mkHandoff({ open: true })),
      con("samesite-tab-and-framed", ["content-samesite-redirect"], () => mkHandoff({ topology: "same", docLabel: "alpha-2" })),
      con("samesite-framed-401", ["content-samesite-framed-401"], () => mkHandoff({ topology: "same", scenario: "framedSameSite" })),
      con("nonpage-content-401", ["content-nonpage-401"], () => mkHandoff({ scenario: "nonPageNoCookie" })),
      con("accept-dropped-nonce-unsupported", ["handoff-accept-unsupported"], () => mkHandoff({ scenario: "droppedNonceAtAccept" })),
      con("accept-forged-nonce-rejected", ["handoff-accept-bad-nonce"], () => mkHandoff({ scenario: "forgedNonceAtAccept" })),
      con("accept-denied-rejected", ["handoff-accept-denied"], () => mkHandoff({ scenario: "deniedAtAccept" })),
      con("vouch-denied-and-clears", ["vouch-denied"], () => mkHandoff({ scenario: "deniedAtVouch" })),
      con("content-denied-and-clears", ["content-member-denied"], () => mkHandoff({ scenario: "deniedAtContent" })),
      con("mark-loop-guard-401", ["handoff-mark-loop-guard"], () => mkHandoff({ scenario: "markLoopGuard" })),
      con("vouch-no-member-tab", ["vouch-no-member-tab"], () => mkHandoff({ scenario: "vouchNoMemberTab" })),
      con("vouch-no-member-tab-access", ["vouch-no-member-tab"], () => mkHandoff({ idpMode: "access", scenario: "vouchNoMemberTab" })),
      con("vouch-no-member-frame", ["vouch-no-member-frame"], () => mkHandoff({ scenario: "vouchNoMemberFrame" })),
      con("vouch-bad-params", ["vouch-bad-params"], () => mkHandoff({ scenario: "vouchBadNonce" })),
    ],
  },
  states: [
    "content-open-nobody",
    "content-member-forward",
    "content-member-denied",
    "content-nonpage-401",
    "content-samesite-framed-401",
    "content-samesite-redirect",
    "handoff-start-hop",
    "handoff-vouch-ticket",
    "handoff-accept-success",
    "handoff-accept-unsupported",
    "handoff-accept-bad-nonce",
    "handoff-accept-denied",
    "handoff-mark-loop-guard",
    "vouch-no-member-tab",
    "vouch-no-member-frame",
    "vouch-denied",
    "vouch-bad-params",
  ],
  targets: ENGINES.map(driveHandoff),
  model: (plan) => {
    const cfg = buildConfig(plan);
    return { expectPartitioned: cfg.https, expectCsp: `default-src 'none'; frame-ancestors ${schemeOf(cfg)}${cfg.shell}` };
  },
  check: (plan, trace, expected) => {
    const byName = (cp: string) => trace.find((o) => o.checkpoint === cp)?.value as Record<string, any> | undefined;
    if (plan.open) {
      const c = byName("content") ?? byName("step1");
      return c?.do === "forward" ? (differs("gate.content-handoff", "open.caller", c.caller?.kind, "none") ?? pass) : pass;
    }
    if (plan.scenario === "fullHandoff" && plan.topology === "cross") {
      const [s1, s2, s3, s4] = [byName("step1"), byName("step2"), byName("step3"), byName("step4")];
      if (!s1?.hasHop || !s2?.hasHop || !s3?.hasHop)
        return violation("gate.content-handoff", "hops", "cross-site hand-off must produce 3 hops");
      const dcsp = differs("gate.content-handoff", "step1.csp", s1.csp, expected.expectCsp, "hop CSP must lock frame-ancestors to shell");
      if (dcsp) return dcsp;
      for (const ck of [...(s1.cookies ?? []), ...(s3.cookies ?? [])]) {
        if (expected.expectPartitioned && (!ck.partitioned || ck.sameSite !== "None" || !ck.secure))
          return violation(
            "gate.content-handoff",
            "cookie.partitioned",
            "HTTPS cross-site cookie must be Secure; SameSite=None; Partitioned"
          );
        if (!expected.expectPartitioned && (ck.partitioned || ck.sameSite !== "Lax" || ck.secure))
          return violation("gate.content-handoff", "cookie.http", "HTTP cookie must be Lax without Secure/Partitioned");
      }
      return (
        differs("gate.content-handoff", "step4.caller", s4?.caller?.kind, "person", "completed hand-off must forward as person") ?? pass
      );
    }
    if (
      plan.topology === "cross" &&
      (plan.scenario === "forgedNonceAtAccept" ||
        plan.scenario === "expiredTicket" ||
        plan.scenario === "acceptBadBack" ||
        plan.scenario === "deniedAtAccept" ||
        plan.scenario === "droppedNonceAtAccept")
    )
      return (
        differs("gate.content-handoff", "step3.status", byName("step3")?.status, 400, "invalid accept request must return 400") ?? pass
      );
    if (plan.scenario === "deniedAtContent") {
      const c = byName("content");
      if (c?.status !== 401 || !c?.cookies?.every((x: any) => x.cleared) || !c?.cookies?.length)
        return violation("gate.content-handoff", "deniedAtContent", "denied member on content must return 401 and clear cookies");
    }
    if (plan.scenario === "dupCookieContent")
      return differs("gate.content-handoff", "dupCookieContent", byName("content")?.caller?.kind, "person") ?? pass;
    if (plan.scenario === "vouchNoMemberTab" && plan.topology === "cross") {
      const cfg = buildConfig(plan);
      const v = byName("vouch");
      return (
        differs("gate.content-handoff", "vouch.tab.status", v?.status, 302) ??
        differs("gate.content-handoff", "vouch.tab.next", v?.locationNext, `${schemeOf(cfg)}${plan.docLabel}.${cfg.content}/doc`) ??
        pass
      );
    }
    return pass;
  },
  differential: {
    against: ["real", "toy"],
    allow: (plan) =>
      plan.open && plan.topology === "cross" && plan.scenario.startsWith("vouch")
        ? "Finding 6: real exposes /_edge/vouch in open cross-site mode"
        : null,
  },
  calibrations: [
    {
      name: "catches missing Partitioned on HTTPS cross-site cookie",
      law: "gate.content-handoff",
      history: "full-cross-site-handoff-https",
      corrupt: (trace) => {
        const s3 = trace.find((o) => o.checkpoint === "step3");
        if (s3) (s3.value as any).cookies[0].partitioned = false;
        return trace;
      },
    },
    {
      name: "catches forged nonce accepted",
      law: "gate.content-handoff",
      history: "accept-forged-nonce-rejected",
      corrupt: (trace) => {
        const s3 = trace.find((o) => o.checkpoint === "step3");
        if (s3) (s3.value as any).status = 200;
        return trace;
      },
    },
    {
      name: "catches denied member not clearing cookies",
      law: "gate.content-handoff",
      history: "content-denied-and-clears",
      corrupt: (trace) => {
        const c = trace.find((o) => o.checkpoint === "content");
        if (c) (c.value as any).cookies = [];
        return trace;
      },
    },
  ],
  determinism: true,
});

// ============================================================================
// Oracle 4: OAuth Authorization Server, PKCE Grants, Refresh & Pasted Tokens
// ============================================================================

const mkOAuth = (overrides: Partial<OAuthHistory>): OAuthHistory => ({
  https: true,
  oauth: true,
  idpMode: "single",
  withCustomRedirect: false,
  scenario: "metaResource",
  redirectKind: "localhost",
  clientName: "",
  ...overrides,
});

defineOracle<OAuthHistory, OAuthHistory, { ergaOauth: boolean; redirAllowed: boolean }>({
  id: "gate.oauth-agents-and-grants",
  law: {
    id: "gate.oauth-grants",
    statement:
      "The MCP OAuth server exposes metadata/DCR/token endpoints only when enabled outside Access, binds authorization codes to PKCE S256 + client_id + redirect_uri, refuses agents on approval endpoints, and revokes denied grants immediately.",
    authority: "gate/agents.ts (agents, asked, register, token, metadata) + gate/core.ts (pass, after)",
  },
  arbitrary: Arbitrary.schema(OAuthHistorySchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      { name: "metadata-endpoints", bases: 1, enters: ["meta-resource"], build: () => mkOAuth({ clientName: "Claude Code (erga)" }) },
      con("metadata-disabled-when-oauth-off", [], () => mkOAuth({ oauth: false })),
      con("metadata-disabled-under-access", [], () => mkOAuth({ idpMode: "access" })),
      con("metadata-server", ["meta-server"], () => mkOAuth({ scenario: "metaServer" })),
      con("metadata-405", ["meta-405"], () => mkOAuth({ scenario: "metaBadMethod" })),
      {
        name: "register-ok",
        bases: 1,
        enters: ["register-ok"],
        build: () => mkOAuth({ scenario: "registerOk", redirectKind: "claude", clientName: "Claude Code (erga)" }),
      },
      con("register-options", ["register-options"], () => mkOAuth({ scenario: "registerOptions" })),
      con("register-get-405", [], () => mkOAuth({ scenario: "registerGet" })),
      con("register-bad-uri", ["register-bad-uri"], () => mkOAuth({ scenario: "registerBadUri" })),
      con("register-hash-uri", ["register-bad-uri"], () => mkOAuth({ scenario: "registerHashUri" })),
      con("register-bad-auth", ["register-bad-auth-method"], () => mkOAuth({ scenario: "registerBadAuth" })),
      con("register-bad-json", ["register-bad-auth-method"], () => mkOAuth({ scenario: "registerBadJson" })),
      con("register-needs-body", ["register-needs-body"], () => mkOAuth({ scenario: "registerNoBody" })),
      con(
        "authz-exchange-and-refresh",
        ["authorize-forward", "after-code-302", "token-code-ok", "agent-bearer-ok", "token-refresh-ok"],
        () => mkOAuth({ withCustomRedirect: true, scenario: "tokenRefreshOk", redirectKind: "custom" })
      ),
      con("authz-deny", ["authorize-forward", "after-deny-302"], () => mkOAuth({ scenario: "authzDeny" })),
      con("authz-bad-params", ["authorize-invalid-400"], () => mkOAuth({ scenario: "authzBadParams" })),
      con("authz-agent-blocked", ["authorize-agent-403"], () => mkOAuth({ scenario: "authzAgentBlocked" })),
      con("authz-method-405", ["authorize-method-405"], () => mkOAuth({ scenario: "authzBadMethod" })),
      con("authz-unauth-page-and-api", [], () => mkOAuth({ scenario: "authzUnauthPage" })),
      con("token-bad-pkce", ["token-code-bad-pkce"], () => mkOAuth({ scenario: "tokenWrongVerifier", redirectKind: "ipv4" })),
      con("token-unsupported-grant", ["token-unsupported-grant"], () => mkOAuth({ scenario: "tokenUnsupportedGrant" })),
      con("token-refresh-denied-and-bearer-revoked", ["token-denied-400", "agent-bearer-denied"], () =>
        mkOAuth({ scenario: "tokenRefreshDenied", redirectKind: "ipv6" })
      ),
      con("pasted-token-ok", ["after-token-ok"], () => mkOAuth({ scenario: "pastedTokenOk" })),
      con("pasted-token-agent-rejected", ["after-token-rejected"], () => mkOAuth({ scenario: "pastedTokenAgent" })),
      con("device-and-bridge-public", ["device-post-nobody", "bridge-public-get"], () =>
        mkOAuth({ scenario: "deviceAndBridge", redirectKind: "deviceDone" })
      ),
      con("device-and-bridge-oauth-off", [], () => mkOAuth({ oauth: false, scenario: "deviceAndBridge", redirectKind: "deviceDone" })),
    ],
  },
  states: [
    "meta-resource",
    "meta-server",
    "meta-405",
    "register-ok",
    "register-options",
    "register-bad-uri",
    "register-bad-auth-method",
    "register-needs-body",
    "authorize-forward",
    "authorize-invalid-400",
    "authorize-agent-403",
    "authorize-method-405",
    "after-code-302",
    "after-deny-302",
    "after-token-ok",
    "after-token-rejected",
    "token-code-ok",
    "token-code-bad-pkce",
    "token-refresh-ok",
    "token-unsupported-grant",
    "token-denied-400",
    "agent-bearer-ok",
    "agent-bearer-denied",
    "device-post-nobody",
    "bridge-public-get",
  ],
  targets: ENGINES.map(driveOAuth),
  model: (plan) => ({
    ergaOauth: plan.oauth && plan.idpMode !== "access",
    redirAllowed: plan.redirectKind !== "custom" || plan.withCustomRedirect,
  }),
  check: (plan, trace, expected) => {
    const byName = (cp: string) => trace.find((o) => o.checkpoint === cp)?.value as Record<string, any> | undefined;
    if (
      plan.scenario === "metaResource" ||
      plan.scenario === "metaResourceMcp" ||
      plan.scenario === "metaServer" ||
      plan.scenario === "metaBadMethod"
    ) {
      const m = byName("meta");
      if (!expected.ergaOauth) return differs("gate.oauth-grants", "meta.disabled", m?.status, 401) ?? pass;
      if (plan.scenario === "metaBadMethod") return differs("gate.oauth-grants", "meta.405", m?.status, 405) ?? pass;
      return (
        differs("gate.oauth-grants", "meta.200", m?.status, 200) ??
        differs("gate.oauth-grants", "meta.cache", m?.cache, "public, max-age=3600") ??
        differs("gate.oauth-grants", "meta.json", m?.hasJson, true) ??
        pass
      );
    }
    if (plan.scenario.startsWith("register")) {
      const reg = byName("register");
      if (!expected.ergaOauth) return differs("gate.oauth-grants", "register.disabled", reg?.status, 401) ?? pass;
      if (plan.scenario === "registerOptions") return differs("gate.oauth-grants", "register.options", reg?.status, 204) ?? pass;
      if (plan.scenario === "registerGet") return differs("gate.oauth-grants", "register.405", reg?.status, 405) ?? pass;
      if (plan.scenario === "registerNoBody") return differs("gate.oauth-grants", "register.body", reg?.do, "body") ?? pass;
      if (plan.scenario === "registerBadJson")
        return (
          differs("gate.oauth-grants", "register.400meta", reg?.status, 400) ??
          differs("gate.oauth-grants", "register.errMeta", reg?.error, "invalid_client_metadata") ??
          pass
        );
      if (plan.scenario === "registerBadUri" || plan.scenario === "registerHashUri" || !expected.redirAllowed)
        return (
          differs("gate.oauth-grants", "register.400uri", reg?.status, 400) ??
          differs("gate.oauth-grants", "register.errUri", reg?.error, "invalid_redirect_uri") ??
          pass
        );
      if (plan.scenario === "registerBadAuth")
        return (
          differs("gate.oauth-grants", "register.400meta", reg?.status, 400) ??
          differs("gate.oauth-grants", "register.errMeta", reg?.error, "invalid_client_metadata") ??
          pass
        );
      return (
        differs("gate.oauth-grants", "register.201", reg?.status, 201) ??
        differs("gate.oauth-grants", "register.cid", reg?.hasClientId, true) ??
        pass
      );
    }
    if (plan.scenario === "deviceAndBridge") {
      const p = byName("publicOauth");
      if (expected.ergaOauth)
        return (
          differs("gate.oauth-grants", "dev.post", p?.dev, "none") ??
          differs("gate.oauth-grants", "dev.get", p?.devGet, 401) ??
          differs("gate.oauth-grants", "poll.post", p?.poll, "none") ??
          differs("gate.oauth-grants", "bridge.get", p?.bridge, "none") ??
          differs("gate.oauth-grants", "llms.get", p?.llms, "none") ??
          differs("gate.oauth-grants", "llms.post", p?.llmsPost, 401) ??
          pass
        );
      return differs("gate.oauth-grants", "dev.off", p?.dev, 401) ?? differs("gate.oauth-grants", "bridge.off", p?.bridge, 401) ?? pass;
    }
    if (plan.scenario === "authzBadParams" && expected.ergaOauth)
      return differs("gate.oauth-grants", "authz.badParams", byName("authzEdge")?.status, 400) ?? pass;
    if (plan.scenario === "authzBadMethod" && expected.ergaOauth)
      return differs("gate.oauth-grants", "authz.badMethod", byName("authzEdge")?.status, 405) ?? pass;
    if (plan.scenario === "authzUnauthPage" && expected.ergaOauth)
      return differs("gate.oauth-grants", "authz.unauthPage", byName("authzEdge")?.status, 302) ?? pass;
    if (plan.scenario === "authzUnauthApi" && expected.ergaOauth)
      return differs("gate.oauth-grants", "authz.unauthApi", byName("authzEdge")?.status, 401) ?? pass;
    if (plan.scenario === "tokenOptions" && expected.ergaOauth)
      return differs("gate.oauth-grants", "token.options", byName("tokenEdge")?.status, 204) ?? pass;
    if (plan.scenario === "tokenNoBody" && expected.ergaOauth)
      return differs("gate.oauth-grants", "token.body", byName("tokenEdge")?.do, "body") ?? pass;
    if (plan.scenario === "tokenUnsupportedGrant" && expected.ergaOauth)
      return differs("gate.oauth-grants", "token.unsup", byName("tokenEdge")?.error, "unsupported_grant_type") ?? pass;
    if ((plan.scenario === "authzAndExchange" || plan.scenario === "tokenRefreshOk") && expected.ergaOauth && expected.redirAllowed) {
      const tk = byName("token");
      const use = byName("useBearer");
      if (tk?.status !== 200 || !tk?.expiresInValid)
        return violation("gate.oauth-grants", "token", "valid PKCE exchange must mint valid token");
      if (use?.do !== "forward" || use?.caller?.kind !== "agent" || use?.caller?.g !== "g42" || !use?.caller?.hasX)
        return violation("gate.oauth-grants", "useBearer", "minted access_token must authenticate as agent grant with exchange id");
      if (plan.scenario === "tokenRefreshOk" && (byName("refresh")?.status !== 200 || !byName("refresh")?.hasAccess))
        return violation("gate.oauth-grants", "refresh", "valid refresh_token must mint new access_token");
    }
    if (
      (plan.scenario === "tokenWrongVerifier" ||
        plan.scenario === "tokenWrongClient" ||
        plan.scenario === "tokenWrongRedirect" ||
        plan.scenario === "tokenExpiredCode") &&
      expected.ergaOauth &&
      expected.redirAllowed
    )
      return differs("gate.oauth-grants", "token.reject", byName("token")?.status, 400, "invalid code exchange must fail with 400") ?? pass;
    if (plan.scenario === "tokenRefreshDenied" && expected.ergaOauth && expected.redirAllowed) {
      const rev = byName("revokedBearer");
      return (
        differs("gate.oauth-grants", "refresh.denied", byName("refresh")?.status, 400) ??
        differs("gate.oauth-grants", "bearer.denied", rev?.status, 401) ??
        differs("gate.oauth-grants", "bearer.invalid", rev?.invalidToken, true) ??
        pass
      );
    }
    if (plan.scenario === "authzAgentBlocked" && expected.ergaOauth)
      return (
        differs("gate.oauth-grants", "agentBlocked", byName("authzEdge")?.status, 403, "agent must never access /oauth/authorize") ?? pass
      );
    if (
      plan.scenario === "pastedTokenAgent" ||
      plan.scenario === "pastedTokenCsrf" ||
      plan.scenario === "pastedTokenExpiredEnd" ||
      plan.scenario === "pastedTokenBadGrant"
    )
      return (
        differs("gate.oauth-grants", "pastedToken.reject", byName("pastedToken")?.minted, false, "disallowed pasted token must not mint") ??
        pass
      );
    if (plan.scenario === "pastedTokenOk" && plan.idpMode !== "access") {
      const pt = byName("pastedToken");
      if (!pt?.minted || !pt?.hasNoStore || pt?.bearerCaller?.kind !== "agent")
        return violation("gate.oauth-grants", "pastedToken.ok", "valid after('token') must mint working agent token with NO_STORE");
    }
    return pass;
  },
  differential: { against: ["real", "toy"] },
  calibrations: [
    {
      name: "catches wrong PKCE verifier accepted",
      law: "gate.oauth-grants",
      history: "token-bad-pkce",
      corrupt: (trace) => {
        const t = trace.find((o) => o.checkpoint === "token");
        if (t) (t.value as any).status = 200;
        return trace;
      },
    },
    {
      name: "catches agent allowed on /oauth/authorize",
      law: "gate.oauth-grants",
      history: "authz-agent-blocked",
      corrupt: (trace) => {
        const a = trace.find((o) => o.checkpoint === "authzEdge");
        if (a) (a.value as any).status = 200;
        return trace;
      },
    },
    {
      name: "catches pasted token minted for agent caller",
      law: "gate.oauth-grants",
      history: "pasted-token-agent-rejected",
      corrupt: (trace) => {
        const p = trace.find((o) => o.checkpoint === "pastedToken");
        if (p) (p.value as any).minted = true;
        return trace;
      },
    },
  ],
  determinism: true,
});

// ============================================================================
// Oracle 5: Wire Helpers, Crypto Seal/Open, Access Caller & OIDC Claim Checks
// ============================================================================

defineOracle<HelperHistory, HelperHistory, Record<string, unknown>>({
  id: "gate.wire-helpers-and-crypto-invariants",
  law: {
    id: "gate.wire-invariants",
    statement:
      "Front-key verification, HMAC seal/open, form/body limits, OIDC claim checks (iss, aud/azp, exp, nbf, email_verified), and Access caller capping enforce every boundary strictly.",
    authority: "gate/http.ts (same, front, seal, open, parseForm, typed, formOf, GATE_COOKIES) + gate/oidc.ts + gate/access.ts",
  },
  arbitrary: Arbitrary.schema(HelperHistorySchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "all-valid-boundaries",
        bases: 1,
        enters: ["front-ok", "seal-open-ok", "oidc-ok", "access-capped"],
        build: () => ({
          keyLen: 32,
          frontTamper: false,
          sealDeltaSec: 1,
          sealCorrupt: "none",
          contentType: "application/json",
          bodyOversized: false,
          oidcCase: "okMultiAud",
          accessCase: "personLongCap",
        }),
      },
      {
        name: "exact-expiry-and-oversized-seal",
        bases: 1,
        enters: ["front-reject", "seal-open-reject", "oidc-reject", "access-agent"],
        build: () => ({
          keyLen: 31,
          frontTamper: false,
          sealDeltaSec: 0,
          sealCorrupt: "none",
          contentType: "text/plain",
          bodyOversized: true,
          oidcCase: "multiAudNoAzp",
          accessCase: "agent",
        }),
      },
      {
        name: "oversized-valid-seal",
        bases: 1,
        enters: ["seal-open-reject"],
        build: () => ({
          keyLen: 32,
          frontTamper: false,
          sealDeltaSec: 60,
          sealCorrupt: "tooLong",
          contentType: "application/x-www-form-urlencoded; charset=utf-8",
          bodyOversized: false,
          oidcCase: "ok",
          accessCase: "person",
        }),
      },
    ],
  },
  states: ["front-ok", "front-reject", "seal-open-ok", "seal-open-reject", "oidc-ok", "oidc-reject", "access-capped", "access-agent"],
  targets: [realHelperTarget, toyHelperTarget],
  model: (plan) => {
    const oidcValid =
      plan.oidcCase === "ok" ||
      plan.oidcCase === "okMultiAud" ||
      plan.oidcCase === "nbfSkewOk" ||
      plan.oidcCase === "unverifiedEmail" ||
      plan.oidcCase === "verifiedStringTrue";
    return {
      front: plan.keyLen >= 32 && !plan.frontTamper,
      openOk: plan.sealCorrupt === "none" && plan.sealDeltaSec > 0,
      formOf: /^application\/(x-www-form-urlencoded|json)\b/i.test(plan.contentType) && !plan.bodyOversized ? 8192 : 0,
      oidc: oidcValid ? { sub: "u1", email: plan.oidcCase === "unverifiedEmail" ? "" : "u1@example.com" } : null,
      accessKind: plan.accessCase === "none" || plan.accessCase === "expired" ? "none" : plan.accessCase === "agent" ? "agent" : "person",
      accessCapped: plan.accessCase === "personLongCap",
    };
  },
  check: (_plan, trace, expected) => {
    const get = (cp: string) => trace.find((o) => o.checkpoint === cp)?.value;
    return (
      differs("gate.wire-invariants", "front", get("front"), expected.front, "front() key length or equality mismatch") ??
      differs("gate.wire-invariants", "openOk", get("openOk"), expected.openOk, "seal/open verification mismatch") ??
      differs("gate.wire-invariants", "form", get("form"), { a: "1 2", b: " ok", empty: "" }, "parseForm first-value-wins mismatch") ??
      differs("gate.wire-invariants", "formOf", get("formOf"), expected.formOf, "formOf/typed mismatch") ??
      differs("gate.wire-invariants", "clientLabel", get("clientLabel"), "Claude Code", "clientLabel mismatch") ??
      differs("gate.wire-invariants", "gateCookiesAccess", get("gateCookiesAccess"), true) ??
      differs("gate.wire-invariants", "gateCookiesOidc", get("gateCookiesOidc"), false) ??
      differs("gate.wire-invariants", "boundariesOk", get("boundariesOk"), true, "boundary/split-function check failed") ??
      differs("gate.wire-invariants", "oidc", get("oidc"), expected.oidc, "oidcExchange verification mismatch") ??
      differs(
        "gate.wire-invariants",
        "accessCaller",
        get("accessCaller"),
        { kind: expected.accessKind, capped: expected.accessCapped },
        "accessCaller mismatch"
      ) ??
      pass
    );
  },
  differential: { against: ["real", "toy"] },
  calibrations: [
    {
      name: "catches short front key accepted",
      law: "gate.wire-invariants",
      history: "exact-expiry-and-oversized-seal",
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "front" ? { checkpoint: o.checkpoint, value: true } : o)),
    },
    {
      name: "catches unverified OIDC email or multi-aud missing azp",
      law: "gate.wire-invariants",
      history: "exact-expiry-and-oversized-seal",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "oidc" ? { checkpoint: o.checkpoint, value: { sub: "u1", email: "u1@example.com" } } : o)),
    },
  ],
  determinism: true,
});
