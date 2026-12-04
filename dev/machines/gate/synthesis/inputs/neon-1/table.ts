// Intent machine for the Erga gate (Phase 3 design, reconciled in Phase 4 for genuine spec errors only;
// security & parity disagreements with the implementation are preserved here as Code Findings — see REPORT.md).
//
// Uses the exact Row shape from shared/machine.ts and the shared vocabulary in dev/machines/VOCABULARY.md.
// Rows are evaluated top to bottom; the first row whose `for`, `at`, `on`, and `when` fit answers.

import type { Row } from "../../../../../../shared/machine.ts";

// ---------------------------------------------------------------- declared vocabulary additions

/**
 * Words added beyond dev/machines/VOCABULARY.md (none of the baseline words are redefined).
 * Every addition is justified by a requirement or attacker move from Phases 1–2 (and Phase 4 spec refinements).
 */
export const VOCABULARY_ADDITIONS = {
  "for.oauth":
    "boolean — true when MCP's OAuth 2.1 authorization server is enabled (metadata, register, authorize, device, token, public bridge/llms); false in strict token-on-page-only mode (R14–R17).",
  "for.health":
    "boolean — true when the deployment exposes the unauthenticated health report at GET /api/health (Worker inside; false on AWS CloudFront where the host checks itself; R2).",
  "at.signIn":
    "boolean — true iff the request carries a valid, unexpired, host-only `sign-in` cookie (needed to express Login CSRF / session-swapping defense on callback; R9, P1).",
  "on.origin":
    "'same-origin' | 'same-site' | 'cross-site' | 'none' — browser request origin derived from Origin / Sec-Fetch-Site (distinguishes shell POSTs from same-site malicious-document POSTs and cross-site web-attacker POSTs; R11, R15, P4, P10).",
  "on.io":
    "'none' | 'ok' | 'bad' — outcome of a platform network IO exchange requested via `do.ask` (OIDC token/ID-token exchange on callback; R9).",
  "on.route.device-verify":
    "Separates the human browser device-approval pages (/oauth/device, /oauth/device/done) from the headless agent POST endpoints (`device`: /oauth/device_authorization and /poll; R16).",
  "on.route.app": "Catch-all route kind for application, API, document, or unmatched paths not belonging to a gate route.",
  "on.method.OPTIONS":
    "CORS preflight method on OAuth 2.1 agent endpoints (`register`, `token`) that return 204 with CORS headers (R14, R17).",
  "on.form.<grant|action>":
    "Named parsed body kinds on `register` and `token`: `none` (no body), `unread` (not yet read by platform -> triggers `ask: 'read-body'`), `bad`, `register`, `grant-code`, `grant-refresh`.",
  "to.sends.client|metadata|token-header":
    "Additional signed/structured values emitted by gate responses: `client` (DCR response), `metadata` (RFC 9728/8414 JSON), and `token-header` (pasted token minted via `after()` in `x-erga-token`).",
} as const;

/** Declared mapping from route kinds (`on.route`) to canonical path families. */
export const ROUTE_PATHS = {
  health: ["/api/health"],
  public: ["/llms.txt", "/bridge/install.sh", "/bridge/latest.json", "/bridge/bridge.js"],
  metadata: [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-authorization-server",
  ],
  register: ["/oauth/register"],
  authorize: ["/oauth/authorize"],
  device: ["/oauth/device_authorization", "/oauth/device_authorization/poll"],
  "device-verify": ["/oauth/device", "/oauth/device/done"],
  token: ["/oauth/token"],
  "sign-in": ["/_edge/sign-in"],
  callback: ["/_edge/callback"],
  "sign-out": ["/_edge/sign-out"],
  vouch: ["/_edge/vouch"],
  accept: ["/_edge/accept"],
  app: ["/* (any other path, including unknown /_edge/* or /.well-known/oauth-*)"],
} as const;

// ---------------------------------------------------------------- types

/** Deployment configuration (`for`). */
export interface GateSetup {
  /** true: open (OAuth mode), anyone may reach Erga without signing in. false: members-only (SSO). */
  readonly open: boolean;
  /** Who signs people in. "oidc": the gate with OIDC/OAuth provider(s). "access": Cloudflare Access in front of the shell. */
  readonly idp: "oidc" | "access";
  /** Where documents are served: "same" under Erga's domain, or "cross" on another site needing the hand-off. */
  readonly site: "same" | "cross";
  /** Addition: true when MCP's OAuth 2.1 authorization server is enabled. */
  readonly oauth: boolean;
  /** Addition: true when GET /api/health is exposed without auth (Worker inside; false on CloudFront). */
  readonly health: boolean;
}

/** Validated, unexpired credentials present on the request (`at`). Invalid/expired cookies count as false/"none". */
export interface GateState {
  /** Valid, unexpired shell identity (host-only shell cookie in OIDC; verified Access JWT in Access). */
  readonly person: boolean;
  /** Valid, unexpired member cookie (on shell: __Host-member or same-site member; on content/accept: content member). */
  readonly member: boolean;
  /** Authorization Bearer agent token in the request header. */
  readonly bearer: "none" | "good" | "bad";
  /** The identified person (from person, bearer, member if revocable, callback IO, or token grant) is on the deny list. */
  readonly denied: boolean;
  /** Short-lived handoff cookie on content/accept: "none", a gate-sealed "nonce", or the 20s "mark". */
  readonly nonce: "none" | "nonce" | "mark";
  /** Addition: valid, unexpired, host-only sign-in cookie binding state, PKCE verifier, OIDC nonce, idp, and return_to. */
  readonly signIn: boolean;
}

export type GateHost = "shell" | "content" | "accept" | "custom" | "other";

export type GateRoute = keyof typeof ROUTE_PATHS;

export type GateMethod = "GET" | "HEAD" | "POST" | "OPTIONS" | "other";

