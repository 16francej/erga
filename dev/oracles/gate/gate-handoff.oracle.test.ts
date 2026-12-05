// Dual-target Erga Oracle suite for Gate Content Hand-off, Cookies & Core Security Regressions.

import { Arbitrary, Schema } from "effect";
import { type Identity, parseForm } from "../../../gate/core.ts";
import { defineOracle, differs, type OracleTarget, pass, violation } from "../index.ts";
import {
  BASE_NOW_S,
  buildConfig,
  cookieNameOf,
  driveHandoff,
  ENGINES,
  type HandoffHistory,
  HandoffHistorySchema,
  schemeOf,
  shellMemberNameOf,
} from "./drivers-auth.ts";
import { BASE_NOW_MS, CookieJar, canonicalCaller, denyKeyOf, makeReq, parseSetCookie, parseUrlParts } from "./harness.ts";

const con = <H>(name: string, enters: readonly string[], build: () => H) => ({ name, bases: 1, enters, build });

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
  owns: ["gate/core.ts", "gate/http.ts"],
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
      return differs("gate.content-handoff", "step3.status", byName("step3")?.status, 400, "invalid accept must return 400") ?? pass;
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
  differential: { against: ["real", "toy"] },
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
// Oracle 4: Core & HTTP Security Regressions (dual-target real <-> toy)
// ============================================================================

const CoreRegressionSchema = Schema.Struct({
  https: Schema.Boolean,
  topology: Schema.Literals(["same", "cross"]),
  scenario: Schema.Literals([
    "staleMember",
    "malformedBearer",
    "sameSiteChooser",
    "embeddedDest",
    "longSub",
    "malformedDns",
    "afterEndNoStore",
    "fractionalMaxAge",
    "deniedCallback",
    "longNextRoundtrip",
    "twoTabXMix",
    "emptyOutArray",
    "parseFormProto",
  ]),
  variant: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })),
});
type CoreRegressionPlan = Schema.Schema.Type<typeof CoreRegressionSchema>;

const MALFORMED_BEARERS = ["Bearer", "Bearer ", "Bearer   ", "Bearer tok1 tok2", "bearer a b"] as const;
const EMBEDDED_DESTS = ["object", "embed", "fencedframe"] as const;
const BAD_DNS = ["", "a.", "-bad", "bad-", "a.b"] as const;
const PROTO_KEYS = ["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__"] as const;

