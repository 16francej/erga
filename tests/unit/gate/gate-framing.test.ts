// The gate and other sites' pages (gate/core.ts, Framing): a nonce that a document's script chose, the cookies that a
// frame in another site's tab sends, who may hold the gate's own pages in a frame, what a frame with no proof gets,
// and a person's request that a page of another origin sent. (The same at the mounts: tests/unit/gate/gate-mounts.test.ts,
// tests/unit/gate/gate-cloudfront.test.ts.)

import { expect, test } from "bun:test";
import { after as afterAs, type Caller, type Port, seal } from "../../../gate/core.ts";
import {
  access,
  ADA,
  after,
  forwarded,
  gate,
  hopOf,
  hopped,
  KEY,
  memberCookie,
  near,
  NOW,
  now,
  oauth,
  port,
  req,
  responded,
  set,
  shellCookie,
  sso,
} from "../../helpers/gate.ts";

const SHELL = "https://erga.example.com";
const PAGE = "https://abc12345-ada.pages.example.net/t/pass/";
const ONLY_SHELL = "default-src 'none'; frame-ancestors https://erga.example.com";

/** A member's browser at the vouch, for a nonce's hash: the accept's address, with the ticket. */
const vouched = async (n: string) =>
  hopped(
    await gate(
      req(`${SHELL}/_edge/vouch?back=${encodeURIComponent(PAGE)}&n=${n}`, {
        dest: "iframe",
        cookie: { "__Host-vouch": await memberCookie(sso) },
      }),
      sso,
      port
    )
  );
const accept = (address: string, nonce: string[]) => gate(req(address, { dest: "iframe", cookie: { nonce } }), sso, port);

test("the accept takes only a nonce that the gate made: one that a script chose opens nothing, with a ticket for its hash", async () => {
  // A document's script writes its own nonce cookie (Domain=<documents>), and asks the shell to vouch for its hash.
  const chosen = "k".repeat(43);
  const forChosen = await vouched(await port.sha256(chosen));
  for (const cookies of [[chosen], [chosen, chosen]]) {
    const a = responded(await accept(forChosen, cookies));
    expect([a.status, a.cookies]).toEqual([400, []]);
  }
  // The gate's own nonce, from the document's first answer.
  const made = set(responded(await gate(req(PAGE, { dest: "iframe" }), sso, port)).cookies).nonce.value;
  expect(await seal(port, KEY, "n", { r: "req-1" }, now + 120)).toBe(made);
  const forMade = await vouched(await port.sha256(made));
  // Beside the script's: the ticket for the script's still opens nothing, and the gate's own still opens.
  expect(responded(await accept(forChosen, [made, chosen])).status).toBe(400);
  expect(hopped(await accept(forMade, [chosen, made]))).toBe(PAGE);
  // Not after its two minutes, not another kind of value, and not one signed with another key.
  const late = await seal(port, KEY, "n", { r: "req-1" }, now);
  const mark = await seal(port, KEY, "d", {}, now + 20);
  const other = await seal(port, "another-key", "n", { r: "req-1" }, now + 120);
  for (const nonce of [late, mark, other])
    expect(responded(await accept(await vouched(await port.sha256(nonce)), [nonce])).status).toBe(400);
});

test("every cookie that a frame's request from another site carries is Partitioned: a frame in another site's tab sends none", async () => {
  const s = await shellCookie(sso);
  const lines: string[] = [];
  // A person's page that came with no member cookie: the vouch's copy.
  const page = await gate(req(`${SHELL}/documents`, { dest: "document", cookie: { "__Host-erga": s } }), sso, port);
  if (page.do != "forward") throw new Error("not forwarded");
  expect(Object.keys(set(page.cookies))).toEqual(["__Host-vouch"]);
  lines.push(...page.cookies);
  // The hand-off: the nonce, then the member cookie and the mark.
  const first = responded(await gate(req(PAGE, { dest: "iframe" }), sso, port));
  lines.push(...first.cookies);
  const nonce = set(first.cookies).nonce.value;
  lines.push(...responded(await accept(await vouched(await port.sha256(nonce)), [nonce])).cookies);
  // Sign-out, which ends them, each in its own partition.
  lines.push(...(await after(req(`${SHELL}/auth/sign-out`, { method: "POST", cookie: { "__Host-erga": s } }), sso, port, "out"))!.cookies);
  const none = lines.filter((line) => line.includes("SameSite=None"));
  expect(none.map((line) => line.slice(0, line.indexOf("="))).sort()).toEqual(["__Host-vouch", "__Host-vouch", "member", "nonce", "nonce"]);
  for (const line of none) expect(line.endsWith("; Secure; SameSite=None; Partitioned")).toBe(true);
});

test("each page of the gate's own names the shell as the only page that may hold it in a frame", async () => {
  const first = responded(await gate(req(PAGE, { dest: "iframe" }), sso, port));
  const nonce = set(first.cookies).nonce.value;
  const toAccept = await gate(req(hopOf(first.body), { dest: "iframe", cookie: { "__Host-vouch": await memberCookie(sso) } }), sso, port);
  const back = await accept(hopped(toAccept), [nonce]);
  // A browser that kept no cookie of the frame's: the page that says so.
  const unsupported = await gate(req(hopped(toAccept), { dest: "iframe" }), sso, port);
  const pages = [first, toAccept, back, unsupported].map(responded);
  expect(pages.map((a) => a.headers["content-type"])).toEqual(Array(4).fill("text/html; charset=utf-8"));
  expect(pages.map((a) => a.headers["content-security-policy"])).toEqual([
    ONLY_SHELL,
    ONLY_SHELL,
    ONLY_SHELL,
    `${ONLY_SHELL}; style-src 'unsafe-inline'`,
  ]);
});

