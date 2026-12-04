// Intent machine for the Erga gate (`gate/`), reconciled after Phase 4.
// Uses `Row` from `shared/machine.ts` and the shared vocabulary from `dev/machines/VOCABULARY.md`,
// plus the declared vocabulary additions below.
//
// Phase 4 note: rows were updated ONLY for genuine spec errors (browser/platform constraints and
// Erga's gate-vs-app boundary: SE1–SE6). Every row where the implementation has a security, liveness,
// or parity defect (CF-1 through CF-10) is KEPT intentionally as our normative specification.

import type { Row } from "../../../../../../shared/machine.ts";

// ---------------------------------------------------------------- vocabulary additions
//
// Shared words from dev/machines/VOCABULARY.md are never redefined. Declared additions:
//
// - for.oauth (boolean):
//     Config.oauth. true: MCP OAuth 2.1 authorization server is enabled (metadata, register,
//     authorize, device, token, public bridge/llms discovery). false: strict mode (manual tokens only).
// - for.health (boolean):
//     Whether Config.health (/api/health) unauthenticated bypass is active (true inside Worker SSO
//     for the deployer's binding; false on AWS CloudFront where the EC2 machine checks itself).
// - at.signIn (boolean):
//     true when the request carries a valid, unexpired, gate-signed __Host-signin cookie.
// - at.access (boolean):
//     true when the mount verified a Cloudflare Access RS256 JWT (signature, team iss, app aud,
//     unexpired). Ignored when for.idp is "oidc"; under for.idp "access", at.person (shell cookie)
//     is ignored.
// - on.framed (boolean):
//     true when Sec-Fetch-Dest is "iframe" or "frame". IdP sign-in cannot run inside a frame.
// - on.io ("none" | "good" | "bad"):
//     Result of the OIDC code exchange on callback: "none" (not exchanged yet -> ask "exchange"),
//     "good" (verified id_token with matching iss/aud/exp/sub), "bad" (exchange or verification failed).
// - on.ask ("none" | "out" | "code" | "deny" | "token" | "bad"):
//     Response-side x-erga-gate header from Erga for `after()`. "none" during request handling.
// - on.route kinds (and exact paths):
//     "health":     /api/health
//     "public":     /llms.txt, /bridge/install.sh, /bridge/latest.json, /bridge/bridge.js
//     "metadata":   /.well-known/oauth-authorization-server, /.well-known/oauth-protected-resource,
//                   /.well-known/oauth-protected-resource/mcp
//     "register":   /oauth/register
//     "authorize":  /oauth/authorize
//     "device":     /oauth/device_authorization, /oauth/device_authorization/poll
//     "token":      /oauth/token
//     "sign-in":    /_edge/sign-in
//     "callback":   /_edge/callback
//     "vouch":      /_edge/vouch
//     "accept":     /_edge/accept
//     "sign-out":   /_edge/sign-out (accept host only: clears content-site member + mark in partition)
//     "edge-other": any other /_edge/* path
//     "app":        all other paths (/documents, /mcp, /oauth/device, /oauth/device/done, /auth/logout,
//                   /tokens/new, document pages, published custom-domain pages)
// - on.query kinds:
//     "none"      no relevant query parameters
//     "good"      valid query for this route (valid idp on sign-in; code+state on callback;
//                 valid content back + 43-char b64url hash on vouch; valid unexpired ticket + content
//                 back on accept; valid response_type/client_id/redirect_uri/S256 challenge on authorize)
//     "bad"       invalid/missing/tampered query (unknown idp, bad back/redirect_uri/PKCE, bad/expired ticket)
//     "idp-error" OIDC callback with ?error=... or missing code
// - on.form kinds:
//     "unread"            POST body not yet read into x-erga-form (triggers ask: "body")
//     "good"              valid JSON DCR payload on /oauth/register
//     "bad"               invalid JSON/redirect_uris/auth_method on register; bad/expired code/refresh/PKCE/client/redirect on token
//     "auth-code"         valid authorization_code grant with matching client_id, redirect_uri, and PKCE S256 verifier
//     "refresh"           valid refresh_token grant (kind "r") with matching client_id and unexpired grant
//     "unsupported-grant" grant_type other than authorization_code or refresh_token
// - to.sends additions:
//     "client-id" (DCR response), "x-erga-token" (pasted agent token header from after())
// - do.ask values:
//     "body" (mount reads POST body into x-erga-form), "exchange" (mount trades OIDC code at IdP and calls signedIn)
// - do.hop (boolean):
//     true when the redirect is delivered as a 200 HTML meta-refresh page (WebKit cross-site frame cookie trap)

export const VOCABULARY_ADDITIONS = {
  "for.oauth": "Config.oauth: enables MCP OAuth 2.1 AS endpoints and public bridge/llms discovery.",
  "for.health": "Config.health: enables unauthenticated /api/health bypass (Worker SSO only).",
  "at.signIn": "Valid, unexpired gate-signed __Host-signin cookie.",
  "at.access": "Verified Cloudflare Access RS256 JWT (signature, team iss, app aud, unexpired). Ignored under OIDC.",
  "on.framed": "Sec-Fetch-Dest is iframe or frame; IdP sign-in cannot run in a frame.",
  "on.io": "OIDC callback exchange outcome: 'none', 'good', or 'bad'.",
  "on.ask": "Response-side x-erga-gate ask for after(): 'none', 'out', 'code', 'deny', 'token', 'bad'.",
  "on.route": "health, public, metadata, register, authorize, device, token, sign-in, callback, vouch, accept, sign-out, edge-other, app.",
  "on.query": "none, good, bad, idp-error.",
  "on.form": "unread, good, bad, auth-code, refresh, unsupported-grant.",
  "to.sends": "Adds 'client-id' and 'x-erga-token'.",
  "do.ask": "Declares 'body' and 'exchange'.",
  "do.hop": "True for 200 HTML meta-refresh handoff hops (WebKit cross-site frame cookie requirement).",
} as const;

