// Executable bug-finding oracles for System 1: Gate & Sign-in (`gate/`).
// Every law below encodes an intended security/protocol invariant:
//   - `ORACLE_TARGET=toy bun test dev/oracles/gate/gate.findings.ts`  -> MUST PASS (100%)
//   - `ORACLE_TARGET=real bun test dev/oracles/gate/gate.findings.ts` -> MUST FAIL on unchanged `gate/` with shrunk counterexamples

import { Arbitrary, Schema } from "effect";
import type { Config, Identity } from "../../../gate/core.ts";
import { defineOracle, differs, type OracleTarget, pass } from "../index.ts";
import {
  BASE_NOW_MS,
  CookieJar,
  canonicalCaller,
  denyKeyOf,
  type GateEngine,
  makeReq,
  parseSetCookie,
  parseUrlParts,
  realEngine,
  TEST_KEY,
  toyEngine,
} from "./harness.ts";

const ENGINES: readonly GateEngine[] = [realEngine, toyEngine];
const BASE_NOW_S = Math.floor(BASE_NOW_MS / 1000);
const SHELL_HOST = "erga.example.com";
const SAME_CONTENT = "pages.erga.example.com";
const CROSS_CONTENT = "erga-docs.example.net";

function cfgOf(opts: {
  https: boolean;
  open?: boolean;
  topology?: "same" | "cross";
  multiIdp?: boolean;
  withChooser?: boolean;
  withEnd?: boolean;
  access?: boolean;
  hours?: number;
}): Config {
  const https = opts.https;
  const topology = opts.topology ?? "same";
  const idp: Config["idp"] = opts.access
    ? "access"
    : opts.multiIdp
      ? {
          google: { authorize: "https://idp.example.com/g/auth", client: "cg", scope: "openid email" },
          github: { authorize: "https://idp.example.com/gh/auth", client: "cgh", scope: "read:user" },
        }
      : {
          sso: {
            authorize: "https://idp.example.com/auth",
            client: "cid",
            scope: "openid email",
            ...(opts.withEnd ? { end: "https://idp.example.com/logout" } : {}),
          },
        };
  return {
    key: TEST_KEY,
    shell: https ? SHELL_HOST : `${SHELL_HOST}:3000`,
    content: topology === "same" ? (https ? SAME_CONTENT : `${SAME_CONTENT}:3000`) : https ? CROSS_CONTENT : `${CROSS_CONTENT}:3000`,
    https,
    open: opts.open ?? false,
    idp,
    ...(opts.withChooser ? { chooser: "/auth/sign-in" } : {}),
    oauth: true,
    ...(opts.hours !== undefined ? { hours: opts.hours } : {}),
  };
}

const schemeOf = (c: Config) => (c.https ? "https://" : "http://");
const shellCookieName = (c: Config) => `${c.https ? "__Host-" : ""}erga`;
const memberCookieName = () => "member";

// ============================================================================
// Finding 1: Multi-user stale member cookie (gate/core.ts:440-444 lacksMember)
// ============================================================================

const StaleMemberSchema = Schema.Struct({
  https: Schema.Boolean,
  topology: Schema.Literals(["same", "cross"]),
  userA: Schema.Literals(["alice", "u1"]),
  userB: Schema.Literals(["bob", "u2"]),
});
type StaleMemberPlan = Schema.Schema.Type<typeof StaleMemberSchema>;

