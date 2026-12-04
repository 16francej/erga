// A real Chromium behind driver.ts's `Client`: Playwright's own Chromium, headless, with a new profile in
// .build/gate-real/ for each run. Never a person's browser, never a profile that exists.
//
// Every example host resolves to this machine's server (serve.ts); any other name resolves to nothing, so the browser
// can't reach the internet. A step is done as a person or a page does it:
//
//   a typed address          the tab goes to it
//   `from`                   a blank page at that address (serve.ts, ?__real): a click on a link there, or a form sent
//   `frame`                  a blank page at the top's address puts an <iframe> at the address (or sends a form into
//                            it); with a `from` of another origin, a blank document of that origin is in the frame
//                            first, and sends its own frame on
//   `script`                 a blank page at the script's address calls fetch, with the browser's cookies
//
// Third-party cookies: Chromium keeps and sends them unless its setting says no. The setting is a preference of the
// profile (profile.cookie_controls_mode: 1), written before the start. The flag --test-third-party-cookie-phaseout
// does nothing in this Chromium (153): lab.ts has the probe that shows which of the two the browser does.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BrowserContext, chromium, type Frame, type Page } from "playwright-core";
import { siteOf } from "../world.ts";
import type { Client, Driver, Go, Kept, Site, Went } from "./driver.ts";
import { type Action, type Front, PORT, SCRATCH } from "./serve.ts";

/** How long the browser may send nothing, when the last answer sent it on, before the step counts as ended. */
const QUIET_MS = 2500;

let stubs = 0;
/** A blank page at an address (serve.ts answers it; the site never hears of it). */
const stub = (address: string) => `${address}${address.includes("?") ? "&" : "?"}__real=${++stubs}`;

interface Sent {
  address: string;
  method: string;
  fields: [string, string][];
}
/** In the page: go to an address, or send a form to it; into the frame named `target`, or in this document's own frame. */
const send = ({ address, method, fields, target }: Sent & { target?: string }) => {
  if (method == "GET" && !target) {
    location.href = address;
    return;
  }
  if (method == "GET") {
    (document.querySelector(`iframe[name="${target}"]`) as HTMLIFrameElement).src = address;
    return;
  }
  const form = document.createElement("form");
  form.method = "post";
  form.action = address;
  if (target) form.target = target;
  for (const [k, v] of fields) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = k;
    input.value = v;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
};

/** A frame named "f" in the page, at `src` (or empty). */
async function child(page: Page, src?: string): Promise<Frame> {
  await page.evaluate(
    (at) =>
      new Promise<void>((done) => {
        const f = document.createElement("iframe");
        f.name = "f";
        document.body.appendChild(f);
        if (!at) return done();
        f.onload = () => done();
        f.src = at;
      }),
    src
  );
  for (;;) {
    const frame = page.frames().find((f) => f.parentFrame() == page.mainFrame());
    if (frame) return frame;
    await Bun.sleep(5);
  }
}

class RealClient implements Client {
  constructor(
    private readonly context: BrowserContext,
    private readonly front: Front,
    private readonly site: Site,
    private readonly notes: string[]
  ) {}

