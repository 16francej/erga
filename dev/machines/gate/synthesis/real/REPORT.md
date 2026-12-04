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

Not run: real Access, a real CloudFront edge, Firefox and WebKit, a frame in a frame, two tabs at the same instant, a provider that refuses frames, and the journey that needs 91 days.