export type GateQuery = "none" | "good" | "bad";

export type GateForm = "none" | "unread" | "bad" | "register" | "grant-code" | "grant-refresh";

export type GateOrigin = "same-origin" | "same-site" | "cross-site" | "none";

export type GateIo = "none" | "ok" | "bad";

/** Incoming HTTP request classification (`on`). */
export interface GateEvent {
  readonly host: GateHost;
  readonly route: GateRoute;
  readonly method: GateMethod;
  /** true: browser document/frame navigation (including SW navigation) that can follow redirects/hops. false: API/script. */
  readonly page: boolean;
  readonly query: GateQuery;
  readonly form: GateForm;
  /** Addition: Origin / Sec-Fetch-Site relationship to the target host. */
  readonly origin: GateOrigin;
  /** Addition: Result of a prior `do.ask` platform network call, or "none" on initial entry. */
  readonly io: GateIo;
}

export type GateCookie = "shell" | "member" | "sign-in" | "nonce" | "mark";
export type GateValue = "ticket" | "code" | "token" | "refresh" | "client" | "metadata" | "token-header";

/** Cookies mutated and signed values emitted (`to`). */
export interface GateTo {
  readonly sets?: readonly GateCookie[];
  readonly ends?: readonly GateCookie[];
  readonly sends?: readonly GateValue[];
}

export type GateForward = "person" | "agent" | "member" | "none";

export type GateTarget = "idp" | "sign-in" | "return" | "vouch" | "accept" | "client" | "chooser";

export type GateAsk = "read-body" | "oidc-exchange";

/** Gate decision (`do`). */
export interface GateDo {
  readonly forward?: GateForward;
  readonly status?: number;
  readonly goes?: GateTarget;
  readonly says?: string;
  readonly ask?: GateAsk;
}

export type GateRow = Row<GateState, GateEvent, GateTo, GateDo, GateSetup>;

export type Confidence = "sure" | "likely" | "judgment";

export interface RowMeta {
  readonly req: string;
  readonly confidence: Confidence;
}

// ---------------------------------------------------------------- the intent machine rows (request gate)

