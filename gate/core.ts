// The gate: the one check in front of every request, in every configuration. Plain functions that read a request and
// give an answer (a redirect, a cookie, a token) or who is calling (`Caller`): `gate`, for a request; `signedIn` and
// `after`, for what follows it. It does no IO: it reads no body, calls no network and keeps no state, and its only
// tools are HMAC and SHA-256 (`Port`). So it runs as it is in CloudFront Functions (in front of Erga, on AWS) and
// inside Erga's own Worker (on Cloudflare, and wherever anyone may come in). `gate` is three parts in turn (`agents`,
// `edge`, `pass`): on CloudFront each part is a function of its own, for its own paths (`PATTERNS`), under
// CloudFront's 10 KB (tests/unit/gate/gate-mounts.test.ts holds each there).
//
// Every decision about who may pass is in this folder, and most of them in this file. The two that need the network
// are beside it: the check of Cloudflare Access's proof (access.ts) and the sign-in's code exchange (oidc.ts). A mount
// (gate/mounts/) decides nothing: it turns its platform's request into a `Req`, does what an answer asks, calls those
// two, and reads /oauth/token's body into a header (`formOf`). No other folder holds a list of open paths or a check of a
// sign-in (tests/rules/gate-one-place.test.ts).
//
// The configuration decides what runs, never a second design:
//
//   open       anyone may come in (OAuth mode): a request with no proof goes on as nobody. Else (SSO) only a request
//              with a proof goes on.
//   idp        who signs people in: OIDC issuers by name, or "access" (Cloudflare Access in front of the shell's host:
//              the mount gives each request's person, as access.ts found them, and the gate has no sign-in, no
//              callback and no shell cookie of its own).
//   content    the documents' domain. Under the shell's host (pages.erga.dev under erga.dev): one member cookie for the
//              shell's domain, and no vouch, accept, ticket or nonce. Anywhere else: the hand-off below.
//
// Every value is `<kind>.<claims>.<HMAC>` (seal), under the one edge key:
//
//   s  shell cookie   the person (provider, subject, email, name), 30 days (Config.hours). __Host-, HttpOnly, Lax.
//   m  member cookie  a member is here: their issuer and subject, no document. Ends with the shell cookie.
//   t  ticket         a nonce's hash, the member and the member cookie's end, 60 seconds, in an address to the accept
//                     host only.
//   i  sign-in state  the state, the PKCE verifier and where to go after, 10 minutes. __Host-, HttpOnly, Lax.
//   a  agent token    the person and a grant's ID, 1 hour (or the time its person chose, on the page). A bearer token.
//                     From a code: with the mark of the code's exchange that made it (`x`).
//   c  code           the person and the grant, with the client, its redirect and its PKCE challenge, 60 seconds.
//   w  wire           the caller, from CloudFront's request function to its response function, 60 seconds
//                     (gate/mounts/aws/cloudfront.ts, WIRE).
//   r  refresh grant  the same as the token, with the client, until the grant's end.
//   d  the mark       the accept gave this browser the member cookie, 20 seconds. In the nonce's cookie, after it.
//   (the nonce says nothing: an HMAC of the request's ID, 120 seconds, in a cookie of the content domain.)
//
// The hand-off, when content is on another site (the frame has no cookie there, and sign-in can't run in a frame):
//
//   <id>.<content>/...             no member cookie: on to the shell's vouch, with a nonce cookie and the nonce's hash
//   <shell>/_edge/vouch            reads __Host-member (SameSite=None: the frame's request comes from another site's
//                                  page, and no browser sends a Lax cookie with it): on to the accept host, with a
//                                  ticket
//   accept.<content>/_edge/accept  the ticket is good and its hash is this browser's nonce: the member cookie for the
//                                  content domain (Partitioned), and back
//
// Each of the three steps answers a page that goes on by itself (`hop`: a meta refresh), never a 302.
// The hand-off needs a browser that keeps a cookie set in a frame on another site (Partitioned). From the browsers'
// documentation (not tested): Chrome and Edge 114, Firefox 103, Safari 26.2 on macOS 26.2, any browser on iOS or
// iPadOS 26.2. An older browser's nonce never comes to the accept: it gets a page that says so (`unsupported`), each
// time, and nothing goes on from there. Content on the shell's site opens in every browser.
// Trap: WebKit sends no cookie at all, not even the shell's own SameSite=None one, with a frame's request that a 302
// from another site started; with a request that the other site's page started, it sends them (observed in Playwright
// WebKit 26.6). A page costs no more requests than a redirect.
//
// What answers a request with no proof, where not everyone may come in: only these. Anything else is a 401 or a 404,
// and nothing else goes on to Erga.
//
//   the agents' metadata, /oauth/token,   an agent's app has no proof before its token. The token endpoint gives one
//   /oauth/register                       only for a code with its PKCE verifier, or for a refresh grant; register
//                                         keeps nothing, and takes only redirects that authorize takes anyway.
//   /_edge/sign-in, /_edge/callback       where a proof is made. The callback counts only with the browser's state.
//   a document's page (other site)        a page that goes on to the vouch, and a nonce: nothing of the document.
//   a custom domain (Config.sites)        its published site, as nobody: an admin published it there, for everyone.
//                                         Erga answers nothing else at that host (server/app.ts).
//   accept.<content>/_edge/accept         its proof is the ticket, with the browser's nonce.
//
// The vouch and sign-out's frame on the accept host need a member cookie.
//
// Removal (an admin took a person's access away before their proofs end): every value that lets a person through
// names them (the shell cookie, the member cookie, the ticket, a token, a code, a grant), and the gate asks the deny
// list (`Port.denied`) each time it reads one. A removed person gets a refusal, and their browser's cookies end.
// Who feeds the list: inside Erga's Worker, Erga's directory (server/identity/mount.ts). In front of Erga (CloudFront)
// nothing does: a function can read only its KeyValueStore, and no code writes a `deny:` key there. So the gate names
// the member to Erga (`Caller`), and Erga refuses a removed member's request itself (server/identity/mount.ts).
//
// Behind Cloudflare Access, Access must let the paths through that carry no proof of its own (`ACCESS_OPEN`): there the
// gate checks its own values, as everywhere. Every other path of the shell comes with Access's proof, or goes nowhere.
// A gate in front proves itself to Erga with a key (`front`): Erga answers no request without it.
//
// Trap: the ticket goes only to the accept host, which has no documents. A document's script reads the address of any
// frame on its own origin (an error page's too), so a ticket in an address there is a ticket stolen.
// Trap: a document's script can set a cookie for the whole content domain, with any name. So two cookies may share a
// name: the gate takes any one that is good (`each`), and never trusts a cookie's presence, only its signature.
// Trap: the gate's cookies and tokens never reach Erga (`GATE_COOKIES`; a mount drops them and Authorization; behind
// Access, Access's proof too: its header and its cookies). Erga hears only the caller, in a header that the mount
// always writes itself.
//
// Trap: CloudFront Functions (cloudfront-js-2.0) runs this file directly with no Babel lowering (gate/build.ts checks
// each bundle with Vite's parseAst): no spread, destructuring, default params, ?., ??, for...of, bare catch {}, or
// unsettled await.

