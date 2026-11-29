// The LaTeX engine for a typeset page (../typeset.js). Link it before typeset.js:
//
//   <script type="module" src="/erga/latex/engine.js"></script>
//
// It is real pdfTeX as WebAssembly, in a worker, with PDF.js to draw what pdfTeX makes. Every file comes from this
// folder as a plain file (<name>.bin, gzip, which the browser unpacks): nothing asks a server to run TeX or to find a
// TeX file, and nothing comes from another server. latex.json lists the files; README.md says what each one is.
//
// An engine gives typeset.js the file's blocks (split), the page for a source and a width (typeset), the page's
// picture (place: picture.js), the engine's messages (an `error`), the source's colours, and the paged PDF.

import { SCREEN, colours, end, errorOf, layoutOf, leave, next, paperSource, screenSource, split, title, unsettledOf } from "./tex.js";
import { place } from "./picture.js";

const here = (p) => new URL(p, import.meta.url).href;
/** A run of pdfTeX that takes longer is stopped: a loop in the source. */
const RUN_MS = 12000;
const LOOP = "LaTeX ran for too long and was stopped (a loop in the source?)";
/**
 * LaTeX's points for one of the page's (typeset's `w`): the page's are made for 11pt type, and LaTeX's own size is
 * 10pt, which then shows as large.
 */
const SIZE = 10 / 11;

/** What `make` gives, made one time; and made again when asked after it failed. */
const oneTime = (make) => {
  let p = null;
  return (...args) =>
    (p ||= make(...args).catch((e) => {
      p = null;
      throw e;
    }));
};

/** A file of this folder, asked for again when its server is busy for a moment (a second and a third try). */
async function ask(name, init) {
  let r = null;
  for (const wait of [0, 600, 2000]) {
    if (wait) await new Promise((res) => setTimeout(res, wait));
    r = await fetch(here(name), init).catch(() => null);
    if (r?.ok || (r && r.status < 500 && r.status != 429)) break;
  }
  if (!r?.ok) throw new Error(`LaTeX did not load (${name}: ${r ? r.status : "no connection"})`);
  return r;
}
const listReady = oneTime(() => ask("latex.json", { cache: "no-cache" }).then((r) => r.json()));

let got = () => {};
/** One of the folder's packed files (<name>.bin), unpacked. `got` hears each piece's size as it comes. */
async function unpacked(name) {
  const r = await ask(`${name}.bin`);
  const parts = [];
  for (const reader = r.body.getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got(value.byteLength);
  }
  const blob = new Blob(parts);
  // (A server that says the file is gzip has the browser unpack it already.)
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  if (head[0] != 0x1f || head[1] != 0x8b) return blob.arrayBuffer();
  return new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
/** A packed script of the folder, at an address that a worker or an import can load. */
const scriptAt = async (name) => URL.createObjectURL(new Blob([await unpacked(name)], { type: "text/javascript" }));

// ---- pdfTeX, in its worker

let tex = null,
  texStarting = null,
  root = null;
const wasmReady = oneTime(() => unpacked("pdftex"));
const workerReady = oneTime(() => scriptAt("pdftex-worker"));
const packs = new Map();
/** A pack of TeX Live files, fetched one time. */
const pack = (name) => {
  if (!packs.has(name)) {
    const p = unpacked(name);
    p.catch(() => packs.delete(name));
    packs.set(name, p);
  }
  return packs.get(name);
};
/** The packs that the worker has (a new worker gets them again). */
const sent = new Set();

async function startTex() {
  const [bytes, core, script] = await Promise.all([wasmReady(), pack("core"), workerReady()]);
  const worker = new Worker(script);
  const waiters = [];
  worker.onmessage = (ev) => waiters.shift()?.(ev.data);
  const send = (msg) =>
    new Promise((res, rej) => {
      waiters.push(res);
      worker.onerror = (e) => rej(new Error(e.message || "pdfTeX stopped"));
      worker.postMessage(msg);
    });
  // (Copies go to the worker: the bytes here start the next worker, if this one must be stopped.)
  await send({ wasm: bytes.slice(0) });
  await send({ cmd: "bundle", buf: core.slice(0) });
  sent.clear();
  sent.add("core");
  return { send, stop: () => worker.terminate(), files: new Map() };
}
const texReady = () =>
  (texStarting ||= startTex().then(
    (t) => (tex = t),
    (e) => {
      texStarting = null;
      throw e;
    }
  ));

// What the source reads beside itself: \input and \include (.tex), pictures, and .bib files, by a relative address
// under the document's folder only. A file is asked for again after a few seconds (one that is not there, after a
// minute: the browser's console has a line for each such ask), or when the page says that it changed, so that one
// that was added or changed comes to the page.
const NEEDS =
  /\\(input|include|subfile|includegraphics|bibliography|addbibresource|lstinputlisting|verbatiminput)\*?(?:\[[^\]]*\])?\{([^}]+)\}/g;