// ---------------------------------------------------------------- types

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
  readonly signIn: boolean;
  readonly access: boolean;
}

export type GateHost = "shell" | "content" | "accept" | "custom" | "other";

export type GateRoute =
  | "health"
  | "public"
  | "metadata"
  | "register"
  | "authorize"
  | "device"
  | "token"
  | "sign-in"
  | "callback"
  | "vouch"
  | "accept"
  | "sign-out"
  | "edge-other"
  | "app";

export type GateMethod = "GET" | "HEAD" | "POST" | "OPTIONS" | "OTHER";
export type GateQuery = "none" | "good" | "bad" | "idp-error";
export type GateForm = "unread" | "good" | "bad" | "auth-code" | "refresh" | "unsupported-grant";
export type GateIo = "none" | "good" | "bad";
export type GateAskIn = "none" | "out" | "code" | "deny" | "token" | "bad";

export interface GateEvent {
  readonly host: GateHost;
  readonly route: GateRoute;
  readonly method: GateMethod;
  readonly page: boolean;
  readonly framed: boolean;
  readonly query: GateQuery;
  readonly form: GateForm;
  readonly io: GateIo;
  readonly ask: GateAskIn;
}

export type CookieName = "shell" | "member" | "sign-in" | "nonce" | "mark";
export type SentName = "ticket" | "code" | "token" | "refresh" | "client-id" | "x-erga-token";

export interface GateTo {
  readonly sets?: readonly CookieName[];
  readonly ends?: readonly CookieName[];
  readonly sends?: readonly SentName[];
}

export type GateForward = "person" | "agent" | "member" | "none";

export type GateGoes =
  | "idp"
  | "sign-in"
  | "return"
  | "chooser-canceled"
  | "vouch"
  | "accept"
  | "content"
  | "redirect-uri"
  | "redirect-uri-denied";

export type GateSays =
  | "ok"
  | "not-found"
  | "method-not-allowed"
  | "unauthorized"
  | "denied"
  | "bad-request"
  | "invalid-client-metadata"
  | "invalid-grant"
  | "unsupported-grant-type"
  | "access-denied"
  | "unsupported-browser"
  | "metadata"
  | "registered"
  | "cors-preflight"
  | "noop";

export interface GateDo {
  readonly forward?: GateForward;
  readonly status?: number;
  readonly goes?: GateGoes;
  readonly hop?: boolean;
  readonly says?: GateSays;
  readonly ask?: "body" | "exchange";
}

export type GateRow = Row<GateState, GateEvent, GateTo, GateDo, GateSetup>;

// ---------------------------------------------------------------- rows (top-to-bottom, first match wins)