import {
  acceptHost,
  cookie,
  each,
  formOf,
  forward,
  front,
  GATE_COOKIES,
  hop,
  isContent,
  isPage,
  json,
  local,
  MEMBER,
  NO_STORE,
  NOBODY,
  NONCE,
  onContent,
  open,
  parseForm,
  respond,
  same,
  sameSite,
  scheme,
  seal,
  SHELL,
  SHELL_MEMBER,
  STATE,
  to,
  typed,
  unsupported,
  withQuery,
} from "./http.ts";

export { acceptHost, formOf, front, GATE_COOKIES, isPage, open, parseForm, sameSite, seal, typed };

/** The gate's tools, from where it runs. Each text result is base64url. */
export interface Port {
  hmac(key: string, text: string): string | Promise<string>;
  sha256(text: string): string | Promise<string>;
  /** UTF-8 text as base64url, and back (null: not base64url). */
  enc(text: string): string;
  dec(text: string): string | null;
  /** The optional deny list: a person (their subject at the issuer `p`) removed before their proofs end. */
  denied?(sub: string, p: string): boolean | Promise<boolean>;
}

/** One OIDC issuer (GitHub: an adapter in the mount's exchange). */
export interface Idp {
  /** Its authorization endpoint, and this server's client there. */
  authorize: string;
  client: string;
  scope: string;
  /** More query values for the authorization endpoint. */
  more?: Record<string, string>;
}

export interface Config {
  /** The edge key. */
  key: string;
  /** The shell's host (with its port, locally), and the content domain: documents at <label>.<content>. */
  shell: string;
  content: string;
  /** HTTPS (not on this machine): Secure, __Host- and SameSite=None need it. */
  https: boolean;
  /** Anyone may come in; a request with no proof goes on as nobody. */
  open: boolean;
  /** The custom domains' hosts (the deploy's, with the port locally): each has a published site, which is everyone's. */
  sites?: string[];
  /** Who signs people in. */
  idp: Record<string, Idp> | "access";
  /** Where a browser with no sign-in goes: Erga's page of providers (OAuth), else the gate's own sign-in. */
  chooser?: string;
  /** MCP's authorization server (metadata, authorize, token). Off: a person makes each token on the page. */
  oauth: boolean;
  /** OAuth redirect URIs an agent's app may use, besides this computer's (loopback). */
  redirects?: string[];
  /** The shell cookie's hours (SIGN_IN_DAYS, as hours), and a grant's days (30). */
  hours?: number;
  grantDays?: number;
  /** Local development: a suffix of every cookie's name (one server for each port). */
  tag?: string;
  /**
   * The path of the server's health report (HEALTH), where the deploy's own check has no other way to it: a GET of it
   * goes on as nobody, with no proof. Only the gate inside a Worker names it: the account's deployer asks the report
   * after each deploy, through its binding to the Worker, and that request passes the gate as every other does. The
   * report names the release and its checks, and nothing of a person or a document. A gate in front names none: there
   * the machine asks itself.
   */
  health?: string;
}

/** Who a sign-in says someone is. */
export interface Identity {
  /** The issuer's name (Config.idp's key, or "access"). */
  p: string;
  sub: string;
  email: string;
  name: string;
}

/** Who is calling, as Erga hears it. */
export type Caller =
  | { kind: "none" }
  /** On a content host: a member's browser, and who the member is. */
  | { kind: "member"; p: string; sub: string }
  /** `i`: when they signed in (milliseconds); `e`: when this sign-in ends (seconds). */
  | ({ kind: "person"; i: number; e: number } & Identity)
  /** An agent of the person, by the grant `g` (or Access OAuth client `c` when `p == "access"`). `x`: the exchange of the grant's code that made its token (`token`). */
  | { kind: "agent"; p: string; sub: string; g: string; x?: string; c?: string };

export interface Req {
  method: string;
  /** The Host header, lowercase. */
  host: string;
  path: string;
  /** The query, decoded (the first value of each name). */
  query: Record<string, string>;
  /** The headers the gate reads, lowercase: authorization, sec-fetch-dest, sec-fetch-mode, accept, x-erga-form. */
  headers: Record<string, string | undefined>;
  /** Every value of each cookie. */
  cookies: Record<string, string[] | undefined>;
  /** The platform's ID of this request: unique. */
  id: string;
  /** Milliseconds. */
  now: number;
  /** idp "access" only: the person (or OAuth agent, with `oauthClient`) of Access's proof, which the mount checked (`e`: its end, seconds). */
  access?: (Identity & { e: number; oauthClient?: string }) | null;
}