  async go(address: string, o: Go = {}): Promise<Went> {
    const page = await this.context.newPage();
    const failures: string[] = [];
    page.on("requestfailed", (r) => {
      if (r.isNavigationRequest()) failures.push(`${r.failure()?.errorText ?? "failed"} at ${r.url()}`);
    });
    const method = o.method ?? "GET";
    const type = Object.entries(o.headers ?? {}).find(([k]) => k.toLowerCase() == "content-type")?.[1] ?? "";
    const extra = Object.fromEntries(Object.entries(o.headers ?? {}).filter(([k]) => k.toLowerCase() != "content-type"));
    const what: Sent = { address, method, fields: method == "GET" ? [] : [...new URLSearchParams(o.body ?? "")] };
    if (method != "GET" && !o.script && type && !type.startsWith("application/x-www-form-urlencoded"))
      throw new Error(`a page sends only a form: ${type}`);
    try {
      // Where the request starts from.
      let frame = page.mainFrame();
      // A document of another origin in the frame, which sends its own frame on.
      const inner = !!o.frame && !!o.from && new URL(o.from).origin != new URL(o.frame).origin;
      if (o.script) await page.goto(stub(o.script));
      else if (o.frame) {
        await page.goto(stub(o.frame));
        frame = await child(page, inner ? stub(o.from!) : undefined);
      } else if (o.from) await page.goto(stub(o.from));
      else if (method != "GET") throw new Error("a form is sent from a page: name it (`from`)");
      if (!o.script && Object.keys(extra).length) await this.context.setExtraHTTPHeaders(extra);

      const act = this.front.begin(this.site, { stopAfter: o.follow === false ? 1 : undefined, script: !!o.script });
      // A step that leaves the document ends the script that started it: no error.
      const gone = () => {};
      if (o.script) {
        const got = await page.evaluate(
          async ({ address, method, headers, body, noCors }) => {
            try {
              const init: RequestInit = { method, headers, credentials: "include", mode: noCors ? "no-cors" : "cors" };
              if (method != "GET") init.body = body;
              const r = await fetch(address, init);
              return `${r.type} ${r.status}`;
            } catch (e) {
              return String(e);
            }
          },
          { address, method, headers: o.headers ?? {}, body: o.body ?? "", noCors: !!o.noCors }
        );
        act.finish();
        if (!/^(basic|cors|opaque\w*) /.test(got)) failures.push(got);
      } else if (inner) await frame.evaluate(send, what).catch(gone);
      else if (o.frame) await page.evaluate(send, { ...what, target: "f" });
      else if (!o.from) page.goto(address, { timeout: 0, waitUntil: "commit" }).catch(gone);
      else if (method == "GET") {
        // A person's click on a link.
        await page.evaluate((href) => {
          const a = document.createElement("a");
          a.id = "go";
          a.href = href;
          a.textContent = "go";
          document.body.appendChild(a);
        }, address);
        await page.click("#go").catch(gone);
      } else await page.evaluate(send, what).catch(gone);

      await this.rest(act, failures);
      const last = act.steps.at(-1);
      // The last answer is in the browser (its cookies are kept) when the tab or the frame shows its address.
      if (last && !last.next && !o.script) await showing(frame, last.url);
      const error = failures.filter((f) => !/ERR_ABORTED/.test(f)).join("; ");
      const shown = o.script
        ? ""
        : await frame
            .evaluate(() => document.documentElement.innerText.slice(0, 300))
            .then(
              (t) => t,
              () => ""
            );
      const looped = act.looped || /ERR_TOO_MANY_REDIRECTS/.test(error);
      if (error) this.notes.push(`after ${act.steps.length} requests: ${error}`);
      else if (act.looped) this.notes.push(`after ${act.steps.length} requests the browser still went on: stopped here`);
      return {
        status: looped || !last ? 0 : last.status,
        url: last?.url ?? address,
        steps: act.steps.map((s) => ({ url: s.url, method: s.method, status: s.status, who: s.who || undefined, set: s.set })),
        looped,
        who: looped ? undefined : last?.who || undefined,
        body: looped ? "" : (last?.body ?? ""),
        headers: new Headers(),
        ...(o.follow === false && last?.next ? { next: last.next } : {}),
        ...(error ? { error } : {}),
        shown,
      };
    } finally {
      if (Object.keys(extra).length) await this.context.setExtraHTTPHeaders({});
      await page.close();
    }
  }

