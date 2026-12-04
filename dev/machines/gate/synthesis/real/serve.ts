// A site (driver.ts: a deployment of world.ts, or the cookie lab), served for real: one HTTPS server on this machine,
// which every example host resolves to in the browser that chromium.ts starts (--host-resolver-rules). The browser
// believes that it talks to https://erga.example.com on port 443; the server reads the Host header and hands the
// request to the site as that address. Nothing leaves this machine.
//
// Three things the server answers itself, which never reach the site:
//
//   ?__real=<n>    a blank page at any address: the page that a link, a form, a frame or a script starts from. The
//                  model's browser names such a page and sends no request for it (`from`, `frame`, `script`).
//   an aside       a request that no step asked for (Chromium's own, as /favicon.ico): 404, and written down.
//   a stop         the model can stop at the first answer (`follow: false`). A real browser goes on by itself, so the
//                  server answers the request after it with 204: the browser stays where it is, and the site never
//                  hears it. The same ends a browser that goes round (`CAP` requests in one step).
//
// The certificate is self-signed, made with openssl in .build/gate-real/ (git ignores it).

import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Seen, type Site, seen } from "./driver.ts";

export const ROOT = new URL("../../../../../", import.meta.url).pathname;
export const SCRATCH = join(ROOT, ".build/gate-real");
export const PORT = Number(process.env.GATE_REAL_PORT ?? 8443);
/** The agents' app's own address in the suite (situations.ts, APP): http://localhost:7777/callback. */
const APP_PORT = 7777;
/** The most requests in one step: a browser that asks more goes round. */
export const CAP = 60;

const SANS = [
  "example.com",
  "erga.example.com",
  "pages.erga.example.com",
  "a.example.com",
  "example.net",
  "pages.example.net",
  "example.org",
];

async function certificate() {
  mkdirSync(SCRATCH, { recursive: true });
  const [cert, key] = [join(SCRATCH, "cert.pem"), join(SCRATCH, "key.pem")];
  if (!existsSync(cert) || !existsSync(key)) {
    const alt = SANS.flatMap((d) => [`DNS:${d}`, `DNS:*.${d}`]).join(",");
    const p = Bun.spawn(
      ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "30"].concat([
        "-subj",
        "/CN=gate-real.example.com",
        "-addext",
        `subjectAltName=${alt}`,
      ]),
      { stdout: "ignore", stderr: "pipe" }
    );
    if ((await p.exited) != 0) throw new Error(`openssl: ${await new Response(p.stderr).text()}`);
  }
  return { cert: await Bun.file(cert).text(), key: await Bun.file(key).text() };
}

/** A request that no step asked for. */
export interface Aside {
  method: string;
  url: string;
  dest: string;
  cookies: string[];
}

/** One step of a browser: the requests that it sent to the site until it came to rest. */
export class Action {
  readonly steps: Seen[] = [];
  /** The requests that the server stopped (see the top). */
  readonly stopped: string[] = [];
  looped = false;
  /** The requests that the site is still answering, and when the last answer left. */
  pending = 0;
  last = performance.now();
  ended = false;
  private end!: () => void;
  readonly done = new Promise<void>((r) => (this.end = r));
  constructor(
    readonly site: Site,
    readonly stopAfter: number,
    /** A script's step ends when its fetch does, not with an answer. */
    readonly script: boolean
  ) {}
  finish() {
    this.ended = true;
    this.end();
  }
}

export class Front {
  action?: Action;
  readonly asides: Aside[] = [];
  /** The seconds that the identity provider's page takes (a person at the provider), for real. */
  slow = 0;
  private constructor(private readonly servers: { stop(now?: boolean): unknown }[]) {}

  static async start(): Promise<Front> {
    const servers: { stop(now?: boolean): unknown }[] = [];
    const front = new Front(servers);
    servers.push(
      Bun.serve({ port: PORT, hostname: "127.0.0.1", tls: await certificate(), idleTimeout: 255, fetch: (r) => front.handle(r) })
    );
    // The app's address: whatever comes here is the end of a step (an approval's redirect to the app).
    servers.push(
      Bun.serve({
        port: APP_PORT,
        hostname: "127.0.0.1",
        fetch: (r) => {
          front.action?.stopped.push(r.url);
          front.action?.finish();
          return new Response(null, { status: 204 });
        },
      })
    );
    return front;
  }
  stop() {
    for (const s of this.servers) s.stop(true);
  }

  begin(site: Site, o: { stopAfter?: number; script?: boolean } = {}): Action {
    return (this.action = new Action(site, o.stopAfter ?? Number.POSITIVE_INFINITY, !!o.script));
  }

  private async handle(request: Request): Promise<Response> {
    const at = new URL(request.url);
    const url = new URL(`https://${(request.headers.get("host") ?? at.host).toLowerCase()}${at.pathname}${at.search}`);
    if (url.searchParams.has("__real"))
      return new Response("<!doctype html><meta charset=utf-8><title>a page</title><body></body>", {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      });
    const dest = request.headers.get("sec-fetch-dest") ?? "";
    const a = this.action;
    const mine = a && !a.ended && (/^(document|iframe|frame)$/.test(dest) || (a.script && dest == "empty"));
    if (!a || !mine) {
      this.asides.push({
        method: request.method,
        url: url.href,
        dest,
        cookies: (request.headers.get("cookie") ?? "").split(";").map((p) => p.split("=")[0].trim()),
      });
      return new Response("Not a step's request.", { status: 404, headers: { "cache-control": "no-store" } });
    }
    if (a.steps.length + a.pending >= Math.min(a.stopAfter, CAP)) {
      if (a.stopAfter > CAP) a.looped = true;
      a.stopped.push(url.href);
      a.finish();
      return new Response(null, { status: 204 });
    }
    a.pending++;
    try {
      const body = request.method == "GET" || request.method == "HEAD" ? undefined : await request.arrayBuffer();
      const answer = await a.site.fetch(new Request(url, { method: request.method, headers: request.headers, body, redirect: "manual" }));
      const s = seen(answer);
      if (s) a.steps.push(s);
      if (this.slow && url.host.startsWith("idp.")) await Bun.sleep(this.slow * 1000);
      // An answer that sends the browser nowhere is the step's end (a script's ends with its fetch).
      if (!a.script && !s?.next) a.finish();
      return answer;
    } finally {
      a.pending--;
      a.last = performance.now();
    }
  }
}