export type Answer =
  /** The gate's own answer. */
  | { do: "respond"; status: number; headers: Record<string, string>; cookies: string[]; body: string }
  /** On to Erga, with the caller; `cookies`: for the mount to add to Erga's answer. */
  | { do: "forward"; caller: Caller; cookies: string[] }
  /** The callback: the mount trades the code at the issuer, then calls `signedIn`. `x`: what `signIn`'s caller put. */
  | { do: "exchange"; idp: string; code: string; verifier: string; redirect: string; next: string; x: string }
  /** /oauth/token and /oauth/register: the mount copies the body into x-erga-form, and asks again. */
  | { do: "body" };

/** The header Erga hears the caller in; a mount always writes it. */
export const CALLER = "x-erga-caller";
/** The header /oauth/token's and /oauth/register's body comes in. */
export const FORM = "x-erga-form";
/** The header Erga's answer asks the gate in (`after`); a mount always removes it. */
export const ASK = "x-erga-gate";
/** The header a pasted token goes back in. */
export const TOKEN = "x-erga-token";

/** The gate's own paths, and those of MCP's authorization server that are open with no proof. */
const EDGE = "/_edge/";
export const SIGN_IN = "/_edge/sign-in";
export const CALLBACK = "/_edge/callback";
const VOUCH = "/_edge/vouch";
const ACCEPT = "/_edge/accept";
export const SIGN_OUT = "/_edge/sign-out";
const TOKEN_PATH = "/oauth/token";
const REGISTER = "/oauth/register";
/** Device authorization for remote or headless agents (RFC 8628): start and poll are POST-only; browser approves at /oauth/device. */
export const DEVICE_AUTH = "/oauth/device_authorization";
export const DEVICE_POLL = `${DEVICE_AUTH}/poll`;
export const DEVICE_DONE = "/oauth/device/done";
/** Where an agent's app reads which server signs it in (RFC 9728), and that server's addresses (RFC 8414). */
export const RESOURCE = "/.well-known/oauth-protected-resource";
/** The server's health report (Config.health). */
export const HEALTH = "/api/health";
export const SERVER = "/.well-known/oauth-authorization-server";

/**
 * The paths of each part, as patterns, for a mount that runs the parts apart (CloudFront: a behavior each). `edge`: the
 * gate's own paths. `forms`: the agents' paths whose POST has a body for the gate. `fixed`: the agents' metadata.
 * Every other path is `pass`'s.
 */
export const PATTERNS = { edge: [`${EDGE}*`], forms: [TOKEN_PATH, REGISTER], fixed: ["/.well-known/oauth-*"] };

/**
 * Behind Cloudflare Access: the two paths of the shell's host that the Access application must let through with no
 * sign-in (a bypass policy for everyone):
 *   - /_edge/vouch: loaded in cross-origin document iframes where browsers send no Lax CF_Authorization cookie; the
 *     gate checks its own signed __Host-member cookie there.
 *   - /api/health: read-only deploy health report checked by each instance's cloud deployer and `bun erga status`
 *     (names only release/checks, nothing of a person or a document).
 * Agents authenticate directly through Cloudflare Access Managed OAuth, so /mcp, /api/* (except /api/health),
 * WebSockets, and OAuth metadata stay behind Access.
 */
export const ACCESS_OPEN = [VOUCH, HEALTH];

/** The header a gate in front proves itself to Erga with: the key that the deploy gave both. Never from outside. */
export const FRONT = "x-erga-front";
/**
 * The headers between the parts of a gate in front (gate/mounts/aws): the caller, sealed, for the response function;
 * what a function gives the Lambda (the callback: what to trade; a body's address: a pass, which comes back with the
 * body); and who the Lambda says signed in. The distribution passes the Lambda only EXCHANGE (deploy/hosts/aws).
 */
export const WIRE = "x-erga-wire";
export const EXCHANGE = "x-erga-exchange";
export const IDENTITY = "x-erga-identity";
/**
 * Every header of the gate's own. A mount drops each of them from a request that goes on, whoever wrote it, and
 * then writes its own: no part of the gate, and not Erga, reads one that a client sent.
 */
export const GATE_HEADERS = [CALLER, ASK, FORM, TOKEN, FRONT, WIRE, EXCHANGE, IDENTITY];

const HOUR = 3600;
/**
 * How many days a sign-in lasts when nobody says (Config.hours), and the most that a deploy or an admin may say (from
 * 1 day). The gate asks the issuer only at a sign-in: a person whom the issuer removed keeps their shell cookie until
 * its end. Only the deny list, or their removal from Erga's users, ends it before.
 */
export const SIGN_IN_DAYS = 30;
export const SIGN_IN_DAYS_MAX = 90;
const B64 = /^[A-Za-z0-9_-]+$/;

// ---------------------------------------------------------------- the gate

/** The gate's answer to a request: its three parts in turn (see the top). */
export async function gate(q: Req, c: Config, p: Port): Promise<Answer> {
  const ag = await agents(q, c, p);
  if (ag) return ag;
  const ed = await edge(q, c, p);
  if (ed) return ed;
  return await pass(q, c, p);
}

/** The gate's own addresses: its paths (/_edge/...), and everything on the accept host. */
const own = (q: Req, c: Config) => q.path.startsWith(EDGE) || q.host == acceptHost(c);