export const GATE_ROWS = [
  // ---- 1. Unknown hosts, published custom domains, and health ----

  // Reject any unrecognized host in members-only mode so misrouted or spoofed Host headers fail closed.
  {
    id: "host.other.closed",
    for: { open: false },
    on: { host: "other" },
    do: { status: 404, says: "unknown-host" },
  },

  // Reject unrecognized hosts in open mode too unless configured as a custom site (Question #7 for Pete).
  {
    id: "host.other.open",
    for: { open: true },
    on: { host: "other" },
    do: { status: 404, says: "unknown-host" },
  },

  // Gate-owned /_edge/* paths never exist on published custom domains.
  {
    id: "custom.edge.none",
    on: { host: "custom", route: ["sign-in", "callback", "sign-out", "vouch", "accept"] },
    do: { status: 404, says: "not-found" },
  },

  // Published custom domains always serve public sites as nobody, ignoring all cookies and bearer tokens, in every deployment.
  {
    id: "custom.public",
    on: { host: "custom" },
    do: { forward: "none" },
  },

  // When health is enabled (Worker inside), GET /api/health on shell always forwards as nobody without authentication.
  {
    id: "health.ok",
    for: { health: true },
    on: { host: "shell", route: "health", method: "GET" },
    do: { forward: "none" },
  },

  // ---- 2. OAuth 2.1 agent endpoints (metadata, register, token) on shell when oauth is enabled ----

  // OAuth 2.1 protected-resource and authorization-server metadata is publicly readable on shell so agents can discover endpoints.
  {
    id: "oauth.metadata.ok",
    for: { oauth: true },
    on: { host: "shell", route: "metadata", method: ["GET", "HEAD"] },
    to: { sends: ["metadata"] },
    do: { status: 200 },
  },

  // Reject non-GET/HEAD requests to OAuth metadata.
  {
    id: "oauth.metadata.method",
    for: { oauth: true },
    on: { host: "shell", route: "metadata", method: ["POST", "OPTIONS", "other"] },
    do: { status: 405, says: "method-not-allowed" },
  },

  // Answer CORS preflight on dynamic client registration.
  {
    id: "oauth.register.options",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: "OPTIONS" },
    do: { status: 204 },
  },

  // Dynamic client registration only accepts POST (plus OPTIONS preflight above).
  {
    id: "oauth.register.method",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: ["GET", "HEAD", "other"] },
    do: { status: 405, says: "method-not-allowed" },
  },

  // Ask the platform to read and validate the registration JSON body before deciding.
  {
    id: "oauth.register.ask",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: "POST", form: "unread" },
    do: { ask: "read-body" },
  },

  // Valid client metadata with allowed redirect URIs receives a client_id (never a user token).
  {
    id: "oauth.register.ok",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: "POST", form: "register" },
    to: { sends: ["client"] },
    do: { status: 201 },
  },

  // Malformed client metadata or disallowed redirect URIs are rejected with 400.
  {
    id: "oauth.register.bad",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: "POST" },
    do: { status: 400, says: "invalid-client-metadata" },
  },

  // Answer CORS preflight on the OAuth 2.1 token endpoint.
  {
    id: "token.options",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: "OPTIONS" },
    do: { status: 204 },
  },

  // The OAuth 2.1 token endpoint only accepts POST (plus OPTIONS preflight above).
  {
    id: "token.method",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: ["GET", "HEAD", "other"] },
    do: { status: 405, says: "method-not-allowed" },
  },

  // Ask the platform to read the token request form body (must enforce Content-Type and max size identically across platforms).
  {
    id: "token.ask-body",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: "POST", form: "unread" },
    do: { ask: "read-body" },
  },

  // Reject authorization_code exchange if the person who approved the code is on the deny list.
  {
    id: "token.code.denied",
    for: { oauth: true },
    at: { denied: true },
    on: { host: "shell", route: "token", method: "POST", form: "grant-code" },
    do: { status: 400, says: "invalid-grant" },
  },

  // Exchange a valid, unexpired PKCE-verified authorization code for an agent access token (1h) and refresh grant (30d).
  {
    id: "token.code.ok",
    for: { oauth: true },
    at: { denied: false },
    on: { host: "shell", route: "token", method: "POST", form: "grant-code" },
    when: "code signature, expiry, client_id, redirect_uri, and PKCE S256 verifier match",
    to: { sends: ["token", "refresh"] },
    do: { status: 200 },
  },

  // Reject authorization_code exchanges whose signature, expiry, client_id, redirect_uri, or PKCE verifier fail.
  {
    id: "token.code.bad",
    for: { oauth: true },
    at: { denied: false },
    on: { host: "shell", route: "token", method: "POST", form: "grant-code" },
    do: { status: 400, says: "invalid-grant" },
  },

  // Reject refresh_token exchange immediately if the person is on the deny list.
  {
    id: "token.refresh.denied",
    for: { oauth: true },
    at: { denied: true },
    on: { host: "shell", route: "token", method: "POST", form: "grant-refresh" },
    do: { status: 400, says: "invalid-grant" },
  },

  // Exchange a valid, unexpired, client-bound refresh grant for a fresh access token (1h) and refresh grant.
  {
    id: "token.refresh.ok",
    for: { oauth: true },
    at: { denied: false },
    on: { host: "shell", route: "token", method: "POST", form: "grant-refresh" },
    when: "refresh grant signature, expiry, and client_id match",
    to: { sends: ["token", "refresh"] },
    do: { status: 200 },
  },

  // Reject invalid, expired, wrong-kind, or wrong-client refresh grants.
  {
    id: "token.refresh.bad",
    for: { oauth: true },
    at: { denied: false },
    on: { host: "shell", route: "token", method: "POST", form: "grant-refresh" },
    do: { status: 400, says: "invalid-grant" },
  },

  // Reject all unsupported grant types (implicit, password, client_credentials) and malformed token forms.
  {
    id: "token.bad",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: "POST" },
    do: { status: 400, says: "unsupported-grant" },
  },

  // ---- 3. Gate-owned OIDC sign-in & callback on shell (/_edge/sign-in, /_edge/callback) ----

  // Under Cloudflare Access there is no gate-driven sign-in or callback; reject both with 404.
  {
    id: "edge.access.none",
    for: { idp: "access" },
    on: { host: "shell", route: ["sign-in", "callback"] },
    do: { status: 404, says: "not-found" },
  },

  // Gate-owned /_edge/sign-out and /_edge/accept never exist on the shell host.
  {
    id: "edge.shell.none",
    on: { host: "shell", route: ["sign-out", "accept"] },
    do: { status: 404, says: "not-found" },
  },

  // Sign-in initiation only accepts GET browser redirects.
  {
    id: "signin.method",
    for: { idp: "oidc" },
    on: { host: "shell", route: "sign-in", method: ["HEAD", "POST", "OPTIONS", "other"] },
    do: { status: 405, says: "method-not-allowed" },
  },

  // Reject sign-in initiation when the requested IdP name is unknown (or missing in multi-IdP mode).
  {
    id: "signin.unknown-idp",
    for: { idp: "oidc" },
    on: { host: "shell", route: "sign-in", method: "GET", query: "bad" },
    do: { status: 404, says: "not-found" },
  },

  // Start OIDC sign-in: set host-only 10m sign-in cookie (state, PKCE verifier, nonce, idp, safe local return_to) and redirect to IdP.
  {
    id: "signin.oidc.start",
    for: { idp: "oidc" },
    on: { host: "shell", route: "sign-in", method: "GET", query: ["none", "good"] },
    to: { sets: ["sign-in"] },
    do: { status: 302, goes: "idp" },
  },

  // OIDC callback only accepts GET redirects from the identity provider.
  {
    id: "callback.method",
    for: { idp: "oidc" },
    on: { host: "shell", route: "callback", method: ["HEAD", "POST", "OPTIONS", "other"] },
    do: { status: 405, says: "method-not-allowed" },
  },

  // Reject callbacks with no valid host-only sign-in cookie to prevent Login CSRF and session swapping.
  {
    id: "callback.no-cookie",
    for: { idp: "oidc" },
    at: { signIn: false },
    on: { host: "shell", route: "callback", method: "GET" },
    do: { status: 400, says: "missing-sign-in" },
  },

  // When the IdP returns an error/cancel in open mode (with chooser), clear sign-in and return to the chooser page.
  {
    id: "callback.cancel.open",
    for: { open: true, idp: "oidc" },
    at: { signIn: true },
    on: { host: "shell", route: "callback", method: "GET", query: ["none", "bad"] },
    when: "query state matches the sign-in cookie state",
    to: { ends: ["sign-in"] },
    do: { status: 302, goes: "chooser" },
  },

  // When the IdP returns an error/cancel in SSO mode (no chooser), clear sign-in and STOP with 400 (never redirect to / into an IdP loop; F3).
  {
    id: "callback.cancel.sso",
    for: { open: false, idp: "oidc" },
    at: { signIn: true },
    on: { host: "shell", route: "callback", method: "GET", query: ["none", "bad"] },
    when: "query state matches the sign-in cookie state",
    to: { ends: ["sign-in"] },
    do: { status: 400, says: "sign-in-canceled" },
  },

  // When the callback state matches the host-only sign-in cookie, ask the platform to trade the code with PKCE and verify ID token claims.
  {
    id: "callback.ask",
    for: { idp: "oidc" },
    at: { signIn: true },
    on: { host: "shell", route: "callback", method: "GET", query: "good", io: "none" },
    when: "query state matches the sign-in cookie state",
    do: { ask: "oidc-exchange" },
  },

  // Reject callbacks whose state mismatches the sign-in cookie, and clear the sign-in cookie (Login CSRF / session-swap defense; F7).
  {
    id: "callback.state-mismatch",
    for: { idp: "oidc" },
    at: { signIn: true },
    on: { host: "shell", route: "callback", method: "GET", io: "none" },
    to: { ends: ["sign-in"] },
    do: { status: 400, says: "state-mismatch" },
  },

  // Reject failed OIDC exchanges (bad code, wrong iss/aud/azp/nonce/nbf/exp) and clear the sign-in cookie.
  {
    id: "callback.io-bad",
    for: { idp: "oidc" },
    at: { signIn: true },
    on: { host: "shell", route: "callback", method: "GET", query: "good", io: "bad" },
    to: { ends: ["sign-in"] },
    do: { status: 400, says: "oidc-failed" },
  },

  // A person on the deny list MUST NOT receive shell or member cookies at OIDC callback; clear all auth cookies and refuse (F1).
  {
    id: "callback.denied",
    for: { idp: "oidc" },
    at: { signIn: true, denied: true },
    on: { host: "shell", route: "callback", method: "GET", query: "good", io: "ok" },
    to: { ends: ["sign-in", "shell", "member"] },
    do: { status: 403, says: "denied" },
  },

  // Successful OIDC callback ends sign-in, sets host-only shell + member (domain-scoped if same-site, __Host-member if cross-site), and returns safely.
  {
    id: "callback.ok",
    for: { idp: "oidc" },
    at: { signIn: true, denied: false },
    on: { host: "shell", route: "callback", method: "GET", query: "good", io: "ok" },
    when: "query state matches sign-in cookie, idp matches, and return_to is a non-looping local path",
    to: { ends: ["sign-in"], sets: ["shell", "member"] },
    do: { status: 302, goes: "return" },
  },

  // Reject mismatched IdP or tampered callback resume after OIDC exchange.
  {
    id: "callback.resume-bad",
    for: { idp: "oidc" },
    at: { signIn: true, denied: false },
    on: { host: "shell", route: "callback", method: "GET", query: "good", io: "ok" },
    to: { ends: ["sign-in"] },
    do: { status: 400, says: "state-mismatch" },
  },

  // ---- 4. Cross-site hand-off (vouch on shell; accept & sign-out on accept host) ----

  // In same-site mode, the accept host and shell vouch endpoint are inactive.
  {
    id: "handoff.same.accept-none",
    for: { site: "same" },
    on: { host: "accept" },
    do: { status: 404, says: "not-found" },
  },

  // In same-site mode, shell vouch is inactive (documents share the shell's site cookie directly).
  {
    id: "handoff.same.vouch-none",
    for: { site: "same" },
    on: { host: "shell", route: "vouch" },
    do: { status: 404, says: "not-found" },
  },

  // Vouch only accepts GET browser hops.
  {
    id: "vouch.method",
    for: { site: "cross" },
    on: { host: "shell", route: "vouch", method: ["HEAD", "POST", "OPTIONS", "other"] },
    do: { status: 405, says: "method-not-allowed" },
  },

  // A removed person cannot vouch for a cross-site handoff ticket; clear shell member cookie and refuse (F1).
  {
    id: "vouch.denied",
    for: { site: "cross" },
    at: { member: true, denied: true },
    on: { host: "shell", route: "vouch", method: "GET" },
    to: { ends: ["member"] },
    do: { status: 403, says: "denied" },
  },

  // Without a valid __Host-member cookie on shell, a page hop in OIDC mode goes to sign-in; Access or non-page gets 401.
  {
    id: "vouch.unauth.oidc-page",
    for: { idp: "oidc", site: "cross" },
    at: { member: false },
    on: { host: "shell", route: "vouch", method: "GET", page: true },
    do: { status: 302, goes: "sign-in" },
  },

  // Non-page vouch or unauthenticated vouch under Access fails closed with 401 (never leaking query validation).
  {
    id: "vouch.unauth",
    for: { site: "cross" },
    at: { member: false },
    on: { host: "shell", route: "vouch", method: "GET" },
    do: { status: 401, says: "unauthenticated" },
  },

  // Reject malformed vouch queries (non-content back URL or invalid 43-char base64url nonce hash).
  {
    id: "vouch.bad-query",
    for: { site: "cross" },
    at: { member: true, denied: false },
    on: { host: "shell", route: "vouch", method: "GET", query: ["none", "bad"] },
    do: { status: 400, says: "invalid-vouch" },
  },

  // A member's browser on shell receives a 60s signed ticket bound to the nonce hash via a 200 meta-refresh hop to accept only.
  {
    id: "vouch.ok",
    for: { site: "cross" },
    at: { member: true, denied: false },
    on: { host: "shell", route: "vouch", method: "GET", query: "good" },
    to: { sends: ["ticket"] },
    do: { status: 200, goes: "accept" },
  },

  // Only accept and sign-out exist on the dedicated accept host (no documents ever run here).
  {
    id: "accept.other-route",
    for: { site: "cross" },
    on: {
      host: "accept",
      route: [
        "health",
        "public",
        "metadata",
        "register",
        "authorize",
        "device",
        "device-verify",
        "token",
        "sign-in",
        "callback",
        "vouch",
        "app",
      ],
    },
    do: { status: 404, says: "not-found" },
  },

  // Reject non-GET requests on accept host endpoints.
  {
    id: "accept.method",
    for: { site: "cross" },
    on: { host: "accept", route: ["accept", "sign-out"], method: ["HEAD", "POST", "OPTIONS", "other"] },
    do: { status: 405, says: "method-not-allowed" },
  },

  // Reject malformed accept queries (missing/forged/expired ticket or non-content back URL).
  {
    id: "accept.bad-query",
    for: { site: "cross" },
    on: { host: "accept", route: "accept", method: "GET", query: ["none", "bad"] },
    do: { status: 400, says: "invalid-ticket" },
  },

  // A valid ticket arriving with no nonce cookie at all indicates a browser that dropped the frame's cookie (show unsupported page, stop).
  {
    id: "accept.unsupported",
    for: { site: "cross" },
    at: { nonce: "none" },
    on: { host: "accept", route: "accept", method: "GET", query: "good" },
    do: { status: 400, says: "unsupported" },
  },

  // Redeem a valid ticket bound to this browser's gate-sealed nonce once: set partitioned member + 20s mark and hop back to content (F2).
  {
    id: "accept.ok",
    for: { site: "cross" },
    at: { nonce: "nonce" },
    on: { host: "accept", route: "accept", method: "GET", query: "good" },
    when: "gate-sealed nonce hash matches ticket and ticket has not been redeemed",
    to: { sets: ["member", "mark"] },
    do: { status: 200, goes: "return" },
  },

  // Reject tickets whose nonce does not match or that were already redeemed (mark replaced nonce).
  {
    id: "accept.bad-nonce",
    for: { site: "cross" },
    at: { nonce: ["nonce", "mark"] },
    on: { host: "accept", route: "accept", method: "GET", query: "good" },
    do: { status: 400, says: "invalid-ticket" },
  },

  // Reject cross-site/document logout CSRF on accept sign-out unless requested from a trusted shell/same-origin context (F9).
  {
    id: "accept.signout.csrf",
    for: { open: false, site: "cross" },
    at: { member: true },
    on: { host: "accept", route: "sign-out", method: "GET", origin: "same-site" },
    do: { status: 403, says: "cross-origin" },
  },

  // Accept sign-out clears cross-site member and nonce/mark cookies for a member's browser (or anyone in open mode).
  {
    id: "accept.signout.ok",
    for: { open: false, site: "cross" },
    at: { member: true },
    on: { host: "accept", route: "sign-out", method: "GET", origin: ["same-origin", "cross-site", "none"] },
    to: { ends: ["member", "nonce"] },
    do: { status: 200 },
  },

  // In open mode, accept sign-out clears content member and nonce cookies without requiring a member proof.
  {
    id: "accept.signout.open",
    for: { open: true, site: "cross" },
    on: { host: "accept", route: "sign-out", method: "GET" },
    to: { ends: ["member", "nonce"] },
    do: { status: 200 },
  },

  // Unauthenticated accept sign-out in SSO mode fails closed with 401 without mutating cookies.
  {
    id: "accept.signout.unauth",
    for: { open: false, site: "cross" },
    at: { member: false },
    on: { host: "accept", route: "sign-out", method: "GET" },
    do: { status: 401, says: "unauthenticated" },
  },

  // ---- 5. Content origin (untrusted document pages) ----

  // Gate-owned /_edge/* paths never exist on untrusted content origins.
  {
    id: "content.edge.none",
    on: { host: "content", route: ["sign-in", "callback", "sign-out", "vouch", "accept"] },
    do: { status: 404, says: "not-found" },
  },

  // If a content member cookie belongs to a person on the deny list, clear it and refuse content access (F1).
  {
    id: "content.denied",
    at: { member: true, denied: true },
    on: { host: "content" },
    to: { ends: ["member"] },
    do: { status: 403, says: "denied" },
  },

  // A valid, non-denied member cookie opens the content origin, forwarded strictly as "member" (never "person" or "agent").
  {
    id: "content.member",
    at: { member: true, denied: false },
    on: { host: "content" },
    do: { forward: "member" },
  },

  // In open mode, content without a member cookie still opens as nobody.
  {
    id: "content.open.anon",
    for: { open: true },
    at: { member: false },
    on: { host: "content" },
    do: { forward: "none" },
  },

  // In same-site SSO mode or for any non-page/non-GET content request without a member cookie, return 401 (no handoff in same-site or non-page).
  {
    id: "content.same-or-nonpage.unauth",
    for: { open: false, site: "same" },
    at: { member: false },
    on: { host: "content" },
    do: { status: 401, says: "unauthenticated" },
  },

  // Cross-site non-page or non-GET content requests without a member cookie fail closed with 401.
  {
    id: "content.cross.nonpage",
    for: { open: false, site: "cross" },
    at: { member: false },
    on: { host: "content", page: false },
    do: { status: 401, says: "unauthenticated" },
  },

  // Cross-site non-GET page requests without a member cookie fail closed with 401.
  {
    id: "content.cross.nonget",
    for: { open: false, site: "cross" },
    at: { member: false },
    on: { host: "content", method: ["HEAD", "POST", "OPTIONS", "other"], page: true },
    do: { status: 401, says: "unauthenticated" },
  },

  // If the 20s signed mark is already present without a member cookie, stop with 401 unsupported page instead of looping.
  {
    id: "content.cross.loop",
    for: { open: false, site: "cross" },
    at: { member: false, nonce: "mark" },
    on: { host: "content", method: "GET", page: true },
    do: { status: 401, says: "unsupported" },
  },

  // First cross-site document page load sets a 2m gate-sealed nonce cookie and hops (200 meta-refresh) to shell vouch.
  {
    id: "content.cross.handoff",
    for: { open: false, site: "cross" },
    at: { member: false, nonce: ["none", "nonce"] },
    on: { host: "content", method: "GET", page: true },
    to: { sets: ["nonce"] },
    do: { status: 200, goes: "vouch" },
  },

  // ---- 6. Shell pass-through: Bearer/Person auth, authorize, device, public, and app ----

  // An invalid or expired Bearer token on shell always returns 401 invalid_token (never falls back to cookie or redirects).
  {
    id: "shell.bearer.bad",
    at: { bearer: "bad" },
    on: { host: "shell" },
    do: { status: 401, says: "invalid-token" },
  },

  // A valid Bearer token belonging to a removed person is rejected immediately on shell.
  {
    id: "shell.bearer.denied",
    at: { bearer: "good", denied: true },
    on: { host: "shell" },
    do: { status: 401, says: "denied" },
  },

  // A removed person's browser session on shell is rejected immediately and their shell + member cookies are cleared (F1).
  {
    id: "shell.person.denied",
    at: { bearer: "none", person: true, denied: true },
    on: { host: "shell" },
    to: { ends: ["shell", "member"] },
    do: { status: 403, says: "denied" },
  },

  // An agent carrying a valid Bearer token can NEVER reach human-only OAuth authorize or device-verification pages (F8).
  {
    id: "shell.agent.no-approve",
    for: { oauth: true },
    at: { bearer: "good", denied: false },
    on: { host: "shell", route: ["authorize", "device-verify"] },
    do: { status: 403, says: "agent-forbidden" },
  },

  // Authorize only accepts GET (consent display) and POST (explicit approval/denial; F8).
  {
    id: "authorize.method",
    for: { oauth: true },
    at: { bearer: "none" },
    on: { host: "shell", route: "authorize", method: ["HEAD", "OPTIONS", "other"] },
    do: { status: 405, says: "method-not-allowed" },
  },

  // Unauthenticated browser GET on authorize under OIDC redirects to sign-in (or chooser in open mode) to sign in first.
  {
    id: "authorize.unauth.oidc-page",
    for: { idp: "oidc", oauth: true },
    at: { bearer: "none", person: false },
    on: { host: "shell", route: "authorize", method: "GET", page: true },
    do: { status: 302, goes: "sign-in" },
  },

  // Unauthenticated authorize requests under Access, non-page calls, or POST fail closed with 401.
  {
    id: "authorize.unauth",
    for: { oauth: true },
    at: { bearer: "none", person: false },
    on: { host: "shell", route: "authorize", method: ["GET", "POST"] },
    do: { status: 401, says: "unauthenticated" },
  },

  // Block cross-site and same-site-document POSTs to authorize at the gate (defense-in-depth for same-site docs; F6).
  {
    id: "authorize.post.origin",
    for: { oauth: true },
    at: { bearer: "none", person: true, denied: false },
    on: { host: "shell", route: "authorize", method: "POST", origin: ["cross-site", "same-site", "none"] },
    do: { status: 403, says: "cross-origin" },
  },

  // Reject malformed OAuth authorize queries (missing S256 PKCE, disallowed redirect_uri, invalid client) before Erga sees them.
  {
    id: "authorize.bad-query",
    for: { oauth: true },
    at: { bearer: "none", person: true, denied: false },
    on: { host: "shell", route: "authorize", method: ["GET", "POST"], query: ["none", "bad"] },
    do: { status: 400, says: "invalid-request" },
  },

  // Valid authorize request from a signed-in person forwards to Erga for explicit browser consent (gate mints code only on POST via `after`).
  {
    id: "authorize.ok",
    for: { oauth: true },
    at: { bearer: "none", person: true, denied: false },
    on: { host: "shell", route: "authorize", method: ["GET", "POST"], query: "good" },
    do: { forward: "person" },
  },

  // RFC 8628 headless device start & poll POST endpoints forward as nobody so unauthenticated CLI/bridge clients can start & poll.
  {
    id: "device.post.ok",
    for: { oauth: true },
    on: { host: "shell", route: "device", method: "POST" },
    do: { forward: "none" },
  },

  // Public agent discovery/bootstrap assets (GET /llms.txt, GET /bridge/*) pass through with the caller (or nobody) when OAuth is on.
  {
    id: "public.agent.ok",
    for: { oauth: true },
    at: { bearer: "good", denied: false },
    on: { host: "shell", route: "public", method: "GET" },
    do: { forward: "agent" },
  },

  // Public agent discovery/bootstrap assets pass through as person when signed in.
  {
    id: "public.person.ok",
    for: { oauth: true },
    at: { bearer: "none", person: true, denied: false },
    on: { host: "shell", route: "public", method: "GET" },
    do: { forward: "person" },
  },

  // Public agent discovery/bootstrap assets pass through as nobody when unauthenticated.
  {
    id: "public.anon.ok",
    for: { oauth: true },
    at: { bearer: "none", person: false },
    on: { host: "shell", route: "public", method: "GET" },
    do: { forward: "none" },
  },

  // A valid, non-denied Bearer token on shell forwards to Erga strictly as "agent" (never escalated to "person").
  {
    id: "app.bearer.ok",
    at: { bearer: "good", denied: false },
    on: { host: "shell" },
    do: { forward: "agent" },
  },

  // Block cross-site and same-site-document state-changing requests authenticated only by shell cookie (CSRF defense-in-depth; F6).
  {
    id: "app.person.cross-origin",
    at: { bearer: "none", person: true, denied: false },
    on: { host: "shell", method: ["POST", "other"], origin: ["cross-site", "same-site"] },
    do: { status: 403, says: "cross-origin" },
  },

  // A signed-in person loading a shell page without a shell member cookie is forwarded as "person" and receives a member cookie.
  {
    id: "app.person.page.mint-member",
    at: { bearer: "none", person: true, denied: false, member: false },
    on: { host: "shell", method: "GET", page: true },
    to: { sets: ["member"] },
    do: { forward: "person" },
  },

  // A signed-in, non-denied person on shell (already holding a member cookie, or non-page request) is forwarded as "person" with no extra cookie.
  {
    id: "app.person.ok",
    at: { bearer: "none", person: true, denied: false },
    on: { host: "shell" },
    do: { forward: "person" },
  },

  // In open mode, an unauthenticated request to shell reaches Erga as nobody.
  {
    id: "app.anon.open",
    for: { open: true },
    at: { bearer: "none", person: false },
    on: { host: "shell" },
    do: { forward: "none" },
  },

  // In members-only OIDC mode, an unauthenticated browser page load on shell redirects to /_edge/sign-in?next=...
  {
    id: "app.anon.oidc.page",
    for: { open: false, idp: "oidc" },
    at: { bearer: "none", person: false },
    on: { host: "shell", method: "GET", page: true },
    do: { status: 302, goes: "sign-in" },
  },

  // Any other unauthenticated request to shell in members-only mode (API calls, non-GETs, or missing Access proof) fails closed with 401.
  {
    id: "app.anon.deny",
    for: { open: false },
    at: { bearer: "none", person: false },
    on: { host: "shell" },
    do: { status: 401, says: "unauthenticated" },
  },
] as const satisfies readonly GateRow[];