export const GATE = [
  // ==== PHASE B: Response-side signing (`after()`: Erga's x-erga-gate header) ====

  // Only shell responses may ever ask the gate to act; content/accept/custom/other asks are ignored. (R1, R9, sure)
  {
    id: "after.non-shell",
    on: { host: ["content", "accept", "custom", "other"], ask: ["out", "code", "deny", "token", "bad"] },
    do: { says: "noop" },
  },

  // Erga's "out" ask ends the shell cookie and member cookie on the shell host (sign-out or ended session). (R17, sure)
  {
    id: "after.out",
    on: { host: "shell", ask: "out" },
    to: { ends: ["shell", "member"] },
    do: { says: "ok" },
  },

  // Minting an OAuth code requires an authenticated, non-denied person (OIDC) on POST /oauth/authorize with valid query. (R13, R16, sure)
  {
    id: "after.code.oidc",
    for: { idp: "oidc", oauth: true },
    at: { bearer: "none", person: true, denied: false },
    on: { host: "shell", route: "authorize", method: "POST", query: "good", ask: "code" },
    to: { sends: ["code"] },
    do: { status: 302, goes: "redirect-uri" },
  },

  // Minting an OAuth code under Access requires a verified, non-denied Access person on POST /oauth/authorize. (R8, R13, R16, sure)
  {
    id: "after.code.access",
    for: { idp: "access", oauth: true },
    at: { bearer: "none", access: true, denied: false },
    on: { host: "shell", route: "authorize", method: "POST", query: "good", ask: "code" },
    to: { sends: ["code"] },
    do: { status: 302, goes: "redirect-uri" },
  },

  // Denying an OAuth approval (OIDC person) redirects access_denied back to the validated redirect_uri. (R13, sure)
  {
    id: "after.deny.oidc",
    for: { idp: "oidc", oauth: true },
    at: { bearer: "none", person: true, denied: false },
    on: { host: "shell", route: "authorize", method: "POST", query: "good", ask: "deny" },
    do: { status: 302, goes: "redirect-uri-denied" },
  },

  // Denying an OAuth approval (Access person) redirects access_denied back to the validated redirect_uri. (R8, R13, sure)
  {
    id: "after.deny.access",
    for: { idp: "access", oauth: true },
    at: { bearer: "none", access: true, denied: false },
    on: { host: "shell", route: "authorize", method: "POST", query: "good", ask: "deny" },
    do: { status: 302, goes: "redirect-uri-denied" },
  },

  // Creating a pasted agent token requires a non-denied OIDC person on a shell POST (never an agent!). (R13, R15, R16, sure)
  {
    id: "after.token.oidc",
    for: { idp: "oidc" },
    at: { bearer: "none", person: true, denied: false },
    on: { host: "shell", method: "POST", ask: "token" },
    to: { sends: ["x-erga-token"] },
    do: { says: "ok" },
  },

  // Creating a pasted agent token under Access requires a verified non-denied Access person on a shell POST. (R8, R15, R16, sure)
  {
    id: "after.token.access",
    for: { idp: "access" },
    at: { bearer: "none", access: true, denied: false },
    on: { host: "shell", method: "POST", ask: "token" },
    to: { sends: ["x-erga-token"] },
    do: { says: "ok" },
  },

  // Any other response ask (agent caller, GET, denied user, invalid grant/query, oauth off) is refused silently. (R13, R15, R16, sure)
  {
    id: "after.refuse",
    on: { ask: ["code", "deny", "token", "bad"] },
    do: { says: "noop" },
  },

  // ==== PHASE A: Request handling (`gate()` + `signedIn()`) ====

  // ---- 1. Agents' open MCP OAuth 2.1 endpoints (`agents`: shell only, when oauth is on) ----

  // OAuth 2.1 AS/RS discovery metadata answers GET/HEAD without authentication when oauth is enabled. (R12, sure)
  {
    id: "metadata.get",
    for: { oauth: true },
    on: { host: "shell", route: "metadata", method: ["GET", "HEAD"] },
    do: { status: 200, says: "metadata" },
  },

  // Allow CORS preflight on OAuth discovery metadata. (R12, R18, likely)
  {
    id: "metadata.options",
    for: { oauth: true },
    on: { host: "shell", route: "metadata", method: "OPTIONS" },
    do: { status: 204, says: "cors-preflight" },
  },

  // Reject unsafe HTTP methods on OAuth discovery metadata (CF-10: code returns 200 on POST/DELETE). (R12, R18, sure)
  {
    id: "metadata.method",
    for: { oauth: true },
    on: { host: "shell", route: "metadata" },
    do: { status: 405, says: "method-not-allowed" },
  },

  // CORS preflight on dynamic client registration. (R12, sure)
  {
    id: "register.options",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: "OPTIONS" },
    do: { status: 204, says: "cors-preflight" },
  },

  // Dynamic client registration accepts POST only. (R12, R18, sure)
  {
    id: "register.method",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: ["GET", "HEAD", "OTHER"] },
    do: { status: 405, says: "method-not-allowed" },
  },

  // Ask the mount to read the registration JSON body into x-erga-form before validating. (R12, sure)
  {
    id: "register.ask",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: "POST", form: "unread" },
    do: { ask: "body" },
  },

  // Valid DCR metadata returns 201 with a label-bearing client_id; grants zero access on its own. (R12, sure)
  {
    id: "register.good",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: "POST", form: "good" },
    to: { sends: ["client-id"] },
    do: { status: 201, says: "registered" },
  },

  // Reject malformed DCR JSON, disallowed redirect_uris, fragments, or secret auth methods. (R12, sure)
  {
    id: "register.bad",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: "POST" },
    do: { status: 400, says: "invalid-client-metadata" },
  },

  // CORS preflight on OAuth 2.1 token endpoint. (R13, R15, sure)
  {
    id: "token.options",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: "OPTIONS" },
    do: { status: 204, says: "cors-preflight" },
  },

  // Token endpoint accepts POST only. (R13, R15, R18, sure)
  {
    id: "token.method",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: ["GET", "HEAD", "OTHER"] },
    do: { status: 405, says: "method-not-allowed" },
  },

  // Ask the mount to read the token form body into x-erga-form. (R13, R15, sure)
  {
    id: "token.ask",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: "POST", form: "unread" },
    do: { ask: "body" },
  },

  // Reject grant types other than authorization_code and refresh_token (OAuth 2.1 forbids password/implicit/client_credentials). (R13, R15, sure)
  {
    id: "token.unsupported-grant",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: "POST", form: "unsupported-grant" },
    do: { status: 400, says: "unsupported-grant-type" },
  },

  // A removed person's authorization code or refresh grant never mints new agent tokens. (R16, sure)
  {
    id: "token.denied",
    for: { oauth: true },
    at: { denied: true },
    on: { host: "shell", route: "token", method: "POST", form: ["auth-code", "refresh"] },
    do: { status: 400, says: "invalid-grant" },
  },

  // Exchange a valid PKCE-verified authorization code (matching client_id & redirect_uri) for token + refresh. (R13, sure)
  {
    id: "token.code.good",
    for: { oauth: true },
    at: { denied: false },
    on: { host: "shell", route: "token", method: "POST", form: "auth-code" },
    to: { sends: ["token", "refresh"] },
    do: { status: 200, says: "ok" },
  },

  // Exchange a valid type-separated refresh grant (matching client_id) for fresh token + refresh bounded by grant end. (R15, sure)
  {
    id: "token.refresh.good",
    for: { oauth: true },
    at: { denied: false },
    on: { host: "shell", route: "token", method: "POST", form: "refresh" },
    to: { sends: ["token", "refresh"] },
    do: { status: 200, says: "ok" },
  },

  // Reject invalid/expired codes or refresh grants, PKCE failures, type-confused tokens, or client/redirect mismatches. (R6, R13, R15, sure)
  {
    id: "token.bad",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: "POST" },
    do: { status: 400, says: "invalid-grant" },
  },

  // ---- 2. Gate's own edge paths (`/_edge/*` and the dedicated `accept` host) ----

  // Gate's own edge paths and the accept host only accept GET; other methods return 404 (never reach Erga). (R1, R18, likely)
  {
    id: "edge.non-get",
    on: { route: ["sign-in", "callback", "vouch", "accept", "sign-out", "edge-other"], method: ["HEAD", "POST", "OPTIONS", "OTHER"] },
    do: { status: 404, says: "not-found" },
  },

  // Any non-GET on the dedicated accept host returns 404. (R1, R10, sure)
  {
    id: "accept.non-get",
    on: { host: "accept", method: ["HEAD", "POST", "OPTIONS", "OTHER"] },
    do: { status: 404, says: "not-found" },
  },

  // Unrecognized /_edge/* paths never reach Erga on any host. (R1, sure)
  {
    id: "edge.other",
    on: { route: "edge-other" },
    do: { status: 404, says: "not-found" },
  },

  // Same-site deployments have no accept host. (R1, R10, sure)
  {
    id: "accept.same.off",
    for: { site: "same" },
    on: { host: "accept" },
    do: { status: 404, says: "not-found" },
  },

  // Cross-site accept host: accept with invalid/expired ticket or non-content back returns 400 without setting cookies. (R10, R11, sure)
  {
    id: "accept.bad-ticket",
    for: { site: "cross" },
    on: { host: "accept", route: "accept", query: ["none", "bad", "idp-error"] },
    do: { status: 400, says: "bad-request" },
  },

  // Cross-site accept host: valid ticket with no nonce cookie means browser dropped Partitioned frame cookies (stop, no loop). (R10, sure)
  {
    id: "accept.no-nonce",
    for: { site: "cross" },
    at: { nonce: "none" },
    on: { host: "accept", route: "accept", query: "good" },
    do: { status: 400, says: "unsupported-browser" },
  },

  // Cross-site accept host: reject ticket redemption if the vouched person is on the deny list (CF-1). (R16, sure)
  {
    id: "accept.denied",
    for: { site: "cross" },
    at: { nonce: "nonce", denied: true },
    on: { host: "accept", route: "accept", query: "good" },
    to: { ends: ["member", "nonce"] },
    do: { status: 403, says: "denied" },
  },

  // Cross-site accept host: valid ticket matching browser's nonce sets partitioned member + 20s mark (consuming nonce) and hops back. (R10, sure)
  {
    id: "accept.ok",
    for: { site: "cross" },
    at: { nonce: "nonce", denied: false },
    on: { host: "accept", route: "accept", query: "good" },
    when: "sha256(nonce cookie) matches ticket hash",
    to: { sets: ["member", "mark"], ends: ["nonce"] },
    do: { status: 200, hop: true, goes: "content" },
  },

  // Cross-site accept host: mismatched nonce or already-consumed mark rejects ticket replay without minting member (CF-3). (R10, sure)
  {
    id: "accept.mismatch",
    for: { site: "cross" },
    on: { host: "accept", route: "accept", query: "good" },
    do: { status: 400, says: "bad-request" },
  },

  // Cross-site accept sign-out (open mode): clears content member + mark in the shell's CHIPS partition. (R4, R17, sure)
  {
    id: "accept.signout.open",
    for: { open: true, site: "cross" },
    on: { host: "accept", route: "sign-out" },
    to: { ends: ["member", "nonce", "mark"] },
    do: { status: 200, says: "ok" },
  },

  // Cross-site accept sign-out (SSO): clears content member + mark in the shell's CHIPS partition for a member's browser. (R17, sure)
  {
    id: "accept.signout.sso.ok",
    for: { open: false, site: "cross" },
    at: { member: true },
    on: { host: "accept", route: "sign-out" },
    to: { ends: ["member", "nonce", "mark"] },
    do: { status: 200, says: "ok" },
  },

  // Cross-site accept sign-out (SSO) without a valid member cookie returns 401 and touches no cookies. (R17, sure)
  {
    id: "accept.signout.sso.unauth",
    for: { open: false, site: "cross" },
    at: { member: false },
    on: { host: "accept", route: "sign-out" },
    do: { status: 401, says: "unauthorized" },
  },

  // Any other path on the dedicated accept host returns 404 (never serves documents or forwards to Erga). (R1, R10, sure)
  {
    id: "accept.other",
    for: { site: "cross" },
    on: { host: "accept" },
    do: { status: 404, says: "not-found" },
  },

  // Cross-site vouch on shell: a removed person's __Host-member cookie never gets a ticket (CF-1). (R16, sure)
  {
    id: "vouch.denied",
    for: { site: "cross" },
    at: { member: true, denied: true },
    on: { host: "shell", route: "vouch" },
    to: { ends: ["member"] },
    do: { status: 403, says: "denied" },
  },

  // Cross-site vouch on shell: valid non-denied __Host-member with valid content back + hash mints 60s ticket and hops to accept host only. (R10, sure)
  {
    id: "vouch.ok",
    for: { site: "cross" },
    at: { member: true, denied: false },
    on: { host: "shell", route: "vouch", query: "good" },
    to: { sends: ["ticket"] },
    do: { status: 200, hop: true, goes: "accept" },
  },

  // Cross-site vouch on shell: valid __Host-member with invalid back (not a content host) or invalid hash gets 400 (no open redirect). (R10, R11, sure)
  {
    id: "vouch.bad-query",
    for: { site: "cross" },
    at: { member: true, denied: false },
    on: { host: "shell", route: "vouch" },
    do: { status: 400, says: "bad-request" },
  },

  // Cross-site vouch without __Host-member: top-level OIDC browser goes to sign-in; framed/non-page/Access gets 401 (CF-9: never run IdP in a frame). (R7, R8, R10, sure)
  {
    id: "vouch.unauth.oidc.top",
    for: { idp: "oidc", site: "cross" },
    at: { member: false },
    on: { host: "shell", route: "vouch", page: true, framed: false },
    do: { status: 302, goes: "sign-in" },
  },

  // Cross-site vouch without __Host-member inside a frame, non-page, or under Access returns 401 without framing IdP or looping. (R8, R10, sure)
  {
    id: "vouch.unauth",
    for: { site: "cross" },
    at: { member: false },
    on: { host: "shell", route: "vouch" },
    do: { status: 401, says: "unauthorized" },
  },

  // Gate OIDC sign-in on shell: unknown/missing idp name returns 404. (R7, sure)
  {
    id: "signin.bad-idp",
    for: { idp: "oidc" },
    on: { host: "shell", route: "sign-in", query: ["bad", "idp-error"] },
    do: { status: 404, says: "not-found" },
  },

  // Gate OIDC sign-in on shell: refuse starting IdP sign-in inside a frame (CF-9). (R7, R10, sure)
  {
    id: "signin.framed",
    for: { idp: "oidc" },
    on: { host: "shell", route: "sign-in", framed: true },
    do: { status: 401, says: "unauthorized" },
  },

  // Gate OIDC sign-in on shell: sets host-only 10m __Host-signin cookie (state, PKCE verifier, local next) and redirects 302 to IdP. (R7, R11, sure)
  {
    id: "signin.start",
    for: { idp: "oidc" },
    on: { host: "shell", route: "sign-in", framed: false },
    to: { sets: ["sign-in"] },
    do: { status: 302, goes: "idp" },
  },

  // OIDC callback: missing or expired __Host-signin cookie fails with 400 (Login CSRF / session-swapping defense). (R7, sure)
  {
    id: "callback.no-state",
    for: { idp: "oidc" },
    at: { signIn: false },
    on: { host: "shell", route: "callback" },
    do: { status: 400, says: "bad-request" },
  },

  // OIDC callback canceled/errored at IdP in open mode (has chooser): clears sign-in cookie and redirects to chooser with ?canceled=. (R7, sure)
  {
    id: "callback.error.open",
    for: { open: true, idp: "oidc" },
    at: { signIn: true },
    on: { host: "shell", route: "callback", query: "idp-error" },
    when: "query state matches sign-in cookie state",
    to: { ends: ["sign-in"] },
    do: { status: 302, goes: "chooser-canceled" },
  },

  // OIDC callback canceled/errored at IdP in SSO mode (no chooser): clears sign-in cookie and stops with 403 (CF-6: code redirects to / looping infinitely). (R7, sure)
  {
    id: "callback.error.sso",
    for: { open: false, idp: "oidc" },
    at: { signIn: true },
    on: { host: "shell", route: "callback", query: "idp-error" },
    when: "query state matches sign-in cookie state",
    to: { ends: ["sign-in"] },
    do: { status: 403, says: "access-denied" },
  },

  // OIDC callback with matching state asks the mount to trade the code with PKCE verifier at the configured IdP. (R7, sure)
  {
    id: "callback.ask",
    for: { idp: "oidc" },
    at: { signIn: true },
    on: { host: "shell", route: "callback", query: "good", io: "none" },
    when: "query state matches sign-in cookie state",
    do: { ask: "exchange" },
  },

  // OIDC callback after exchange: a removed person is NEVER minted shell or member cookies (CF-1: signedIn omits p.denied). (R16, sure)
  {
    id: "callback.denied",
    for: { idp: "oidc" },
    at: { signIn: true, denied: true },
    on: { host: "shell", route: "callback", query: "good", io: "good" },
    when: "query state matches sign-in cookie state",
    to: { ends: ["sign-in", "shell", "member"] },
    do: { status: 403, says: "denied" },
  },

  // OIDC callback after verified exchange (not denied): mints host-only shell + member cookie, clears sign-in, redirects 302 to local next. (R7, R9, R11, sure)
  {
    id: "callback.ok",
    for: { idp: "oidc" },
    at: { signIn: true, denied: false },
    on: { host: "shell", route: "callback", query: "good", io: "good" },
    when: "query state matches sign-in cookie state and idp matches",
    to: { sets: ["shell", "member"], ends: ["sign-in"] },
    do: { status: 302, goes: "return" },
  },

  // OIDC callback after failed exchange (bad code, wrong iss/aud, expired id_token): clears sign-in cookie and returns 400 (CF-7). (R7, sure)
  {
    id: "callback.io-bad",
    for: { idp: "oidc" },
    at: { signIn: true },
    on: { host: "shell", route: "callback", query: "good", io: "bad" },
    when: "query state matches sign-in cookie state",
    to: { ends: ["sign-in"] },
    do: { status: 400, says: "bad-request" },
  },

  // OIDC callback with mismatched state or malformed query fails with 400 (Login CSRF protection). (R7, sure)
  {
    id: "callback.bad-state",
    for: { idp: "oidc" },
    at: { signIn: true },
    on: { host: "shell", route: "callback" },
    do: { status: 400, says: "bad-request" },
  },

  // Any remaining gate-owned /_edge/* path (e.g. sign-in/callback under Access, vouch on same-site, accept on shell, /_edge/* on content/custom/other) returns 404. (R1, R8, R10, sure)
  {
    id: "edge.inactive",
    on: { route: ["sign-in", "callback", "vouch", "accept", "sign-out"] },
    do: { status: 404, says: "not-found" },
  },

  // ---- 3. Content hosts (`*.<content>`, non-edge paths) ----

  // Content host: a removed person's member cookie is rejected and cleared immediately (CF-1: member cookie omits sub). (R16, judgment)
  {
    id: "content.denied",
    for: { open: false },
    at: { member: true, denied: true },
    on: { host: "content" },
    to: { ends: ["member"] },
    do: { status: 403, says: "denied" },
  },

  // Content host: a valid non-denied member cookie forwards as "member" (never "person", never accepts shell cookie or Bearer). (R9, R15, sure)
  {
    id: "content.member",
    at: { member: true, denied: false },
    on: { host: "content" },
    do: { forward: "member" },
  },

  // Content host in open mode with no member cookie forwards as nobody (no handoff needed). (R4, sure)
  {
    id: "content.open",
    for: { open: true },
    on: { host: "content" },
    do: { forward: "none" },
  },

  // Content host (SSO, cross-site): page load with signed mark and no member cookie stops the loop with unsupported page (401). (R10, sure)
  {
    id: "content.cross.loop",
    for: { open: false, site: "cross" },
    at: { member: false, nonce: "mark" },
    on: { host: "content", method: "GET", page: true },
    do: { status: 401, says: "unsupported-browser" },
  },

  // Content host (SSO, cross-site): page load with no member cookie sets partitioned 2m nonce and hops to shell vouch. (R10, sure)
  {
    id: "content.cross.handoff",
    for: { open: false, site: "cross" },
    at: { member: false, nonce: ["none", "nonce"] },
    on: { host: "content", method: "GET", page: true },
    to: { sets: ["nonce"] },
    do: { status: 200, hop: true, goes: "vouch" },
  },

  // Content host (SSO): same-site without member cookie, non-page fetches, unsafe methods, or Bearer tokens get 401. (R5, R9, R15, sure)
  {
    id: "content.unauth",
    for: { open: false },
    on: { host: "content" },
    do: { status: 401, says: "unauthorized" },
  },

  // ---- 4. Custom domains & unrecognized hosts ----

  // Published custom domains always forward as nobody in both open and SSO modes, ignoring any credentials. (R3, sure)
  {
    id: "custom.public",
    on: { host: "custom" },
    do: { forward: "none" },
  },

  // Open mode forwards unrecognized hosts as nobody (dynamic custom domains); SSO rejects them with 404. (R1, R4, judgment)
  {
    id: "other.open",
    for: { open: true },
    on: { host: "other" },
    do: { forward: "none" },
  },

  // Members-only mode rejects every unrecognized host with 404 (prevents workers.dev or Host-header bypass). (R1, sure)
  {
    id: "other.sso",
    for: { open: false },
    on: { host: "other" },
    do: { status: 404, says: "not-found" },
  },

  // ---- 5. Shell host (`pass`: health, caller resolution, authorize, device, public, app) ----

  // Health report bypass (Worker SSO only): GET/HEAD /api/health always forwards as nobody regardless of bad/denied proofs (CF-10: code allows GET only). (R2, judgment)
  {
    id: "health.ok",
    for: { health: true },
    on: { host: "shell", route: "health", method: ["GET", "HEAD"] },
    do: { forward: "none" },
  },

  // Explicit invalid/expired Bearer token always fails closed with 401 (error="invalid_token") and never falls back to shell cookie. (R15, sure)
  {
    id: "shell.bearer.bad",
    at: { bearer: "bad" },
    on: { host: "shell" },
    do: { status: 401, says: "unauthorized" },
  },

  // A removed person's valid Bearer token is rejected immediately with 401 invalid_token. (R16, sure)
  {
    id: "shell.bearer.denied",
    at: { bearer: "good", denied: true },
    on: { host: "shell" },
    do: { status: 401, says: "unauthorized" },
  },

  // A removed OIDC person's shell cookie is rejected and cleared without looping to the IdP. (R16, sure)
  {
    id: "shell.person.denied.oidc",
    for: { idp: "oidc" },
    at: { bearer: "none", person: true, denied: true },
    on: { host: "shell" },
    to: { ends: ["shell", "member"] },
    do: { status: 401, says: "denied" },
  },

  // A removed Access person's verified JWT is rejected and shell member cookie cleared. (R16, sure)
  {
    id: "shell.person.denied.access",
    for: { idp: "access" },
    at: { bearer: "none", access: true, denied: true },
    on: { host: "shell" },
    to: { ends: ["member"] },
    do: { status: 401, says: "denied" },
  },

  // OAuth /oauth/authorize: an agent or unauthenticated browser on OIDC goes to sign-in (top-level page) or gets 401 (never forwards agent!). (R13, sure)
  {
    id: "authorize.unauth.oidc.page",
    for: { idp: "oidc", oauth: true },
    at: { bearer: "none", person: false },
    on: { host: "shell", route: "authorize", method: "GET", page: true, framed: false },
    do: { status: 302, goes: "sign-in" },
  },

  // OAuth /oauth/authorize: agent caller, non-page, framed unauthenticated, or Access without proof gets 401 (agents never approve!). (R8, R13, sure)
  {
    id: "authorize.unauth.oidc",
    for: { idp: "oidc", oauth: true },
    at: { bearer: "good" },
    on: { host: "shell", route: "authorize" },
    do: { status: 401, says: "unauthorized" },
  },

  // OAuth /oauth/authorize: unauthenticated non-page or framed OIDC request gets 401. (R13, sure)
  {
    id: "authorize.unauth.oidc.rest",
    for: { idp: "oidc", oauth: true },
    at: { person: false },
    on: { host: "shell", route: "authorize" },
    do: { status: 401, says: "unauthorized" },
  },

  // OAuth /oauth/authorize under Access: requires verified Access person (never Bearer token, never stale shell cookie). (R8, R13, sure)
  {
    id: "authorize.unauth.access",
    for: { idp: "access", oauth: true },
    at: { bearer: "good" },
    on: { host: "shell", route: "authorize" },
    do: { status: 401, says: "unauthorized" },
  },

  // OAuth /oauth/authorize under Access without verified Access proof gets 401. (R8, R13, sure)
  {
    id: "authorize.unauth.access.none",
    for: { idp: "access", oauth: true },
    at: { access: false },
    on: { host: "shell", route: "authorize" },
    do: { status: 401, says: "unauthorized" },
  },

  // OAuth /oauth/authorize: invalid response_type, client_id, redirect_uri, or non-S256 PKCE gets 400 before Erga sees it (never redirects). (R11, R13, sure)
  {
    id: "authorize.bad-query",
    for: { oauth: true },
    on: { host: "shell", route: "authorize", query: ["none", "bad", "idp-error"] },
    do: { status: 400, says: "bad-request" },
  },

  // OAuth /oauth/authorize: valid request from a non-denied person forwards to Erga's consent/approval handler as "person". (R13, sure)
  {
    id: "authorize.good",
    for: { oauth: true },
    on: { host: "shell", route: "authorize", query: "good" },
    do: { forward: "person" },
  },

  // RFC 8628 device authorization start & poll (POST only, when oauth is on) forward as nobody so cold headless agents can start/poll. (R14, sure)
  {
    id: "device.post",
    for: { oauth: true },
    on: { host: "shell", route: "device", method: "POST" },
    do: { forward: "none" },
  },

  // Public agent discovery & bridge install files (GET only, when oauth is on) pass through with caller (nobody if unauthenticated). (R5, R12, likely)
  {
    id: "public.agent",
    for: { oauth: true },
    at: { bearer: "good", denied: false },
    on: { host: "shell", route: "public", method: "GET" },
    do: { forward: "agent" },
  },

  // Public agent discovery & bridge install files for signed-in OIDC person forward as person. (R5, R12, likely)
  {
    id: "public.person.oidc",
    for: { idp: "oidc", oauth: true },
    at: { bearer: "none", person: true, denied: false },
    on: { host: "shell", route: "public", method: "GET" },
    do: { forward: "person" },
  },

  // Public agent discovery & bridge install files for verified Access person forward as person. (R5, R8, R12, likely)
  {
    id: "public.person.access",
    for: { idp: "access", oauth: true },
    at: { bearer: "none", access: true, denied: false },
    on: { host: "shell", route: "public", method: "GET" },
    do: { forward: "person" },
  },

  // Public agent discovery & bridge install files for unauthenticated caller forward as nobody. (R5, R12, likely)
  {
    id: "public.none",
    for: { oauth: true },
    on: { host: "shell", route: "public", method: "GET" },
    do: { forward: "none" },
  },

  // Valid non-denied agent Bearer token on shell forwards to Erga as "agent" (takes precedence over ambient cookies). (R15, sure)
  {
    id: "shell.agent",
    at: { bearer: "good", denied: false },
    on: { host: "shell" },
    do: { forward: "agent" },
  },

  // Authenticated OIDC person loading a shell page without a member cookie gets a fresh member cookie (Partitioned on cross-site: CF-2) and forwards as "person". (R7, R9, sure)
  {
    id: "shell.person.mint-member.oidc",
    for: { idp: "oidc" },
    at: { bearer: "none", person: true, member: false, denied: false },
    on: { host: "shell", method: "GET", page: true },
    to: { sets: ["member"] },
    do: { forward: "person" },
  },

  // Authenticated Access person loading a shell page without a member cookie gets a fresh member cookie and forwards as "person". (R8, R9, sure)
  {
    id: "shell.person.mint-member.access",
    for: { idp: "access" },
    at: { bearer: "none", access: true, member: false, denied: false },
    on: { host: "shell", method: "GET", page: true },
    to: { sets: ["member"] },
    do: { forward: "person" },
  },

  // Authenticated OIDC person on shell (already has member cookie, or non-page request) forwards as "person" with no extra cookie (CF-5). (R5, R7, sure)
  {
    id: "shell.person.oidc",
    for: { idp: "oidc" },
    at: { bearer: "none", person: true, denied: false },
    on: { host: "shell" },
    do: { forward: "person" },
  },

  // Authenticated Access person on shell forwards as "person" with no extra cookie. (R5, R8, sure)
  {
    id: "shell.person.access",
    for: { idp: "access" },
    at: { bearer: "none", access: true, denied: false },
    on: { host: "shell" },
    do: { forward: "person" },
  },

  // Unauthenticated request on shell in open mode forwards to Erga as nobody. (R4, sure)
  {
    id: "shell.open.none",
    for: { open: true },
    on: { host: "shell" },
    do: { forward: "none" },
  },

  // Unauthenticated top-level page load on SSO OIDC shell redirects 302 to sign-in. (R5, R7, sure)
  {
    id: "shell.sso.unauth.oidc.page",
    for: { open: false, idp: "oidc" },
    on: { host: "shell", method: "GET", page: true, framed: false },
    do: { status: 302, goes: "sign-in" },
  },

  // All other unauthenticated SSO shell requests (API calls, unsafe methods, framed OIDC, unauthenticated Access) receive 401. (R5, R8, R18, sure)
  {
    id: "shell.sso.unauth",
    for: { open: false },
    on: { host: "shell" },
    do: { status: 401, says: "unauthorized" },
  },
] as const satisfies readonly GateRow[];

