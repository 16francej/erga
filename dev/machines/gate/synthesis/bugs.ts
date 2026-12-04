// The bugs that the synthesized suite finds in the gate on main, and the eight reports' findings against them.
//
// A bug names the checks that show it (`by`). A check is general (conform.ts, properties.ts, attackers.ts, parity.ts,
// journeys.ts): none was written for a bug. bugs.test.ts has one test for each bug, which fails while the bug is there;
// synthesis.test.ts holds this list to what the suite sees, both ways.
//
//   by    "conform:<row>"              main differs from the table at the row
//         "pages:unframed"             a page of the gate's own has no word on who may frame it
//         "<kind>:<id>"                the check fails
//         "<kind>:<id>~<text>"         and one of its failed cases has the text in its name

export type Severity = "high" | "medium" | "low" | "nit" | "question";
export const AGENTS = ["opus-1", "opus-2", "opus-3", "opus-4", "neon-1", "neon-2", "neon-3", "neon-4"] as const;
export type Agent = (typeof AGENTS)[number];

export interface Bug {
  id: string;
  severity: Severity;
  title: string;
  /** What is wrong, and what was observed. */
  what: string;
  /** The steps, in words. The test of this name in bugs.test.ts runs them. */
  repro: string;
  /** Where in the code. */
  where: string;
  fix: string;
  /** The reports that have it, with their own number for it. */
  found: Partial<Record<Agent, string>>;
  /** Only the synthesis found it, or found more of it. */
  added?: string;
  by: string[];
  /** A question for Pete decides it (settled.ts, QUESTIONS). */
  question?: string;
}

