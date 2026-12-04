// Intent machine for the gate (`gate/`), reconciled in Phase 4.
// Uses the exact `Row` shape from shared/machine.ts and the shared vocabulary from dev/machines/VOCABULARY.md.
// Every Phase 4 edit reflects a genuine architectural/goal correction (S1-S8); rows where the real code has a
// security or parity bug (F1-F12) were intentionally KEPT as the specification.
//
// =============================================================================
// DECLARED VOCABULARY ADDITIONS (extending dev/machines/VOCABULARY.md)
// =============================================================================
//
// 1. Setup (`for`) additions:
//    - `oauth`: boolean
//      Whether MCP's OAuth 2.1 authorization server (metadata, register, authorize, device, token) is enabled.
//    - `health`: boolean
//      Whether the gate opens `GET /api/health` as anonymous (true inside Worker; false on AWS CloudFront).
//
// 2. State (`at`) additions:
//    - `signIn`: "none" | "good" | "bad"
//      Whether the request carries a valid, unexpired `__Host-signin` cookie (10 min) holding OIDC `state`,
//      PKCE `code_verifier`, OIDC `nonce`, `idp`, and validated `next` path.
//    - `access`: "none" | "good" | "bad"
//      Cloudflare Access RS256 JWT assertion state as verified by the mount (`gate/access.ts`), kept distinct
//      from `person` (`__Host-erga`) to prevent OIDC/Access mix-up and stale-cookie bypass.
//
// 3. Event (`on`) additions:
//    - `route` kinds declared (paths in each):
//      * "health":      `/api/health` (deployer health report)
//      * "public":      `/llms.txt`, `/bridge/install.sh`, `/bridge/latest.json`, `/bridge/bridge.js` (agent bootstrap)
//      * "sign-in":     `/_edge/sign-in` (starts OIDC/OAuth sign-in)
//      * "callback":    `/_edge/callback` (OIDC/OAuth redirect callback)
//      * "sign-out":    `/_edge/sign-out` (on `accept` host: clears cross-site content `member` + `mark`)
//      * "vouch":       `/_edge/vouch` (on `shell` host in cross-site mode: mints 60s `ticket` for `member`)
//      * "accept":      `/_edge/accept` (on `accept` host in cross-site mode: redeems `ticket` against `nonce`)
//      * "edge-other":  any other `/_edge/*` path
//      * "metadata":    `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource`,
//                       `/.well-known/oauth-protected-resource/mcp`
//      * "register":    `/oauth/register` (RFC 7591 dynamic client registration)
//      * "authorize":   `/oauth/authorize` (OAuth 2.1 PKCE S256 approval, forwarded to Erga for `person`)
//      * "device":      `/oauth/device_authorization`, `/oauth/device_authorization/poll` (RFC 8628 headless start/poll)
//      * "device-page": `/oauth/device`, `/oauth/device/done` (RFC 8628 human browser approval & completion)
//      * "token":       `/oauth/token` (OAuth 2.1 token endpoint: `authorization_code`, `refresh_token`)
//      * "app":         all other application, document, API, and `/auth/logout` paths (`/*`)
//    - `method` addition:
//      * `"OPTIONS"` added alongside `"GET" | "HEAD" | "POST" | "OTHER"` for OAuth CORS preflight.
//    - `query` named kinds:
//      * "good":  valid query parameters for the route (e.g., known `idp`, valid `back` + `n`, valid `ticket`, valid `asked` OAuth params)
//      * "bad":   missing, expired, tampered, disallowed, or malformed query parameters
//      * "error": (on `callback`) IdP returned `?error=...` or omitted `code`
//    - `form` named kinds:
//      * "good":              valid JSON body for `register` (allowed redirect_uris, public client)
//      * "auth-code":         `token` POST with `grant_type=authorization_code`, valid signed `code`, matching client/redirect & PKCE S256
//      * "refresh":           `token` POST with `grant_type=refresh_token`, valid signed `refresh`, matching client
//      * "unsupported-grant": `token` POST with unsupported `grant_type` (`password`, `client_credentials`, etc.)
//      * "bad":               malformed body, wrong Content-Type, oversized body, bad signature, expired, PKCE/client/redirect mismatch
//    - `body`: "unread" | "read"
//      Whether the mount has read the POST body into the gate's form input (`x-erga-form` must NEVER be trusted from external clients).
//    - `idpResult`: "none" | "ok" | "error"
//      Outcome of the mount's OIDC code exchange (`exchange` -> `signedIn`): `"none"` before exchange, `"ok"` on verified identity, `"error"` on refusal/bad token.
//    - `after`: "none" | "code" | "deny" | "token" | "out" | "bad"
//      Response-phase ask from Erga (`x-erga-gate` header handled by `after()`): `"none"` on normal request phase;
//      `"code"`, `"deny"`, `"token"`, `"out"`, or `"bad"` on the response phase after forwarding to Erga.
//
// 4. Output (`to.sends`) additions:
//    - "client-id":   client registration identifier returned by `register` (RFC 7591)
//    - "nonce-hash":  SHA-256(nonce) sent in the hop URL from content to `shell/vouch`
//
// 5. Effect (`do.ask` and `do.goes`) additions:
//    - `ask`:  "read-body" | "exchange-oidc"
//    - `goes`: "idp" | "chooser" | "sign-in" | "return" | "vouch" | "accept" | "client" | "client-error"

import type { Row } from "../../../../../../shared/machine.ts";

export interface GateSetup {
  readonly open: boolean;
  readonly idp: "oidc" | "access";
  readonly site: "same" | "cross";
  readonly oauth: boolean;
  readonly health: boolean;
}

export interface GateState {
  readonly person: boolean;
  readonly member: boolean;
  readonly bearer: "none" | "good" | "bad";
  readonly denied: boolean;
  readonly nonce: "none" | "nonce" | "mark";
  readonly signIn: "none" | "good" | "bad";
  readonly access: "none" | "good" | "bad";
}

export type GateHost = "shell" | "content" | "accept" | "custom" | "other";
export type GateRoute =
  | "health"
  | "public"
  | "sign-in"
  | "callback"
  | "sign-out"
  | "vouch"
  | "accept"
  | "edge-other"
  | "metadata"
  | "register"
  | "authorize"
  | "device"
  | "device-page"
  | "token"
  | "app";