defineOracle<StaleMemberPlan, StaleMemberPlan, { expectedSub: string }>({
  id: "finding.multi-user-stale-member-cookie",
  law: {
    id: "gate.member-matches-shell-principal",
    statement:
      "When user B visits a shell page while the browser holds user A's valid member cookie, gate() MUST overwrite the member cookie with user B's identity so user B never accesses documents as user A.",
    authority: "gate/core.ts:440-444 (lacksMember) & gate/core.ts:432-437 (memberFor)",
  },
  arbitrary: Arbitrary.schema(StaleMemberSchema),
  histories: { fixedSeeds: [0], runs: 15, random: false },
  targets: ENGINES.map(
    (engine): OracleTarget<StaleMemberPlan> => ({
      name: engine.name,
      kind: engine.kind,
      async drive(plan, observe) {
        const cfg = cfgOf({ https: plan.https, topology: plan.topology });
        const jar = new CookieJar();
        const denied = new Set<string>();
        const idA: Identity = { p: "sso", sub: plan.userA, email: `${plan.userA}@example.com`, name: plan.userA };
        const idB: Identity = { p: "sso", sub: plan.userB, email: `${plan.userB}@example.com`, name: plan.userB };

        // Browser originally signed in as A (gets A's shell + member cookies)
        jar.apply(cfg.shell, await engine.signInCookies(BASE_NOW_MS, cfg, idA));
        // Now browser carries B's shell cookie while A's member cookie remains in jar
        const bCookies = await engine.signInCookies(BASE_NOW_MS + 1000, cfg, idB);
        jar.apply(cfg.shell, [bCookies[0]!]);

        const pageReq = makeReq({
          host: cfg.shell,
          path: "/app",
          headers: { "sec-fetch-dest": "document" },
          cookies: jar.forHost(cfg.shell),
          now: BASE_NOW_MS + 2000,
          id: "stale-1",
        });
        const ans = await engine.gate(pageReq, cfg, denied);
        if (ans.do === "forward") jar.apply(cfg.shell, ans.cookies);

        // Inspect who the shell member cookie names after the shell page load
        const smName = plan.topology === "same" ? memberCookieName() : `${cfg.https ? "__Host-" : ""}vouch`;
        const smVals = jar.forHost(cfg.shell)[smName] ?? [];
        const opened = smVals[0] ? await engine.open<{ p: string; sub: string }>(cfg.key, "m", smVals[0], BASE_NOW_S + 2) : null;
        observe("afterShellPage", {
          refreshed: ans.do === "forward" && ans.cookies.length > 0,
          memberSub: opened?.sub ?? null,
        });
      },
    })
  ),
  model: (plan) => ({ expectedSub: plan.userB }),
  check: (_plan, trace, expected) => {
    const obs = trace.find((o) => o.checkpoint === "afterShellPage")?.value as Record<string, any> | undefined;
    return (
      differs(
        "gate.member-matches-shell-principal",
        "memberSub",
        obs?.memberSub,
        expected.expectedSub,
        "stale member cookie kept previous user's identity instead of replacing with active shell user"
      ) ??
      differs(
        "gate.member-matches-shell-principal",
        "refreshed",
        obs?.refreshed,
        true,
        "gate() failed to emit a replacement member cookie"
      ) ??
      pass
    );
  },
  determinism: false,
});

// ============================================================================
// Finding 2: Malformed Authorization: Bearer falls back to cookie/nobody (gate/core.ts:467-481)
// ============================================================================

const MalformedBearerSchema = Schema.Struct({
  open: Schema.Boolean,
  authHeader: Schema.Literals(["Bearer", "Bearer ", "Bearer   ", "Bearer tok1 tok2", "bearer a b"]),
});
type MalformedBearerPlan = Schema.Schema.Type<typeof MalformedBearerSchema>;