export const BUGS: Bug[] = [
  {
    id: "removal-documents",
    severity: "high",
    title: "A removed person's browser still passes the gate to the documents",
    what: "The member cookie and the hand-off's ticket name nobody (the cookie seals {}), so the gate can't tell whose they are. After an admin removes a person, their browser passes the gate on every document host as a member until the cookie ends (the sign-in's 30 to 90 days), the shell still vouches for it, and the accept host still takes its ticket. This holds with the deny list fed, in the Worker and on CloudFront, for both sign-ins. What Erga then serves is up to its own pass for the document (server/documents/pages-origin.ts): a pass lasts an hour, is renewed while the page is in use, names the document and not the person, and a new one comes only from the app, where Erga refuses a removed person. So a removed person keeps the documents that they have open, and gets no new one. That part is read in the code, not run here: the suite's Erga is a stub.",
    repro:
      "Sign in, open a document in the app's frame and in a tab. Remove the person (the deny list has them). Open the document again: the gate sends the request on as a member. 21,888 situations at the document hosts, 1,440 at the vouch, 288 at accept.",
    where: "gate/core.ts: member() seals {}; content(), vouch() and accept() never call p.denied; the ticket seals {n, m}",
    fix: "Seal the person's subject in the member cookie and the ticket, and refuse a denied one in content(), vouch() and accept(), ending the cookie.",
    found: {
      "opus-1": "F1",
      "opus-2": "F1",
      "opus-3": "F2",
      "opus-4": "F1",
      "neon-1": "F1",
      "neon-2": "CF-1",
      "neon-3": "CF1",
      "neon-4": "F1",
    },
    by: [
      "conform:doc.removed",
      "conform:doc.removed.open",
      "conform:vouch.removed",
      "conform:accept.removed",
      "property:removal.fed",
      "property:removal",
    ],
  },
  {
    id: "removal-list",
    severity: "medium",
    title: "The gate's deny list is never fed: the Worker has none, and nothing writes CloudFront's",
    what: "Port.denied is the gate's only way to know that a person was removed. The Worker's port has no `denied`, and no code writes a `deny:` key to CloudFront's store, which is the only place that reads one. So as deployed the gate refuses no removed person anywhere. On the shell Erga refuses them itself on each request (server/identity/admit.ts); the documents are the bug above.",
    repro: "Read gate/port.ts (webPort has no `denied`); search gate/, server/, deploy/ and shared/ for a writer of `deny:` (none).",
    where: "gate/port.ts; server/identity/mount.ts; gate/mounts/aws/cloudfront.ts:77",
    fix: "Make the operation that removes a person write the gate's deny list (a KV key in each mount), and give the Worker's port a `denied` that reads it.",
    found: { "opus-1": "F2", "opus-3": "F10", "neon-1": "F1", "neon-3": "CF5", "neon-4": "F9" },
    by: ["property:removal.list"],
  },
  {
    id: "removal-sign-in",
    severity: "medium",
    title: "A removed person can sign in again, and the gate still signs their approvals",
    what: "signedIn() does not ask the deny list: a removed person whom the provider still knows gets a new shell cookie and a new member cookie. With documents on another site, that member cookie then gets a ticket and a documents' cookie without one request to Erga. after() does not ask it either: it signs a code or a token for a removed person if Erga's answer asks (Erga refuses them first today).",
    repro:
      "Deny list fed. Remove the person. In a browser with no cookies, open the app: the callback sets __Host-erga and the member cookie. Open a document: the hand-off ends as a member (sso-oidc-cross, the Worker and CloudFront).",
    where: "gate/core.ts: signedIn(), after()",
    fix: "signedIn() refuses a denied identity with a page that says so and ends the state cookie; after() gives nothing for a denied caller.",
    found: {
      "opus-1": "F1",
      "opus-2": "F1",
      "opus-3": "F2",
      "opus-4": "F1",
      "neon-1": "F1",
      "neon-2": "CF-1",
      "neon-3": "CF1",
      "neon-4": "F2, F9",
    },
    by: ["conform:signed.removed", "conform:after.removed", "property:removal.fed~sso-oidc-cross"],
  },
  {
    id: "provider-no-loop",
    severity: "medium",
    title: "Members only, one provider: when the provider says no, the browser goes round until it gives up",
    what: "The callback answers the provider's error with a redirect to the chooser, or to / where there is none. A members-only deployment has none: / starts the same sign-in, the provider says no again, and so on. Observed: a loop in sso-oidc-same and sso-oidc-cross, in the Worker and on CloudFront.",
    repro:
      "sso-oidc-*: the provider answers error=access_denied. Open /documents: /documents, sign-in, provider, callback, /, sign-in, provider, callback, ...",
    where: 'gate/core.ts: callback(), `to(c.chooser ?? "/")`',
    fix: "With no chooser, answer the provider's error with a page (403) that says the provider refused and has a link to try again.",
    found: { "opus-1": "F3", "opus-2": "F2", "opus-3": "F3", "opus-4": "F3", "neon-1": "F3", "neon-2": "CF-6", "neon-3": "CF2" },
    by: ["conform:callback.refused", "journey:provider-no"],
  },
  {
    id: "aws-lambda-throws",
    severity: "medium",
    title: "CloudFront: a registration whose JSON has a line break crashes the Lambda",
    what: "The Lambda copies the body into the x-erga-form header of its call back to the shell. A header's value can't hold a line break, so fetch throws a TypeError and the app gets CloudFront's 502. An app that sends its registration as JSON on several lines can't register on AWS. The Worker answers 201.",
    repro: "sso-oidc-* on CloudFront: POST /oauth/register with JSON.stringify(client, null, 2). The Lambda's handler throws.",
    where: "gate/mounts/aws/lambda.ts:82-91",
    fix: "Send the body in the call's body (or base64url it into the header), and read it there.",
    found: { "neon-2": "CF-4" },
    by: ["parity:mounts~the Lambda throws"],
  },
  {
    id: "ticket-replay",
    severity: "medium",
    title: "A document's script makes a hand-off's ticket open again and again, and binds it to a nonce it knows",
    what: "The hand-off's nonce cookie is a Domain cookie of the documents' domain, and the vouch signs a ticket for any nonce's hash. A document's script can write its own nonce cookie (any Path but an HttpOnly cookie's own) and ask the shell to vouch for it. accept() takes any nonce cookie that fits and puts the mark only over the Path=/ one, so the ticket's address opened 3 of 3 times in 15 of the 18 cookies tried in each cross-site deployment. And the ticket is then bound to a value the document knows: if its address leaks in its 60 seconds, it opens in a browser that never signed in. The script can't read the address itself (it is another origin's frame). Needs the documents' domain not to be on the Public Suffix List.",
    repro:
      "sso-oidc-cross: signed in. A script on a document sets `nonce=K; Domain=<documents>; Path=/_edge/accept`. Ask /_edge/vouch?n=sha256(K): the accept address answers 200 three times, and 200 in a second browser that holds only the script's cookie.",
    where: "gate/core.ts: content() (the nonce cookie), vouch(), accept()",
    fix: "Sign the nonce (a sealed value the gate made, checked at the vouch and at accept), and take only the one cookie the gate set: refuse when more than one nonce cookie comes.",
    found: { "neon-1": "F2", "neon-2": "CF-3", "neon-3": "CF3", "neon-4": "F3" },
    added: "The Path=/ and Path=/_edge variants, and that a leaked address then opens in another browser. opus-2 F7 is the leak half.",
    by: ["property:ticket.once"],
  },
  {
    id: "framed-elsewhere",
    severity: "medium",
    title: "Any site can put a document in a frame of a signed-in member's browser, and the hand-off ends there",
    what: "The shell's member cookie for the hand-off (__Host-member) is SameSite=None and not Partitioned, and no page of the gate's own says who may frame it (none of the 5,088 pages that the gate answers in the enumerated situations carries a frame-ancestors rule). So in a browser that still sends such cookies to frames (Chrome's default), another site's frame of a document runs the whole hand-off and passes the gate as a member, with a member cookie kept under that site. The other site can also frame the shell's vouch for a nonce of its own: the gate signs the ticket, which opens for that site if its address leaks. What the frame then shows is up to Erga's pass for the document. Members only, documents on another site.",
    repro:
      "sso-oidc-cross or sso-access-cross: signed in. A page of https://evil.example.org frames a document: document, vouch, accept, document, 200 as a member. It frames /_edge/vouch?n=<its hash>: the answer goes on to accept with a ticket.",
    where: "gate/core.ts: member() / memberFor() (the cookie), gate/http.ts: hop(), unsupported()",
    fix: "Set __Host-member Partitioned, so only the app's own frames send it, and add `frame-ancestors` for the shell to the gate's pages.",
    found: { "opus-1": "F4", "opus-2": "F7", "neon-2": "CF-2", "neon-3": "CF4" },
    by: ["property:framed.elsewhere", "property:cookies", "pages:unframed"],
  },
  {
    id: "cold-link-access",
    severity: "medium",
    title: "Behind Access, documents on another site: a document's link in a browser that has not opened the app is a dead end",
    what: "The document's host sends the tab to /_edge/vouch, which Access leaves open (ACCESS_OPEN). There the gate finds no member cookie and answers 401: it can't send the tab to a sign-in of its own, and it does not send it to a page that Access would sign in. The same link ends well with the gate's own sign-in.",
    repro: "sso-access-cross: a browser with no cookies opens a document's address in a tab: document 200, /_edge/vouch 401.",
    where: "gate/core.ts: vouch() behind Access",
    fix: "Behind Access, send a tab with no member cookie from the vouch to a shell page that comes back to it: Access signs in there, and the gate sets the member cookie.",
    found: { "opus-2": "F4", "opus-3": "F4", "opus-4": "F5" },
    by: ["conform:vouch.sign-in", "journey:cold-doc-link~sso-access-cross", "parity:sign-ins~cold-doc-link"],
  },
  {
    id: "aws-body-kinds",
    severity: "medium",
    title: "CloudFront takes bodies that the Worker refuses: any content type, more than 8 KB, and the client's own x-erga-form",
    what: "The Lambda checks no content type and cuts a body at 8,192 bytes where the Worker refuses it. And the agents' function reads x-erga-form from the client's own headers (it is not among the headers that the functions drop), so a client can skip the body. Seven kinds of body got 200 or 201 on CloudFront and 400 in the Worker. No way to a token that the Worker would not give was found: the same values in a proper form work there too.",
    repro:
      "sso-oidc-* on CloudFront: POST /oauth/token as text/plain; with 9 KB after the grant; with no body and an x-erga-form header. Each 200; the Worker 400.",
    where: "gate/mounts/aws/lambda.ts:82-91; gate/mounts/aws/cloudfront.ts:112, 139 (SCRUB_HEADERS has no FORM)",
    fix: "Drop x-erga-form from every viewer request, and make the Lambda apply the Worker's two rules (form or JSON only, 8 KB at most, else an empty form).",
    found: { "neon-1": "F5", "neon-2": "CF-4", "neon-3": "CF5", "neon-4": "F4" },
    by: ["parity:mounts~a body's kind", "property:erga-hears~CloudFront"],
  },
  {
    id: "removal-cookies",
    severity: "low",
    title: "A refused removed person keeps their cookies",
    what: "Where the gate does refuse a removed person (the shell cookie, Access's proof), it answers a bare 401 and ends no cookie: the browser sends them again on every request.",
    repro: "Deny list fed. Sign in, remove the person, open the app: 401, and the browser still holds __Host-erga and the member cookies.",
    where: "gate/core.ts: callerOf() and its callers",
    fix: "End the shell and member cookies in the 401 for a denied person.",
    found: { "opus-2": "F6", "opus-3": "F7", "neon-1": "F1", "neon-4": "F9" },
    by: ["conform:person.removed", "conform:access.removed", "property:removal.cookies"],
  },
  {
    id: "cold-link-same-site",
    severity: "low",
    title: "Documents on the shell's site: a document's link in a browser that is not signed in gets a bare 401",
    what: "Members only, same site: a tab that opens a document's address with no member cookie gets 401 and no way on. With documents on another site the same link signs the person in and opens (the gate's own sign-in).",
    repro: "sso-oidc-same or sso-access-same: a browser with no cookies opens a document's address: 401.",
    where: "gate/core.ts: content(), the same-site branch",
    fix: "Send a tab's page to the shell's sign-in with the document's address to come back to (checked as the vouch's `back` is).",
    found: { "opus-2": "F4", "opus-3": "Q3", "opus-4": "F6", "neon-1": "Q4", "neon-4": "Q2" },
    by: ["conform:doc.near.sign-in", "journey:cold-doc-link~-same"],
    question: "cold-link",
  },
  {
    id: "slow-sign-in",
    severity: "low",
    title: 'A sign-in that takes more than two minutes on the way to a document ends at "This browser can\'t open documents"',
    what: "The hand-off's nonce lives 120 seconds. A person who opens a document's link, and takes longer than that at the provider, comes back to accept with no nonce: the gate reads that as a browser that drops cookies and shows the wrong page.",
    repro:
      "sso-oidc-cross: open a document's link cold; the provider's page takes 130 seconds: ..., vouch 200, accept 400 (the unsupported-browser page).",
    where: "gate/core.ts: content() (the nonce's 120 s), accept()",
    fix: "When the vouch sends a tab to sign in, come back to the document, not to the vouch: the hand-off starts again with a new nonce.",
    found: { "opus-3": "F5", "opus-4": "F2" },
    by: ["journey:slow-sign-in"],
  },
  {
    id: "two-tabs",
    severity: "low",
    title: 'Two tabs that sign in at once: the first to come back gets "This sign-in expired"',
    what: "There is one state cookie. The second tab's sign-in writes over the first's, so the first tab's callback finds another state and answers 400.",
    repro: "sso-oidc-*: two tabs open /documents, then finish at the provider in the order they started: the first tab's callback is 400.",
    where: "gate/core.ts: signIn(), stateOf()",
    fix: "On a callback whose state is not the cookie's, send a tab to its start again (the person is signed in by then, or signs in once more) in place of the 400.",
    found: { "opus-2": "R32" },
    by: ["journey:two-tabs"],
  },
  {
    id: "aws-agents-404",
    severity: "low",
    title:
      "CloudFront answers 404 where the Worker goes on: the agents' paths on other hosts, unknown /.well-known/oauth- paths, and with the OAuth server off",
    what: "CloudFront gives the paths /.well-known/oauth-*, /oauth/token and /oauth/register to the agents' function on every host, and that function answers 404 when agents() has no answer. The Worker goes on to the rest of the gate: a custom domain's site (200 as nobody), a document's host, the sign-in. 1,296 of 11,398 requests differ this way.",
    repro: "On CloudFront: GET https://<custom domain>/.well-known/oauth-protected-resource: 404; the Worker: 200 as nobody.",
    where: "gate/mounts/aws/cloudfront.ts:146-148 (the function's own 404, which its comment calls intended); gate/core.ts PATTERNS",
    fix: "When agents() gives null, let the function fall through to pass() as the Worker's gate() does.",
    found: { "neon-1": "F5", "neon-2": "CF-8", "neon-3": "CF5", "neon-4": "F8" },
    by: [
      "parity:mounts~the agents' addresses on a host that is not the shell",
      "parity:mounts~an unknown /.well-known/oauth- path",
      "parity:mounts~no OAuth server",
    ],
  },
  {
    id: "aws-member-again",
    severity: "low",
    title: "CloudFront sets the member cookie again on every page of a signed-in person",
    what: "The request function takes the gate's cookies off the request before the response function sees it, so memberFor() finds no member cookie and makes a new one on each page. Each page answer carries a Set-Cookie (58 requests differ).",
    repro:
      "sso-oidc-* on CloudFront: signed in, open /documents a second time: the answer sets the member cookie again; the Worker's sets none.",
    where: "gate/mounts/aws/cloudfront-request.ts:15 (it drops GATE_COOKIES); cloudfront-response.ts",
    fix: "Have the request function leave a one-bit header for the response function that says the member cookie was there.",
    found: { "opus-3": "F9", "opus-4": "note", "neon-1": "F4", "neon-2": "CF-5", "neon-4": "F5" },
    by: ["parity:mounts~the member cookie, set again on each page"],
  },
  {
    id: "aws-failed-sign-in-200",
    severity: "low",
    title: "CloudFront answers a sign-in whose code the provider refuses with 200",
    what: "The Lambda's said() gives every answer the status 200, also \"Sign-in didn't work. Try again.\" The Worker answers 400.",
    repro: "sso-oidc-* on CloudFront: the provider's token endpoint refuses the code: the callback answers 200.",
    where: "gate/mounts/aws/lambda.ts: said()",
    fix: "Give said() a status, and use 400 for a failed exchange.",
    found: { "opus-1": "F9", "opus-2": "nit 2", "opus-3": "F9", "opus-4": "F4", "neon-2": "CF-7" },
    by: ["parity:mounts~a failed sign-in's answer", "journey:provider-fails~CloudFront"],
  },
  {
    id: "stale-sign-in-cookie",
    severity: "low",
    title: "A sign-in that fails, and a sign-out, leave the sign-in's state cookie",
    what: 'After a failed exchange and after an identity that is not the sign-in\'s, __Host-signin stays for its 10 minutes; after("out") ends the shell and member cookies and leaves it too.',
    repro:
      "Any OIDC deployment: the provider refuses the code: 400, and the browser still holds __Host-signin. Start a sign-in in a second tab, sign out in the first: __Host-signin stays.",
    where: "gate/core.ts: signedIn(), after(); the mounts' exchange failure",
    fix: 'End the state cookie in every answer that ends a sign-in, and in after("out").',
    found: { "opus-1": "F9", "opus-4": "F4", "neon-1": "F7", "neon-2": "CF-7", "neon-3": "CF7", "neon-4": "F10, F12" },
    by: ["conform:signed.other", "conform:after.out", "journey:provider-fails", "property:sign-out~oidc"],
  },
  {
    id: "sign-out-partition",
    severity: "low",
    title: "Sign-out leaves the documents' cookie that a tab's hand-off set",
    what: "A document opened in a tab of its own gets its member cookie kept under the documents' own site. The sign-out frame runs under the app's site, so it ends only the cookie kept there. The other stays until it ends by itself.",
    repro:
      "sso-oidc-cross or sso-access-cross: signed in, open a document in a tab, sign out (Erga's answer and the accept host's frame): the browser still holds `member` and `nonce` under the documents' site.",
    where: "gate/core.ts: accept() sign-out; the cookies' Partitioned attribute",
    fix: "At sign-out, send the tab through the accept host's sign-out address at the top level too (a redirect and back), or keep no member cookie for a tab's hand-off.",
    found: { "neon-2": "Q6" },
    by: ["property:sign-out~-cross"],
  },
  {
    id: "claims",
    severity: "low",
    title: "A proof that is not valid yet is taken, and an ID token for several audiences needs no authorized party",
    what: "accessOf() and oidcExchange() check iss, aud, exp and sub, and not nbf (RFC 7519 4.1.5). oidcExchange() takes an ID token with two audiences and no azp, and one whose azp is another client (OIDC Core 3.1.3.7, 4 and 5). 4 of 16 wrong claims were accepted.",
    repro:
      "Give oidcExchange an ID token with nbf an hour from now, or aud [ours, another] and no azp; give accessOf a signed proof with nbf an hour from now: each returns the identity.",
    where: "gate/oidc.ts; gate/access.ts",
    fix: "Refuse a token whose nbf is after now, and an ID token with several audiences unless azp is this client.",
    found: { "neon-1": "F7", "neon-2": "CF-10", "neon-3": "CF7", "neon-4": "F10" },
    by: ["property:claims"],
  },
  {
    id: "code-twice",
    severity: "low",
    title: "An approval's code can be traded twice in its 60 seconds",
    what: "The gate keeps no state, so nothing remembers that a code was used (RFC 6749 4.1.2 says at most once). The second trade needs the code's verifier too (PKCE), so a thief of the code alone gets nothing.",
    repro: "Any OIDC deployment: POST /oauth/token with the same code and verifier twice: 200 both times.",
    where: "gate/core.ts: token()",
    fix: "Accept it (PKCE covers the threat) and say so in the code, or have Erga's grant remember the exchange (the token already carries `x`) and refuse the second.",
    found: { "opus-2": "nit", "opus-3": "Q5" },
    by: ["property:codes~a code, a second time"],
  },
  {
    id: "agent-on-approval",
    severity: "low",
    title: "An agent's token on the approval pages is passed on, or sent to sign in",
    what: "With an agent's bearer token, /oauth/device and /oauth/device/done go on to Erga as the agent, and a tab's /oauth/authorize is sent to the sign-in. after() gives an agent nothing, and Erga's pages refuse it, so no approval was got. The gate should refuse here itself: an agent never approves an agent.",
    repro: "Any OIDC deployment: GET /oauth/device with Authorization: Bearer <agent token>: Erga hears the agent.",
    where: "gate/core.ts: pass(), agents()",
    fix: "Answer 403 for an agent's token on /oauth/authorize, /oauth/device and /oauth/device/done.",
    found: { "opus-1": "F5", "opus-2": "note", "neon-1": "F8", "neon-2": "CF-9", "neon-3": "CF6", "neon-4": "F12" },
    by: ["conform:approval.agent", "attacker:agent.approves"],
  },
  {
    id: "methods",
    severity: "nit",
    title: "Methods: the metadata answers POST and DELETE with 200, /oauth/authorize takes PUT and DELETE, HEAD /api/health is refused",
    what: "metadata() does not read the method; /oauth/authorize goes on to Erga as the person for any method; the health check passes for GET only, so HEAD gets the app's rules (401).",
    repro:
      "DELETE /.well-known/oauth-authorization-server: 200. DELETE /oauth/authorize?<a whole request> as a person: on to Erga. HEAD /api/health with no proof, members only: 401.",
    where: "gate/core.ts: metadata(), pass(), the health branch",
    fix: "405 for the methods that these addresses do not take; let HEAD pass where GET does.",
    found: { "neon-1": "F8", "neon-2": "CF-10", "neon-3": "CF8", "neon-4": "F11" },
    by: ["conform:metadata.method", "conform:authorize.method", "conform:health"],
  },
  {
    id: "issuer-param",
    severity: "nit",
    title: "No issuer in the callbacks (RFC 9207)",
    what: "The gate takes a callback that names another issuer in `iss`, and its own answer to an agent's app carries no `iss`. This matters to a client of several providers (the mix-up attack, RFC 9700 4.4); an open deployment has two. Neither side says today that it supports the parameter.",
    repro:
      "Any OIDC deployment: finish a sign-in with &iss=https://evil.example.org in the callback: signed in. Approve an app: the redirect has code and state, no iss.",
    where: "gate/core.ts: callback(), after()",
    fix: "Add `iss` to the approval's redirect and to the metadata; refuse a callback whose `iss` is there and is not the provider's.",
    found: { "neon-2": "CF-10", "neon-3": "CF8", "neon-4": "F10, F11" },
    by: ["property:issuer", "property:codes~names its issuer"],
  },
  {
    id: "framed-sign-in",
    severity: "nit",
    title: "A frame with no proof is sent to the provider inside the frame",
    what: "A frame's page with no proof gets the same redirect to the sign-in as a tab's. A provider that refuses frames leaves the frame empty. Where another site holds or sent the frame, a browser keeps no sign-in cookie from it, and the callback fails.",
    repro: "sso-oidc-*: a frame (Sec-Fetch-Dest: iframe) asks /documents with no cookie: 302 to /_edge/sign-in, then 302 to the provider.",
    where: "gate/http.ts: isPage() takes a frame's document as a page",
    fix: "Answer a frame with 401 and a line that says to open the app in a tab.",
    found: { "neon-2": "CF-9" },
    by: ["conform:sign-in.framed", "conform:shell.none", "conform:vouch.none", "conform:authorize.none"],
    question: "frames",
  },
  {
    id: "header-hygiene",
    severity: "nit",
    title: "Headers under the gate's own names reach Erga as the client wrote them",
    what: "The Worker drops x-erga-gate, -form, -token and -front and passes x-erga-wire, -exchange and -identity. CloudFront's request function drops those three and passes x-erga-form and x-erga-token. Erga reads none of them from a request today.",
    repro: "Any deployment: a request with each x-erga-* header set to a value: Erga's stub gets the values listed.",
    where: "gate/mounts/web.ts: handle(); gate/mounts/aws/cloudfront.ts: SCRUB_HEADERS",
    fix: "One list of the gate's header names in core.ts, dropped by both mounts.",
    found: { "opus-2": "nit 1" },
    added: "CloudFront's half (x-erga-form, x-erga-token).",
    by: ["property:erga-hears"],
  },
  {
    id: "sign-in-twice",
    severity: "nit",
    title: "A sign-in whose return address is /_edge/sign-in signs in twice",
    what: "next=/_edge/sign-in is a local path, so the callback sends the signed-in browser to the sign-in again: a second trip to the provider, then /. It ends.",
    repro: "sso-oidc-*: open /_edge/sign-in?next=/_edge/sign-in: the provider is asked 2 times.",
    where: "gate/core.ts: signIn(); gate/http.ts: local()",
    fix: "Read a `next` under /_edge/ as /.",
    found: { "neon-1": "F3" },
    by: ["journey:next-own"],
  },
  {
    id: "origin",
    severity: "question",
    title: "The gate does not read who sent a request: a document's script reaches Erga as the person (same-site deployments)",
    what: "With documents on the shell's site, a document's script can send a POST to the shell with the person's cookie (SameSite=Lax lets a same-site request carry it), and the gate passes it on as the person. Erga's routes check the Origin themselves today (server/api.ts:156 and each form's route), so nothing got through; opus-3's F1 says the API has no such check, which is not so on main. If one route forgets, nothing else stops it: 5 of 10 deployments.",
    repro: "sso-oidc-same, with Erga's own check off: a document's script POSTs /api/tools/x with credentials: Erga hears the person.",
    where: "gate/core.ts: pass(), after()",
    fix: "Refuse (403) a request that changes something and carries a person's proof when Sec-Fetch-Site or Origin says another origin sent it; give after() the same rule.",
    found: { "opus-1": "F6", "opus-3": "F1", "opus-4": "Q1", "neon-1": "F6", "neon-2": "Q4" },
    by: ["conform:person.elsewhere", "conform:access.elsewhere", "conform:after.elsewhere", "attacker:doc.post.gate-alone"],
    question: "origin",
  },
  {
    id: "unknown-host",
    severity: "question",
    title: "An open deployment passes any Host on to Erga",
    what: "Where anyone may come in, a request under a host name that is not the shell's, a document's, the accept host's or a custom domain's goes on to Erga as nobody. Members only it is 404. 12,224 situations.",
    repro: "open-*: GET https://other.example.org/documents: Erga gets it, as nobody.",
    where: "gate/core.ts:303",
    fix: "404 for a host that the deployment does not know, in every deployment.",
    found: { "opus-2": "F5", "opus-3": "F8", "neon-1": "Q7", "neon-2": "Q3", "neon-3": "CF9" },
    by: ["conform:other.none", "attacker:client.host"],
    question: "hosts",
  },
  {
    id: "client-id",
    severity: "question",
    title: "The approval page opens for a client ID that the gate never gave out",
    what: "Registration keeps nothing, so /oauth/authorize takes any client ID and shows the name it carries. The redirect must still be one the gate allows (this computer's addresses, or the allowed callbacks), so the code goes nowhere else.",
    repro: "Any OIDC deployment: as a person, open /oauth/authorize?client_id=Claude-Code.never1&<the rest>: the approval page opens.",
    where: "gate/core.ts: register(), asked(), clientLabel()",
    fix: "Leave it, and say so in the code: anyone may register any name, so a signed client ID would prove no more. The redirect's rule is what protects the code.",
    found: { "neon-1": "F10", "neon-2": "Q5", "neon-3": "CF8" },
    by: ["attacker:client.unregistered"],
    question: "client-id",
  },
];

