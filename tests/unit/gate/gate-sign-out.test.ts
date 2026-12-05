// Sign-out, where only members come in (gate/core.ts, "Sign-out's order"): it ends on a page that the gate lets
// through with no sign-in, the cookies that a document's own tab keeps end too, the provider's own sign-out follows
// where it has one, and the next sign-in asks the provider which account. (The whole journeys, through the mounts
// and Erga's server: tests/unit/gate/gate-erga.test.ts, tests/unit/gate/gate-mounts.test.ts,
// tests/unit/gate/gate-cloudfront.test.ts.)

import { expect, test } from "bun:test";
import { after as afterAs, type Caller, type Config, signedIn } from "../../../gate/core.ts";
import {
  access,
  ADA,
  after,
  forwarded,
  gate,
  IDP,
  memberCookie,
  NOW,
  near,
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
const ACCEPT = "https://accept.pages.example.net";
const END = "https://idp.example.com/logout";
/** The one provider publishes its own sign-out. */
const withEnd: Config = { ...sso, idp: { sso: { ...IDP, end: END } } };
const ENDED = ["Path=/", "Max-Age=0", "HttpOnly", "Secure", "SameSite=Lax"];
const ada: Caller = { kind: "person", ...ADA, i: NOW, e: now + 3600 };

test("a sign-out marks the browser, the next sign-in asks the provider which account, and a sign-in ends the mark", async () => {
  const out = await afterAs(req(`${SHELL}/auth/logout`, { method: "POST" }), sso, port, "out", ada);
  expect(set(out!.cookies)["__Host-out"]).toEqual({
    value: "1",
    attrs: ["Path=/", "Max-Age=2592000", "HttpOnly", "Secure", "SameSite=Lax"],
  });
  // Behind Access the gate starts no sign-in: no mark.
  const behind = await afterAs(req(`${SHELL}/auth/logout`, { method: "POST" }), access, port, "out", ada);
  expect(Object.keys(set(behind!.cookies))).not.toContain("__Host-out");

  const start = async (cookie: Record<string, string>) => {
    const a = responded(await gate(req(`${SHELL}/_edge/sign-in`, { dest: "document", cookie }), sso, port));
    return { prompt: new URL(a.headers.location).searchParams.get("prompt"), state: a };
  };
  expect((await start({})).prompt).toBeNull();
  const marked = await start({ "__Host-out": "1" });
  expect(marked.prompt).toBe("select_account");

  // The sign-in that follows ends the mark, with the state.
  const state = new URL(marked.state.headers.location).searchParams.get("state")!;
  const q = req(`${SHELL}/_edge/callback?code=c&state=${state}`, {
    dest: "document",
    cookie: { "__Host-signin": set(marked.state.cookies)["__Host-signin"].value, "__Host-out": "1" },
  });
  const signed = responded(await signedIn(q, sso, port, ADA));
  expect(signed.status).toBe(302);
  expect(set(signed.cookies)["__Host-out"]).toEqual({ value: "", attrs: ENDED });
});

test("where a sign-out ends: Erga's page goes on with no sign-in, and nothing else of the app does", async () => {
  const at = `${SHELL}/auth/signed-out`;
  for (const url of [at, `${at}?end`]) expect(forwarded(await gate(req(url, { dest: "document" }), sso, port))).toEqual({ kind: "none" });
  // A person's request goes on as theirs: Erga sends them on to the app.
  const signed = forwarded(await gate(req(at, { dest: "document", cookie: { "__Host-erga": await shellCookie(sso) } }), sso, port));
  expect(signed).toMatchObject({ kind: "person", sub: ADA.sub });
  // Only that address, and only a GET.
  for (const q of [
    req(`${at}/more`, { dest: "document" }),
    req(`${SHELL}/auth/signed-outs`, { dest: "document" }),
    req(`${SHELL}/auth/logout`, { dest: "document" }),
  ]) {
    const a = responded(await gate(q, sso, port));
    expect([a.status, a.headers.location.startsWith("/_edge/sign-in?")]).toEqual([302, true]);
  }
  expect(responded(await gate(req(at, { method: "POST" }), sso, port)).status).toBe(401);
  // A document's host has no such page.
  const doc = responded(await gate(req("https://abc12345-ada.pages.example.net/auth/signed-out", { dest: "document" }), sso, port));
  expect(doc.headers["content-type"]).toStartWith("text/html");
  expect(doc.body).not.toContain("You signed out");
  // Behind Access the page is Access's own sign-out: without it the next page comes with Access's proof again.
  const behind = responded(await gate(req(`${at}?end`, { dest: "document" }), access, port));
  expect([behind.status, behind.headers.location]).toEqual([302, "/cdn-cgi/access/logout"]);
});

test("the provider's own sign-out: Erga's answer asks for it at the sign-out's end, and the gate knows the address", async () => {
  const at = req(`${SHELL}/auth/signed-out?end`, { dest: "document" });
  const a = await after(at, withEnd, port, "end");
  expect(a).toEqual({
    status: 302,
    headers: {
      "cache-control": "no-store",
      location: `${END}?client_id=client-1&post_logout_redirect_uri=${encodeURIComponent(`${SHELL}/auth/signed-out`)}`,
      "referrer-policy": "no-referrer",
    },
    cookies: [],
  });
  // No provider's sign-out: the page is the answer. So too with several providers (which one signed them in is not
  // the gate's to know there), behind Access, at another address, and for another method.
  expect(await after(at, sso, port, "end")).toBeNull();
  expect(await after(at, { ...oauth, idp: { github: { ...IDP, end: END }, google: IDP } }, port, "end")).toBeNull();
  expect(await after(at, access, port, "end")).toBeNull();
  expect(await after(req(`${SHELL}/auth/logout`, { dest: "document" }), withEnd, port, "end")).toBeNull();
  expect(await after({ ...at, method: "POST" }, withEnd, port, "end")).toBeNull();
  expect(await after(req("https://abc12345-ada.pages.example.net/auth/signed-out?end"), withEnd, port, "end")).toBeNull();
});

test("the documents' site, in a tab: its sign-out ends the cookies that a document's own tab keeps, and goes on to the sign-out's end", async () => {
  // The cookies of a document's own tab are the site's own (not a frame's partition): the page's hidden frame ends
  // only the ones in the shell's partition, so a document that was open in a tab stayed open after a sign-out.
  const tab = responded(await gate(req(`${ACCEPT}/_edge/sign-out`, { dest: "document" }), sso, port));
  expect([tab.status, tab.headers.location]).toEqual([302, `${SHELL}/auth/signed-out?end`]);
  const ended = set(tab.cookies);
  expect(Object.keys(ended)).toEqual(["member", "nonce"]);
  for (const name of ["member", "nonce"]) {
    expect(ended[name].value).toBe("");
    expect(ended[name].attrs).toContain("Max-Age=0");
    expect(ended[name].attrs).toContain("Domain=pages.example.net");
  }
  // The frame, as before: only a member's ends anything, and it stays where it is.
  const member = { member: await memberCookie(sso) };
  const frame = responded(await gate(req(`${ACCEPT}/_edge/sign-out`, { dest: "iframe", cookie: member }), sso, port));
  expect([frame.status, frame.headers.location, Object.keys(set(frame.cookies))]).toEqual<unknown>([200, undefined, ["member", "nonce"]]);
  expect(responded(await gate(req(`${ACCEPT}/_edge/sign-out`, { dest: "iframe" }), sso, port)).status).toBe(401);
  // Where anyone may come in, no sign-out sends a tab here: as before.
  const anyone = responded(await gate(req(`${ACCEPT}/_edge/sign-out`, { dest: "document" }), oauth, port));
  expect([anyone.status, anyone.headers.location]).toEqual<unknown>([200, undefined]);
  // Documents on the shell's site have no accept host: one cookie, which "out" ends.
  expect(responded(await gate(req("https://accept.pages.erga.example.com/_edge/sign-out", { dest: "document" }), near, port)).status).toBe(
    404
  );
});