defineOracle<MalformedBearerPlan, MalformedBearerPlan, { expectedStatus: 401 }>({
  id: "finding.malformed-bearer-fallback",
  law: {
    id: "gate.malformed-bearer-rejected",
    statement:
      "A request presenting a malformed Authorization: Bearer header alongside a valid shell cookie MUST be rejected with 401 invalid_token and MUST NEVER silently fall back to the shell cookie.",
    authority: "gate/core.ts:467-481 (callerOf) & gate/core.ts:398-401 (pass)",
  },
  arbitrary: Arbitrary.schema(MalformedBearerSchema),
  histories: { fixedSeeds: [0], runs: 15, random: false },
  targets: ENGINES.map(
    (engine): OracleTarget<MalformedBearerPlan> => ({
      name: engine.name,
      kind: engine.kind,
      async drive(plan, observe) {
        const cfg = cfgOf({ https: true, open: plan.open });
        const sc = await engine.signInCookies(BASE_NOW_MS, cfg, { p: "sso", sub: "alice", email: "a@example.com", name: "Alice" });
        const cookies: Record<string, string[]> = { [shellCookieName(cfg)]: [parseSetCookie(sc[0]!).value] };
        const req = makeReq({
          host: cfg.shell,
          path: "/api/docs",
          headers: { authorization: plan.authHeader, "sec-fetch-dest": "empty" },
          cookies,
          id: "mb-1",
        });
        const ans = await engine.gate(req, cfg, new Set());
        observe("response", {
          do: ans.do,
          status: ans.do === "respond" ? ans.status : null,
          invalidToken: ans.do === "respond" ? (ans.headers["www-authenticate"] ?? "").includes('error="invalid_token"') : false,
          caller: ans.do === "forward" ? canonicalCaller(ans.caller) : null,
        });
      },
    })
  ),
  model: () => ({ expectedStatus: 401 as const }),
  check: (_plan, trace, expected) => {
    const r = trace.find((o) => o.checkpoint === "response")?.value as Record<string, any> | undefined;
    return (
      differs("gate.malformed-bearer-rejected", "do", r?.do, "respond", "malformed Bearer fell back to forwarding") ??
      differs("gate.malformed-bearer-rejected", "status", r?.status, expected.expectedStatus) ??
      differs("gate.malformed-bearer-rejected", "invalidToken", r?.invalidToken, true, 'expected error="invalid_token"') ??
      pass
    );
  },
  determinism: false,
});

// ============================================================================
// Finding 3: Same-site content() ignores c.chooser -> 404 on multi-IdP (gate/core.ts:533, 580-585)
// ============================================================================

const SameSiteChooserSchema = Schema.Struct({
  https: Schema.Boolean,
  docLabel: Schema.Literals(["doc1", "notes"]),
  docPath: Schema.Literals(["/", "/page"]),
});
type SameSiteChooserPlan = Schema.Schema.Type<typeof SameSiteChooserSchema>;

defineOracle<SameSiteChooserPlan, SameSiteChooserPlan, { chooser: string }>({
  id: "finding.samesite-chooser-404",
  law: {
    id: "gate.samesite-respects-chooser",
    statement:
      "When sameSite(c) is true and c.chooser is set on a multi-IdP deployment, an unauthenticated tab visiting a document host MUST redirect to c.chooser rather than /_edge/sign-in (which 404s without ?idp=).",
    authority: "gate/core.ts:533 (content) & gate/core.ts:459 (toSignIn) & gate/core.ts:580-585 (signIn)",
  },
  arbitrary: Arbitrary.schema(SameSiteChooserSchema),
  histories: { fixedSeeds: [0], runs: 15, random: false },
  targets: ENGINES.map(
    (engine): OracleTarget<SameSiteChooserPlan> => ({
      name: engine.name,
      kind: engine.kind,
      async drive(plan, observe) {
        const cfg = cfgOf({ https: plan.https, topology: "same", multiIdp: true, withChooser: true });
        const docHost = `${plan.docLabel}.${cfg.content}`;
        const r1 = await engine.gate(
          makeReq({ host: docHost, path: plan.docPath, headers: { "sec-fetch-dest": "document" }, id: "ss-c1" }),
          cfg,
          new Set()
        );
        let followStatus: number | null = null;
        let redirectPath: string | null = null;
        if (r1.do === "respond" && r1.headers.location) {
          const u = parseUrlParts(r1.headers.location, `${schemeOf(cfg)}${cfg.shell}`);
          redirectPath = u.path;
          if (u.path.startsWith("/_edge/")) {
            const r2 = await engine.gate(makeReq({ host: u.host, path: u.path, query: u.query, id: "ss-c2" }), cfg, new Set());
            followStatus = r2.do === "respond" ? r2.status : 200;
          }
        }
        observe("redirect", { status: r1.do === "respond" ? r1.status : null, redirectPath, followStatus });
      },
    })
  ),
  model: () => ({ chooser: "/auth/sign-in" }),
  check: (_plan, trace, expected) => {
    const r = trace.find((o) => o.checkpoint === "redirect")?.value as Record<string, any> | undefined;
    return (
      differs(
        "gate.samesite-respects-chooser",
        "redirectPath",
        r?.redirectPath,
        expected.chooser,
        "same-site content() bypassed c.chooser and sent user to /_edge/sign-in (404 on multi-IdP)"
      ) ?? pass
    );
  },
  determinism: false,
});

