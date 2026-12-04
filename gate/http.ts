// Internal value, cookie, query and response helpers for gate/core.ts.
// Written in CloudFront-JS-2.0-compatible syntax (no spread, destructuring, default params, ?., ??, for...of,
// bare catch {}, or unsettled await) so gate/build.ts bundles the gate directly with no Babel lowering.

import type { Answer, Caller, Config, Port, Req } from "./core.ts";

export const same = (a: string, b: string) => {
  let d = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return d == 0;
};

/**
 * Whether a request came through the gate in front: it carries the key that only that gate and Erga hold (`sent`: the
 * header FRONT). A key too short to be a secret is no key: then nothing passes.
 */
export const front = (sent: string | null | undefined, key: string) => key.length >= 32 && same(sent != null ? sent : "", key);

/** The value `<kind>.<claims>.<HMAC>`: `claims` with its end `e` (seconds). */
export async function seal(p: Port, key: string, kind: string, claims: object, e: number): Promise<string> {
  const payload = Object.assign({}, claims, { e });
  const body = `${kind}.${p.enc(JSON.stringify(payload))}`;
  const mac = await p.hmac(key, body);
  return `${body}.${mac}`;
}

/** A value's claims, if it is this kind's, the key's, and has not ended. */
export async function open<T = Record<string, unknown>>(
  p: Port,
  key: string,
  kind: string,
  text: string | undefined,
  now: number
): Promise<(T & { e: number }) | null> {
  if (!text || text.length > 4096) return null;
  const parts = text.split(".");
  const k = parts[0];
  const claims = parts[1];
  const mac = parts[2];
  const more = parts[3];
  if (k != kind || !claims || !mac || more != null) return null;
  const expected = await p.hmac(key, `${k}.${claims}`);
  if (!same(mac, expected)) return null;
  try {
    const raw = p.dec(claims);
    const c = JSON.parse(raw != null ? raw : "");
    return c && typeof c.e == "number" && c.e > now ? c : null;
  } catch (_e) {
    return null;
  }
}

/** The first of a cookie's values that opens (two cookies may share a name). */
export async function each<T = Record<string, unknown>>(p: Port, key: string, kind: string, values: string[] | undefined, now: number) {
  const list = values != null ? values : [];
  for (let i = 0; i < list.length; i++) {
    const c = await open<T>(p, key, kind, list[i], now);
    if (c) return c;
  }
  return null;
}

// ---------------------------------------------------------------- names, cookies, addresses

const bare = (host: string) => host.replace(/:\d+$/, "");
export const scheme = (c: Config) => (c.https ? "https://" : "http://");
/** The host that takes the ticket: it has no documents. */
export const acceptHost = (c: Config) => `accept.${c.content}`;
/** Content under the shell's own host: one member cookie for both, and no hand-off. */
export const sameSite = (c: Config) => `.${c.content}`.endsWith(`.${c.shell}`);
export const isContent = (host: string, c: Config) => host.endsWith(`.${c.content}`) && host != c.shell;

const host = (c: Config, n: string) => (c.https ? "__Host-" : "") + n + (c.tag != null ? c.tag : "");
export const SHELL = (c: Config) => host(c, "erga");
export const STATE = (c: Config) => host(c, "signin");
/** The member cookie's name on the shell: the content domain's own (same site), or the copy only the vouch reads. */
export const SHELL_MEMBER = (c: Config) => (sameSite(c) ? MEMBER(c) : host(c, "member"));
export const MEMBER = (c: Config) => `member${c.tag != null ? c.tag : ""}`;
export const NONCE = (c: Config) => `nonce${c.tag != null ? c.tag : ""}`;
/** Cloudflare Access's own cookies on the shell's host: its proof is in them, as in the header that the mount reads. */
const ACCESS_COOKIES = ["CF_Authorization", "CF_AppSession", "CF_Binding"];
/** Every cookie of the gate's, and behind Access, Access's: a mount drops them from what goes on to Erga. */
export const GATE_COOKIES = (c: Config) => {
  const out = [SHELL(c), STATE(c), host(c, "member"), MEMBER(c), NONCE(c)];
  return c.idp == "access" ? out.concat(ACCESS_COOKIES) : out;
};

/** A Set-Cookie. `site`: "Lax", or "None" (a frame's: with Partitioned on content). Max-Age 0 clears it. */
export function cookie(c: Config, name: string, value: string, age: number, site: "Lax" | "None", domain?: string): string {
  // Without HTTPS (this machine) a browser refuses SameSite=None: Lax there, where every host is one site.
  const frame = site == "None" && c.https;
  return (
    `${name}=${value}; Path=/; Max-Age=${Math.max(0, age)}; HttpOnly` +
    (domain ? `; Domain=${bare(domain)}` : "") +
    (c.https ? "; Secure" : "") +
    `; SameSite=${frame ? "None" : "Lax"}` +
    (frame && domain ? "; Partitioned" : "")
  );
}