export type GateRowId = (typeof GATE)[number]["id"];
export type Confidence = "sure" | "likely" | "judgment";

export const GATE_META: Record<GateRowId, { readonly req: string; readonly confidence: Confidence }> = {
  "after.non-shell": { req: "R1, R9", confidence: "sure" },
  "after.out": { req: "R17", confidence: "sure" },
  "after.code.oidc": { req: "R13, R16", confidence: "sure" },
  "after.code.access": { req: "R8, R13, R16", confidence: "sure" },
  "after.deny.oidc": { req: "R13", confidence: "sure" },
  "after.deny.access": { req: "R8, R13", confidence: "sure" },
  "after.token.oidc": { req: "R13, R15, R16", confidence: "sure" },
  "after.token.access": { req: "R8, R15, R16", confidence: "sure" },
  "after.refuse": { req: "R13, R15, R16", confidence: "sure" },
  "metadata.get": { req: "R12", confidence: "sure" },
  "metadata.options": { req: "R12, R18", confidence: "likely" },
  "metadata.method": { req: "R12, R18", confidence: "sure" },
  "register.options": { req: "R12", confidence: "sure" },
  "register.method": { req: "R12, R18", confidence: "sure" },
  "register.ask": { req: "R12", confidence: "sure" },
  "register.good": { req: "R12", confidence: "sure" },
  "register.bad": { req: "R12", confidence: "sure" },
  "token.options": { req: "R13, R15", confidence: "sure" },
  "token.method": { req: "R13, R15, R18", confidence: "sure" },
  "token.ask": { req: "R13, R15", confidence: "sure" },
  "token.unsupported-grant": { req: "R13, R15", confidence: "sure" },
  "token.denied": { req: "R16", confidence: "sure" },
  "token.code.good": { req: "R13", confidence: "sure" },
  "token.refresh.good": { req: "R15", confidence: "sure" },
  "token.bad": { req: "R6, R13, R15", confidence: "sure" },
  "edge.non-get": { req: "R1, R18", confidence: "likely" },
  "accept.non-get": { req: "R1, R10", confidence: "sure" },
  "edge.other": { req: "R1", confidence: "sure" },
  "accept.same.off": { req: "R1, R10", confidence: "sure" },
  "accept.bad-ticket": { req: "R10, R11", confidence: "sure" },
  "accept.no-nonce": { req: "R10", confidence: "sure" },
  "accept.denied": { req: "R16", confidence: "sure" },
  "accept.ok": { req: "R10", confidence: "sure" },
  "accept.mismatch": { req: "R10", confidence: "sure" },
  "accept.signout.open": { req: "R4, R17", confidence: "sure" },
  "accept.signout.sso.ok": { req: "R17", confidence: "sure" },
  "accept.signout.sso.unauth": { req: "R17", confidence: "sure" },
  "accept.other": { req: "R1, R10", confidence: "sure" },
  "vouch.denied": { req: "R16", confidence: "sure" },
  "vouch.ok": { req: "R10", confidence: "sure" },
  "vouch.bad-query": { req: "R10, R11", confidence: "sure" },
  "vouch.unauth.oidc.top": { req: "R7, R10", confidence: "sure" },
  "vouch.unauth": { req: "R8, R10", confidence: "sure" },
  "signin.bad-idp": { req: "R7", confidence: "sure" },
  "signin.framed": { req: "R7, R10", confidence: "sure" },
  "signin.start": { req: "R7, R11", confidence: "sure" },
  "callback.no-state": { req: "R7", confidence: "sure" },
  "callback.error.open": { req: "R7", confidence: "sure" },
  "callback.error.sso": { req: "R7", confidence: "sure" },
  "callback.ask": { req: "R7", confidence: "sure" },
  "callback.denied": { req: "R16", confidence: "sure" },
  "callback.ok": { req: "R7, R9, R11", confidence: "sure" },
  "callback.io-bad": { req: "R7", confidence: "sure" },
  "callback.bad-state": { req: "R7", confidence: "sure" },
  "edge.inactive": { req: "R1, R8, R10", confidence: "sure" },
  "content.denied": { req: "R16", confidence: "judgment" },
  "content.member": { req: "R9, R15", confidence: "sure" },
  "content.open": { req: "R4", confidence: "sure" },
  "content.cross.loop": { req: "R10", confidence: "sure" },
  "content.cross.handoff": { req: "R10", confidence: "sure" },
  "content.unauth": { req: "R5, R9, R15", confidence: "sure" },
  "custom.public": { req: "R3", confidence: "sure" },
  "other.open": { req: "R1, R4", confidence: "judgment" },
  "other.sso": { req: "R1", confidence: "sure" },
  "health.ok": { req: "R2", confidence: "judgment" },
  "shell.bearer.bad": { req: "R15", confidence: "sure" },
  "shell.bearer.denied": { req: "R16", confidence: "sure" },
  "shell.person.denied.oidc": { req: "R16", confidence: "sure" },
  "shell.person.denied.access": { req: "R16", confidence: "sure" },
  "authorize.unauth.oidc.page": { req: "R13", confidence: "sure" },
  "authorize.unauth.oidc": { req: "R13", confidence: "sure" },
  "authorize.unauth.oidc.rest": { req: "R13", confidence: "sure" },
  "authorize.unauth.access": { req: "R8, R13", confidence: "sure" },
  "authorize.unauth.access.none": { req: "R8, R13", confidence: "sure" },
  "authorize.bad-query": { req: "R11, R13", confidence: "sure" },
  "authorize.good": { req: "R13", confidence: "sure" },
  "device.post": { req: "R14", confidence: "sure" },
  "public.agent": { req: "R5, R12", confidence: "likely" },
  "public.person.oidc": { req: "R5, R12", confidence: "likely" },
  "public.person.access": { req: "R5, R8, R12", confidence: "likely" },
  "public.none": { req: "R5, R12", confidence: "likely" },
  "shell.agent": { req: "R15", confidence: "sure" },
  "shell.person.mint-member.oidc": { req: "R7, R9", confidence: "sure" },
  "shell.person.mint-member.access": { req: "R8, R9", confidence: "sure" },
  "shell.person.oidc": { req: "R5, R7", confidence: "sure" },
  "shell.person.access": { req: "R5, R8", confidence: "sure" },
  "shell.open.none": { req: "R4", confidence: "sure" },
  "shell.sso.unauth.oidc.page": { req: "R5, R7", confidence: "sure" },
  "shell.sso.unauth": { req: "R5, R8, R18", confidence: "sure" },
};