// ============================================================================
// Finding 4: Non-iframe embedded destinations (object/embed/fencedframe) bypass framed() (gate/http.ts:228-231)
// ============================================================================

const EmbeddedDestSchema = Schema.Struct({
  dest: Schema.Literals(["object", "embed", "fencedframe"]),
  surface: Schema.Literals(["shellPass", "edgeSignIn", "sameSiteContent", "acceptSignOut"]),
});
type EmbeddedDestPlan = Schema.Schema.Type<typeof EmbeddedDestSchema>;

defineOracle<EmbeddedDestPlan, EmbeddedDestPlan, { expectedStatus: 401 }>({
  id: "finding.non-iframe-embedded-framed-bypass",
  law: {
    id: "gate.embedded-destinations-framed",
    statement:
      "Embedded navigation destinations (object, embed, fencedframe) MUST be treated as framed: never redirected to sign-in, IdP, or unauthenticated tab sign-out.",
    authority: "gate/http.ts:228-231 (framed) & gate/core.ts:88-92 (Framing invariant)",
  },
  arbitrary: Arbitrary.schema(EmbeddedDestSchema),
  histories: { fixedSeeds: [0], runs: 20, random: false },
  targets: ENGINES.map(
    (engine): OracleTarget<EmbeddedDestPlan> => ({
      name: engine.name,
      kind: engine.kind,
      async drive(plan, observe) {
        const cfg = cfgOf({ https: true, topology: plan.surface === "sameSiteContent" ? "same" : "cross" });
        const headers = { "sec-fetch-dest": plan.dest, "sec-fetch-mode": "navigate" };
        const req =
          plan.surface === "shellPass"
            ? makeReq({ host: cfg.shell, path: "/app", headers, id: "emb-1" })
            : plan.surface === "edgeSignIn"
              ? makeReq({ host: cfg.shell, path: "/_edge/sign-in", headers, id: "emb-2" })
              : plan.surface === "sameSiteContent"
                ? makeReq({ host: `doc1.${cfg.content}`, path: "/doc", headers, id: "emb-3" })
                : makeReq({ host: `accept.${cfg.content}`, path: "/_edge/sign-out", headers, id: "emb-4" });
        const ans = await engine.gate(req, cfg, new Set());
        observe("embedded", {
          do: ans.do,
          status: ans.do === "respond" ? ans.status : null,
          hasLocation: ans.do === "respond" ? !!ans.headers.location : false,
        });
      },
    })
  ),
  model: () => ({ expectedStatus: 401 as const }),
  check: (_plan, trace, expected) => {
    const r = trace.find((o) => o.checkpoint === "embedded")?.value as Record<string, any> | undefined;
    return (
      differs(
        "gate.embedded-destinations-framed",
        "status",
        r?.status,
        expected.expectedStatus,
        "embedded destination bypassed framed() and received a redirect"
      ) ??
      differs("gate.embedded-destinations-framed", "hasLocation", r?.hasLocation, false) ??
      pass
    );
  },
  determinism: false,
});

// ============================================================================
// Finding 5: Long id.sub (> 200 chars) mismatch between shell & member cookies (gate/core.ts:686-700)
// ============================================================================

const LongSubSchema = Schema.Struct({
  https: Schema.Boolean,
  topology: Schema.Literals(["same", "cross"]),
  extraChars: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })),
});
type LongSubPlan = Schema.Schema.Type<typeof LongSubSchema>;