// (A name with its ending is asked for as it is; one with none, with the endings that LaTeX would try.)
const TRY = {
  includegraphics: [".png", ".jpg", ".pdf", ".jpeg"],
  input: [".tex"],
  include: [".tex"],
  subfile: [".tex"],
  bibliography: [".bib"],
  addbibresource: [".bib"],
};
const FRESH_MS = 4000,
  MISSING_MS = 60000;
/** A few numbers that differ when the bytes do. */
const signOf = (bytes) => {
  let h = bytes.length;
  for (let i = 0; i < bytes.length; i += Math.max(1, bytes.length >> 12)) h = (h * 31 + bytes[i]) | 0;
  return h;
};
async function besides(source, depth = 0) {
  const text = source.replace(/(^|[^\\])%.*$/gm, "$1");
  for (const m of text.matchAll(NEEDS)) {
    for (const name of m[1] == "bibliography" ? m[2].split(",") : [m[2]]) {
      const path = name.trim();
      if (!path || /^[a-z]+:|^\/|(^|\/)\.\.(\/|$)|[#\\]/i.test(path)) continue;
      const tries = /\.\w+$/.test(path) ? [""] : TRY[m[1]] || [""];
      for (const ext of tries) {
        const file = path + ext,
          known = tex.files.get(file),
          now = Date.now();
        if (known && now - known.at < (known.ok ? FRESH_MS : MISSING_MS)) {
          if (known.ok) break;
          continue;
        }
        const r = await fetch(new URL(file, root), { cache: "no-cache" }).catch(() => null);
        const ok = !!r && r.ok && !/^text\/html/.test(r.headers.get("content-type") || "");
        const bytes = ok ? new Uint8Array(await r.arrayBuffer()) : null,
          sign = ok ? signOf(bytes) : 0;
        tex.files.set(file, { ok, at: now, sign });
        if (!ok) continue;
        if (!known?.ok || known.sign != sign) {
          const dirs = file.split("/").slice(0, -1);
          for (let i = 1; i <= dirs.length; i++) await tex.send({ cmd: "mkdir", url: dirs.slice(0, i).join("/") });
          await tex.send({ cmd: "writefile", url: file, src: bytes });
        }
        if (/\.tex$/.test(file) && depth < 4) await besides(new TextDecoder().decode(bytes), depth + 1);
        break;
      }
    }
  }
}

/** One run of pdfTeX on `src` as the file `name`: the PDF (or none), the log, and the files it asked for in vain. */
async function once(name, src) {
  await tex.send({ cmd: "setmainfile", url: name });
  await tex.send({ cmd: "writefile", url: name, src });
  let timer = 0;
  const slow = new Promise((res) => (timer = setTimeout(() => res(null), RUN_MS)));
  const r = await Promise.race([tex.send({ cmd: "compilelatex" }), slow]);
  clearTimeout(timer);
  if (!r || r.status == -254) {
    // It never ended, or it broke: a new worker.
    tex.stop();
    tex = texStarting = null;
    await texReady();
    return { pdf: null, log: r ? r.log || "" : `! ${LOOP}.`, missed: [], looped: !r };
  }
  return { pdf: r.status === 0 && r.pdf ? new Uint8Array(r.pdf) : null, log: r.log || "! LaTeX stopped.", missed: r.missed || [] };
}
/** The error is in a file that an earlier run wrote (its .aux, its table of contents), not in the source. */
const staleHelper = (log) => {
  const before = log.slice(0, Math.max(0, log.indexOf("\n! ")));
  return /^\(\S+\.(aux|toc|lof|lot|out|bbl|nav|snm)\b[^)]*$/.test(before.slice(before.lastIndexOf("(")));
};
/**
 * pdfTeX on `src`, with what it needs: when it asked for a file that a pack not yet here has, the pack is fetched and
 * pdfTeX runs again; when a helper file of an earlier run stops it, the helper files go and it runs again.
 */
async function run(name, src) {
  const list = await listReady();
  let cleaned = false;
  for (let i = 0; ; i++) {
    const r = await once(name, src);
    const need = new Set(r.missed.map((k) => list.index[k]).filter((p) => p && !sent.has(p)));
    if (need.size && i < 8) {
      for (const p of need) {
        await tex.send({ cmd: "bundle", buf: (await pack(p)).slice(0) });
        sent.add(p);
      }
      continue;
    }
    if (!r.pdf && !cleaned && staleHelper(r.log)) {
      cleaned = true;
      await tex.send({ cmd: "clean", job: name.replace(/\.\w+$/, "") });
      continue;
    }
    return r;
  }
}

// ---- PDF.js, which reads pdfTeX's pages

const pdfjs = oneTime(async () => {
  const [lib, code] = await Promise.all([scriptAt("pdfjs").then((url) => import(url)), scriptAt("pdfjs-worker")]);
  return { lib, worker: new lib.PDFWorker({ port: new Worker(code, { type: "module" }) }) };
});

/** One thing at a time: pdfTeX has one working folder. */
let last = Promise.resolve();
const inTurn = (fn) => {
  const p = last.then(fn, fn);
  last = p.catch(() => {});
  return p;
};

/** Loads the engine one time. `progress` hears how much of it has come (0 to 1); `folder` is the document's folder. */
const loaded = oneTime(async (progress) => {
  if (typeof WebAssembly != "object" || typeof DecompressionStream != "function" || typeof Worker != "function")
    throw new Error("This browser is too old for the LaTeX engine");
  const list = await listReady();
  const total = ["pdftex", "pdftex-worker", "pdfjs", "pdfjs-worker", "core"].reduce((n, f) => n + list.bytes[f], 0);
  let have = 0;
  got = (n) => progress?.(Math.min(1, (have += n) / total));
  await Promise.all([texReady(), pdfjs()]);
  got = () => {};
  progress?.(1);
});
function load(folder, progress) {
  root = folder;
  return loaded(progress);
}

const fail = (e) => ({ message: e.message, ...(e.line ? { line: e.line } : {}) });

/** What the last run left open (unsettledOf): the same again is not worth another run. */
let stillOpen = "";
/** The source that ran for too long, last: the same again (at another width) is not run again. */
let looped = null;
/**
 * The page for `src` on a screen: what picture.js's `place` takes, or { error: { message, line } }. `o.w` is the
 * page's width in the page's points.
 */
function typeset(src, blocks, o) {
  return inTurn(async () => {
    try {
      const { lib, worker } = await pdfjs();
      if (!src.trim())
        return { error: { message: "The file is empty: LaTeX needs \\documentclass, \\begin{document} and \\end{document}" } };
      if (src === looped) return { error: { message: LOOP } };
      await besides(src);
      const W = Math.max(80, o.w * SIZE),
        source = screenSource(src, blocks, W - 2 * SCREEN.margin);
      let r = await run("erga-screen.tex", source),
        L = r.pdf ? layoutOf(r.log, src, blocks) : null;
      // A table of contents and the numbers of \ref and \cite come from the run before: pdfTeX runs again while a run
      // settles more of them. (What stays open after that is open in the source: the next key does not try again.)
      for (let i = 0; i < 3 && L?.unsettled && L.unsettled != stillOpen; i++) {
        const again = await run("erga-screen.tex", source),
          L2 = again.pdf ? layoutOf(again.log, src, blocks) : null;
        if (!L2) break;
        const same = L2.unsettled == L.unsettled;
        [r, L] = [again, L2];
        if (same) break;
      }
      if (L) stillOpen = L.unsettled;
      if (r.looped) looped = src;
      if (!r.pdf) return { error: fail(errorOf(r.log)) };
      if (!L) return { error: { message: "LaTeX made no page" } };
      const doc = await lib.getDocument({ data: r.pdf, worker, isEvalSupported: false, verbosity: 0 }).promise;
      return { doc, W, ...L, marked: true };
    } catch (e) {
      return { error: { message: String(e?.message || e).split("\n")[0] } };
    }
  });
}

/** The file as a true PDF with pages (bytes), as pdflatex makes it: nothing of the screen's shape is in it. */
function pdf(src) {
  return inTurn(async () => {
    if (!src.trim()) throw new Error("The file is empty");
    await besides(src);
    let r = null,
      open = null;
    // (Until its numbers settle: a table of contents, \ref and \cite.)
    for (let i = 0; i < 4; i++) {
      r = await run("main.tex", paperSource(src));
      const now = r.pdf ? unsettledOf(r.log) : "";
      if (!now || now == open) break;
      open = now;
    }
    if (!r.pdf) throw Object.assign(new Error(), fail(errorOf(r.log)));
    return r.pdf;
  });
}

export const engine = {
  name: "LaTeX",
  /** The files it typesets. */
  files: /\.tex$/i,
  /** The characters for the row above a phone's keyboard. */
  keys: [..."\\{}$^_&%[]"],
  /** LaTeX's own pair, beside brackets and quotes: the dollar signs of math. */
  pairs: { $: "$" },
  /** What an empty block says. */
  hint: "LaTeX, for example  $a^2 + b^2 = c^2$",
  load,
  split,
  next,
  leave,
  /** Where a new last block goes: before \end{document}. */
  end,
  typeset,
  place,
  pdf,
  colours,
  title,
  /** Files of the document's folder changed ("/figure.png"): the next page has them anew. */
  changed: (paths) => paths.forEach((p) => tex?.files.delete(p.replace(/^\/+/, ""))),
};

(window.ergaEngines ||= []).push(engine);
window.dispatchEvent(new Event("erga-engine"));
