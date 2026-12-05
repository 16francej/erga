// One way to drive a browser, with two browsers behind it: the suite's model (world.ts, `Browser`) and a real Chromium
// (chromium.ts). A probe or a case is written one time against `Client`, runs in both, and what each server saw
// (`Seen`) is compared request by request. Nothing here changes the model: `ModelClient` only calls it.
//
// What is behind the browser is a `Site`: a deployment (world.ts, `World`: the gate's real code in its mount), or the
// cookie lab (lab.ts). Both browsers reach it through the same `tap`, so a request is written down the same way
// whichever browser sent it.

import { hopOf } from "../situations.ts";
import { Browser, type Going, type Visit, type World, wait } from "../world.ts";

/** What answers the browser's requests. */
export interface Site {
  fetch(request: Request): Promise<Response>;
}

/** A cookie that a browser holds, in the model's words. */
export type Kept = Browser["jar"][number];

/** One request as the site got it, and its answer. */
export interface Seen {
  /** "nav": a tab's or a frame's document. "script": a script's request (and its preflight). "direct": no browser sent it. */
  kind: "nav" | "script" | "direct";
  method: string;
  url: string;
  dest: string;
  mode: string;
  /** Sec-Fetch-Site and Origin, as the browser wrote them. */
  site: string;
  origin: string;
  /** The names of the cookies that came, in the header's order. */
  cookies: string[];
  status: number;
  who: string;
  /** The cookies that the answer sets ("name+") and ends ("name-"). */
  set: string[];
  /** Where the answer sends a browser: a redirect's Location, or a hand-off page's address. */
  next: string;
  body: string;
}

const seenOf = new WeakMap<Response, Seen>();
/** What `tap` wrote down for an answer. */
export const seen = (answer: Response) => seenOf.get(answer);

/** Every request to the site from now on is written down in `sink`. */
export function tap<S extends Site>(site: S, sink: Seen[]): S {
  const inner = site.fetch.bind(site);
  site.fetch = async (request: Request) => {
    const answer = await inner(request);
    const h = request.headers;
    const dest = h.get("sec-fetch-dest") ?? "";
    const kind = /^(document|iframe|frame)$/.test(dest) ? "nav" : dest == "empty" ? "script" : "direct";
    const body = answer.status == 101 || answer.status == 204 || answer.status == 304 ? "" : await answer.clone().text();
    const location = answer.status >= 300 && answer.status < 400 ? answer.headers.get("location") : null;
    const next = location ?? (answer.status == 200 && kind == "nav" ? hopOf(body) : "");
    const s: Seen = {
      kind,
      method: request.method,
      url: request.url,
      dest,
      mode: h.get("sec-fetch-mode") ?? "",
      site: h.get("sec-fetch-site") ?? "",
      origin: h.get("origin") ?? "",
      cookies: (h.get("cookie") ?? "")
        .split(";")
        .map((p) => p.split("=")[0].trim())
        .filter(Boolean),
      status: answer.status,
      who: answer.headers.get("x-erga-stub") ?? "",
      set: answer.headers.getSetCookie().map((line) => line.split("=")[0] + (/Max-Age=0\b/.test(line) ? "-" : "+")),
      next: next ? new URL(next, request.url).href : "",
      body,
    };
    sink.push(s);
    seenOf.set(answer, s);
    return answer;
  };
  return site;
}

/** The model's `Going`, and what only a real browser has a choice in. */
export interface Go extends Going {
  /** A script's request that needs no preflight and reads no answer (fetch's mode "no-cors"). The model has no such thing. */
  noCors?: boolean;
}
export interface Went extends Visit {
  /** The real browser's own word on why it did not go on (net::ERR_...), or that it did not ask for the next address. */
  error?: string;
  /** The text that the tab or the frame shows at the end (a real browser only). */
  shown?: string;
}

/** A browser with a cookie jar of its own: world.ts's `Browser`, by what the probes and the cases use of it. */
export interface Client {
  go(address: string, o?: Go): Promise<Went>;
  /** A script on `page` (in a frame of `top`, or in a tab) writes document.cookie. True: the jar changed. */
  script(page: string, line: string, top?: string): Promise<boolean>;
  /** The names that document.cookie shows a script on `page`. */
  reads(page: string, top?: string): Promise<string[]>;
  jar(): Promise<Kept[]>;
  has(name: string): Promise<Kept[]>;
}

export interface Driver {
  kind: "model" | "chromium";
  /** The browser keeps and sends no cookie of another site in a frame, unless it is Partitioned. */
  blocked: boolean;
  /** A new browser, with no cookie, for a site. */
  open(site: Site): Promise<Client>;
  /** Seconds pass, for the browser and for the site. */
  pass(seconds: number): Promise<void>;
  /** The browsers that `open` gave are done. */
  closeAll(): Promise<void>;
  /** What a real browser said of its own accord since the last `closeAll` (an error page's reason). */
  notes: string[];
}

class ModelClient implements Client {
  readonly b: Browser;
  constructor(site: Site, blocked: boolean) {
    // The model's browser asks its world for `fetch` only (and `origin`, in a helper that nothing here calls).
    this.b = new Browser(site as unknown as World);
    this.b.blocksThirdParty = blocked;
  }
  go(address: string, o: Go = {}) {
    const { noCors: _noCors, ...going } = o;
    return this.b.go(address, going);
  }
  async script(page: string, line: string, top = page) {
    return this.b.script(page, line, top);
  }
  /** The suite's own rule for what a script reads (attackers.ts, docCookies): not HttpOnly, and the host fits. */
  async reads(page: string) {
    const host = new URL(page).hostname;
    return (await this.jar()).filter((k) => !k.httpOnly && (k.domain ? host.endsWith(k.domain) : k.host == host)).map((k) => k.name);
  }
  async jar() {
    const now = Date.now();
    return this.b.jar.filter((k) => k.ends > now);
  }
  async has(name: string) {
    return this.b.has(name);
  }
}

export const modelDriver = (blocked: boolean): Driver => ({
  kind: "model",
  blocked,
  open: async (site) => new ModelClient(site, blocked),
  pass: async (seconds) => wait(seconds),
  closeAll: async () => {},
  notes: [],
});

// ---------------------------------------------------------------- a trail, to compare

const short = (url: string) => {
  const u = new URL(url);
  const keys = [...new Set(u.searchParams.keys())].sort().join(",");
  return `${u.host}${u.pathname}${keys ? `?${keys}` : ""}`;
};
/** A request in a line: what was asked, the cookies that came, and the answer. Values that differ by run are left out. */
export const lineOf = (s: Seen) =>
  `${s.method} ${short(s.url)} [${s.dest}] cookies(${[...s.cookies].sort().join(" ")}) -> ${s.status}${s.who ? ` as ${s.who}` : ""}${s.set.length ? ` set(${[...s.set].sort().join(" ")})` : ""}`;
/** What the browser itself wrote of where a request came from. */
export const headOf = (s: Seen) =>
  `${s.method} ${short(s.url)} mode=${s.mode} site=${s.site} origin=${s.origin ? new URL(s.origin).host : "-"}`;
/** The requests that a browser sent. */
export const sent = (trail: Seen[]) => trail.filter((s) => s.kind != "direct");

/** The first place where two trails differ ("" for none). */
export function differ(model: Seen[], real: Seen[], line: (s: Seen) => string = lineOf): string {
  const [a, b] = [sent(model).map(line), sent(real).map(line)];
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if (a[i] != b[i]) return `request ${i + 1}: the model ${a[i] ?? "sends none"}; Chromium ${b[i] ?? "sends none"}`;
  return "";
}