defineOracle<LongSubPlan, LongSubPlan, { canonicalLen: 200 }>({
  id: "finding.long-sub-shell-member-mismatch",
  law: {
    id: "gate.consistent-sub-truncation",
    statement:
      "signInCookies() MUST seal the exact same (truncated) sub into both shell and member cookies so shell identity, content identity, and deny-list revocation always agree.",
    authority: "gate/core.ts:686-700 (signInCookies) & gate/core.ts:77-79 (Removal invariant)",
  },
  arbitrary: Arbitrary.schema(LongSubSchema),
  histories: { fixedSeeds: [0], runs: 15, random: false },
  targets: ENGINES.map(
    (engine): OracleTarget<LongSubPlan> => ({
      name: engine.name,
      kind: engine.kind,
      async drive(plan, observe) {
        const cfg = cfgOf({ https: plan.https, topology: plan.topology });
        const longSub = "u".repeat(200 + plan.extraChars);
        const id: Identity = { p: "sso", sub: longSub, email: "u@example.com", name: "User" };
        const [shellRaw, memberRaw] = await engine.signInCookies(BASE_NOW_MS, cfg, id);
        const shellVal = parseSetCookie(shellRaw!).value;
        const memberVal = parseSetCookie(memberRaw!).value;
        const sClaims = await engine.open<{ p: string; sub: string }>(cfg.key, "s", shellVal, BASE_NOW_S);
        const mClaims = await engine.open<{ p: string; sub: string }>(cfg.key, "m", memberVal, BASE_NOW_S);

        // Deny the canonical shell sub (what Erga sees in x-erga-caller) and check content access
        const denied = new Set<string>(sClaims ? [denyKeyOf(sClaims.p, sClaims.sub)] : []);
        const contentAns = await engine.gate(
          makeReq({
            host: `doc1.${cfg.content}`,
            path: "/doc",
            headers: { "sec-fetch-dest": "document" },
            cookies: { [memberCookieName()]: [memberVal] },
            id: "lsub-1",
          }),
          cfg,
          denied
        );
        observe("longSub", {
          shellSubLen: sClaims?.sub.length ?? null,
          memberSubLen: mClaims?.sub.length ?? null,
          subsMatch: sClaims?.sub === mClaims?.sub,
          contentDeniedStatus: contentAns.do === "respond" ? contentAns.status : null,
        });
      },
    })
  ),
  model: () => ({ canonicalLen: 200 as const }),
  check: (_plan, trace, expected) => {
    const r = trace.find((o) => o.checkpoint === "longSub")?.value as Record<string, any> | undefined;
    return (
      differs(
        "gate.consistent-sub-truncation",
        "subsMatch",
        r?.subsMatch,
        true,
        "shell cookie truncated sub to 200 chars while member cookie kept untruncated sub"
      ) ??
      differs("gate.consistent-sub-truncation", "memberSubLen", r?.memberSubLen, expected.canonicalLen) ??
      differs(
        "gate.consistent-sub-truncation",
        "contentDeniedStatus",
        r?.contentDeniedStatus,
        401,
        "denying the shell sub failed to revoke content access"
      ) ??
      pass
    );
  },
  determinism: false,
});

// ============================================================================
// Finding 6: Open-mode cross-site /_edge/vouch remains active (gate/core.ts:571, 705-717)
// ============================================================================

const OpenVouchSchema = Schema.Struct({
  https: Schema.Boolean,
  withMemberCookie: Schema.Boolean,
  docLabel: Schema.Literals(["doc1", "demo"]),
});
type OpenVouchPlan = Schema.Schema.Type<typeof OpenVouchSchema>;

defineOracle<OpenVouchPlan, OpenVouchPlan, { expectedStatus: 404 }>({
  id: "finding.open-cross-site-vouch",
  law: {
    id: "gate.open-mode-no-vouch",
    statement:
      "When c.open is true on a cross-site deployment, document hosts run no hand-off, so /_edge/vouch MUST NOT mint cross-site tickets or redirect unauthenticated tabs to sign-in with content next URLs.",
    authority: "gate/core.ts:513-515 (content open comment) & gate/core.ts:571 (edge VOUCH)",
  },
  arbitrary: Arbitrary.schema(OpenVouchSchema),
  histories: { fixedSeeds: [0], runs: 15, random: false },
  targets: ENGINES.map(
    (engine): OracleTarget<OpenVouchPlan> => ({
      name: engine.name,
      kind: engine.kind,
      async drive(plan, observe) {
        const cfg = cfgOf({ https: plan.https, open: true, topology: "cross" });
        const cookies: Record<string, string[]> = {};
        if (plan.withMemberCookie) {
          const [, memberRaw] = await engine.signInCookies(BASE_NOW_MS, cfg, {
            p: "sso",
            sub: "alice",
            email: "a@example.com",
            name: "Alice",
          });
          const p = parseSetCookie(memberRaw!);
          cookies[p.name] = [p.value];
        }
        const n = await engine.sha256("some-nonce");
        const back = `${schemeOf(cfg)}${plan.docLabel}.${cfg.content}/page`;
        const ans = await engine.gate(
          makeReq({
            host: cfg.shell,
            path: "/_edge/vouch",
            query: { back, n },
            headers: { "sec-fetch-dest": "document" },
            cookies,
            id: "ov-1",
          }),
          cfg,
          new Set()
        );
        observe("vouch", { status: ans.do === "respond" ? ans.status : null });
      },
    })
  ),
  model: () => ({ expectedStatus: 404 as const }),
  check: (_plan, trace, expected) => {
    const r = trace.find((o) => o.checkpoint === "vouch")?.value as Record<string, any> | undefined;
    return (
      differs("gate.open-mode-no-vouch", "status", r?.status, expected.expectedStatus, "/_edge/vouch remained active in open mode") ?? pass
    );
  },
  determinism: false,
});