export type GateRowId = (typeof GATE_ROWS)[number]["id"];

/** Traceability metadata (requirement number + confidence) for every row in GATE_ROWS. */
export const ROW_META: Readonly<Record<GateRowId, RowMeta>> = {
  "host.other.closed": { req: "R1", confidence: "sure" },
  "host.other.open": { req: "R1", confidence: "judgment" },
  "custom.edge.none": { req: "R3", confidence: "sure" },
  "custom.public": { req: "R3", confidence: "sure" },
  "health.ok": { req: "R2", confidence: "sure" },
  "oauth.metadata.ok": { req: "R14", confidence: "sure" },
  "oauth.metadata.method": { req: "R14", confidence: "likely" },
  "oauth.register.options": { req: "R14", confidence: "sure" },
  "oauth.register.method": { req: "R14", confidence: "sure" },
  "oauth.register.ask": { req: "R14", confidence: "sure" },
  "oauth.register.ok": { req: "R14", confidence: "sure" },
  "oauth.register.bad": { req: "R14", confidence: "sure" },
  "token.options": { req: "R17", confidence: "sure" },
  "token.method": { req: "R17", confidence: "sure" },
  "token.ask-body": { req: "R17", confidence: "sure" },
  "token.code.denied": { req: "R8,R17", confidence: "sure" },
  "token.code.ok": { req: "R17", confidence: "sure" },
  "token.code.bad": { req: "R17", confidence: "sure" },
  "token.refresh.denied": { req: "R8,R17", confidence: "sure" },
  "token.refresh.ok": { req: "R17", confidence: "sure" },
  "token.refresh.bad": { req: "R17", confidence: "sure" },
  "token.bad": { req: "R17", confidence: "sure" },
  "edge.access.none": { req: "R10", confidence: "sure" },
  "edge.shell.none": { req: "R13", confidence: "sure" },
  "signin.method": { req: "R9", confidence: "likely" },
  "signin.unknown-idp": { req: "R9", confidence: "sure" },
  "signin.oidc.start": { req: "R9", confidence: "sure" },
  "callback.method": { req: "R9", confidence: "likely" },
  "callback.no-cookie": { req: "R9", confidence: "sure" },
  "callback.cancel.open": { req: "R9", confidence: "sure" },
  "callback.cancel.sso": { req: "R9", confidence: "sure" },
  "callback.ask": { req: "R9", confidence: "sure" },
  "callback.state-mismatch": { req: "R9", confidence: "sure" },
  "callback.io-bad": { req: "R9", confidence: "sure" },
  "callback.denied": { req: "R8,R9", confidence: "sure" },
  "callback.ok": { req: "R9,R12", confidence: "sure" },
  "callback.resume-bad": { req: "R9", confidence: "sure" },
  "handoff.same.accept-none": { req: "R12", confidence: "sure" },
  "handoff.same.vouch-none": { req: "R12", confidence: "sure" },
  "vouch.method": { req: "R13", confidence: "likely" },
  "vouch.denied": { req: "R8,R13", confidence: "sure" },
  "vouch.unauth.oidc-page": { req: "R9,R13", confidence: "sure" },
  "vouch.unauth": { req: "R10,R13", confidence: "sure" },
  "vouch.bad-query": { req: "R13", confidence: "sure" },
  "vouch.ok": { req: "R13", confidence: "sure" },
  "accept.other-route": { req: "R13", confidence: "sure" },
  "accept.method": { req: "R13", confidence: "likely" },
  "accept.bad-query": { req: "R13", confidence: "sure" },
  "accept.unsupported": { req: "R13", confidence: "sure" },
  "accept.ok": { req: "R13", confidence: "sure" },
  "accept.bad-nonce": { req: "R13", confidence: "sure" },
  "accept.signout.csrf": { req: "R11", confidence: "judgment" },
  "accept.signout.ok": { req: "R11", confidence: "sure" },
  "accept.signout.open": { req: "R11", confidence: "sure" },
  "accept.signout.unauth": { req: "R11", confidence: "sure" },
  "content.edge.none": { req: "R12", confidence: "sure" },
  "content.denied": { req: "R8,R12", confidence: "likely" },
  "content.member": { req: "R12", confidence: "sure" },
  "content.open.anon": { req: "R4,R12", confidence: "sure" },
  "content.same-or-nonpage.unauth": { req: "R12", confidence: "sure" },
  "content.cross.nonpage": { req: "R12", confidence: "sure" },
  "content.cross.nonget": { req: "R12", confidence: "sure" },
  "content.cross.loop": { req: "R13", confidence: "sure" },
  "content.cross.handoff": { req: "R12,R13", confidence: "sure" },
  "shell.bearer.bad": { req: "R18", confidence: "sure" },
  "shell.bearer.denied": { req: "R8,R18", confidence: "sure" },
  "shell.person.denied": { req: "R8", confidence: "sure" },
  "shell.agent.no-approve": { req: "R15,R16,R18", confidence: "sure" },
  "authorize.method": { req: "R15", confidence: "sure" },
  "authorize.unauth.oidc-page": { req: "R9,R15", confidence: "sure" },
  "authorize.unauth": { req: "R10,R15", confidence: "sure" },
  "authorize.post.origin": { req: "R15", confidence: "sure" },
  "authorize.bad-query": { req: "R15", confidence: "sure" },
  "authorize.ok": { req: "R15", confidence: "sure" },
  "device.post.ok": { req: "R16", confidence: "sure" },
  "public.agent.ok": { req: "R5,R18", confidence: "sure" },
  "public.person.ok": { req: "R5", confidence: "sure" },
  "public.anon.ok": { req: "R5", confidence: "sure" },
  "app.bearer.ok": { req: "R7,R18", confidence: "sure" },
  "app.person.cross-origin": { req: "R7", confidence: "judgment" },
  "app.person.page.mint-member": { req: "R12", confidence: "sure" },
  "app.person.ok": { req: "R7,R9,R10", confidence: "sure" },
  "app.anon.open": { req: "R4", confidence: "sure" },
  "app.anon.oidc.page": { req: "R9", confidence: "sure" },
  "app.anon.deny": { req: "R1,R9,R10", confidence: "sure" },
};