/** A request to any address but the gate's own and the agents' open ones: an answer, or on to Erga with the caller. */
export async function pass(q: Req, c: Config, p: Port): Promise<Answer> {
  const now = Math.floor(q.now / 1000);
  // (On CloudFront `edge` is another function's. An address of the gate's own never goes on, whatever sent it here.)
  if (own(q, c)) return respond(404, "Not found");
  if (isContent(q.host, c)) return await content(q, c, p, now);
  // Another host: a custom domain's published site is its own, with nobody, behind SSO too. Any other: nothing behind SSO.
  if (q.host != c.shell) return c.open || (c.sites && c.sites.includes(q.host)) ? forward(NOBODY) : respond(404, "Not found");
  // The health report (Config.health): nobody's, whatever came with the request.
  if (c.health && q.method == "GET" && q.path == c.health) return forward(NOBODY);
  const who = await callerOf(q, c, p, now);
  // A removed person's browser: its cookies end with the refusal, so that nothing of the sign-in is left.
  if (who == "gone") return respond(401, GONE, {}, c.idp == "access" ? [endMember(c)] : [cookie(c, SHELL(c), "", 0, "Lax"), endMember(c)]);
  if (who == "bad") {
    const auth = q.headers.authorization;
    return unauthorized(c, /^Bearer\s/i.test(auth != null ? auth : ""));
  }
  const ergaOauth = c.oauth && c.idp != "access";
  if (ergaOauth && q.path == "/oauth/authorize") {
    if (who.kind != "person") return isPage(q) ? toSignIn(q, c) : unauthorized(c);
    return asked(q, c) ? forward(who) : respond(400, "This authorization request isn't valid.");
  }
  if (ergaOauth && q.method == "POST" && (q.path == DEVICE_AUTH || q.path == DEVICE_POLL)) return forward(NOBODY);
  if (
    ergaOauth &&
    q.method == "GET" &&
    (q.path == "/llms.txt" || q.path == "/bridge/install.sh" || q.path == "/bridge/latest.json" || q.path == "/bridge/bridge.js")
  )
    return forward(who);
  if (who.kind == "none" && !c.open) return isPage(q) ? toSignIn(q, c) : unauthorized(c);
  const cookies = await memberFor(q, c, p, who, now);
  return forward(who, cookies);
}

/**
 * The member cookie for a person's page of the shell that came with none: a browser that lost it, and under Access
 * every browser's first page (there is no callback to set it). Only a page: its answer is never a shared cache's.
 * A mount adds it to Erga's answer (on CloudFront the response function asks for it here: the request function's
 * answer is the request).
 */
export async function memberFor(q: Req, c: Config, p: Port, who: Caller, now?: number): Promise<string[]> {
  const t = now != null ? now : Math.floor(q.now / 1000);
  if (q.host != c.shell || who.kind != "person" || !isPage(q)) return [];
  const has = await memberOf(q.cookies[SHELL_MEMBER(c)], c, p, t);
  if (has) return [];
  const m = await member(c, p, who, who.e, t);
  return [m];
}

const unauthorized = (c: Config, invalid?: boolean) =>
  respond(401, "Sign in first.", {
    "www-authenticate": `Bearer resource_metadata="${scheme(c)}${c.shell}${RESOURCE}"${invalid ? ', error="invalid_token"' : ""}`,
  });

/** Off to sign in, and back to this address. Under Access there is no sign-in of the gate's: Access signs in, before it. */
const toSignIn = (q: Req, c: Config) =>
  c.idp == "access" ? unauthorized(c) : to(withQuery(c.chooser != null ? c.chooser : SIGN_IN, { next: withQuery(q.path, q.query) }));

/**
 * Who calls the shell: an agent by its token, else a person by the shell cookie (or Access's proof). "bad": a token
 * that isn't good (whatever cookie comes with it), or an agent of someone on the deny list. "gone": a person on it.
 */
export async function callerOf(q: Req, c: Config, p: Port, now?: number): Promise<Caller | "bad" | "gone"> {
  const t = now != null ? now : Math.floor(q.now / 1000);
  const auth = q.headers.authorization;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(auth != null ? auth : "");
  const bearer = m ? m[1] : undefined;
  let who: Caller = NOBODY;
  if (c.idp == "access") {
    const a = q.access;
    // Behind Access, only Access's signed JWT counts (never Erga-signed Bearer tokens).
    // A JWT carrying an OAuth client_id is an agent; a browser session JWT has none.
    if (a && a.e > t) {
      if (a.oauthClient) {
        who = { kind: "agent", p: "access", sub: a.sub, g: "", c: a.oauthClient };
      } else {
        const hours = c.hours != null ? c.hours : SIGN_IN_DAYS * 24;
        who = {
          kind: "person",
          p: "access",
          sub: a.sub,
          email: a.email,
          name: a.name,
          i: q.now,
          e: Math.min(a.e, t + hours * HOUR),
        };
      }
    }
  } else if (bearer) {
    const a = await open<{ p: string; sub: string; g: string; x?: string }>(p, c.key, "a", bearer, t);
    if (!a) return "bad";
    who = { kind: "agent", p: a.p, sub: a.sub, g: a.g, x: a.x };
  } else {
    const s = await each<Identity & { i: number }>(p, c.key, "s", q.cookies[SHELL(c)], t);
    if (s) who = { kind: "person", p: s.p, sub: s.sub, email: s.email, name: s.name, i: s.i, e: s.e };
  }
  if (who.kind == "person" || who.kind == "agent") {
    const isGone = await gone(p, who);
    if (isGone) return who.kind == "person" ? "gone" : "bad";
  }
  return who;
}

/** What a removed person reads. */
const GONE = "Your access to this server was removed. Ask one of its admins.";

/** Whether the deny list has the person (`Port.denied`: a mount without one has no list). */
async function gone(p: Port, who: { p: string; sub: string }) {
  if (!p.denied) return false;
  const is = await p.denied(who.sub, who.p);
  return is;
}

/** Whose a member cookie is: the first of its values that opens and names a person (one from before they did names none). */
async function memberOf(values: string[] | undefined, c: Config, p: Port, now: number) {
  const list = values != null ? values : [];
  for (let i = 0; i < list.length; i++) {
    const m = await open<{ p: string; sub: string }>(p, c.key, "m", list[i], now);
    if (m && m.sub) return m;
  }
  return null;
}

/** The member cookie for the shell, until `e`: for the shell's domain (same site), or the copy that only the vouch reads. */
async function member(c: Config, p: Port, who: { p: string; sub: string }, e: number, now: number) {
  const sealed = await seal(p, c.key, "m", { p: who.p, sub: who.sub }, e);
  return sameSite(c) ? cookie(c, MEMBER(c), sealed, e - now, "Lax", c.shell) : cookie(c, SHELL_MEMBER(c), sealed, e - now, "None");
}