// ============================================================================
// Finding 7: Malformed DNS labels accepted by isContent / onContent (gate/http.ts:81, 154-157)
// ============================================================================

const MalformedDnsSchema = Schema.Struct({
  https: Schema.Boolean,
  badPrefix: Schema.Literals(["", "a.", "-bad", "bad-", "a.b"]),
  surface: Schema.Literals(["passHost", "signInNext"]),
});
type MalformedDnsPlan = Schema.Schema.Type<typeof MalformedDnsSchema>;

defineOracle<MalformedDnsPlan, MalformedDnsPlan, Record<string, unknown>>({
  id: "finding.malformed-dns-labels-content",
  law: {
    id: "gate.valid-dns-content-labels",
    statement:
      "Only valid single-label RFC 1123 hostnames (<label>.<content>) may be treated as content hosts by pass() or accepted as content redirect URLs by nextOf()/onContent().",
    authority: "gate/http.ts:81 (isContent) & gate/http.ts:154-157 (onContent) & gate/core.ts:182",
  },
  arbitrary: Arbitrary.schema(MalformedDnsSchema),
  histories: { fixedSeeds: [0], runs: 20, random: false },
  targets: ENGINES.map(
    (engine): OracleTarget<MalformedDnsPlan> => ({
      name: engine.name,
      kind: engine.kind,
      async drive(plan, observe) {
        const cfg = cfgOf({ https: plan.https, open: false, topology: "cross" });
        const badHost = `${plan.badPrefix}.${cfg.content}`;
        if (plan.surface === "passHost") {
          const ans = await engine.gate(
            makeReq({ host: badHost, path: "/doc", headers: { "sec-fetch-dest": "document" }, id: "dns-1" }),
            cfg,
            new Set()
          );
          observe("dns", { status: ans.do === "respond" ? ans.status : null });
        } else {
          const badUrl = `${schemeOf(cfg)}${badHost}/doc`;
          const ans = await engine.gate(
            makeReq({ host: cfg.shell, path: "/_edge/sign-in", query: { next: badUrl }, id: "dns-2" }),
            cfg,
            new Set()
          );
          const stateCookie = ans.do === "respond" && ans.cookies[0] ? parseSetCookie(ans.cookies[0]).value : undefined;
          const st = await engine.open<{ x: string }>(cfg.key, "i", stateCookie, BASE_NOW_S);
          observe("dns", { sanitizedNext: st?.x ?? null });
        }
      },
    })
  ),
  model: (plan) => (plan.surface === "passHost" ? { status: 404 } : { sanitizedNext: "/" }),
  check: (plan, trace, expected) => {
    const r = trace.find((o) => o.checkpoint === "dns")?.value as Record<string, any> | undefined;
    if (plan.surface === "passHost") {
      return (
        differs(
          "gate.valid-dns-content-labels",
          "passHost.status",
          r?.status,
          expected.status,
          "malformed DNS content host was routed instead of 404"
        ) ?? pass
      );
    }
    return (
      differs(
        "gate.valid-dns-content-labels",
        "signInNext",
        r?.sanitizedNext,
        expected.sanitizedNext,
        "malformed DNS content URL passed onContent() instead of falling back to '/'"
      ) ?? pass
    );
  },
  determinism: false,
});