export type GateMethod = "GET" | "HEAD" | "POST" | "OPTIONS" | "OTHER";
export type GateQuery = "good" | "bad" | "error";
export type GateForm = "good" | "bad" | "auth-code" | "refresh" | "unsupported-grant";
export type GateBody = "unread" | "read";
export type GateIdpResult = "none" | "ok" | "error";
export type GateAfter = "none" | "code" | "deny" | "token" | "out" | "bad";

export interface GateEvent {
  readonly host: GateHost;
  readonly route: GateRoute;
  readonly method: GateMethod;
  readonly page: boolean;
  readonly query: GateQuery;
  readonly form: GateForm;
  readonly body: GateBody;
  readonly idpResult: GateIdpResult;
  readonly after: GateAfter;
}

export type GateCookie = "shell" | "member" | "sign-in" | "nonce" | "mark";
export type GateSent = "ticket" | "code" | "token" | "refresh" | "client-id" | "nonce-hash";

export interface GateTo {
  readonly sets?: readonly GateCookie[];
  readonly ends?: readonly GateCookie[];
  readonly sends?: readonly GateSent[];
}

export type GateActor = "person" | "agent" | "member" | "none";
export type GateGoes = "idp" | "chooser" | "sign-in" | "return" | "vouch" | "accept" | "client" | "client-error";
export type GateAsk = "read-body" | "exchange-oidc";

export type GateDo =
  | { readonly forward: GateActor }
  | { readonly status: number; readonly goes?: GateGoes; readonly says?: string }
  | { readonly ask: GateAsk };

export type GateRow = Row<GateState, GateEvent, GateTo, GateDo, GateSetup>;