/** The end of the shell's member cookie (`member`). */
const endMember = (c: Config) => (sameSite(c) ? cookie(c, MEMBER(c), "", 0, "Lax", c.shell) : cookie(c, SHELL_MEMBER(c), "", 0, "None"));

/** A document's host: a member's browser goes on; another's page goes to the vouch (other site); anything else gets a 401. */
async function content(q: Req, c: Config, p: Port, now: number): Promise<Answer> {
  // Where anyone may come in, a document's request is nobody's, with a member cookie (the shell's site sets one for
  // its documents) or without (another site: no hand-off runs): Erga's own pass for the document decides.
  if (c.open) return forward(NOBODY);
  const m = await memberOf(q.cookies[MEMBER(c)], c, p, now);
  if (m) {
    const isGone = await gone(p, m);
    // (On another site the accept's mark ends too: else the next page would say that the browser dropped a cookie.)
    if (isGone)
      return respond(
        401,
        GONE,
        {},
        sameSite(c) ? [endMember(c)] : [cookie(c, MEMBER(c), "", 0, "None", c.content), cookie(c, NONCE(c), "", 0, "None", c.content)]
      );
    return forward({ kind: "member", p: m.p, sub: m.sub });
  }
  // Only a page's own request goes for a cookie (a script's request can't follow the steps).
  if (sameSite(c) || !isPage(q)) return respond(401, "Sign in to Erga, then open the document again.");
  // And one time: the accept leaves its mark (20 seconds). A browser that has the mark and no member cookie dropped
  // the member cookie: it sees the page for it, not a loop. Sign-out ends the mark with the member cookie.
  // Trap: the mark is a signed value, as every cookie that the gate reads. A document's script can set a cookie of
  // this name for the whole content domain: a plain word here would let one document stop every other from opening.
  const mark = await each(p, c.key, "d", q.cookies[NONCE(c)], now);
  // (Plain text, not the accept's page for a browser that kept no cookie at all: that page is 900 bytes, and this
  // answer is in CloudFront's request function, which has 10 KB for the whole gate.)
  if (mark)
    return respond(
      401,
      "This browser can't open documents on this server: it did not keep the document's cookie. Allow cookies for this site, then open the document again."
    );
  const nonce = await p.hmac(c.key, `nonce.${q.id}`);
  const back = withQuery(`${scheme(c)}${q.host}${q.path}`, q.query);
  const hash = await p.sha256(nonce);
  return hop(withQuery(`${scheme(c)}${c.shell}${VOUCH}`, { back, n: hash }), [cookie(c, NONCE(c), nonce, 120, "None", c.content)]);
}

/** The gate's own addresses (`own`): an answer, each time. Null: another address. */
export async function edge(q: Req, c: Config, p: Port): Promise<Answer | null> {
  if (!own(q, c)) return null;
  const now = Math.floor(q.now / 1000);
  const shell = c.idp != "access" && q.host == c.shell;
  if (q.method != "GET") return respond(404, "Not found");
  if (q.host == acceptHost(c) && !sameSite(c)) {
    if (q.path == ACCEPT) return await accept(q, c, p, now);
    // Sign-out's hidden frame: the content domain's member cookie ends, in the shell's partition, and the accept's
    // mark with it (else the next sign-in's first frame gets a 401 while the mark lasts). Only for a browser that has
    // the member cookie (where anyone may come in, there is no proof to ask for).
    if (q.path == SIGN_OUT) {
      let ok = c.open;
      if (!ok) {
        const m = await memberOf(q.cookies[MEMBER(c)], c, p, now);
        ok = !!m;
      }
      return ok
        ? respond(200, "", {}, [cookie(c, MEMBER(c), "", 0, "None", c.content), cookie(c, NONCE(c), "", 0, "None", c.content)])
        : respond(401, "Sign in first.");
    }
  } else if (q.host == c.shell && q.path == VOUCH && !sameSite(c)) return await vouch(q, c, p, now);
  else if (shell && q.path == SIGN_IN) return await signIn(q, c, p, now);
  else if (shell && q.path == CALLBACK) return await callback(q, c, p, now);
  return respond(404, "Not found");
}

// ---------------------------------------------------------------- sign-in

/** /_edge/sign-in?next=&idp=[&x=]: off to the issuer, with the state cookie. */
async function signIn(q: Req, c: Config, p: Port, now: number): Promise<Answer> {
  const idps = c.idp as Record<string, Idp>;
  const names = Object.keys(idps);
  const name = q.query.idp != null ? q.query.idp : names.length == 1 ? names[0] : "";
  const idp = Object.prototype.hasOwnProperty.call(idps, name) ? idps[name] : null;
  if (!idp) return respond(404, "Not found");
  const rawState = await p.hmac(c.key, `state.${q.id}`);
  const s = rawState.slice(0, 32);
  const v = await p.hmac(c.key, `pkce.${q.id}`);
  // `x`: a word of the mount's own, which the callback's exchange hears again (Erga's test of new sign-in values).
  const qx = q.query.x != null ? q.query.x : "";
  const x = /^[a-z]{1,16}$/.test(qx) ? qx : "";
  const state = await seal(p, c.key, "i", { s, v, x: local(q.query.next), p: name, t: x }, now + 600);
  const challenge = await p.sha256(v);
  const params = Object.assign(
    {
      response_type: "code",
      client_id: idp.client,
      redirect_uri: `${scheme(c)}${c.shell}${CALLBACK}`,
      scope: idp.scope,
      state: s,
      code_challenge: challenge,
      code_challenge_method: "S256",
    },
    idp.more != null ? idp.more : {}
  );
  const at = withQuery(idp.authorize, params);
  return to(at, [cookie(c, STATE(c), state, 600, "Lax")]);
}

interface State {
  s: string;
  v: string;
  x: string;
  p: string;
  t: string;
}

/** The sign-in this callback ends, if the browser holds its state. */
async function stateOf(q: Req, c: Config, p: Port, now: number) {
  const st = await each<State>(p, c.key, "i", q.cookies[STATE(c)], now);
  return st && q.query.state && same(st.s, q.query.state) ? st : null;
}