  /** The step is at rest: its last answer sends the browser nowhere, the server stopped it, or the browser gave up. */
  private async rest(act: Action, failures: string[]) {
    while (!act.ended) {
      await Promise.race([act.done, Bun.sleep(50)]);
      if (act.ended) break;
      if (failures.some((f) => !/ERR_ABORTED/.test(f))) break;
      if (!act.pending && performance.now() - act.last > QUIET_MS) {
        const next = act.steps.at(-1)?.next;
        failures.push(next ? `the browser did not ask for ${next}` : "the browser sent no request");
        break;
      }
    }
    act.ended = true;
  }

  async script(page: string, line: string, top = page): Promise<boolean> {
    const p = await this.context.newPage();
    try {
      await p.goto(stub(top));
      const f = top == page ? p.mainFrame() : await child(p, stub(page));
      const key = async () =>
        JSON.stringify(
          (await this.jar()).map(({ ends: _ends, ...k }) => k).sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1))
        );
      const before = await key();
      await f.evaluate((l) => {
        // biome-ignore lint/suspicious/noDocumentCookie: what a document's script does with document.cookie is the question.
        document.cookie = l;
      }, line);
      return (await key()) != before;
    } finally {
      await p.close();
    }
  }

  async reads(page: string, top = page): Promise<string[]> {
    const p = await this.context.newPage();
    try {
      await p.goto(stub(top));
      const f = top == page ? p.mainFrame() : await child(p, stub(page));
      const text = await f.evaluate(() => document.cookie);
      return text
        .split(";")
        .map((part) => part.split("=")[0].trim())
        .filter(Boolean);
    } finally {
      await p.close();
    }
  }

  async jar(): Promise<Kept[]> {
    return (await this.context.cookies()).map((c) => ({
      name: c.name,
      value: c.value,
      host: c.domain.replace(/^\./, ""),
      domain: c.domain.startsWith(".") ? c.domain.slice(1) : undefined,
      path: c.path,
      sameSite: c.sameSite,
      httpOnly: c.httpOnly,
      partition: c.partitionKey ? siteOf(new URL(c.partitionKey).host) : undefined,
      ends: c.expires < 0 ? Number.POSITIVE_INFINITY : c.expires * 1000,
    }));
  }
  async has(name: string) {
    return (await this.jar()).filter((k) => k.name == name);
  }
}

/** The tab or the frame shows the address (or the browser's own error page in its place). */
async function showing(frame: Frame, url: string) {
  const until = performance.now() + 1500;
  while (performance.now() < until) {
    const at = frame.isDetached() ? "" : frame.url();
    if (at == url || at.startsWith("chrome-error:")) return;
    await Bun.sleep(10);
  }
}

export interface Real extends Driver {
  version: string;
  stop(): Promise<void>;
}

/** Start Chromium with a new profile. `blocked`: its setting keeps third-party cookies out. */
export async function realDriver(front: Front, blocked: boolean): Promise<Real> {
  const profile = mkdtempSync(join(SCRATCH, "profile-"));
  mkdirSync(join(profile, "Default"), { recursive: true });
  writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify({ profile: { cookie_controls_mode: blocked ? 1 : 0 } }));
  const to = `127.0.0.1:${PORT}`;
  const names = ["*.example.com", "*.example.net", "*.example.org", "*.example"];
  const rules = [...names.map((n) => `MAP ${n} ${to}`), "MAP * ~NOTFOUND", "EXCLUDE localhost"];
  const first = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    ignoreHTTPSErrors: true,
    args: [`--host-resolver-rules=${rules.join(", ")}`],
  });
  const browser = first.browser()!;
  const opened: BrowserContext[] = [];
  const notes: string[] = [];
  return {
    kind: "chromium",
    blocked,
    notes,
    version: browser.version(),
    async open(site) {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      opened.push(context);
      return new RealClient(context, front, site, notes);
    },
    // A real browser's clock is the machine's: the seconds pass.
    pass: (seconds) => Bun.sleep(seconds * 1000),
    async closeAll() {
      for (const c of opened.splice(0)) await c.close();
      notes.length = 0;
    },
    async stop() {
      await first.close();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
