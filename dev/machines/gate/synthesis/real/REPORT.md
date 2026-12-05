# The suite's browser model against a real Chromium

`bun dev/machines/gate/synthesis/real/run.ts` (about 8 minutes) serves the synthesis suite's world (`../world.ts`: the gate's real code in the Worker's mount and in the CloudFront functions, a stand-in Erga and provider, a model of Access) over local HTTPS and drives Playwright's Chromium through the suite's journeys, properties and attacks, beside the suite's own model of a browser. `.build/gate-real/results.md` has everything it saw. `--only <text>` runs a part and writes over that file.

Observed on 2026-12-03, Chromium 153.0.8010.12, headless, a throwaway profile, third-party cookies allowed (its default) and blocked (`profile.cookie_controls_mode`), in two full runs with the same totals:

- 22 browser rules that the model assumes, 198 probe runs: 144 agree, 54 differ. 7 rules agree everywhere; 15 differ somewhere.
- 44 cases over 10 deployments and both cookie settings: 646 runs in the model, 623 of them also in Chromium (5,916 requests). 613 verdicts agreed and 10 differed, all in one attack: a document's script sending a JSON POST to the app, which Chromium asks about first (OPTIONS, no cookie) and never sends. As text/plain it is sent, and the 10 agree (re-run of that case: 60 of 60). The suite's attack is text/plain now.
- No row of `../table.ts` came out wrong. `../browser.ts` has what Chromium did for each bug.

Where Chromium differs from the model (none changes a verdict today):

- SameSite=Strict is kept as Lax. A cookie with no SameSite goes with another site's form POST in its first seconds.
- Chromium keeps only SameSite=None cookies from an answer in a frame that another site's page holds, or that another site's document sent there. So a sign-in that starts in such a frame loses its state cookie, and the callback answers 400.
- `__Secure-` has no rule in the model. A cookie with no Path gets the setter's directory, not `/`. `Expires` is not read. A 307 keeps the POST.
- A tab's script does not read a cookie that a frame's partition holds.
- `Sec-Fetch-Site`: Chromium says `none` for every request of a chain that a typed address started, and `same-origin` or `cross-site` for a frame; the model says otherwise. A fix that reads this header needs a test in a real browser.
- The model has no rule for framing (`X-Frame-Options`, `frame-ancestors`) and none for a preflight.
- Chromium ends a redirect loop after 20 requests with its own error page.

Run again on 2026-12-04 on `gate-fix-hand-off` (the signed nonce, the Partitioned `__Host-vouch`, `frame-ancestors` on the gate's pages, the 401 for a frame with no proof, the 403 for a person's request from another origin), same Chromium, one full run:

- The probes are as before: 144 agree, 54 differ, and no probe's answer changed. (The lab's hand-off page carries no `frame-ancestors` of the gate's: a probe says its own.)
- 623 case runs in Chromium (5,736 requests): 623 verdicts agree with the model, 0 differ.
- A document opens in the app's own frame through the hand-off in every deployment that has one, in the Worker and on CloudFront, with third-party cookies allowed and blocked. In another site's frame Chromium blocks the hand-off's page itself (`net::ERR_BLOCKED_BY_RESPONSE`), and the vouch gets no cookie. A frame with no proof ends at 401 in another site's page, in a document's page and in the app's own, and the browser holds nothing. A document's script's POST to the app (text/plain, no preflight) never reaches Erga as the person.

Run again on 2026-12-04 on `gate-fix-sign-in` (the page for a provider's no, a document's link that signs in and comes back, the sign-in's address behind Access, two tabs that share one sign-in, the state cookie's end), same Chromium, two full runs:

- The first run found a fault of the branch that no unit test saw: in the Worker, the page for a code that the provider refuses reached Chromium as `application/octet-stream` (`net::ERR_INVALID_RESPONSE`, 8 case runs). The mount had copied its own page to add the state cookie's end, and the copy lost the content type. Fixed (the page as the mount made it, with one more header), with a test that sends the page through a real server (`tests/unit/gate/gate-mounts.test.ts`). The second run has no such error.
- The second run: the probes are as before (144 agree, 54 differ, no probe's answer changed). 618 case runs in Chromium (5,851 requests): 618 verdicts agree with the model, 0 differ. (5 case runs fewer than before: the slow sign-in now comes to its real wait in more deployments, and the run does the wait only in the Worker with third-party cookies allowed.)
- The provider's no ends on the page after 4 requests, where Chromium went round to `ERR_TOO_MANY_REDIRECTS` after 20. A document's link in a tab with no cookies ends at the document in all six members-only deployments (Access as a model). After a real wait of 130 seconds at the provider the document opens, in the four members-only deployments in the Worker. Two tabs (one after the other in one browser) both end signed in.

Run again on 2026-12-04 on `gate-fix-sign-out` (the sign-out's tab at the documents' site, the page where a sign-out ends, the provider's own sign-out, `prompt=select_account` at the next sign-in), same Chromium, one full run:

- The probes are as before: 144 agree, 54 differ.
- 630 case runs in Chromium (6,001 requests): 630 verdicts agree with the model, 0 differ. (12 more than before: the new journey `sign-out-stays`, in the six members-only deployments, with third-party cookies allowed and blocked.)
- After a sign-out, Chromium holds no cookie of the gate's but the mark that it signed out, in all ten deployments and both cookie settings: the member cookie and the nonce that a document's own tab kept under the documents' site end at the tab's step there (they stayed before, where documents are on another site).
- The sign-out's tab ends on the page where a sign-out ends, as nobody, by the provider's own sign-out (the suite's provider sends it back), in the Worker and on CloudFront; behind Access (a model) it ends at Access's own sign-out. The next sign-in's address carries `prompt=select_account`.

Run again on 2026-12-04 on `gate-fix-small` (the approval's answer names its issuer, the 403 for an agent's token on the approval pages, the 405s, the stricter claims), same Chromium, one full run (591 seconds):

- The probes are as before: 144 agree, 54 differ.
- 630 case runs in Chromium (5,989 requests): 630 verdicts agree with the model, 0 differ.

Run again on 2026-12-05 on `gate-fix-callers` (a document's request with a member cookie goes on as the person of the cookie; the label "member" is gone), same Chromium, one full run (583 seconds):

- The probes are as before: 144 agree, 54 differ.
- 630 case runs in Chromium (5,993 requests): 630 verdicts agree with the model, 0 differ. A document "opens" in a case when the visit ends at the document's own host, as a person.
- The run found a fault of this folder, not of the gate: the copy of `property:issuer` in cases.ts still started GitHub's sign-in where anyone may come in, and GitHub's callback's `iss` is not read since 4 December (2 of 286 copies differed from the suite). The copy now starts Google's, as the suite does; run again alone, 12 case runs agree and 6 of 6 copies.

Not run: a real provider's end_session_endpoint, real Access, a real CloudFront edge, Firefox and WebKit, a frame in a frame, two tabs at the same instant, a provider that refuses frames, and the journey that needs 91 days.