/** /_edge/callback?code=&state=: the issuer's answer. The mount trades the code, then `signedIn` signs. */
async function callback(q: Req, c: Config, p: Port, now: number): Promise<Answer> {
  const st = await stateOf(q, c, p, now);
  if (!st) return respond(400, "This sign-in expired. Start again.");
  const clear = [cookie(c, STATE(c), "", 0, "Lax")];
  if (q.query.error || !q.query.code)
    return to(withQuery(c.chooser != null ? c.chooser : "/", c.chooser ? { next: st.x, canceled: "" } : {}), clear);
  return {
    do: "exchange",
    idp: st.p,
    code: q.query.code,
    verifier: st.v,
    redirect: `${scheme(c)}${c.shell}${CALLBACK}`,
    next: st.x,
    x: st.t,
  };
}

/**
 * The callback's end, after the mount traded the code: the shell cookie and the member cookie, and on to where the
 * sign-in started (`next`: another path of this site instead). It checks the callback's state again itself: an
 * identity counts only on the request that proved its sign-in. A person on the deny list gets a page that says so.
 */
export async function signedIn(q: Req, c: Config, p: Port, id: Identity, next?: string): Promise<Answer> {
  const now = Math.floor(q.now / 1000);
  let st: State | null = null;
  if (q.method == "GET" && q.host == c.shell && q.path == CALLBACK && c.idp != "access") st = await stateOf(q, c, p, now);
  if (!st || st.p != id.p || !id.sub || typeof id.sub != "string") return respond(400, "This sign-in expired. Start again.");
  // The issuer knows them, and an admin removed them: no cookie, and a page that says so (sent on, they would start
  // the sign-in again).
  const isGone = await gone(p, id);
  if (isGone) return respond(403, GONE, {}, [cookie(c, STATE(c), "", 0, "Lax")]);
  const cookies = await signInCookies(q.now, c, p, id);
  return to(local(next != null ? next : st.x), cookies.concat([cookie(c, STATE(c), "", 0, "Lax")]));
}

/**
 * A sign-in's two cookies: the shell cookie that names `id`, and the member cookie, both for the cookie's hours.
 * (`signedIn` sets them. Local development's sign-in, which has no issuer, calls this itself: server/identity.)
 */
export async function signInCookies(nowMs: number, c: Config, p: Port, id: Identity): Promise<string[]> {
  const now = Math.floor(nowMs / 1000);
  const hours = c.hours != null ? c.hours : SIGN_IN_DAYS * 24;
  const e = now + hours * HOUR;
  const person = {
    p: id.p,
    sub: id.sub.slice(0, 200),
    email: String(id.email != null ? id.email : "").slice(0, 254),
    name: String(id.name != null ? id.name : "").slice(0, 100),
    i: nowMs,
  };
  const shellVal = await seal(p, c.key, "s", person, e);
  const memberCookie = await member(c, p, id, e, now);
  return [cookie(c, SHELL(c), shellVal, e - now, "Lax"), memberCookie];
}

// ---------------------------------------------------------------- the hand-off

/** /_edge/vouch?back=&n=, on the shell, in the frame: a member's browser gets a ticket for its nonce, to the accept host. */
async function vouch(q: Req, c: Config, p: Port, now: number): Promise<Answer> {
  const m = await memberOf(q.cookies[SHELL_MEMBER(c)], c, p, now);
  // With no proof it says nothing of its values: as any path of the shell, a page goes to sign in.
  if (!m) return isPage(q) ? toSignIn(q, c) : unauthorized(c);
  const isGone = await gone(p, m);
  if (isGone) return respond(401, GONE, {}, [endMember(c)]);
  const back = q.query.back;
  const n = q.query.n;
  if (!onContent(back, c) || !n || n.length != 43 || !B64.test(n)) return respond(400, "Not a document's address.");
  const ticket = await seal(p, c.key, "t", { n, m: m.e, p: m.p, sub: m.sub }, Math.min(now + 60, m.e));
  return hop(withQuery(`${scheme(c)}${acceptHost(c)}${ACCEPT}`, { ticket, back }));
}

/** /_edge/accept?ticket=&back=, on the accept host: the ticket, by the browser that holds its nonce, for the member cookie. */
async function accept(q: Req, c: Config, p: Port, now: number): Promise<Answer> {
  const t = await open<{ n: string; m: number; p: string; sub: string }>(p, c.key, "t", q.query.ticket, now);
  if (!t || !t.sub || !onContent(q.query.back, c) || !(t.m > now)) return respond(400, "Open the document again.");
  // Removed in the ticket's minute.
  const isGone = await gone(p, t);
  if (isGone) return respond(400, GONE);
  const nonces = q.cookies[NONCE(c)] != null ? q.cookies[NONCE(c)]! : [];
  // A good ticket and no nonce at all: the browser kept no cookie that the frame set.
  if (!nonces.length) return unsupported(400);
  let mine = false;
  for (let i = 0; i < nonces.length; i++) {
    const hashed = await p.sha256(nonces[i]);
    if (same(hashed, t.n)) mine = true;
  }
  if (!mine) return respond(400, "Open the document again.");
  const memVal = await seal(p, c.key, "m", { p: t.p, sub: t.sub }, t.m);
  const markVal = await seal(p, c.key, "d", {}, now + 20);
  return hop(q.query.back, [
    cookie(c, MEMBER(c), memVal, t.m - now, "None", c.content),
    cookie(c, NONCE(c), markVal, 20, "None", c.content),
  ]);
}

// ---------------------------------------------------------------- agents: MCP's authorization server