// ============================================================================
// Finding 8a: after("end") omits NO_STORE headers (gate/core.ts:799-810)
// ============================================================================

const AfterEndSchema = Schema.Struct({
  https: Schema.Boolean,
  topology: Schema.Literals(["same", "cross"]),
});
type AfterEndPlan = Schema.Schema.Type<typeof AfterEndSchema>;

defineOracle<AfterEndPlan, AfterEndPlan, { cacheControl: string; referrerPolicy: string }>({
  id: "finding.after-end-missing-no-store",
  law: {
    id: "gate.after-end-no-store",
    statement:
      "after('end') sign-out redirects MUST carry Cache-Control: no-store and Referrer-Policy: no-referrer like every other gate redirect.",
    authority: "gate/core.ts:799-810 (after 'end') vs gate/http.ts:162-177 (NO_STORE, to)",
  },
  arbitrary: Arbitrary.schema(AfterEndSchema),
  histories: { fixedSeeds: [0], runs: 10, random: false },
  targets: ENGINES.map(
    (engine): OracleTarget<AfterEndPlan> => ({
      name: engine.name,
      kind: engine.kind,
      async drive(plan, observe) {
        const cfg = cfgOf({ https: plan.https, topology: plan.topology, withEnd: true });
        const res = await engine.after(makeReq({ host: cfg.shell, path: "/auth/signed-out", method: "GET" }), cfg, new Set(), "end", {
          kind: "none",
        });
        observe("afterEnd", {
          status: res?.status ?? null,
          cacheControl: res?.headers["cache-control"] ?? null,
          referrerPolicy: res?.headers["referrer-policy"] ?? null,
        });
      },
    })
  ),
  model: () => ({ cacheControl: "no-store", referrerPolicy: "no-referrer" }),
  check: (_plan, trace, expected) => {
    const r = trace.find((o) => o.checkpoint === "afterEnd")?.value as Record<string, any> | undefined;
    return (
      differs(
        "gate.after-end-no-store",
        "cacheControl",
        r?.cacheControl,
        expected.cacheControl,
        "after('end') omitted Cache-Control: no-store"
      ) ??
      differs(
        "gate.after-end-no-store",
        "referrerPolicy",
        r?.referrerPolicy,
        expected.referrerPolicy,
        "after('end') omitted Referrer-Policy: no-referrer"
      ) ??
      pass
    );
  },
  determinism: false,
});

// ============================================================================
// Finding 8b: Fractional Max-Age in Set-Cookie (gate/http.ts:109)
// ============================================================================

const FractionalMaxAgeSchema = Schema.Struct({
  https: Schema.Boolean,
  source: Schema.Literals(["fractionalHours", "fractionalAccessExp"]),
});
type FractionalMaxAgePlan = Schema.Schema.Type<typeof FractionalMaxAgeSchema>;

defineOracle<FractionalMaxAgePlan, FractionalMaxAgePlan, { allIntegers: true }>({
  id: "finding.fractional-cookie-max-age",
  law: {
    id: "gate.integer-cookie-max-age",
    statement:
      "Every Set-Cookie emitted by the gate MUST format Max-Age as a non-negative integer (RFC 6265 §5.2.2), never a floating-point number.",
    authority: "gate/http.ts:109 (cookie) & RFC 6265 §5.2.2",
  },
  arbitrary: Arbitrary.schema(FractionalMaxAgeSchema),
  histories: { fixedSeeds: [0], runs: 10, random: false },
  targets: ENGINES.map(
    (engine): OracleTarget<FractionalMaxAgePlan> => ({
      name: engine.name,
      kind: engine.kind,
      async drive(plan, observe) {
        if (plan.source === "fractionalHours") {
          const cfg = cfgOf({ https: plan.https, hours: 0.001 }); // 3.6 seconds!
          const cookies = await engine.signInCookies(BASE_NOW_MS, cfg, { p: "sso", sub: "alice", email: "a@example.com", name: "Alice" });
          const maxAges = cookies.map((c) => parseSetCookie(c).maxAgeRaw);
          observe("maxAges", { maxAges, allIntegers: maxAges.every((v) => v !== null && /^\d+$/.test(v)) });
        } else {
          const cfg = cfgOf({ https: plan.https, access: true });
          const ans = await engine.gate(
            makeReq({
              host: cfg.shell,
              path: "/_edge/sign-in",
              access: { p: "access", sub: "alice", email: "a@example.com", name: "Alice", e: BASE_NOW_S + 10.5 },
              id: "fma-1",
            }),
            cfg,
            new Set()
          );
          const maxAges = ans.do === "respond" ? ans.cookies.map((c) => parseSetCookie(c).maxAgeRaw) : [];
          observe("maxAges", { maxAges, allIntegers: maxAges.length > 0 && maxAges.every((v) => v !== null && /^\d+$/.test(v)) });
        }
      },
    })
  ),
  model: () => ({ allIntegers: true as const }),
  check: (_plan, trace, expected) => {
    const r = trace.find((o) => o.checkpoint === "maxAges")?.value as Record<string, any> | undefined;
    return (
      differs(
        "gate.integer-cookie-max-age",
        "allIntegers",
        r?.allIntegers,
        expected.allIntegers,
        `cookie emitted non-integer Max-Age: ${JSON.stringify(r?.maxAges)}`
      ) ?? pass
    );
  },
  determinism: false,
});

