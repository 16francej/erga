// The gate's sign-in where it used to end badly (gate/core.ts): an issuer that says no, two tabs at once, a return
// address of the gate's own, a document's link in a browser that is not signed in (on another site, on the shell's
// site, behind Cloudflare Access), and the state cookie that each end of a sign-in ends. (The whole journeys, through
// the mounts: tests/unit/gate/gate-mounts.test.ts, tests/unit/gate/gate-cloudfront.test.ts.)

import { expect, test } from "bun:test";
import { after as afterAs, type Caller, type Config, open, type Port, type Req, signedIn } from "../../../gate/core.ts";
import {
  access,
  ADA,
  gate,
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
const PAGE = "https://abc12345-ada.pages.example.net/t/pass/?x=1";
const NEAR_PAGE = "https://abc12345-ada.pages.erga.example.com/t/pass/";
const ENDS_STATE = ["Path=/", "Max-Age=0", "HttpOnly", "Secure", "SameSite=Lax"];
interface State {
  s: string;
  v: string;
  x: string;
  p: string;
}

/** A sign-in's start: the issuer's address, and the state cookie. */
async function start(c: Config, query: string, o: Parameters<typeof req>[1] = {}) {
  const a = responded(await gate(req(`${SHELL}/_edge/sign-in${query}`, { dest: "document", ...o }), c, port));
  expect(a.status).toBe(302);
  const at = new URL(a.headers.location);
  const cookie = set(a.cookies)["__Host-signin"].value;
  return { at, state: at.searchParams.get("state")!, cookie, sealed: (await open<State>(port, KEY, "i", cookie, now))! };
}
/** The callback's request, as the issuer sends the browser back. */
const callback = (query: string, cookie: Record<string, string>, o: Partial<Req> = {}) =>
  req(`${SHELL}/_edge/callback?${query}`, { dest: "document", cookie, id: "req-9", ...o });

test("one issuer says no: a page says so and ends the state, where a redirect would start the same sign-in again", async () => {
  const { state, cookie } = await start(sso, "?next=/ada/notes");
  for (const query of [`error=access_denied&state=${state}`, `state=${state}`]) {
    const a = responded(await gate(callback(query, { "__Host-signin": cookie }), sso, port));
    expect<unknown>([a.status, a.headers.location, a.body]).toEqual([
      403,
      undefined,
      "The sign-in was refused. To try again, open https://erga.example.com/",
    ]);
    expect(set(a.cookies)["__Host-signin"].attrs).toEqual(ENDS_STATE);
  }
  // With several providers, the browser goes back to Erga's page of them, as before.
  const two = await start(oauth, "?idp=github&next=/ada/notes");
  const back = responded(await gate(callback(`error=access_denied&state=${two.state}`, { "__Host-signin": two.cookie }), oauth, port));
  expect([back.status, back.headers.location]).toEqual([302, `/auth/sign-in?next=${encodeURIComponent("/ada/notes")}&canceled=`]);
});

test("two tabs sign in at once: the second joins the first's sign-in, and the tab that comes back last goes on signed in", async () => {
  const one = await start(sso, "?next=/ada/notes");
  // The second tab, with the first's state cookie: the same state and the same secret at the issuer.
  const two = await start(sso, "?next=/documents", { cookie: { "__Host-signin": one.cookie }, id: "req-2" });
  expect([two.state, two.at.searchParams.get("code_challenge")]).toEqual([one.state, one.at.searchParams.get("code_challenge")]);
  expect([two.sealed.s, two.sealed.v, two.sealed.x]).toEqual([one.sealed.s, one.sealed.v, "/documents"]);
  // The first tab comes back: its callback finds its state in the cookie that the second tab set.
  const first = await gate(callback(`code=c1&state=${one.state}`, { "__Host-signin": two.cookie }), sso, port);
  expect(first).toMatchObject({ do: "exchange", code: "c1", verifier: one.sealed.v });
  // The issuer that a callback names goes on to the trade, which refuses another's than its own (gate/oidc.ts).
  const named = await gate(
    callback(`code=c1&state=${one.state}&iss=https%3A%2F%2Fidp.example.com`, { "__Host-signin": two.cookie }),
    sso,
    port
  );
  expect(named).toMatchObject({ do: "exchange", code: "c1", iss: "https://idp.example.com" });
  // The second comes back when the sign-in has ended (no state cookie) and the browser is signed in: on to the site.
  const last = responded(await gate(callback(`code=c2&state=${one.state}`, { "__Host-erga": await shellCookie(sso) }), sso, port));
  expect([last.status, last.headers.location, last.cookies]).toEqual([302, "/", []]);
  // Not signed in, and no state or another's: the 400, as before, and no cookie ends (another site's link ends nothing).
  const other = await start(sso, "", { id: "req-3" });
  expect(other.state).not.toBe(one.state);
  for (const cookies of [{}, { "__Host-signin": other.cookie }] as Record<string, string>[]) {
    const a = responded(await gate(callback(`code=c3&state=${one.state}`, cookies), sso, port));
    expect([a.status, a.cookies]).toEqual([400, []]);
  }
  // A sign-in under way at another provider is not this one's: a state of its own.
  const github = await start(oauth, "?idp=github");
  const google = await start(oauth, "?idp=google", { cookie: { "__Host-signin": github.cookie }, id: "req-4" });
  expect(google.state).not.toBe(github.state);
});

test("a return address of the gate's own is the site's first page: the sign-in never comes back to itself", async () => {
  for (const next of ["/_edge/sign-in", "/_edge/callback?code=x", "/_edge/vouch", "/_edge/x"])
    expect((await start(sso, `?next=${encodeURIComponent(next)}`)).sealed.x).toBe("/");
  expect((await start(sso, "?next=/_edgewise/notes")).sealed.x).toBe("/_edgewise/notes");
});

test("a document's link in a tab that is not signed in: the vouch sends it to sign in and back to the document, not to the vouch", async () => {
  const vouch = (back: string, dest: string) =>
    gate(req(`${SHELL}/_edge/vouch?back=${encodeURIComponent(back)}&n=${"n".repeat(43)}`, { dest }), sso, port);
  const sent = responded(await vouch(PAGE, "document"));
  expect([sent.status, sent.headers.location]).toEqual([302, `/_edge/sign-in?next=${encodeURIComponent(PAGE)}`]);
  // The sign-in keeps the document's address, and ends there: the hand-off then starts again, with a new nonce.
  const { state, cookie, sealed } = await start(sso, new URL(sent.headers.location, SHELL).search);
  expect(sealed.x).toBe(PAGE);
  const done = responded(await signedIn(callback(`code=c&state=${state}`, { "__Host-signin": cookie }), sso, port, ADA));
  expect([done.status, done.headers.location]).toEqual([302, PAGE]);
  // An address that is no document's of this server: to the site's first page. A frame and a script: the 401.
  for (const back of ["https://evil.example.org/", "https://accept.pages.example.net/_edge/accept", `${SHELL}/x`, ""]) {
    expect(responded(await vouch(back, "document")).headers.location).toBe("/_edge/sign-in?next=%2F");
    expect((await start(sso, `?next=${encodeURIComponent(back)}`)).sealed.x).toBe("/");
  }
  for (const dest of ["iframe", "empty"]) expect(responded(await vouch(PAGE, dest)).status).toBe(401);
  // Where anyone may come in, a sign-in goes to no document's address: only to a path of the site.
  expect((await start(oauth, `?idp=github&next=${encodeURIComponent(PAGE)}`)).sealed.x).toBe("/");
});

test("documents on the shell's site: a tab with no member cookie goes to the shell's sign-in and back, where it got a bare 401", async () => {
  const a = responded(await gate(req(NEAR_PAGE, { dest: "document" }), near, port));
  expect([a.status, a.headers.location, a.cookies]).toEqual([302, `${SHELL}/_edge/sign-in?next=${encodeURIComponent(NEAR_PAGE)}`, []]);
  // The sign-in ends at the document, with the member cookie of the shell's domain.
  const { state, cookie, sealed } = await start(near, `?next=${encodeURIComponent(NEAR_PAGE)}`);
  expect(sealed.x).toBe(NEAR_PAGE);
  const done = responded(await signedIn(callback(`code=c&state=${state}`, { "__Host-signin": cookie }), near, port, ADA));
  expect(done.headers.location).toBe(NEAR_PAGE);
  expect(set(done.cookies).member.attrs).toContain("Domain=erga.example.com");
  // A frame and a script's request get the 401, as before.
  for (const dest of ["iframe", "empty", undefined]) expect(responded(await gate(req(NEAR_PAGE, { dest }), near, port)).status).toBe(401);
});

test("behind Cloudflare Access, a document's link in a tab: the vouch sends it to the sign-in's address, where the gate sets the member cookie and sends it back", async () => {
  const proof = { p: "access", sub: "sub-ada", email: "ada@example.com", name: "Ada", e: now + 600 };
  const vouch = `${SHELL}/_edge/vouch?back=${encodeURIComponent(PAGE)}&n=${"n".repeat(43)}`;
  const sent = responded(await gate(req(vouch, { dest: "document" }), access, port));
  expect([sent.status, sent.headers.location]).toEqual([302, `/_edge/sign-in?next=${encodeURIComponent(PAGE)}`]);
  // Access signs the person in before the address (it is not one of ACCESS_OPEN): the request comes with its proof.
  const at = `${SHELL}${sent.headers.location}`;
  const a = responded(await gate({ ...req(at, { dest: "document" }), access: proof }, access, port));
  expect([a.status, a.headers.location]).toEqual([302, PAGE]);
  expect<unknown>(await open(port, KEY, "m", set(a.cookies)["__Host-vouch"].value, now)).toEqual({
    p: "access",
    sub: "sub-ada",
    e: now + 600,
  });
  // Any other return address: the site's first page. No proof, and a frame: the 401, and no cookie. Any method but
  // GET: no such address, as at each of the gate's own.
  const elsewhere = responded(
    await gate({ ...req(`${SHELL}/_edge/sign-in?next=https://evil.example.org/`, { dest: "document" }), access: proof }, access, port)
  );
  expect(elsewhere.headers.location).toBe("/");
  const refused: [Req, number][] = [
    [req(at, { dest: "document" }), 401],
    [{ ...req(at, { dest: "iframe" }), access: proof }, 401],
    [{ ...req(at, { method: "POST" }), access: proof }, 404],
    [{ ...req(at, { method: "HEAD" }), access: proof }, 404],
  ];
  for (const [q, status] of refused) {
    const r = responded(await gate(q, access, port));
    expect([r.status, r.cookies]).toEqual([status, []]);
  }
  // A person whom an admin removed: the page that says so.
  const denying: Port = { ...port, denied: () => true };
  expect(responded(await gate({ ...req(at, { dest: "document" }), access: proof }, access, denying)).status).toBe(401);
  // Documents on the shell's site, behind Access: the same address, and the shell's domain's member cookie.
  const nearAccess: Config = { ...near, idp: "access" };
  const link = responded(await gate(req(NEAR_PAGE, { dest: "document" }), nearAccess, port));
  expect(link.headers.location).toBe(`${SHELL}/_edge/sign-in?next=${encodeURIComponent(NEAR_PAGE)}`);
  const back = responded(await gate({ ...req(link.headers.location, { dest: "document" }), access: proof }, nearAccess, port));
  expect([back.headers.location, set(back.cookies).member.attrs.includes("Domain=erga.example.com")]).toEqual([NEAR_PAGE, true]);
});

test("each end of a sign-in ends its state cookie: an identity that is not the sign-in's, and sign-out", async () => {
  const { state, cookie } = await start(sso, "?next=/ada/notes");
  const q = callback(`code=c&state=${state}`, { "__Host-signin": cookie });
  // Another provider's identity, and one that names nobody: no cookie of a person's, and the state ends.
  for (const id of [
    { ...ADA, p: "github" },
    { ...ADA, sub: "" },
  ]) {
    const a = responded(await signedIn(q, sso, port, id));
    expect(a.status).toBe(400);
    expect(Object.keys(set(a.cookies))).toEqual(["__Host-signin"]);
    expect(set(a.cookies)["__Host-signin"].attrs).toEqual(ENDS_STATE);
  }
  // A request that proves no sign-in: nothing ends (another site's link must not end a sign-in that is under way).
  const none = responded(await signedIn(callback(`code=c&state=${state}`, {}), sso, port, ADA));
  expect([none.status, none.cookies]).toEqual([400, []]);
  // Sign-out ends a sign-in that was under way, with the shell's cookies.
  const ada: Caller = { kind: "person", ...ADA, i: NOW, e: now + 3600 };
  const out = await afterAs(req(`${SHELL}/auth/logout`, { method: "POST" }), sso, port, "out", ada);
  expect(Object.keys(set(out!.cookies))).toEqual(["__Host-erga", "__Host-vouch", "__Host-signin", "__Host-out"]);
  expect(set(out!.cookies)["__Host-signin"].attrs).toEqual(ENDS_STATE);
  // (And a member's browser still gets its ticket at the vouch: the sign-in's changes leave the hand-off as it was.)
  const vouch = `${SHELL}/_edge/vouch?back=${encodeURIComponent(PAGE)}&n=${"n".repeat(43)}`;
  expect(responded(await gate(req(vouch, { dest: "iframe", cookie: { "__Host-vouch": await memberCookie(sso) } }), sso, port)).status).toBe(
    200
  );
});