export const GATE = [
  // ===========================================================================
  // 1. RESPONSE PHASE (`after`: Erga's `x-erga-gate` asks after forwarding)
  // ===========================================================================

  // Erga's answer on non-shell hosts (e.g., documents on content) may never ask the gate to sign or clear shell cookies.
  {
    id: "after.non-shell",
    on: { host: ["content", "accept", "custom", "other"], after: ["code", "deny", "token", "out", "bad"] },
    do: { status: 200, says: "ignore-ask" },
  },

  // Erga asks `out` on shell (sign-out or ended session): clear shell, member, and any pending sign-in cookies.
  {
    id: "after.out",
    on: { host: "shell", after: "out" },
    to: { ends: ["shell", "member", "sign-in"] },
    do: { status: 200, says: "signed-out" },
  },

  // Denied person may never have a code or token signed in `after`, even if Erga asked.
  {
    id: "after.denied",
    at: { denied: true },
    on: { host: "shell", after: ["code", "deny", "token"] },
    do: { status: 200, says: "ignore-ask" },
  },

  // An agent (Bearer token) or non-POST request may NEVER mint a code, deny redirect, or pasted token in `after`.
  {
    id: "after.agent-or-method",
    at: { bearer: ["good", "bad"] },
    on: { host: "shell", after: ["code", "deny", "token"] },
    do: { status: 200, says: "ignore-ask" },
  },

  // Only POST requests on shell may ask the gate to mint a code, deny redirect, or pasted token.
  {
    id: "after.non-post",
    on: { host: "shell", method: ["GET", "HEAD", "OPTIONS", "OTHER"], after: ["code", "deny", "token"] },
    do: { status: 200, says: "ignore-ask" },
  },

  // Person approved OAuth authorize (OIDC): mint 60s signed PKCE-bound `code` and redirect to validated `redirect_uri` with `iss`.
  {
    id: "after.code.oidc",
    for: { idp: "oidc", oauth: true },
    at: { person: true, denied: false, bearer: "none" },
    on: { host: "shell", route: "authorize", method: "POST", query: "good", after: "code" },
    to: { sends: ["code"] },
    do: { status: 302, goes: "client" },
  },

  // Person approved OAuth authorize (Access): identical 60s signed `code` issuance (IdP parity).
  {
    id: "after.code.access",
    for: { idp: "access", oauth: true },
    at: { access: "good", denied: false, bearer: "none" },
    on: { host: "shell", route: "authorize", method: "POST", query: "good", after: "code" },
    to: { sends: ["code"] },
    do: { status: 302, goes: "client" },
  },

  // Person declined OAuth authorize (OIDC): redirect `error=access_denied` back to validated `redirect_uri`.
  {
    id: "after.deny.oidc",
    for: { idp: "oidc", oauth: true },
    at: { person: true, denied: false, bearer: "none" },
    on: { host: "shell", route: "authorize", method: "POST", query: "good", after: "deny" },
    do: { status: 302, goes: "client-error", says: "access-denied" },
  },

  // Person declined OAuth authorize (Access): identical decline redirect (IdP parity).
  {
    id: "after.deny.access",
    for: { idp: "access", oauth: true },
    at: { access: "good", denied: false, bearer: "none" },
    on: { host: "shell", route: "authorize", method: "POST", query: "good", after: "deny" },
    do: { status: 302, goes: "client-error", says: "access-denied" },
  },

  // Person minted a pasted agent token on shell Settings page (OIDC): sign agent token into `x-erga-token`.
  {
    id: "after.token.oidc",
    for: { idp: "oidc" },
    at: { person: true, denied: false, bearer: "none" },
    on: { host: "shell", method: "POST", after: "token" },
    when: "grant ID is valid base64url and requested expiry is in the future",
    to: { sends: ["token"] },
    do: { status: 200, says: "pasted-token" },
  },

  // Person minted a pasted agent token on shell Settings page (Access): identical signing (IdP parity).
  {
    id: "after.token.access",
    for: { idp: "access" },
    at: { access: "good", denied: false, bearer: "none" },
    on: { host: "shell", method: "POST", after: "token" },
    when: "grant ID is valid base64url and requested expiry is in the future",
    to: { sends: ["token"] },
    do: { status: 200, says: "pasted-token" },
  },

  // Any other response-phase ask (unauthenticated, wrong route, bad grant/expiry, oauth off, unknown verb) is ignored safely.
  {
    id: "after.ignore",
    on: { host: "shell", after: ["code", "deny", "token", "bad"] },
    do: { status: 200, says: "ignore-ask" },
  },

  // ===========================================================================
  // 2. REQUEST PHASE — HOST GUARDS, CUSTOM DOMAINS, EDGE PATH RESERVATION
  // ===========================================================================

  // In members-only (SSO) deployments, reject unrecognized Host headers immediately to prevent host confusion.
  {
    id: "host.other.sso",
    for: { open: false },
    on: { host: "other", after: "none" },
    do: { status: 404, says: "unknown-host" },
  },

  // Gate-owned `/_edge/*` paths are reserved across all hosts; on custom or other hosts they never reach Erga.
  {
    id: "edge.foreign-host",
    on: { host: ["custom", "other"], route: ["sign-in", "callback", "sign-out", "vouch", "accept", "edge-other"], after: "none" },
    do: { status: 404, says: "not-found" },
  },

  // Published custom domains (and dynamic custom domains in open mode) always forward anonymously as nobody.
  {
    id: "custom.public",
    on: { host: "custom", after: "none" },
    do: { forward: "none" },
  },

  // In open mode, unknown hosts forward anonymously as nobody so Erga can serve dynamic custom domains stored in D1.
  {
    id: "host.other.open",
    for: { open: true },
    on: { host: "other", after: "none" },
    do: { forward: "none" },
  },

  // ===========================================================================
  // 3. REQUEST PHASE — ACCEPT HOST (`host: "accept"`, cross-site handoff & content sign-out)
  // ===========================================================================

  // Same-site deployments never expose the accept host (no cross-site handoff).
  {
    id: "accept.same.disabled",
    for: { site: "same" },
    on: { host: "accept", after: "none" },
    do: { status: 404, says: "not-found" },
  },

  // Accept host endpoints only allow GET navigations (non-GET returns 404).
  {
    id: "accept.non-get",
    for: { site: "cross" },
    on: { host: "accept", method: ["HEAD", "POST", "OPTIONS", "OTHER"], after: "none" },
    do: { status: 404, says: "not-found" },
  },

  // Refuse ticket redemption if the ticket's subject is on the deny list (Finding F1: ticket must carry sub and check denied).
  {
    id: "accept.ticket.denied",
    for: { site: "cross" },
    at: { denied: true },
    on: { host: "accept", route: "accept", method: "GET", after: "none" },
    to: { ends: ["nonce", "member"] },
    do: { status: 403, says: "denied" },
  },

  // Reject missing, expired, forged, or disallowed-`back` tickets on accept (Finding F4: `back` must be bound in ticket).
  {
    id: "accept.ticket.bad-query",
    for: { site: "cross" },
    on: { host: "accept", route: "accept", method: "GET", query: ["bad", "error"], after: "none" },
    do: { status: 400, says: "invalid-ticket" },
  },

  // Valid ticket but browser dropped the nonce cookie: show the unsupported-browser page (400), never loop.
  {
    id: "accept.ticket.no-nonce",
    for: { site: "cross" },
    at: { nonce: "none", denied: false },
    on: { host: "accept", route: "accept", method: "GET", query: "good", after: "none" },
    do: { status: 400, says: "unsupported-browser" },
  },

  // Redeem a valid ticket once: nonce must be gate-signed/isolated and match `t.n`, `back` must match ticket; sets `member` + `mark`, hops back.
  {
    id: "accept.ticket.ok",
    for: { site: "cross" },
    at: { nonce: "nonce", denied: false },
    on: { host: "accept", route: "accept", method: "GET", query: "good", after: "none" },
    when: "a gate-issued nonce cookie's SHA-256 equals ticket.n and ticket binds back",
    to: { ends: ["nonce"], sets: ["member", "mark"] },
    do: { status: 200, goes: "return", says: "hop" },
  },

  // Ticket did not match any gate-issued nonce cookie (e.g., stolen ticket, replayed after mark, or JS-tossed fake nonce: Finding F3).
  {
    id: "accept.ticket.mismatch",
    for: { site: "cross" },
    on: { host: "accept", route: "accept", method: "GET", query: "good", after: "none" },
    do: { status: 400, says: "invalid-ticket" },
  },

  // Cross-site content sign-out on accept host: requires a valid signed sign-out proof (query: "good") or same-origin shell trigger so a malicious document cannot wipe `member` via passive iframe (Finding F5).
  {
    id: "accept.signout.open",
    for: { open: true, site: "cross" },
    on: { host: "accept", route: "sign-out", method: "GET", query: "good", after: "none" },
    to: { ends: ["member", "nonce"] },
    do: { status: 200, says: "signed-out" },
  },

  // Members-only cross-site content sign-out on accept host: clears `member` and `mark` when signed-out proof and `member` are valid.
  {
    id: "accept.signout.sso.ok",
    for: { open: false, site: "cross" },
    at: { member: true },
    on: { host: "accept", route: "sign-out", method: "GET", query: "good", after: "none" },
    to: { ends: ["member", "nonce"] },
    do: { status: 200, says: "signed-out" },
  },

  // Reject cross-site content sign-out when unauthenticated or lacking a valid sign-out proof (blocks malicious-document Logout CSRF, Finding F5).
  {
    id: "accept.signout.reject",
    for: { site: "cross" },
    on: { host: "accept", route: "sign-out", method: "GET", after: "none" },
    do: { status: 401, says: "unauthorized" },
  },

  // No other route exists on the isolated accept host (no documents, no OAuth, no sign-in).
  {
    id: "accept.other",
    for: { site: "cross" },
    on: { host: "accept", after: "none" },
    do: { status: 404, says: "not-found" },
  },

  // ===========================================================================
  // 4. REQUEST PHASE — CONTENT HOST (`host: "content"`, untrusted document pages)
  // ===========================================================================

  // Gate-owned `/_edge/*` routes never run on document origins (return 404).
  {
    id: "content.edge.disabled",
    on: { host: "content", route: ["sign-in", "callback", "sign-out", "vouch", "accept", "edge-other"], after: "none" },
    do: { status: 404, says: "not-found" },
  },

  // Immediately reject a removed person's `member` cookie on content and clear it (Finding F1: `member` must carry sub and check `denied`).
  {
    id: "content.member.denied",
    for: { open: false },
    at: { member: true, denied: true },
    on: { host: "content", after: "none" },
    to: { ends: ["member"] },
    do: { status: 403, says: "denied" },
  },

  // Forward requests with a valid, non-denied `member` cookie strictly as `"member"` (never `"person"`, never leaking shell cookie).
  {
    id: "content.member.ok",
    at: { member: true, denied: false },
    on: { host: "content", after: "none" },
    do: { forward: "member" },
  },

  // In open mode, content without a `member` cookie (or with a denied cookie) forwards as anonymous `"none"`.
  {
    id: "content.open.none",
    for: { open: true },
    on: { host: "content", after: "none" },
    do: { forward: "none" },
  },

  // In same-site SSO mode, content without `member` returns 401 (no cross-site handoff; shell sets the domain cookie).
  {
    id: "content.same.unauth",
    for: { open: false, site: "same" },
    at: { member: false },
    on: { host: "content", after: "none" },
    do: { status: 401, says: "unauthorized" },
  },

  // In cross-site SSO mode, non-page requests (scripts, API, sockets, POST) without `member` cannot run the handoff and receive 401.
  {
    id: "content.cross.non-page",
    for: { open: false, site: "cross" },
    at: { member: false },
    on: { host: "content", page: false, after: "none" },
    do: { status: 401, says: "unauthorized" },
  },

  // Cross-site loop breaker: if a gate-signed `mark` cookie is present without `member`, stop with unsupported-browser page (401).
  {
    id: "content.cross.mark-loop",
    for: { open: false, site: "cross" },
    at: { member: false, nonce: "mark" },
    on: { host: "content", page: true, after: "none" },
    do: { status: 401, says: "unsupported-browser" },
  },

  // Start cross-site handoff: set a gate-signed `nonce` cookie (isolated from JS forgery: Finding F3) and hop to `shell/vouch` with `SHA-256(nonce)`.
  {
    id: "content.cross.handoff",
    for: { open: false, site: "cross" },
    at: { member: false, nonce: ["none", "nonce"] },
    on: { host: "content", page: true, after: "none" },
    to: { sets: ["nonce"], sends: ["nonce-hash"] },
    do: { status: 200, goes: "vouch", says: "hop" },
  },

  // ===========================================================================
  // 5. REQUEST PHASE — SHELL HOST: EDGE ENDPOINTS (`/_edge/*`)
  // ===========================================================================

  // Accept-host routes and unknown `/_edge/*` paths return 404 on shell.
  {
    id: "shell.edge.other",
    on: { host: "shell", route: ["accept", "sign-out", "edge-other"], after: "none" },
    do: { status: 404, says: "not-found" },
  },

  // Gate `/_edge/*` routes on shell accept GET only (non-GET returns 404).
  {
    id: "shell.edge.non-get",
    on: { host: "shell", route: ["sign-in", "callback", "vouch"], method: ["HEAD", "POST", "OPTIONS", "OTHER"], after: "none" },
    do: { status: 404, says: "not-found" },
  },

  // OIDC sign-in and callback are completely disabled behind Cloudflare Access (prevents IdP mix-up).
  {
    id: "shell.access.oidc-disabled",
    for: { idp: "access" },
    on: { host: "shell", route: ["sign-in", "callback"], method: "GET", after: "none" },
    do: { status: 404, says: "not-found" },
  },

  // Vouch is disabled in same-site mode (no cross-site handoff needed).
  {
    id: "shell.vouch.same-disabled",
    for: { site: "same" },
    on: { host: "shell", route: "vouch", method: "GET", after: "none" },
    do: { status: 404, says: "not-found" },
  },

  // Reject sign-in with an unknown/unconfigured `idp` name.
  {
    id: "oidc.signin.bad-idp",
    for: { idp: "oidc" },
    on: { host: "shell", route: "sign-in", method: "GET", query: ["bad", "error"], after: "none" },
    do: { status: 404, says: "unknown-idp" },
  },

  // Start OIDC/OAuth sign-in: mint `__Host-signin` (state, PKCE verifier, OIDC nonce, validated local next, idp) and redirect 302 to IdP.
  {
    id: "oidc.signin.start",
    for: { idp: "oidc" },
    on: { host: "shell", route: "sign-in", method: "GET", query: "good", after: "none" },
    to: { sets: ["sign-in"] },
    do: { status: 302, goes: "idp" },
  },

  // Reject OIDC callback when `__Host-signin` cookie is missing or bad; do NOT clear `sign-in` (prevents third-party login-cancellation DoS, S4).
  {
    id: "oidc.callback.no-cookie",
    for: { idp: "oidc" },
    at: { signIn: ["none", "bad"] },
    on: { host: "shell", route: "callback", method: "GET", after: "none" },
    do: { status: 400, says: "expired-sign-in" },
  },

  // Reject OIDC callback with bad query or wrong `iss` without clearing `sign-in` (blocks Login CSRF & IdP mix-up, S4 & F10).
  {
    id: "oidc.callback.bad-query",
    for: { idp: "oidc" },
    at: { signIn: "good" },
    on: { host: "shell", route: "callback", method: "GET", query: "bad", after: "none" },
    do: { status: 400, says: "expired-sign-in" },
  },

  // When query `state` matches `__Host-signin` and IdP returned `?error=` or no `code`, clear `sign-in` and return to chooser/home.
  {
    id: "oidc.callback.canceled",
    for: { idp: "oidc" },
    at: { signIn: "good" },
    on: { host: "shell", route: "callback", method: "GET", query: "error", after: "none" },
    when: "query state equals the __Host-signin cookie's state",
    to: { ends: ["sign-in"] },
    do: { status: 302, goes: "chooser" },
  },

  // If `?error=` arrived with a mismatched `state` (third-party DoS attempt), reject 400 without clearing `sign-in`.
  {
    id: "oidc.callback.canceled-mismatch",
    for: { idp: "oidc" },
    at: { signIn: "good" },
    on: { host: "shell", route: "callback", method: "GET", query: "error", after: "none" },
    do: { status: 400, says: "expired-sign-in" },
  },

  // Matched `state` (and `iss` if present) before exchange: ask the mount to trade `code` + PKCE `verifier` and check ID token + `nonce` (F10).
  {
    id: "oidc.callback.exchange",
    for: { idp: "oidc" },
    at: { signIn: "good" },
    on: { host: "shell", route: "callback", method: "GET", query: "good", idpResult: "none", after: "none" },
    when: "query state equals the __Host-signin cookie's state and iss (if present) matches the issuer",
    do: { ask: "exchange-oidc" },
  },

  // Query `state` or `iss` failed to match `__Host-signin`: reject 400 without clearing `sign-in` (Login CSRF & DoS protection).
  {
    id: "oidc.callback.state-mismatch",
    for: { idp: "oidc" },
    at: { signIn: "good" },
    on: { host: "shell", route: "callback", method: "GET", query: "good", idpResult: "none", after: "none" },
    do: { status: 400, says: "expired-sign-in" },
  },

  // Failed OIDC code exchange or invalid ID token/nonce: clear `sign-in` and reject 400 (Finding F10).
  {
    id: "oidc.callback.exchange-failed",
    for: { idp: "oidc" },
    at: { signIn: "good" },
    on: { host: "shell", route: "callback", method: "GET", query: "good", idpResult: "error", after: "none" },
    to: { ends: ["sign-in"] },
    do: { status: 400, says: "oidc-failed" },
  },

  // Refuse sign-in completion if the verified subject is on the deny list, and clear cookies (Finding F2).
  {
    id: "oidc.callback.denied",
    for: { idp: "oidc" },
    at: { signIn: "good", denied: true },
    on: { host: "shell", route: "callback", method: "GET", query: "good", idpResult: "ok", after: "none" },
    to: { ends: ["sign-in", "shell", "member"] },
    do: { status: 403, says: "denied" },
  },

  // Complete OIDC sign-in: consume `__Host-signin`, mint `__Host-erga` + `member` (`Domain=shell` if same-site, `__Host-member` if cross-site), redirect to validated local `next`.
  {
    id: "oidc.callback.ok",
    for: { idp: "oidc" },
    at: { signIn: "good", denied: false },
    on: { host: "shell", route: "callback", method: "GET", query: "good", idpResult: "ok", after: "none" },
    when: "exchanged identity's provider matches the __Host-signin cookie's provider and state matches",
    to: { ends: ["sign-in"], sets: ["shell", "member"] },
    do: { status: 302, goes: "return" },
  },

  // Reject callback completion if exchanged provider did not match `__Host-signin` (mix-up defense).
  {
    id: "oidc.callback.idp-mismatch",
    for: { idp: "oidc" },
    at: { signIn: "good", denied: false },
    on: { host: "shell", route: "callback", method: "GET", query: "good", idpResult: "ok", after: "none" },
    to: { ends: ["sign-in"] },
    do: { status: 400, says: "expired-sign-in" },
  },

  // Cross-site vouch: refuse a removed person's `__Host-member` cookie and clear it (Finding F1: `__Host-member` must check `denied`).
  {
    id: "vouch.denied",
    for: { site: "cross" },
    at: { member: true, denied: true },
    on: { host: "shell", route: "vouch", method: "GET", after: "none" },
    to: { ends: ["shell", "member"] },
    do: { status: 403, says: "denied" },
  },

  // Cross-site vouch with valid non-denied `__Host-member` and valid `back` + `n`: mint 60s signed `ticket` (binding `sub`, `n`, `back`, `m`) and hop to `accept`.
  {
    id: "vouch.ok",
    for: { site: "cross" },
    at: { member: true, denied: false },
    on: { host: "shell", route: "vouch", method: "GET", query: "good", after: "none" },
    to: { sends: ["ticket"] },
    do: { status: 200, goes: "accept", says: "hop" },
  },

  // Cross-site vouch with valid `__Host-member` but invalid `back` or `n`: reject 400 (blocks open redirect & ticket theft).
  {
    id: "vouch.bad-query",
    for: { site: "cross" },
    at: { member: true, denied: false },
    on: { host: "shell", route: "vouch", method: "GET", query: ["bad", "error"], after: "none" },
    do: { status: 400, says: "bad-vouch" },
  },

  // Cross-site vouch without `__Host-member` on a page request in OIDC mode: redirect to sign-in (revealing nothing of query params).
  {
    id: "vouch.unauth.oidc.page",
    for: { idp: "oidc", site: "cross" },
    at: { member: false },
    on: { host: "shell", route: "vouch", method: "GET", page: true, after: "none" },
    do: { status: 302, goes: "sign-in" },
  },

  // Cross-site vouch without `__Host-member` (non-page, or Access mode): fail closed with 401 (Bearer token never satisfies vouch).
  {
    id: "vouch.unauth",
    for: { site: "cross" },
    at: { member: false },
    on: { host: "shell", route: "vouch", method: "GET", after: "none" },
    do: { status: 401, says: "unauthorized" },
  },

  // ===========================================================================
  // 6. REQUEST PHASE — SHELL HOST: OAUTH 2.1 AGENTS ENDPOINTS (`oauth: true`)
  // ===========================================================================

  // Serve OAuth Authorization Server & Protected Resource metadata publicly on GET/HEAD (Finding F11: restrict methods).
  {
    id: "oauth.metadata.ok",
    for: { oauth: true },
    on: { host: "shell", route: "metadata", method: ["GET", "HEAD"], after: "none" },
    do: { status: 200, says: "metadata" },
  },

  // CORS preflight on OAuth metadata, register, and token endpoints.
  {
    id: "oauth.cors.options",
    for: { oauth: true },
    on: { host: "shell", route: ["metadata", "register", "token"], method: "OPTIONS", after: "none" },
    do: { status: 204, says: "cors" },
  },

  // Reject non-GET/HEAD/OPTIONS methods on OAuth metadata (Finding F11).
  {
    id: "oauth.metadata.method",
    for: { oauth: true },
    on: { host: "shell", route: "metadata", method: ["POST", "OTHER"], after: "none" },
    do: { status: 405, says: "method-not-allowed" },
  },

  // Dynamic client registration and token endpoint accept POST (and OPTIONS) only.
  {
    id: "oauth.post-only.method",
    for: { oauth: true },
    on: { host: "shell", route: ["register", "token"], method: ["GET", "HEAD", "OTHER"], after: "none" },
    do: { status: 405, says: "method-not-allowed" },
  },

  // Ask the mount to read the POST body for `/oauth/register` and `/oauth/token` (never trusting client-supplied `x-erga-form`, Finding F4).
  {
    id: "oauth.post.read-body",
    for: { oauth: true },
    on: { host: "shell", route: ["register", "token"], method: "POST", body: "unread", after: "none" },
    do: { ask: "read-body" },
  },

  // Register a public MCP client (RFC 7591) with allowlisted loopback or hosted-app redirect URIs.
  {
    id: "oauth.register.ok",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: "POST", body: "read", form: "good", after: "none" },
    to: { sends: ["client-id"] },
    do: { status: 201, says: "registered" },
  },

  // Reject malformed registration metadata, bad Content-Type, oversized body, or disallowed redirect URIs.
  {
    id: "oauth.register.bad",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: "POST", body: "read", after: "none" },
    do: { status: 400, says: "invalid-client-metadata" },
  },

  // Reject unsupported grant types (`password`, `client_credentials`, etc.) at `/oauth/token`.
  {
    id: "oauth.token.unsupported",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: "POST", body: "read", form: "unsupported-grant", after: "none" },
    do: { status: 400, says: "unsupported-grant-type" },
  },

  // Refuse token minting from an authorization code or refresh grant if the subject is on the deny list (Finding F9).
  {
    id: "oauth.token.denied",
    for: { oauth: true },
    at: { denied: true },
    on: { host: "shell", route: "token", method: "POST", body: "read", form: ["auth-code", "refresh"], after: "none" },
    do: { status: 400, says: "invalid-grant" },
  },

  // Exchange a valid 60s PKCE S256 authorization code (with exact client & redirect match) for 1h `token` + 30d `refresh` tagged with unique exchange ID `x`.
  {
    id: "oauth.token.code.ok",
    for: { oauth: true },
    at: { denied: false },
    on: { host: "shell", route: "token", method: "POST", body: "read", form: "auth-code", after: "none" },
    when: "SHA-256(code_verifier) equals code.ch and client_id and redirect_uri match code",
    to: { sends: ["token", "refresh"] },
    do: { status: 200, says: "tokens" },
  },

  // Refresh a valid, non-denied, client-bound refresh grant for a fresh 1h `token` + `refresh` (capped at grant end `u`).
  {
    id: "oauth.token.refresh.ok",
    for: { oauth: true },
    at: { denied: false },
    on: { host: "shell", route: "token", method: "POST", body: "read", form: "refresh", after: "none" },
    when: "client_id matches refresh grant's client_id and grant has not ended",
    to: { sends: ["token", "refresh"] },
    do: { status: 200, says: "tokens" },
  },

  // Reject any invalid, expired, PKCE-failed, wrong-Content-Type, oversized, wrong-kind, or mismatched-client token request.
  {
    id: "oauth.token.bad",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: "POST", body: "read", after: "none" },
    do: { status: 400, says: "invalid-grant" },
  },

  // ===========================================================================
  // 7. REQUEST PHASE — SHELL HOST: HEALTH, CALLER RESOLUTION, AUTHORIZE, DEVICE, PUBLIC & APP
  // ===========================================================================

  // Deployer health report (`GET /api/health` inside Worker): always forwards anonymously as nobody, ignoring any credentials.
  {
    id: "shell.health.get",
    for: { health: true },
    on: { host: "shell", route: "health", method: "GET", after: "none" },
    do: { forward: "none" },
  },

  // Reject invalid, expired, or wrong-kind Bearer tokens immediately with 401 `invalid_token`; NEVER fall back to cookies or anonymous.
  {
    id: "shell.bearer.bad",
    at: { bearer: "bad" },
    on: { host: "shell", after: "none" },
    do: { status: 401, says: "invalid-token" },
  },

  // Reject a removed person's valid Bearer token immediately (no fallback to person or anonymous).
  {
    id: "shell.bearer.denied",
    at: { bearer: "good", denied: true },
    on: { host: "shell", after: "none" },
    do: { status: 403, says: "denied" },
  },

  // Reject a removed person's OIDC shell cookie immediately and clear shell/member cookies (Finding F9).
  {
    id: "shell.person.oidc.denied",
    for: { idp: "oidc" },
    at: { person: true, denied: true, bearer: "none" },
    on: { host: "shell", after: "none" },
    to: { ends: ["shell", "member"] },
    do: { status: 403, says: "denied" },
  },

  // Reject a removed person's Cloudflare Access proof immediately and clear any gate cookies (Finding F9).
  {
    id: "shell.person.access.denied",
    for: { idp: "access" },
    at: { access: "good", denied: true, bearer: "none" },
    on: { host: "shell", after: "none" },
    to: { ends: ["shell", "member"] },
    do: { status: 403, says: "denied" },
  },

  // Reject invalid/expired Cloudflare Access proofs explicitly (fail closed).
  {
    id: "shell.access.bad",
    for: { idp: "access" },
    at: { access: "bad", bearer: "none" },
    on: { host: "shell", route: ["authorize", "device-page", "app", "health", "metadata", "register", "token"], after: "none" },
    do: { status: 401, says: "unauthorized" },
  },

  // OAuth `/oauth/authorize` & `/oauth/device` approval pages: NEVER allow an agent (`bearer: "good"`) to approve an agent (Finding F12).
  {
    id: "shell.oauth.human-only.agent",
    for: { oauth: true },
    at: { bearer: "good", denied: false },
    on: { host: "shell", route: ["authorize", "device-page"], after: "none" },
    do: { status: 401, says: "human-only" },
  },

  // OAuth `/oauth/authorize` without a signed-in person on a page request in OIDC mode: redirect to sign-in (even in `open: true`).
  {
    id: "shell.authorize.unauth.oidc.page",
    for: { idp: "oidc", oauth: true },
    at: { person: false, bearer: "none" },
    on: { host: "shell", route: "authorize", page: true, after: "none" },
    do: { status: 302, goes: "sign-in" },
  },

  // OAuth `/oauth/authorize` without a signed-in person (non-page, or Access mode): reject 401.
  {
    id: "shell.authorize.unauth",
    for: { oauth: true },
    at: { person: false, access: "none", bearer: "none" },
    on: { host: "shell", route: "authorize", after: "none" },
    do: { status: 401, says: "unauthorized" },
  },

  // OAuth `/oauth/authorize` in Access mode with a leftover OIDC shell cookie (`person: true`, `access: "none"`): ignore shell cookie, reject 401.
  {
    id: "shell.authorize.access.no-access",
    for: { idp: "access", oauth: true },
    at: { access: "none", bearer: "none" },
    on: { host: "shell", route: "authorize", after: "none" },
    do: { status: 401, says: "unauthorized" },
  },

  // OAuth `/oauth/authorize` with invalid client, disallowed redirect_uri, or missing/non-S256 PKCE: render 400 directly, NEVER redirect.
  {
    id: "shell.authorize.bad-query",
    for: { oauth: true },
    on: { host: "shell", route: "authorize", query: ["bad", "error"], after: "none" },
    do: { status: 400, says: "invalid-request" },
  },

  // OAuth `/oauth/authorize` with valid person (OIDC) and valid query: forward to Erga's consent page as `"person"`.
  {
    id: "shell.authorize.oidc.ok",
    for: { idp: "oidc", oauth: true },
    at: { person: true, denied: false, bearer: "none" },
    on: { host: "shell", route: "authorize", query: "good", after: "none" },
    do: { forward: "person" },
  },

  // OAuth `/oauth/authorize` with valid Access proof and valid query: forward to Erga's consent page as `"person"` (IdP parity).
  {
    id: "shell.authorize.access.ok",
    for: { idp: "access", oauth: true },
    at: { access: "good", denied: false, bearer: "none" },
    on: { host: "shell", route: "authorize", query: "good", after: "none" },
    do: { forward: "person" },
  },

  // RFC 8628 headless device start & poll (`POST /oauth/device_authorization`, `/poll`): forward anonymously as `"none"`.
  {
    id: "shell.device.post",
    for: { oauth: true },
    on: { host: "shell", route: "device", method: "POST", after: "none" },
    do: { forward: "none" },
  },

  // Public agent bootstrap paths (`GET /llms.txt`, `/bridge/*` when `oauth: true`): forward as verified caller (or `"none"` if unauthenticated).
  {
    id: "shell.public.agent",
    for: { oauth: true },
    at: { bearer: "good", denied: false },
    on: { host: "shell", route: "public", method: "GET", after: "none" },
    do: { forward: "agent" },
  },

  // Public agent bootstrap paths for a signed-in OIDC person: forward as `"person"`.
  {
    id: "shell.public.oidc",
    for: { idp: "oidc", oauth: true },
    at: { person: true, denied: false, bearer: "none" },
    on: { host: "shell", route: "public", method: "GET", after: "none" },
    do: { forward: "person" },
  },

  // Public agent bootstrap paths for an Access-verified person: forward as `"person"` (IdP parity).
  {
    id: "shell.public.access",
    for: { idp: "access", oauth: true },
    at: { access: "good", denied: false, bearer: "none" },
    on: { host: "shell", route: "public", method: "GET", after: "none" },
    do: { forward: "person" },
  },

  // Public agent bootstrap paths without authentication: forward anonymously as `"none"` even in SSO mode.
  {
    id: "shell.public.none",
    for: { oauth: true },
    on: { host: "shell", route: "public", method: "GET", after: "none" },
    do: { forward: "none" },
  },

  // Valid, non-denied agent Bearer token on shell routes (`app`, `device` non-POST, etc.): forward strictly as `"agent"`.
  {
    id: "shell.app.bearer.ok",
    at: { bearer: "good", denied: false },
    on: { host: "shell", after: "none" },
    do: { forward: "agent" },
  },

  // Signed-in OIDC person loading a shell page without a member cookie: forward as `"person"` and mint `member` (`__Host-member` cross-site, `Domain=shell` same-site).
  {
    id: "shell.app.oidc.mint-member",
    for: { idp: "oidc" },
    at: { person: true, member: false, denied: false, bearer: "none" },
    on: { host: "shell", page: true, after: "none" },
    to: { sets: ["member"] },
    do: { forward: "person" },
  },

  // Signed-in Access person loading a shell page without a member cookie: forward as `"person"` and mint `member` (IdP parity).
  {
    id: "shell.app.access.mint-member",
    for: { idp: "access" },
    at: { access: "good", member: false, denied: false, bearer: "none" },
    on: { host: "shell", page: true, after: "none" },
    to: { sets: ["member"] },
    do: { forward: "person" },
  },

  // Signed-in OIDC person on shell (already has `member`, or non-page request): forward as `"person"` with no new cookies (Finding F5: CloudFront must not re-mint).
  {
    id: "shell.app.oidc.ok",
    for: { idp: "oidc" },
    at: { person: true, denied: false, bearer: "none" },
    on: { host: "shell", after: "none" },
    do: { forward: "person" },
  },

  // Signed-in Access person on shell (already has `member`, or non-page request): forward as `"person"` with no new cookies (IdP parity).
  {
    id: "shell.app.access.ok",
    for: { idp: "access" },
    at: { access: "good", denied: false, bearer: "none" },
    on: { host: "shell", after: "none" },
    do: { forward: "person" },
  },

  // In open mode, any remaining unauthenticated shell request forwards anonymously as `"none"`.
  {
    id: "shell.app.open.none",
    for: { open: true },
    on: { host: "shell", after: "none" },
    do: { forward: "none" },
  },

  // In members-only OIDC mode, an unauthenticated page request on shell redirects 302 to sign-in (preserving `next`).
  {
    id: "shell.app.sso.oidc.signin",
    for: { open: false, idp: "oidc" },
    on: { host: "shell", page: true, after: "none" },
    do: { status: 302, goes: "sign-in" },
  },

  // In members-only mode, any remaining unauthenticated request (API/non-page, or Access missing proof) fails closed with 401 + Bearer resource metadata challenge.
  {
    id: "shell.app.sso.unauth",
    for: { open: false },
    on: { host: "shell", after: "none" },
    do: { status: 401, says: "unauthorized" },
  },
] as const satisfies readonly GateRow[];