const qs = (o: Record<string, string>) =>
  Object.keys(o)
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(o[k])}`)
    .join("&");

export const withQuery = (path: string, o: Record<string, string>) => {
  const q = qs(o);
  return q ? `${path}${path.includes("?") ? "&" : "?"}${q}` : path;
};

/** A form's (or a query's) fields, the first value of each. */
export function parseForm(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const parts = text.split("&");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const at = part.indexOf("=");
    try {
      const k = decodeURIComponent((at < 0 ? part : part.slice(0, at)).replace(/\+/g, " "));
      if (k && !(k in out)) out[k] = at < 0 ? "" : decodeURIComponent(part.slice(at + 1).replace(/\+/g, " "));
    } catch (_e) {}
  }
  return out;
}

/**
 * The body of /oauth/token (a form) or /oauth/register (JSON, RFC 7591) as the gate reads it, from the body that a
 * mount read: one of another kind (`typed`: its Content-Type is one of the two), and one over 8 KB, is no body.
 */
export const typed = (type: string | null | undefined) => /^application\/(x-www-form-urlencoded|json)\b/i.test(type != null ? type : "");
export const formOf = (ok: boolean, body: string) => (ok && body.length <= 8192 ? body : "");

/** A path of this site to go to next: never another site's address. */
export const local = (next: string | undefined) => (next && /^\/(?![/\\])[\x21-\x7e]*$/.test(next) && !next.includes("\\") ? next : "/");

/** Whether `url` is an address on a document's host (never the accept host, never another site). */
export function onContent(url: string | undefined, c: Config): url is string {
  const m = /^(https?:\/\/)([a-z0-9.-]+(?::\d+)?)(\/[\x21-\x7e]*)?$/.exec(url != null ? url : "");
  return !!m && m[1] == scheme(c) && isContent(m[2], c) && m[2] != acceptHost(c) && !url!.includes("\\");
}

export const NO_STORE = { "cache-control": "no-store", "referrer-policy": "no-referrer" };

export const respond = (status: number, body?: string, headers?: Record<string, string>, cookies?: string[]): Answer => ({
  do: "respond",
  status,
  headers: Object.assign(
    {},
    NO_STORE,
    { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" },
    headers != null ? headers : {}
  ),
  cookies: cookies != null ? cookies : [],
  body: body != null ? body : "",
});

export const to = (location: string, cookies?: string[]) => respond(302, "", { location }, cookies != null ? cookies : []);

/** A page that goes on to `url` by itself: a hand-off's step (see core.ts). It runs no script and loads nothing. */
export const hop = (url: string, cookies?: string[]) =>
  respond(
    200,
    `<!doctype html><meta http-equiv="refresh" content="0;url=${url.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}">`,
    { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'" },
    cookies != null ? cookies : []
  );

/**
 * The page for a browser that can't end the hand-off (see core.ts): it kept no cookie that the frame set. Fixed text:
 * it runs no script and loads nothing.
 */
export const unsupported = (status: number) =>
  respond(
    status,
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>This browser can't open the document</title>` +
      `<style>body{font:16px/1.5 system-ui,sans-serif;max-width:34em;margin:12vh auto;padding:0 1em;background:#fff;color:#222}h1{font-size:1.25em}</style>` +
      `<h1>This browser can't open documents on this server</h1>` +
      `<p>Use one of these browsers:</p>` +
      `<ul><li>Chrome or Edge, version 114 or later</li><li>Firefox, version 103 or later</li>` +
      `<li>Safari 26.2 or later, on macOS 26.2 or later</li>` +
      `<li>Any browser on an iPhone or iPad with iOS or iPadOS 26.2 or later</li></ul>` +
      `<p>If your browser is one of these, it blocks cookies. Allow cookies for this site, then open the document again.</p>`,
    { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" }
  );

export const json = (status: number, body: unknown, headers?: Record<string, string>) =>
  respond(
    status,
    JSON.stringify(body),
    Object.assign({ "content-type": "application/json", "access-control-allow-origin": "*" }, headers != null ? headers : {})
  );

export const forward = (caller: Caller, cookies?: string[]): Answer => ({
  do: "forward",
  caller,
  cookies: cookies != null ? cookies : [],
});

export const NOBODY: Caller = { kind: "none" };

/**
 * A page's own request (a frame's or a tab's document): the only kind a redirect to sign in helps, and the only answer
 * that carries a new member cookie. A service worker's own fetch of a tab's navigation sends Sec-Fetch-Dest: empty,
 * with Sec-Fetch-Mode: navigate (Chromium, WebKit) or Accept: text/html (Firefox).
 */
export const isPage = (q: Req) => {
  if (q.method != "GET") return false;
  const dest = q.headers["sec-fetch-dest"];
  if (/^(document|iframe|frame)$/.test(dest != null ? dest : "")) return true;
  if (q.headers["sec-fetch-mode"] == "navigate") return true;
  const accept = q.headers.accept;
  return dest == "empty" && accept != null && accept.indexOf("text/html") >= 0;
};