defineOracle<CoreRegressionPlan, CoreRegressionPlan, { ok: true }>({
  id: "gate.core-security-regressions",
  owns: ["gate/core.ts", "gate/http.ts"],
  law: {
    id: "gate.core-regressions",
    statement:
      "Gate core & HTTP enforce stale member replacement, malformed Bearer rejection, same-site chooser routing, embedded framing guards, consistent sub truncation, RFC 1123 DNS labels, NO_STORE on after('end'), integer Max-Age, denied callback refusal, bounded next state round-trips, two-tab x-mode isolation, empty OUT array handling, and prototype-safe form parsing.",
    authority: "gate/core.ts & gate/http.ts (folded security & protocol regressions)",
  },
  arbitrary: Arbitrary.schema(CoreRegressionSchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      con("stale-member-replaced", ["staleMember"], () => ({ https: true, topology: "same", scenario: "staleMember", variant: 0 })),
      con("malformed-bearer-401", ["malformedBearer"], () => ({ https: true, topology: "cross", scenario: "malformedBearer", variant: 3 })),
      con("samesite-chooser-respected", ["sameSiteChooser"], () => ({
        https: true,
        topology: "same",
        scenario: "sameSiteChooser",
        variant: 0,
      })),
      con("embedded-dest-framed-401", ["embeddedDest"], () => ({ https: true, topology: "cross", scenario: "embeddedDest", variant: 0 })),
      con("long-sub-consistent", ["longSub"], () => ({ https: true, topology: "same", scenario: "longSub", variant: 2 })),
      con("malformed-dns-rejected", ["malformedDns"], () => ({ https: true, topology: "cross", scenario: "malformedDns", variant: 2 })),
      con("after-end-no-store", ["afterEndNoStore"], () => ({ https: true, topology: "cross", scenario: "afterEndNoStore", variant: 0 })),
      con("fractional-max-age-int", ["fractionalMaxAge"], () => ({
        https: true,
        topology: "cross",
        scenario: "fractionalMaxAge",
        variant: 0,
      })),
      con("denied-callback-401", ["deniedCallback"], () => ({ https: true, topology: "cross", scenario: "deniedCallback", variant: 0 })),
      con("long-next-roundtrips", ["longNextRoundtrip"], () => ({
        https: true,
        topology: "cross",
        scenario: "longNextRoundtrip",
        variant: 1,
      })),
      con("two-tab-x-isolated", ["twoTabXMix"], () => ({ https: true, topology: "cross", scenario: "twoTabXMix", variant: 0 })),
      con("empty-out-no-prompt", ["emptyOutArray"], () => ({ https: true, topology: "cross", scenario: "emptyOutArray", variant: 0 })),
      con("parse-form-proto-keys", ["parseFormProto"], () => ({ https: true, topology: "cross", scenario: "parseFormProto", variant: 1 })),
    ],
  },
  states: [
    "staleMember",
    "malformedBearer",
    "sameSiteChooser",
    "embeddedDest",
    "longSub",
    "malformedDns",
    "afterEndNoStore",
    "fractionalMaxAge",
    "deniedCallback",
    "longNextRoundtrip",
    "twoTabXMix",
    "emptyOutArray",
    "parseFormProto",
  ],
  targets: ENGINES.map(
    (engine): OracleTarget<CoreRegressionPlan> => ({
      name: engine.name,
      kind: engine.kind,
      async drive(plan, observe) {
        observe("reach", plan.scenario);
        const cfg = buildConfig({ https: plan.https, open: false, topology: plan.topology, idpMode: "single" });
        const shellCk = cookieNameOf(cfg, "erga");
        const stateCk = cookieNameOf(cfg, "signin");
        const outCk = cookieNameOf(cfg, "out");
        const sch = schemeOf(cfg);

        switch (plan.scenario) {
          case "staleMember": {
            const jar = new CookieJar();
            const idA: Identity = { p: "sso", sub: "alice", email: "a@example.com", name: "Alice" };
            const idB: Identity = { p: "sso", sub: "bob", email: "b@example.com", name: "Bob" };
            jar.apply(cfg.shell, await engine.signInCookies(BASE_NOW_MS, cfg, idA));
            const bCookies = await engine.signInCookies(BASE_NOW_MS + 1000, cfg, idB);
            jar.apply(cfg.shell, [bCookies[0]!]);
            const ans = await engine.gate(
              makeReq({
                host: cfg.shell,
                path: "/app",
                headers: { "sec-fetch-dest": "document" },
                cookies: jar.forHost(cfg.shell),
                now: BASE_NOW_MS + 2000,
                id: "stale-1",
              }),
              cfg,
              new Set()
            );
            if (ans.do === "forward") jar.apply(cfg.shell, ans.cookies);
            const smVals = jar.forHost(cfg.shell)[shellMemberNameOf(cfg)] ?? [];
            const opened = smVals[0] ? await engine.open<{ p: string; sub: string }>(cfg.key, "m", smVals[0], BASE_NOW_S + 2) : null;
            observe("ok", ans.do === "forward" && ans.cookies.length === 1 && opened?.sub === "bob");
            break;
          }
          case "malformedBearer": {
            const cfgOpen = buildConfig({ https: plan.https, open: plan.variant % 2 === 1, topology: plan.topology, idpMode: "single" });
            const sc = await engine.signInCookies(BASE_NOW_MS, cfgOpen, { p: "sso", sub: "alice", email: "a@example.com", name: "Alice" });
            const ans = await engine.gate(
              makeReq({
                host: cfgOpen.shell,
                path: "/api/docs",
                headers: { authorization: MALFORMED_BEARERS[plan.variant % MALFORMED_BEARERS.length]!, "sec-fetch-dest": "empty" },
                cookies: { [cookieNameOf(cfgOpen, "erga")]: [parseSetCookie(sc[0]!).value] },
                id: "mb-1",
              }),
              cfgOpen,
              new Set()
            );
            observe(
              "ok",
              ans.do === "respond" && ans.status === 401 && (ans.headers["www-authenticate"] ?? "").includes('error="invalid_token"')
            );
            break;
          }
          case "sameSiteChooser": {
            const cfgMulti = buildConfig({ https: plan.https, open: false, topology: "same", idpMode: "multi", withChooser: true });
            const r1 = await engine.gate(
              makeReq({ host: `doc1.${cfgMulti.content}`, path: "/page", headers: { "sec-fetch-dest": "document" }, id: "ssc-1" }),
              cfgMulti,
              new Set()
            );
            const path =
              r1.do === "respond" && r1.headers.location ? parseUrlParts(r1.headers.location, `${sch}${cfgMulti.shell}`).path : null;
            observe("ok", r1.do === "respond" && r1.status === 302 && path === "/auth/sign-in");
            break;
          }
          case "embeddedDest": {
            const dest = EMBEDDED_DESTS[plan.variant % EMBEDDED_DESTS.length]!;
            const headers = { "sec-fetch-dest": dest, "sec-fetch-mode": "navigate" };
            const reqs = [
              makeReq({ host: cfg.shell, path: "/app", headers, id: "e1" }),
              makeReq({ host: cfg.shell, path: "/_edge/sign-in", headers, id: "e2" }),
              makeReq({
                host: plan.topology === "same" ? `doc1.${cfg.content}` : `accept.${cfg.content}`,
                path: plan.topology === "same" ? "/doc" : "/_edge/sign-out",
                headers,
                id: "e3",
              }),
            ];
            const answers = await Promise.all(reqs.map((r) => engine.gate(r, cfg, new Set())));
            observe(
              "ok",
              answers.every((a) => a.do === "respond" && a.status === 401 && !a.headers.location)
            );
            break;
          }
          case "longSub": {
            const longSub = "u".repeat(205 + plan.variant * 10);
            const id: Identity = { p: "sso", sub: longSub, email: "u@example.com", name: "User" };
            const [sRaw, mRaw] = await engine.signInCookies(BASE_NOW_MS, cfg, id);
            const sClaims = await engine.open<{ p: string; sub: string }>(cfg.key, "s", parseSetCookie(sRaw!).value, BASE_NOW_S);
            const mClaims = await engine.open<{ p: string; sub: string }>(cfg.key, "m", parseSetCookie(mRaw!).value, BASE_NOW_S);
            const denied = new Set<string>(sClaims ? [denyKeyOf(sClaims.p, sClaims.sub)] : []);
            const contentAns = await engine.gate(
              makeReq({
                host: `doc1.${cfg.content}`,
                path: "/doc",
                headers: { "sec-fetch-dest": "document" },
                cookies: { member: [parseSetCookie(mRaw!).value] },
                id: "lsub-1",
              }),
              cfg,
              denied
            );
            observe(
              "ok",
              sClaims?.sub.length === 200 && mClaims?.sub === sClaims.sub && contentAns.do === "respond" && contentAns.status === 401
            );
            break;
          }
          case "malformedDns": {
            const badHost = `${BAD_DNS[plan.variant % BAD_DNS.length]!}.${cfg.content}`;
            const rHost = await engine.gate(
              makeReq({ host: badHost, path: "/doc", headers: { "sec-fetch-dest": "document" }, id: "dns-1" }),
              cfg,
              new Set()
            );
            const rNext = await engine.gate(
              makeReq({ host: cfg.shell, path: "/_edge/sign-in", query: { next: `${sch}${badHost}/doc` }, id: "dns-2" }),
              cfg,
              new Set()
            );
            const st =
              rNext.do === "respond" && rNext.cookies[0]
                ? await engine.open<{ x: string }>(cfg.key, "i", parseSetCookie(rNext.cookies[0]).value, BASE_NOW_S)
                : null;
            observe("ok", rHost.do === "respond" && rHost.status === 404 && st?.x === "/");
            break;
          }
          case "afterEndNoStore": {
            const cfgEnd = buildConfig({ https: plan.https, open: false, topology: plan.topology, idpMode: "singleWithEnd" });
            const res = await engine.after(makeReq({ host: cfgEnd.shell, path: "/auth/signed-out" }), cfgEnd, new Set(), "end", {
              kind: "none",
            });
            observe(
              "ok",
              res?.status === 302 && res.headers["cache-control"] === "no-store" && res.headers["referrer-policy"] === "no-referrer"
            );
            break;
          }
          case "fractionalMaxAge": {
            const cfgFrac = buildConfig({ https: plan.https, open: false, topology: plan.topology, idpMode: "single", hours: 0.001 });
            const cks = await engine.signInCookies(BASE_NOW_MS, cfgFrac, { p: "sso", sub: "alice", email: "a@example.com", name: "Alice" });
            const cfgAcc = buildConfig({ https: plan.https, open: false, topology: plan.topology, idpMode: "access" });
            const accAns = await engine.gate(
              makeReq({
                host: cfgAcc.shell,
                path: "/_edge/sign-in",
                access: { p: "access", sub: "alice", email: "a@example.com", name: "Alice", e: BASE_NOW_S + 10.5 },
                id: "fma-1",
              }),
              cfgAcc,
              new Set()
            );
            const allRaw = [...cks, ...(accAns.do === "respond" ? accAns.cookies : [])].map((c) => parseSetCookie(c).maxAgeRaw);
            observe("ok", allRaw.length === 3 && allRaw.every((v) => v !== null && /^\d+$/.test(v)));
            break;
          }
          case "deniedCallback": {
            const id: Identity = { p: "sso", sub: "removed", email: "r@example.com", name: "Removed" };
            const [sRaw] = await engine.signInCookies(BASE_NOW_MS, cfg, id);
            const ans = await engine.gate(
              makeReq({
                host: cfg.shell,
                path: "/_edge/callback",
                query: { code: "c", state: "missing" },
                cookies: { [shellCk]: [parseSetCookie(sRaw!).value] },
                id: "dcb-1",
              }),
              cfg,
              new Set([denyKeyOf(id.p, id.sub)])
            );
            const clearsShell =
              ans.do === "respond" && ans.cookies.some((c) => parseSetCookie(c).name === shellCk && parseSetCookie(c).maxAge === 0);
            observe("ok", ans.do === "respond" && ans.status === 401 && clearsShell);
            break;
          }
          case "longNextRoundtrip": {
            const longNext = `/${"a".repeat(2950 + plan.variant * 100)}`;
            const r1 = await engine.gate(
              makeReq({ host: cfg.shell, path: "/_edge/sign-in", query: { next: longNext }, id: "ln-1" }),
              cfg,
              new Set()
            );
            const stVal = r1.do === "respond" && r1.cookies[0] ? parseSetCookie(r1.cookies[0]).value : "";
            const stParam =
              r1.do === "respond" && r1.headers.location
                ? (parseUrlParts(r1.headers.location, `${sch}${cfg.shell}`).query.state ?? "")
                : "";
            const r2 = await engine.gate(
              makeReq({
                host: cfg.shell,
                path: "/_edge/callback",
                query: { code: "idp-code", state: stParam },
                cookies: stVal ? { [stateCk]: [stVal] } : {},
                id: "ln-2",
              }),
              cfg,
              new Set()
            );
            observe("ok", stVal.length <= 4096 && r2.do === "exchange" && r2.next === "/");
            break;
          }
          case "twoTabXMix": {
            const r1 = await engine.gate(
              makeReq({ host: cfg.shell, path: "/_edge/sign-in", query: { next: "/docs" }, id: "tt-1" }),
              cfg,
              new Set()
            );
            const st1Val = r1.do === "respond" && r1.cookies[0] ? parseSetCookie(r1.cookies[0]).value : "";
            const st1Param =
              r1.do === "respond" && r1.headers.location
                ? (parseUrlParts(r1.headers.location, `${sch}${cfg.shell}`).query.state ?? "")
                : "";
            const r2 = await engine.gate(
              makeReq({
                host: cfg.shell,
                path: "/_edge/sign-in",
                query: { next: "/settings", x: "pending" },
                cookies: { [stateCk]: [st1Val] },
                id: "tt-2",
              }),
              cfg,
              new Set()
            );
            const st2Val = r2.do === "respond" && r2.cookies[0] ? parseSetCookie(r2.cookies[0]).value : "";
            const st2Param =
              r2.do === "respond" && r2.headers.location
                ? (parseUrlParts(r2.headers.location, `${sch}${cfg.shell}`).query.state ?? "")
                : "";
            const cb1 = await engine.gate(
              makeReq({
                host: cfg.shell,
                path: "/_edge/callback",
                query: { code: "tab1", state: st1Param },
                cookies: { [stateCk]: [st2Val] },
                id: "tt-3",
              }),
              cfg,
              new Set()
            );
            observe("ok", st1Param !== st2Param && cb1.do === "respond" && cb1.status === 400);
            break;
          }
          case "emptyOutArray": {
            const r1 = await engine.gate(
              makeReq({ host: cfg.shell, path: "/_edge/sign-in", query: { next: "/docs" }, cookies: { [outCk]: [] }, id: "eo-1" }),
              cfg,
              new Set()
            );
            const prompt =
              r1.do === "respond" && r1.headers.location ? parseUrlParts(r1.headers.location, `${sch}${cfg.shell}`).query.prompt : null;
            observe("ok", r1.do === "respond" && r1.status === 302 && prompt == null);
            break;
          }
          case "parseFormProto": {
            const k = PROTO_KEYS[plan.variant % PROTO_KEYS.length]!;
            const out = parseForm(`${k}=payload&other=1`);
            observe("ok", Object.hasOwn(out, k) && out[k] === "payload" && out.other === "1");
            break;
          }
        }
        // Keep canonicalCaller imported for consistent trace helpers
        void canonicalCaller;
      },
    })
  ),
  model: () => ({ ok: true as const }),
  check: (plan, trace, expected) => {
    const ok = trace.find((o) => o.checkpoint === "ok")?.value;
    return differs("gate.core-regressions", plan.scenario, ok, expected.ok, `regression failed for ${plan.scenario}`) ?? pass;
  },
  differential: { against: ["real", "toy"] },
  calibrations: [
    {
      name: "catches stale member cookie regression",
      law: "gate.core-regressions",
      history: "stale-member-replaced",
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "ok" ? { checkpoint: o.checkpoint, value: false } : o)),
    },
    {
      name: "catches malformed Bearer regression",
      law: "gate.core-regressions",
      history: "malformed-bearer-401",
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "ok" ? { checkpoint: o.checkpoint, value: false } : o)),
    },
  ],
  determinism: true,
});