export type GateRowId = (typeof GATE)[number]["id"];
export type Confidence = "sure" | "likely" | "judgment";

export interface RowMeta {
  readonly req: readonly string[];
  readonly confidence: Confidence;
}

export const GATE_META: Record<GateRowId, RowMeta> = {
  "after.non-shell": { req: ["R15", "R24"], confidence: "sure" },
  "after.out": { req: ["R12"], confidence: "sure" },
  "after.denied": { req: ["R13"], confidence: "sure" },
  "after.agent-or-method": { req: ["R21", "R24"], confidence: "sure" },
  "after.non-post": { req: ["R21", "R24"], confidence: "sure" },
  "after.code.oidc": { req: ["R21"], confidence: "sure" },
  "after.code.access": { req: ["R21", "R28"], confidence: "sure" },
  "after.deny.oidc": { req: ["R21"], confidence: "sure" },
  "after.deny.access": { req: ["R21", "R28"], confidence: "sure" },
  "after.token.oidc": { req: ["R24"], confidence: "sure" },
  "after.token.access": { req: ["R24", "R28"], confidence: "sure" },
  "after.ignore": { req: ["R21", "R24"], confidence: "sure" },

  "host.other.sso": { req: ["R1"], confidence: "sure" },
  "edge.foreign-host": { req: ["R3", "R15"], confidence: "sure" },
  "custom.public": { req: ["R3", "R6"], confidence: "sure" },
  "host.other.open": { req: ["R5", "R6"], confidence: "likely" },

  "accept.same.disabled": { req: ["R17"], confidence: "sure" },
  "accept.non-get": { req: ["R18"], confidence: "sure" },
  "accept.ticket.denied": { req: ["R13", "R18"], confidence: "sure" },
  "accept.ticket.bad-query": { req: ["R18"], confidence: "sure" },
  "accept.ticket.no-nonce": { req: ["R18"], confidence: "sure" },
  "accept.ticket.ok": { req: ["R18"], confidence: "sure" },
  "accept.ticket.mismatch": { req: ["R18"], confidence: "sure" },
  "accept.signout.open": { req: ["R12"], confidence: "judgment" },
  "accept.signout.sso.ok": { req: ["R12"], confidence: "judgment" },
  "accept.signout.reject": { req: ["R12"], confidence: "sure" },
  "accept.other": { req: ["R18"], confidence: "sure" },

  "content.edge.disabled": { req: ["R15", "R16"], confidence: "sure" },
  "content.member.denied": { req: ["R13", "R16"], confidence: "sure" },
  "content.member.ok": { req: ["R15", "R16"], confidence: "sure" },
  "content.open.none": { req: ["R5"], confidence: "sure" },
  "content.same.unauth": { req: ["R17"], confidence: "likely" },
  "content.cross.non-page": { req: ["R7", "R18"], confidence: "sure" },
  "content.cross.mark-loop": { req: ["R18"], confidence: "sure" },
  "content.cross.handoff": { req: ["R18"], confidence: "sure" },

  "shell.edge.other": { req: ["R18"], confidence: "sure" },
  "shell.edge.non-get": { req: ["R8", "R9", "R18"], confidence: "sure" },
  "shell.access.oidc-disabled": { req: ["R10"], confidence: "sure" },
  "shell.vouch.same-disabled": { req: ["R17"], confidence: "sure" },
  "oidc.signin.bad-idp": { req: ["R8"], confidence: "sure" },
  "oidc.signin.start": { req: ["R8"], confidence: "sure" },
  "oidc.callback.no-cookie": { req: ["R9"], confidence: "sure" },
  "oidc.callback.bad-query": { req: ["R9"], confidence: "sure" },
  "oidc.callback.canceled": { req: ["R9"], confidence: "sure" },
  "oidc.callback.canceled-mismatch": { req: ["R9"], confidence: "sure" },
  "oidc.callback.exchange": { req: ["R9"], confidence: "sure" },
  "oidc.callback.state-mismatch": { req: ["R9"], confidence: "sure" },
  "oidc.callback.exchange-failed": { req: ["R9"], confidence: "sure" },
  "oidc.callback.denied": { req: ["R13"], confidence: "sure" },
  "oidc.callback.ok": { req: ["R9"], confidence: "sure" },
  "oidc.callback.idp-mismatch": { req: ["R9", "R10"], confidence: "sure" },

  "vouch.denied": { req: ["R13", "R18"], confidence: "sure" },
  "vouch.ok": { req: ["R18"], confidence: "sure" },
  "vouch.bad-query": { req: ["R18"], confidence: "sure" },
  "vouch.unauth.oidc.page": { req: ["R8", "R18"], confidence: "sure" },
  "vouch.unauth": { req: ["R7", "R11", "R18"], confidence: "sure" },

  "oauth.metadata.ok": { req: ["R19"], confidence: "sure" },
  "oauth.cors.options": { req: ["R19", "R20", "R23"], confidence: "likely" },
  "oauth.metadata.method": { req: ["R19"], confidence: "likely" },
  "oauth.post-only.method": { req: ["R20", "R23"], confidence: "sure" },
  "oauth.post.read-body": { req: ["R20", "R23"], confidence: "sure" },
  "oauth.register.ok": { req: ["R20"], confidence: "sure" },
  "oauth.register.bad": { req: ["R20"], confidence: "sure" },
  "oauth.token.unsupported": { req: ["R23"], confidence: "sure" },
  "oauth.token.denied": { req: ["R13", "R23"], confidence: "sure" },
  "oauth.token.code.ok": { req: ["R23"], confidence: "sure" },
  "oauth.token.refresh.ok": { req: ["R23"], confidence: "sure" },
  "oauth.token.bad": { req: ["R23"], confidence: "sure" },

  "shell.health.get": { req: ["R2"], confidence: "sure" },
  "shell.bearer.bad": { req: ["R14", "R24"], confidence: "sure" },
  "shell.bearer.denied": { req: ["R13", "R24"], confidence: "sure" },
  "shell.person.oidc.denied": { req: ["R13"], confidence: "sure" },
  "shell.person.access.denied": { req: ["R13", "R28"], confidence: "sure" },
  "shell.access.bad": { req: ["R11"], confidence: "sure" },
  "shell.oauth.human-only.agent": { req: ["R21", "R22", "R24"], confidence: "sure" },
  "shell.authorize.unauth.oidc.page": { req: ["R8", "R21"], confidence: "sure" },
  "shell.authorize.unauth": { req: ["R7", "R11", "R21"], confidence: "sure" },
  "shell.authorize.access.no-access": { req: ["R10", "R11", "R21"], confidence: "sure" },
  "shell.authorize.bad-query": { req: ["R21"], confidence: "sure" },
  "shell.authorize.oidc.ok": { req: ["R21"], confidence: "sure" },
  "shell.authorize.access.ok": { req: ["R21", "R28"], confidence: "sure" },
  "shell.device.post": { req: ["R22"], confidence: "sure" },
  "shell.public.agent": { req: ["R4", "R24"], confidence: "likely" },
  "shell.public.oidc": { req: ["R4"], confidence: "likely" },
  "shell.public.access": { req: ["R4", "R28"], confidence: "likely" },
  "shell.public.none": { req: ["R4"], confidence: "sure" },
  "shell.app.bearer.ok": { req: ["R24"], confidence: "sure" },
  "shell.app.oidc.mint-member": { req: ["R17", "R18"], confidence: "sure" },
  "shell.app.access.mint-member": { req: ["R17", "R18", "R28"], confidence: "sure" },
  "shell.app.oidc.ok": { req: ["R7"], confidence: "sure" },
  "shell.app.access.ok": { req: ["R11", "R28"], confidence: "sure" },
  "shell.app.open.none": { req: ["R5"], confidence: "sure" },
  "shell.app.sso.oidc.signin": { req: ["R7", "R8"], confidence: "sure" },
  "shell.app.sso.unauth": { req: ["R7", "R11"], confidence: "sure" },
};