// ---------------------------------------------------------------- response-phase signing rows (`after`)

export interface AfterState {
  readonly caller: "person" | "agent" | "member" | "none";
}

export interface AfterEvent {
  readonly host: GateHost;
  readonly route: "authorize" | "app";
  readonly method: "GET" | "POST" | "other";
  readonly origin: GateOrigin;
  readonly ask: "none" | "out" | "code" | "deny" | "token" | "bad";
  readonly query: "good" | "bad";
}

export type AfterRow = Row<AfterState, AfterEvent, GateTo, GateDo, GateSetup>;

/**
 * Response-phase signing (`gate/core.ts: after()`): Erga authorizes and sets `x-erga-gate`, and only the gate signs
 * credentials or ends cookies. Agents NEVER mint codes or tokens, and mutations require a same-origin browser POST.
 */
export const AFTER_ROWS = [
  // Only responses on the shell host may ask the gate for anything; documents on content never can.
  {
    id: "after.non-shell",
    on: { host: ["content", "accept", "custom", "other"] },
    do: { says: "ignore" },
  },

  // No ask header: pass response through unchanged.
  {
    id: "after.none",
    on: { host: "shell", ask: "none" },
    do: { says: "ignore" },
  },

  // Sign-out (`out`): clear shell and shell's member cookie (same-site domain member or cross-site __Host-member).
  {
    id: "after.out",
    on: { host: "shell", ask: "out" },
    to: { ends: ["shell", "member"] },
    do: { says: "clear" },
  },

  // Agents, members, and unauthenticated callers can NEVER mint codes, denials, or tokens via `after`.
  {
    id: "after.not-person",
    at: { caller: ["agent", "member", "none"] },
    on: { host: "shell", ask: ["code", "deny", "token", "bad"] },
    do: { says: "ignore" },
  },

  // Credential minting in `after` requires POST (never GET).
  {
    id: "after.not-post",
    at: { caller: "person" },
    on: { host: "shell", method: ["GET", "other"], ask: ["code", "deny", "token", "bad"] },
    do: { says: "ignore" },
  },

  // Defense-in-depth: credential minting in `after` requires a same-origin browser POST (blocks same-site doc CSRF; F6).
  {
    id: "after.cross-origin",
    at: { caller: "person" },
    on: { host: "shell", method: "POST", origin: ["cross-site", "same-site"], ask: ["code", "deny", "token"] },
    do: { says: "ignore" },
  },

  // Explicit POST approval on /oauth/authorize (with OAuth enabled and valid query) mints a 60s PKCE-bound code to the client redirect.
  {
    id: "after.code",
    for: { oauth: true },
    at: { caller: "person" },
    on: { host: "shell", route: "authorize", method: "POST", origin: ["same-origin", "none"], ask: "code", query: "good" },
    when: "grant ID is valid base64url <= 64 chars",
    to: { sends: ["code"] },
    do: { status: 302, goes: "client" },
  },

  // Explicit POST denial on /oauth/authorize redirects back to the client with error=access_denied.
  {
    id: "after.deny",
    for: { oauth: true },
    at: { caller: "person" },
    on: { host: "shell", route: "authorize", method: "POST", origin: ["same-origin", "none"], ask: "deny", query: "good" },
    do: { status: 302, goes: "client", says: "access-denied" },
  },

  // A person's POST creating a pasted agent token mints an agent token in x-erga-token bounded by grantDays.
  {
    id: "after.token",
    at: { caller: "person" },
    on: { host: "shell", method: "POST", origin: ["same-origin", "none"], ask: "token" },
    when: "grant ID is valid and requested end > now",
    to: { sends: ["token-header"] },
    do: { says: "token" },
  },

  // Any malformed, invalid-query, or disabled-oauth ask is safely ignored.
  {
    id: "after.ignore",
    at: { caller: "person" },
    on: { host: "shell", method: "POST" },
    do: { says: "ignore" },
  },
] as const satisfies readonly AfterRow[];

export type AfterRowId = (typeof AFTER_ROWS)[number]["id"];

export const AFTER_META: Readonly<Record<AfterRowId, RowMeta>> = {
  "after.non-shell": { req: "R12", confidence: "sure" },
  "after.none": { req: "R7", confidence: "sure" },
  "after.out": { req: "R11", confidence: "sure" },
  "after.not-person": { req: "R15,R18", confidence: "sure" },
  "after.not-post": { req: "R15", confidence: "sure" },
  "after.cross-origin": { req: "R15", confidence: "judgment" },
  "after.code": { req: "R15", confidence: "sure" },
  "after.deny": { req: "R15", confidence: "sure" },
  "after.token": { req: "R18", confidence: "sure" },
  "after.ignore": { req: "R1", confidence: "sure" },
};