// ============================================================================
// Finding 9 (NEW): callback() ignores deny list when falling back to shell cookie (gate/core.ts:640-641)
// ============================================================================

const DeniedCallbackSchema = Schema.Struct({
  https: Schema.Boolean,
  topology: Schema.Literals(["same", "cross"]),
});
type DeniedCallbackPlan = Schema.Schema.Type<typeof DeniedCallbackSchema>;

defineOracle<DeniedCallbackPlan, DeniedCallbackPlan, { expectedStatus: 401 }>({
  id: "finding.callback-expired-state-denied-user-redirect",
  law: {
    id: "gate.callback-checks-deny-list",
    statement:
      "When /_edge/callback has no matching state and reads the shell cookie, a removed (denied) user MUST receive 401 with cleared cookies rather than 302 /.",
    authority: "gate/core.ts:77-79 (Removal invariant) & gate/core.ts:636-642 (callback)",
  },
  arbitrary: Arbitrary.schema(DeniedCallbackSchema),
  histories: { fixedSeeds: [0], runs: 10, random: false },
  targets: ENGINES.map(
    (engine): OracleTarget<DeniedCallbackPlan> => ({
      name: engine.name,
      kind: engine.kind,
      async drive(plan, observe) {
        const cfg = cfgOf({ https: plan.https, topology: plan.topology });
        const id: Identity = { p: "sso", sub: "removed-user", email: "r@example.com", name: "Removed" };
        const [shellRaw] = await engine.signInCookies(BASE_NOW_MS, cfg, id);
        const denied = new Set<string>([denyKeyOf(id.p, id.sub)]);
        const ans = await engine.gate(
          makeReq({
            host: cfg.shell,
            path: "/_edge/callback",
            query: { code: "stale", state: "missing-state" },
            cookies: { [shellCookieName(cfg)]: [parseSetCookie(shellRaw!).value] },
            id: "dcb-1",
          }),
          cfg,
          denied
        );
        observe("callback", {
          status: ans.do === "respond" ? ans.status : null,
          location: ans.do === "respond" ? (ans.headers.location ?? null) : null,
          clearsShell:
            ans.do === "respond" &&
            ans.cookies.some((c) => {
              const p = parseSetCookie(c);
              return p.name === shellCookieName(cfg) && p.maxAge === 0;
            }),
        });
      },
    })
  ),
  model: () => ({ expectedStatus: 401 as const }),
  check: (_plan, trace, expected) => {
    const r = trace.find((o) => o.checkpoint === "callback")?.value as Record<string, any> | undefined;
    return (
      differs(
        "gate.callback-checks-deny-list",
        "status",
        r?.status,
        expected.expectedStatus,
        "callback() redirected denied user to / without checking Port.denied"
      ) ??
      differs(
        "gate.callback-checks-deny-list",
        "clearsShell",
        r?.clearsShell,
        true,
        "callback() did not clear denied user's shell cookie"
      ) ??
      pass
    );
  },
  determinism: false,
});