const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/[\x21-\x7e]*)?$/;
/** Hosted MCP apps' own OAuth callbacks, allowed beside this computer's loopback addresses and Config.redirects. */
const APP_REDIRECTS = [
  "https://antigravity.google/oauth-callback",
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
  "https://chatgpt.com/connector_platform_oauth_redirect",
];
const allowedRedirect = (u: string, c: Config) =>
  LOOPBACK.test(u) ||
  APP_REDIRECTS.includes(u) ||
  u == `${scheme(c)}${c.shell}${DEVICE_DONE}` ||
  !!(c.redirects && c.redirects.includes(u));

/** An authorization request's values, if they are whole: a client, a redirect it may have, a PKCE challenge (S256). */
function asked(q: Req, c: Config) {
  const client_id = q.query.client_id;
  const redirect_uri = q.query.redirect_uri;
  const code_challenge = q.query.code_challenge;
  const code_challenge_method = q.query.code_challenge_method;
  const response_type = q.query.response_type;
  const ok =
    response_type == "code" &&
    !!client_id &&
    client_id.length <= 200 &&
    !!redirect_uri &&
    redirect_uri.length <= 500 &&
    !redirect_uri.includes("#") &&
    allowedRedirect(redirect_uri, c) &&
    code_challenge_method == "S256" &&
    !!code_challenge &&
    code_challenge.length == 43 &&
    B64.test(code_challenge);
  return ok ? { client: client_id, redirect: redirect_uri, challenge: code_challenge, state: q.query.state } : null;
}

/**
 * The addresses of MCP's authorization server that are open to an agent's app with no proof: its metadata, and the
 * token endpoint. Null: another address, or the server is off.
 */
export async function agents(q: Req, c: Config, p: Port): Promise<Answer | null> {
  if (!c.oauth || c.idp == "access" || q.host != c.shell) return null;
  const now = Math.floor(q.now / 1000);
  if (q.path == TOKEN_PATH) return await token(q, c, p, now);
  if (q.path == REGISTER) return await register(q, c, p, now);
  return metadata(q, c);
}

/**
 * POST /oauth/register (its body in x-erga-form): an agent's app registers itself (OAuth Dynamic Client Registration,
 * RFC 7591), as MCP's clients expect when a server names no client of theirs (Claude Code asks no --client-id then).
 * Nothing is kept: the answer is a client ID made here, and the redirects the app asked for, if each is one that
 * `asked` takes anyway (this computer's, a known app's, or the deploy's list). A client ID proves nothing, as before: authorize
 * checks the redirect again, the code binds it with the client and the PKCE challenge. The client ID carries the app's
 * own name (client_name, readable: "Claude-Code.x1y2z3"), the label of its approval page and its grant in Settings.
 */
async function register(q: Req, c: Config, p: Port, now: number): Promise<Answer> {
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "POST",
  };
  if (q.method == "OPTIONS") return respond(204, "", cors);
  if (q.method != "POST") return respond(405, "POST only");
  const body = q.headers[FORM];
  if (body == null) return { do: "body" };
  const bad = (error_description: string) => json(400, { error: "invalid_client_metadata", error_description });
  let m: { redirect_uris?: unknown; client_name?: unknown; token_endpoint_auth_method?: unknown } | null = null;
  try {
    m = JSON.parse(body);
  } catch (_e) {}
  const uris = m && Array.isArray(m.redirect_uris) ? m.redirect_uris : null;
  if (!uris || !uris.length || uris.length > 10) return bad("redirect_uris: one to ten addresses");
  for (let i = 0; i < uris.length; i++) {
    const u = uris[i];
    if (typeof u != "string" || u.length > 500 || u.includes("#") || !allowedRedirect(u, c))
      return json(400, {
        error: "invalid_redirect_uri",
        error_description: "Only this computer's addresses (http://localhost) or allowed app callbacks.",
      });
  }
  if (m!.token_endpoint_auth_method != null && m!.token_endpoint_auth_method != "none")
    return bad("token_endpoint_auth_method: none only (a public client)");
  const name = typeof m!.client_name == "string" ? m!.client_name : "";
  // (The app's name, before any part in brackets: Claude Code names itself "Claude Code (<the server's name>)".)
  // Trap: no String.normalize here. CloudFront Functions' runtime has none: the function stopped, and a registration
  // got a 503 (seen on a real distribution, 2026-11-21). gate/build.ts refuses it in a build.
  const label =
    name
      .replace(/\s*\(.*$/, "")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "app";
  const rawTail = await p.hmac(c.key, `client.${q.id}`);
  const tail = rawTail
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, 6)
    .toLowerCase();
  const out: Record<string, unknown> = {
    client_id: `${label}.${tail}`,
    client_id_issued_at: now,
    redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
  if (name) out.client_name = name.slice(0, 100);
  return json(201, out);
}

/** A client ID as a person reads it: the app's name that it carries (register), with no random tail or dashes. */
export const clientLabel = (clientId: string) =>
  clientId
    .replace(/\.[a-z0-9]{6}$/, "")
    .replace(/-/g, " ")
    .slice(0, 80);

/** The metadata an agent's app reads before it has a token: fixed JSON. */
function metadata(q: Req, c: Config): Answer | null {
  const origin = `${scheme(c)}${c.shell}`;
  const cache = { "cache-control": "public, max-age=3600" };
  if (q.path == RESOURCE || q.path == `${RESOURCE}/mcp`)
    return json(
      200,
      { resource: `${origin}/mcp`, authorization_servers: [origin], bearer_methods_supported: ["header"], resource_name: "Erga" },
      cache
    );
  if (q.path == SERVER)
    return json(
      200,
      {
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        device_authorization_endpoint: `${origin}${DEVICE_AUTH}`,
        token_endpoint: `${origin}${TOKEN_PATH}`,
        registration_endpoint: `${origin}${REGISTER}`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none"],
        code_challenge_methods_supported: ["S256"],
      },
      cache
    );
  return null;
}

interface Grant {
  p: string;
  sub: string;
  g: string;
  /** The client. */
  k: string;
  /** The grant's end (seconds). */
  u: number;
  /** The mark of the code's exchange that these tokens come of. */
  x?: string;
}