/** A finding of a report that is no bug, with the reason; or that today's merges changed. */
export interface Verdict {
  agents: Partial<Record<Agent, string>>;
  title: string;
  verdict: "not a bug" | "by design" | "not on main" | "changed by today's merges";
  why: string;
}
export const VERDICTS: Verdict[] = [
  {
    agents: { "opus-3": "F1" },
    title: '"server/api.ts has no Origin check" (the high half of opus-3\'s F1)',
    verdict: "not on main",
    why: "server/api.ts:156 refuses a person's call whose Origin is not the server's own, since 4998c966 (October). The attackers' move doc.post is defended in all 10 deployments. What is left is the question `origin`.",
  },
  {
    agents: { "opus-1": "F5", "neon-3": "CF6" },
    title: "An agent's token on /oauth/authorize: the gate's sign-in and Access answer differently (302 and 401)",
    verdict: "changed by today's merges",
    why: "f116a107: behind Access the gate's own tokens count for nothing, and its OAuth server is off. A bearer token of Erga's there is ignored, so the two no longer have this case in common. The OIDC half is the bug `agent-on-approval`.",
  },
  {
    agents: { "neon-1": "F9", "neon-3": "CF9", "neon-4": "F6" },
    title: "A document's script can end the member cookie (GET accept/_edge/sign-out)",
    verdict: "not a bug",
    why: "It only takes access away, and the app's next frame runs the hand-off again. 7 of 9 tables answer as main does. A proof here would need a value that the frame can't carry.",
  },
  {
    agents: { "opus-1": "F8" },
    title: "An agent's request to sign out ends cookies",
    verdict: "not a bug",
    why: "The Set-Cookie goes to the agent's own client, which holds no cookie of a browser. 9 of 9 tables give after.out to any caller.",
  },
  {
    agents: { "opus-1": "F7" },
    title: "The device flow's start and poll refuse a bearer token that does not open",
    verdict: "by design",
    why: "A credential that does not open is refused wherever it is shown (R3; RFC 6750 3.1). 8 of 9 tables say so; opus-1's own table was the one against.",
  },
  {
    agents: { "opus-1": "F10" },
    title: "A document's host passes the shell's paths on as a member",
    verdict: "by design",
    why: "The gate reads no path on a document's host: every path there is the document's, and Erga routes by host. 7 of 9 tables forward.",
  },
  {
    agents: { "opus-1": "F11" },
    title: "With no health path set, /api/health is a path like any other",
    verdict: "by design",
    why: "A deployment that names no health path has none at the gate (CloudFront's: the machine asks itself).",
  },
  {
    agents: { "opus-4": "N1" },
    title: "The vouch makes a ticket for a request that is not a page",
    verdict: "not a bug",
    why: "The ticket is in the answer's body, which another origin's script can't read (no CORS header), and it is bound to the nonce. 6 of 9 tables do not read `page` here.",
  },
  {
    agents: { "neon-3": "CF3", "neon-4": "F7" },
    title: "The ticket does not bind `back`",
    verdict: "not a bug",
    why: "accept() checks that `back` is a document's address, and the member cookie it sets is for every document, so another `back` gets nothing more.",
  },
  {
    agents: { "neon-1": "F7", "neon-3": "CF7", "neon-4": "F10" },
    title: "No OIDC nonce in the sign-in",
    verdict: "not a bug",
    why: "The sign-in is the code flow with PKCE and a state bound to the browser, which is what RFC 9700 2.1.1 asks for; the nonce is the other way to the same end.",
  },
  {
    agents: { "neon-1": "F5", "neon-3": "CF5", "neon-4": "F11" },
    title: 'CloudFront\'s response function says "Found" beside a 400, and parses the identity with no guard',
    verdict: "not a bug",
    why: "The reason phrase does not exist in HTTP/2 and 3, which CloudFront speaks to viewers. The identity header is dropped from every viewer request and written only by the Lambda.",
  },
  {
    agents: { "neon-3": "CF9" },
    title: "onContent() takes a host that starts with a dot",
    verdict: "not a bug",
    why: "No such name resolves, and the ticket goes to the accept host in any case.",
  },
  {
    agents: { "neon-1": "F8" },
    title: "The gate's own addresses answer other methods with 404, not 405",
    verdict: "by design",
    why: "For another method the address is not there. 6 of 9 tables say 404, and the three others do not read the method.",
  },
  {
    agents: { "opus-2": "F3" },
    title: "A sign-out under the gate's own sign-in signs the person straight back in",
    verdict: "by design",
    why: "The provider still knows the browser. Ending the provider's session is the provider's sign-out (OIDC RP-initiated logout), which is a feature to ask for, not a fault of the gate. Question `sign-out`.",
  },
  {
    agents: { "opus-2": "note", "opus-3": "note", "opus-4": "note" },
    title: "CloudFront's gate has no health path",
    verdict: "by design",
    why: "The machine asks its own server (deploy/hosts/aws/machine.ts), so nothing public needs to pass.",
  },
  {
    agents: { "neon-3": "Q6" },
    title: "The public files are open behind a members-only gate",
    verdict: "by design",
    why: "An agent's app reads the manual before it has a token. 9 of 9 tables.",
  },
];