test("a frame with no proof gets a 401 and is never sent to sign in; a tab still is", async () => {
  const authorize = `/oauth/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: "claude-code",
    redirect_uri: "http://localhost:8123/callback",
    code_challenge: await port.sha256("v".repeat(43)),
    code_challenge_method: "S256",
  })}`;
  const vouch = `/_edge/vouch?back=${encodeURIComponent(PAGE)}&n=${await port.sha256("n")}`;
  for (const path of ["/documents", "/_edge/sign-in", "/_edge/sign-in?next=/documents", vouch, authorize]) {
    for (const dest of ["iframe", "frame"]) {
      const a = responded(await gate(req(SHELL + path, { dest }), sso, port));
      expect<unknown>([path, dest, a.status, a.headers.location, a.cookies]).toEqual([path, dest, 401, undefined, []]);
    }
    const tab = responded(await gate(req(SHELL + path, { dest: "document" }), sso, port));
    expect([path, tab.status]).toEqual([path, 302]);
  }
  // Where anyone may come in, with the provider's name: the same. A sign-in that names none is no address, as before.
  expect(responded(await gate(req(`${SHELL}/_edge/sign-in?idp=github`, { dest: "iframe" }), oauth, port)).status).toBe(401);
  expect(responded(await gate(req(`${SHELL}/_edge/sign-in?idp=github`, { dest: "document" }), oauth, port)).status).toBe(302);
  expect(responded(await gate(req(`${SHELL}/_edge/sign-in`, { dest: "iframe" }), oauth, port)).status).toBe(404);
});

test("a person's request that changes something counts only from the shell's own pages: another origin's gets a 403", async () => {
  const cookie = { "__Host-erga": await shellCookie(sso) };
  const DOC = "https://abc12345-ada.pages.erga.example.com";
  const at = `${SHELL}/api/tools/x`;
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    // As a browser says it (Sec-Fetch-Site), whatever the Origin says; and with no such header, by the Origin.
    const refused = [
      { site: "same-site" },
      { site: "cross-site" },
      { site: "same-site", origin: SHELL },
      { origin: DOC },
      { origin: "https://evil.example.org" },
      { origin: "null" },
      { origin: "http://erga.example.com" },
    ];
    for (const from of refused) {
      const a = responded(await gate(req(at, { method, cookie, ...from }), near, port));
      expect([method, from, a.status, a.body, a.cookies]).toEqual([method, from, 403, "Only this site's own pages may do this.", []]);
    }
    // The shell's own page, an address that the person typed, and a client that is no browser.
    for (const from of [{ site: "same-origin" }, { site: "none" }, { site: "same-origin", origin: SHELL }, { origin: SHELL }, {}])
      expect(forwarded(await gate(req(at, { method, cookie, ...from }), near, port))).toMatchObject({ kind: "person", sub: ADA.sub });
  }
  // A request that changes nothing: a link from anywhere opens the page.
  for (const method of ["GET", "HEAD"])
    for (const from of [{ site: "cross-site" }, { site: "same-site", origin: DOC }])
      expect(forwarded(await gate(req(`${SHELL}/documents`, { method, cookie, ...from }), near, port)).kind).toBe("person");
  // Everywhere a person has a cookie: documents on another site, where anyone may come in, and behind Access.
  for (const c of [sso, oauth])
    expect(responded(await gate(req(at, { method: "POST", cookie, site: "cross-site" }), c, port)).status).toBe(403);
  const proof = { p: "access", sub: "sub-ada", email: "ada@example.com", name: "Ada", e: now + 600 };
  expect(responded(await gate({ ...req(at, { method: "POST", site: "cross-site" }), access: proof }, access, port)).status).toBe(403);
  expect(forwarded(await gate({ ...req(at, { method: "POST", site: "same-origin" }), access: proof }, access, port)).kind).toBe("person");
  // Not an agent (its token is no cookie: no page sends it by itself), and nobody is still nobody.
  const token = await seal(port, KEY, "a", { p: ADA.p, sub: ADA.sub, g: "grant1" }, now + 600);
  expect(forwarded(await gate(req(at, { method: "POST", bearer: token, site: "cross-site", origin: DOC }), near, port)).kind).toBe("agent");
  expect(responded(await gate(req(at, { method: "POST", site: "cross-site" }), near, port)).status).toBe(401);
  expect(forwarded(await gate(req(at, { method: "POST", site: "cross-site" }), oauth, port)).kind).toBe("none");
  // A removed person reads that first.
  const denying: Port = { ...port, denied: () => true };
  expect(responded(await gate(req(at, { method: "POST", cookie, site: "cross-site" }), near, denying)).status).toBe(401);
});

test("the gate signs nothing that Erga's answer asks for another origin's request", async () => {
  const ada: Caller = { kind: "person", ...ADA, i: NOW, e: now + 3600 };
  const token = `token grant1 ${now + 600}`;
  const post = (from: { site?: string; origin?: string }) => req(`${SHELL}/tokens/new`, { method: "POST", ...from });
  for (const from of [{ site: "same-site" }, { site: "cross-site" }, { origin: "https://abc12345-ada.pages.erga.example.com" }])
    expect(await afterAs(post(from), near, port, token, ada)).toBeNull();
  for (const from of [{ site: "same-origin" }, { origin: SHELL }, {}])
    expect((await afterAs(post(from), near, port, token, ada))?.headers["x-erga-token"]).toMatch(/^a\./);
});