/**
 * POST /oauth/token (its body in x-erga-form): a code with its PKCE verifier, or a refresh grant, for an agent token.
 *
 * The gate keeps no state, so a code is good for each request of its 60 seconds, to whoever holds its PKCE verifier.
 * Each such exchange marks its tokens with an ID of its own (`x`), which a refresh keeps. Erga takes the tokens of
 * one exchange only for a grant, and ends the grant when a token of another comes (server/identity/grants.ts): a
 * second use of a code gives nothing, and the person sees it.
 */
async function token(q: Req, c: Config, p: Port, now: number): Promise<Answer> {
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "POST",
  };
  if (q.method == "OPTIONS") return respond(204, "", cors);
  if (q.method != "POST") return respond(405, "POST only");
  const body = q.headers[FORM];
  if (body == null) return { do: "body" };
  const f = parseForm(body);
  const bad = (error?: string) => json(400, { error: error != null ? error : "invalid_grant" });
  let g: (Grant & { e: number }) | null = null;
  if (f.grant_type == "authorization_code") {
    const code = await open<Grant & { r: string; ch: string }>(p, c.key, "c", f.code, now);
    const v = f.code_verifier != null ? f.code_verifier : "";
    if (code && code.r == f.redirect_uri && /^[A-Za-z0-9._~-]{43,128}$/.test(v)) {
      const hash = await p.sha256(v);
      if (same(hash, code.ch)) {
        const rawX = await p.hmac(c.key, `exchange.${q.id}`);
        g = Object.assign({}, code, { x: rawX.slice(0, 16) });
      }
    }
  } else if (f.grant_type == "refresh_token") {
    g = await open<Grant>(p, c.key, "r", f.refresh_token, now);
  } else return bad("unsupported_grant_type");
  if (!g || g.k != f.client_id || !(g.u > now)) return bad();
  const isGone = await gone(p, g);
  if (isGone) return bad();
  const who = { p: g.p, sub: g.sub, g: g.g, x: g.x };
  const e = Math.min(now + HOUR, g.u);
  const accessToken = await seal(p, c.key, "a", who, e);
  const refreshToken = await seal(p, c.key, "r", Object.assign({}, who, { k: g.k, u: g.u }), g.u);
  return json(200, {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: e - now,
    refresh_token: refreshToken,
  });
}

/**
 * Behind Access, where a browser goes last when it signs out: Access's own sign-out, on the shell's host (Cloudflare
 * answers it, before the gate). It ends Access's sign-in in this browser. Without it the next page of the shell still
 * comes with Access's proof, and the person is signed in again. Null: any other sign-in, which "out" ends (`after`).
 *
 * Sign-out's order, which the page that asks "out" keeps (Erga's: server/identity/sign-in.ts):
 *
 *   1. the page's answer asks "out": the gate's cookies on the shell end
 *   2. the page's hidden frame on the accept host: the content's member cookie ends (the frame needs that cookie)
 *   3. the page goes on to this address: Access's sign-in ends
 *
 * Access's sign-out is last: the page itself is behind Access, and so is each thing that it loads from the shell.
 */
export const signOutAt = (who: Caller): string | null => (who.kind == "person" && who.p == "access" ? "/cdn-cgi/access/logout" : null);

/**
 * What Erga's answer asks of the gate (the header x-erga-gate), on the shell: Erga authorizes, and only the gate signs.
 * Null: nothing (the mount still removes the header). Else what to change in the answer.
 *
 *   code <grant>           POST /oauth/authorize, approved: 302 back to the app with a code for the grant
 *   deny                   POST /oauth/authorize, refused: 302 back to the app with access_denied
 *   token <grant> <end>    a person's POST: an agent token for the grant, until `end` (seconds), in x-erga-token
 *   out                    sign-out: the shell's cookies end (behind Access, Access's sign-in ends after it:
 *                          `signOutAt`). Erga asks it too for a request whose sign-in is from
 *                          before its person's last sign-out: the gate keeps no state, and takes that cookie for good
 *                          until its end, so Erga refuses it (the cookie's `i`) and has the browser's cookies end
 *
 * Each needs a person here in a browser (never an agent: an agent makes no token), on the shell. `who`: the caller
 * the gate found for this request.
 */
export async function after(
  q: Req,
  c: Config,
  p: Port,
  ask: string | null | undefined,
  who: Caller
): Promise<{ status?: number; headers: Record<string, string>; cookies: string[] } | null> {
  if (!ask || q.host != c.shell) return null;
  const now = Math.floor(q.now / 1000);
  const parts = ask.split(" ");
  const verb = parts[0];
  const g = parts[1];
  const end = parts[2];
  if (verb == "out")
    return {
      headers: {},
      cookies: [cookie(c, SHELL(c), "", 0, "Lax"), endMember(c)],
    };
  if (who.kind != "person" || q.method != "POST" || c.idp == "access") return null;
  // A removed person makes no credential.
  const isGone = await gone(p, who);
  if (isGone) return null;
  const days = now + (c.grantDays != null ? c.grantDays : 30) * 24 * HOUR;
  const a = c.oauth && q.path == "/oauth/authorize" ? asked(q, c) : null;
  const back = (o: Record<string, string>) => ({
    status: 302,
    headers: Object.assign({ location: withQuery(a!.redirect, a!.state ? Object.assign({}, o, { state: a!.state }) : o) }, NO_STORE),
    cookies: [],
  });
  if (verb == "deny" && a) return back({ error: "access_denied" });
  if (!g || !B64.test(g) || g.length > 64) return null;
  if (verb == "code" && a) {
    const code = await seal(p, c.key, "c", { p: who.p, sub: who.sub, g, k: a.client, r: a.redirect, ch: a.challenge, u: days }, now + 60);
    return back({ code });
  }
  if (verb == "token" && Number(end) > now) {
    const tok = await seal(p, c.key, "a", { p: who.p, sub: who.sub, g }, Math.min(Number(end), days));
    return {
      headers: Object.assign({ [TOKEN]: tok }, NO_STORE),
      cookies: [],
    };
  }
  return null;
}