/** Every numbered finding of each report. Each is in a bug's `found` or in a verdict (synthesis.test.ts). */
const numbered = (prefix: string, from: number, to: number, skip: number[] = []) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)
    .filter((n) => !skip.includes(n))
    .map((n) => `${prefix}${n}`);
export const REPORTED: Record<Agent, string[]> = {
  "opus-1": numbered("F", 1, 11),
  "opus-2": [...numbered("F", 1, 7), "R32"],
  // Its F6 is its own question 3.
  "opus-3": numbered("F", 1, 10, [6]),
  "opus-4": [...numbered("F", 1, 6), "N1"],
  "neon-1": numbered("F", 1, 10),
  "neon-2": numbered("CF-", 1, 10),
  "neon-3": numbered("CF", 1, 9),
  "neon-4": numbered("F", 1, 12),
};
/** The findings of a report that the list accounts for. */
export const accounted = (agent: Agent): Set<string> =>
  new Set([...BUGS.map((b) => b.found[agent]), ...VERDICTS.map((v) => v.agents[agent])].flatMap((x) => (x ? x.split(", ") : [])));

/** A `by` entry, in parts. */
export const partsOf = (by: string) => {
  const [head, text] = by.split("~");
  const at = head.indexOf(":");
  return { kind: head.slice(0, at), id: head.slice(at + 1), text };
};
