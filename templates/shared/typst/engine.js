// engine.js: the Typst engine for a typeset page (../typeset.js). Link it before typeset.js:
//
//   <script type="module" src="/erga/typst/engine.js"></script>
//
// Every Erga server gives this folder out at that address. A plain server does too, if it holds the folder above as
// "erga". It is Typst itself as WebAssembly (typst.ts: typst.js, compiler.wasm.gz.N, renderer.wasm) with Typst's own
// typefaces (fonts/), all from this folder: nothing comes from another server. The compiler is 28 MB, so the folder
// holds it as gzip (11 MB), in three parts of 4 MB at most, and the browser joins and unpacks them while they
// arrive. No server needs to compress it, every host takes the files, and Erga's own view of a page for agents takes
// them too: it gives a page no file over 8 MB (cloudflare/render.ts). NOTICE.md says where each file is from. To use
// other typefaces, add their files to fonts/ and to FONTS.
//
// An engine is a plug for typeset.js: it puts itself in the list window.ergaEngines, and sends the event erga-engine
// on the window. Its parts are at the end of this file. In short, it gives typeset.js the page for a source and a
// width (typeset), where each block of the source is on that page (the `map` of typeset), the engine's messages (an
// `error`), the source's colours, and the paper as a PDF.

/** The compiler's gzip: how many parts it is in (compiler.wasm.gz.0, …), and its size in bytes, for the share that has come. */
const COMPILER = { parts: 3, bytes: 10733195 };
const FONTS = [
  "LibertinusSerif-Regular.otf",
  "LibertinusSerif-Bold.otf",
  "LibertinusSerif-Italic.otf",
  "LibertinusSerif-BoldItalic.otf",
  "NewCMMath-Regular.otf",
  "DejaVuSansMono.ttf",
];
const here = new URL(".", import.meta.url);

/** How long a file may give nothing: then the page says that Typst did not load, and waits no more. */
const QUIET_MS = 30_000;

/**
 * A file of this folder from its server (its answer, before its bytes), or an error that names it. A server that is
 * busy for a moment is asked again. (The browser keeps the files as their server says: Erga's for a year.)
 */
async function fetched(path) {
  for (let tries = 0; ; tries++) {
    const stop = new AbortController();
    let res = null,
      late = false;
    const timer = setTimeout(() => ((late = true), stop.abort()), QUIET_MS);
    try {
      res = await fetch(new URL(path, here), { signal: stop.signal });
    } catch {}
    clearTimeout(timer);
    if (res?.ok) return res;
    const again = !late && (!res || res.status >= 500 || res.status == 429);
    if (!again || tries >= 2) throw new Error(`Typst did not load (${path}: ${res ? res.status : late ? "no answer" : "no connection"})`);
    await new Promise((go) => setTimeout(go, 400 * 3 ** tries));
  }
}

/** The next piece of a file's bytes, or an error when none comes for too long. */
function piece(reader, path) {
  let timer = 0;
  const late = new Promise((_, no) => (timer = setTimeout(() => no(new Error(`Typst did not load (${path}: no answer)`)), QUIET_MS)));
  return Promise.race([reader.read(), late]).finally(() => clearTimeout(timer));
}

async function bytesOf(path) {
  const reader = (await fetched(path)).body.getReader(),
    pieces = [];
  for (;;) {
    const { done, value } = await piece(reader, path);
    if (done) return new Uint8Array(await new Blob(pieces).arrayBuffer());
    pieces.push(value);
  }
}

/**
 * The compiler: its parts come one after the other, and go through the browser's gunzip into the browser's compiler,
 * all while they arrive. `progress` hears how much of it has come (0 to 1).
 */
async function compilerModule(progress) {
  if (typeof DecompressionStream != "function") throw new Error("This browser is too old for the Typst engine");
  let part = 0,
    name = "",
    reader = null,
    got = 0,
    failed = null;
  const packed = new ReadableStream({
    async pull(out) {
      try {
        for (;;) {
          if (!reader && part == COMPILER.parts) return out.close();
          reader ||= (await fetched((name = `compiler.wasm.gz.${part++}`))).body.getReader();
          const { done, value } = await piece(reader, name);
          if (done) {
            reader = null;
            continue;
          }
          progress?.(Math.min(1, (got += value.length) / COMPILER.bytes));
          return out.enqueue(value);
        }
      } catch (e) {
        out.error((failed = e));
      }
    },
    cancel: (why) => reader?.cancel(why),
  });
  const wasm = new Response(packed.pipeThrough(new DecompressionStream("gzip")), { headers: { "Content-Type": "application/wasm" } });
  try {
    return await WebAssembly.compileStreaming(wasm);
  } catch (e) {
    // (A part that did not come says why; else, what the browser's compiler says.)
    throw (
      failed ||
      new Error(
        `Typst did not load (compiler.wasm.gz: ${String(e?.message || e)
          .split(":")
          .pop()
          .trim()})`
      )
    );
  }
}

/** A file that the source names: "figure.png", "refs.bib", "chapter.typ". */
const NAMED = /"([^"\n@]+\.(?:png|jpe?g|gif|svg|webp|pdf|bib|ya?ml|json|csv|toml|xml|txt|typ|wasm))"/gi;

/**
 * The files of the document's folder that the source names (an image, a bibliography, another .typ file). Typst
 * reads a file in the middle of its work and cannot wait for it, so `prefetch` gets the files that a source names
 * before Typst starts. A file that it did not see (a name that the source computes) comes by a request that waits.
 */
function folder(root, over) {
  /** Each file's bytes, or when it was found missing: a missing file is asked for again after a moment. */
  const files = new Map(),
    asked = new Map();
  const MISS_MS = 5000;
  const url = (path) => new URL(`.${path}`, root);
  const known = (path) => {
    const f = files.get(path);
    return f instanceof Uint8Array || (typeof f == "number" && Date.now() - f < MISS_MS);
  };
  const want = (path) => {
    if (known(path)) return Promise.resolve();
    if (!asked.has(path))
      asked.set(
        path,
        fetch(url(path), { cache: "no-cache" })
          .then(async (r) => {
            files.set(path, r.ok ? new Uint8Array(await r.arrayBuffer()) : Date.now());
            // Typst keeps each file that it reads by itself, for good. So a file that is here goes to Typst from here
            // (`over`): its new bytes when it changes, and nothing when it is gone.
            over(path, r.ok ? files.get(path) : null);
          })
          .catch(() => files.set(path, Date.now()))
          .finally(() => asked.delete(path))
      );
    return asked.get(path);
  };
  const read = (path) => {
    if (!known(path)) {
      let data = Date.now();
      try {
        const req = new XMLHttpRequest();
        req.overrideMimeType("text/plain; charset=x-user-defined");
        req.open("GET", url(path), false);
        req.send(null);
        if (req.status == 200) data = Uint8Array.from(req.response, (c) => c.charCodeAt(0) & 255);
      } catch {}
      files.set(path, data);
    }
    const f = files.get(path);
    return f instanceof Uint8Array ? f : null;
  };
  async function prefetch(src, dir = "/", depth = 0) {
    const jobs = [];
    for (const m of src.matchAll(NAMED)) {
      const path = new URL(m[1], `http://x${dir}`).pathname;
      jobs.push(
        want(path).then(() => {
          const data = files.get(path);
          if (data instanceof Uint8Array && /\.typ$/i.test(path) && depth < 4)
            return prefetch(new TextDecoder().decode(data), path.replace(/[^/]*$/, ""), depth + 1);
        })
      );
    }
    await Promise.all(jobs);
  }
  return {
    prefetch,
    /** Files of the folder changed (their paths from the folder, "/figure.png"): they are read again. */
    forget(paths) {
      for (const p of paths) files.delete(p);
    },
    model: {
      getMTime: (path) => (read(path) ? new Date(0) : undefined),
      isFile: () => true,
      getRealPath: (path) => path,
      readAll: (path) => read(path) || undefined,
    },
  };
}

let loading = null,
  files = null,
  T = null,
  compiler = null,
  legend = null;

/** Loads the engine one time. `progress` hears how much of the compiler has come (0 to 1); `root` is the document's folder. */
function load(root, progress) {
  return (loading ||= (async () => {
    const [module, renderer, fonts] = await Promise.all([
      compilerModule(progress),
      bytesOf("renderer.wasm").then((b) => WebAssembly.compile(b)),
      Promise.all(FONTS.map((f) => bytesOf(`fonts/${f}`))),
      // (typst.ts's own script: it puts $typst and TypstSnippet on the window.)
      import(new URL("typst.js", here).href).catch(() => Promise.reject(new Error("Typst did not load (typst.js)"))),
    ]);
    T = window.$typst;
    const S = window.TypstSnippet;
    T.setCompilerInitOptions({ getModule: () => ({ module_or_path: module }) });
    T.setRendererInitOptions({ getModule: () => ({ module_or_path: renderer }) });
    files = folder(root, (path, bytes) => (bytes ? compiler.mapShadow(path, bytes) : compiler.unmapShadow(path)));
    T.use(S.disableDefaultFontAssets(), S.preloadFonts(fonts), S.withAccessModel(files.model));
    compiler = await T.getCompiler();
    legend = await compiler.getSemanticTokenLegend();
  })());
}

// ------------------------------------------------------------------ the source's blocks

const ITEM = /^(?:[-+]|\d+\.)(?:[ \t]+|$)/;
const KEYWORD = /^(?:let|set|show|import|include|if|for|while|context|return)\b/;
/** A line that only sets something, with no place on the page. (#include is not one: it brings content.) */
const RULE = /^#(?:set|let|show|import)\b/;

/**
 * The file's blocks: [{ from, to, item, one, rule }], each a heading, a paragraph, an equation, an item of a list or
 * a call with all its lines. A block ends at a blank line that is outside every bracket, equation and raw block.
 * `item`: the length of a list item's marker. `one`: a block of one line always (a heading). `rule`: a block that only
 * sets something (#set, #let…), with no place on the page.
 */
function split(src) {
  const blocks = [];
  const stack = [];
  let math = false,
    raw = "",
    cmt = false,
    cur = null,
    gap = false,
    pos = 0;
  const close = () => {
    if (cur) blocks.push(cur);
    cur = null;
  };
  const scan = (line) => {
    if (raw) {
      // (A raw block ends at its fence, also after text on the same line.)
      if (line.includes(raw)) raw = "";
      return;
    }
    let expr = false,
      codeLine = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i],
        top = stack[stack.length - 1],
        code = codeLine || (top && top != "[");
      if (cmt) {
        if (c == "*" && line[i + 1] == "/") (cmt = false), i++;
        continue;
      }
      if (c == "\\") {
        i++;
        expr = false;
        continue;
      }
      if (c == "/" && line[i + 1] == "/" && line[i - 1] != ":") return;
      if (c == "/" && line[i + 1] == "*") {
        cmt = true;
        i++;
        continue;
      }
      if (c == "`") {
        let n = 1;
        while (line[i + n] == "`") n++;
        const end = n == 2 ? i : line.indexOf("`".repeat(n), i + n);
        if (end < 0) {
          if (n >= 3) raw = "`".repeat(n);
          return;
        }
        i = end + n - 1;
        expr = false;
        continue;
      }
      if (c == '"' && (code || math)) {
        for (i++; i < line.length && line[i] != '"'; i++) if (line[i] == "\\") i++;
        continue;
      }
      if (c == "$") {
        math = !math;
        expr = false;
        continue;
      }
      if (math) continue;
      if (code) {
        if ("([{".includes(c)) stack.push(c);
        else if (")]}".includes(c)) {
          stack.pop();
          expr = true;
        }
        continue;
      }
      if (c == "#") {
        const word = /^[A-Za-z_][\w-]*/.exec(line.slice(i + 1))?.[0] || "";
        if (KEYWORD.test(word)) codeLine = true;
        else expr = true;
        i += word.length;
        continue;
      }
      if (expr) {
        if ("([{".includes(c)) {
          stack.push(c);
          expr = false;
          continue;
        }
        if (/[\w.-]/.test(c)) continue;
        expr = false;
      }
      if (c == "]" && top == "[") {
        stack.pop();
        expr = true;
      }
    }
  };
  for (const line of src.split("\n")) {
    const top = !stack.length && !math && !raw && !cmt;
    if (top && !line.trim()) gap = true;
    else {
      const item = top ? ITEM.exec(line) : null,
        head = top && /^=+\s/.test(line),
        more = /^\s/.test(line);
      const rule = top && RULE.test(line);
      // An item of a list goes on over a blank line while its lines are indented. Lines that only set something are a
      // block of their own, apart from the text before and after them.
      if (top && (item || head || cur?.one || (gap && !(cur?.item && more)) || (cur?.item && !more) || (cur && cur.rule != rule))) close();
      gap = false;
      cur ||= { from: pos, to: pos, item: item ? item[0].length : 0, one: head, rule };
      cur.to = pos + line.length;
    }
    scan(line);
    pos += line.length + 1;
  }
  close();
  return blocks;
}

/**
 * What Enter does at the end of a block of one line: the text that starts the next block. A list item starts the
 * next item, and an item with no text ends its list (`leave`).
 */
function next(text) {
  const item = ITEM.exec(text);
  if (!item) return { insert: "\n\n" };
  if (text.trim() == item[0].trim()) return { leave: true };
  return { insert: `\n${/\d/.test(item[0]) ? "+ " : item[0]}` };
}

// ------------------------------------------------------------------ typesetting

const MAIN = "/main.typ";

/**
 * Where the bracket closes that opened just before `from`, in code: a string is skipped, and content in [ ] has only
 * its own brackets. -1 with none.
 */
function closing(src, from) {
  const stack = [")"];
  for (let i = from; i < src.length; i++) {
    const c = src[i],
      top = stack[stack.length - 1];
    if (c == "\\") i++;
    else if (top == "]") {
      if (c == "[") stack.push("]");
      else if (c == "]") stack.pop();
    } else if (c == '"') {
      for (i++; i < src.length && src[i] != '"'; i++) if (src[i] == "\\") i++;
    } else if (c == "(") stack.push(")");
    else if (c == "[") stack.push("]");
    else if (c == "{") stack.push("}");
    else if (c == top) stack.pop();
    if (!stack.length) return i;
  }
  return -1;
}

/**
 * The source without its own rules for the paper's pages: each `set page(…)` is empty, with every other character
 * in its place (the screen has one page of its own width; the PDF keeps the rules). Comments, raw text and math are
 * left as they are.
 */
function withoutPageRules(src) {
  let out = "",
    at = 0,
    i = 0;
  const n = src.length;
  const after = (text, from) => {
    const e = src.indexOf(text, from);
    return e < 0 ? n : e + text.length;
  };
  while (i < n) {
    const c = src[i];
    if (c == "\\") i += 2;
    else if (c == "/" && src[i + 1] == "/" && src[i - 1] != ":") i = after("\n", i);
    else if (c == "/" && src[i + 1] == "*") i = after("*/", i + 2);
    else if (c == "`") {
      let k = 1;
      while (src[i + k] == "`") k++;
      i = k == 2 ? i + 2 : after("`".repeat(k), i + k);
    } else if (c == "$") i = after("$", i + 1);
    else if (c == "s" && !/[\w-]/.test(src[i - 1] || "")) {
      const m = /^set\s+page\s*\(/.exec(src.slice(i, i + 48));
      const close = m ? closing(src, i + m[0].length) : -1;
      if (close < 0) {
        i++;
        continue;
      }
      const open = i + m[0].length;
      out += src.slice(at, open) + src.slice(open, close).replace(/[^\n]/g, " ");
      at = close;
      i = close + 1;
    } else i++;
  }
  return out + src.slice(at);
}

/**
 * What the engine typesets for a screen: one line for the screen's shape (its width, no page breaks, the ink of its
 * theme), then the file as it is, without its own page rules. With `marks`, each block also carries a mark that says
 * where it lands on the page. None of it is saved.
 */
function forScreen(text, blocks, o) {
  const src = withoutPageRules(text);
  let out = `#set page(width: ${o.w}pt, height: auto, margin: (x: 3pt, y: 6pt), fill: none);#set text(fill: rgb("${o.ink}"));#set table(stroke: rgb("${o.ink}"));#set line(stroke: rgb("${o.ink}"));#let pagebreak(..args) = none;#let erga-mark(n) = [#metadata(n)<erga-b>]\n`;
  let pos = 0;
  if (o.marks)
    blocks.forEach((b, i) => {
      if (b.rule || b.to == b.from) return;
      out += src.slice(pos, b.from) + (b.item ? `${src.slice(b.from, b.from + b.item)}#erga-mark(${i});` : `#erga-mark(${i});\n`);
      pos = b.from + b.item;
    });
  return `${out}${src.slice(pos)}\n\n#context [#metadata(query(<erga-b>).map(m => (m.value, m.location().position().y.pt(), m.location().page())))<erga-map>]\n`;
}

/** Typst's first error as { message, line }: `line` is the file's own line (1 is the first), when Typst names one. */
function errorOf(diagnostics, first = 0) {
  const d = diagnostics?.find((x) => x.severity == "error") || diagnostics?.[0];
  if (!d) return { message: "The Typst doesn't compile" };
  const [message, hint = ""] = String(d.message || "")
    .split("\n")[0]
    .split(/, hints?: /);
  // Typst counts lines from 0. For the screen, line 0 is the line for the screen's shape (forScreen), so the file's
  // first line is 1 already; for the file as it is (`first` 1), one is added.
  const at = /^(\d+):(\d+)/.exec(d.range || "");
  const line = at ? Number(at[1]) + first : 0;
  // (The folder gives every file that it has: a file that Typst could not have is not there.)
  const said = message.replace(/\.$/, "").replace("failed to load file (access denied)", "file not found");
  return { message: said, hint, ...(line >= 1 && /main\.typ$/.test(d.path || MAIN) ? { line } : {}) };
}

async function compile(text) {
  compiler.addSource(MAIN, text);
  return compiler.runWithWorld({ mainFilePath: MAIN }, async (world) => {
    const c = await world.compile({ diagnostics: "full" });
    if (c.hasError) return { error: errorOf(c.diagnostics) };
    const v = await world.vector({ diagnostics: "none" });
    const map = await world.query({ selector: "<erga-map>", field: "value" });
    return { vector: v.result, map: map?.[0] || [] };
  });
}

/**
 * The picture without typst.ts's own script and styles (typeset.css has the rules that the page needs). A link to a
 * place in the paper names that place's height as data-go-y, in the picture's units, in place of a script's call.
 */
const clean = (svg) =>
  svg
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<style[\s\S]*?<\/style>/g, "")
    .replace(/ onclick="handleTypstLocation\(this, \d+, [\d.]+, ([\d.]+)\); return false"/g, ' data-go-y="$1"')
    .replace(/ on[a-z]+="[^"]*"/g, "");

/**
 * The page for `src` on a screen: { svg, map, marked } or { error: { message, line } }. `o`: the width in points
 * (`w`) and the ink's colour (`ink`). `map` is [[block, y in points, page], …]: where each block starts (a source
 * that still makes more pages than one has them one under the other in the picture: g.typst-page). If the marks
 * themselves are what fails, the page comes without them (`marked` false), as one block.
 */
async function typeset(src, blocks, o) {
  try {
    await files.prefetch(src);
    let res = await compile(forScreen(src, blocks, { ...o, marks: true })),
      marked = true;
    if (res.error) {
      const bare = await compile(forScreen(src, blocks, { ...o, marks: false }));
      // The message of the file as it is, without the marks: its line is the file's own.
      if (bare.error) return bare;
      res = bare;
      marked = false;
    }
    return { svg: clean(await T.svg({ vectorData: res.vector })), map: res.map, marked };
  } catch (e) {
    return { error: { message: String(e?.message || e).split("\n")[0] } };
  }
}

/** The file as a true PDF with pages (bytes), as `typst compile` makes it: nothing of the screen's shape is in it. */
async function pdf(src) {
  await files.prefetch(src);
  compiler.addSource(MAIN, src);
  const out = await compiler.compile({ mainFilePath: MAIN, format: 1, diagnostics: "full" });
  if (!out.result) throw Object.assign(new Error("The Typst doesn't compile"), errorOf(out.diagnostics, 1));
  return out.result;
}

// ------------------------------------------------------------------ the source's colours

// Typst's kinds of token, as typeset.js's classes: k keyword, f function, m math, s string, n number, l label,
// c comment, p punctuation, h heading, b strong, i emphasis.
const KIND = {
  comment: "c",
  string: "s",
  keyword: "k",
  operator: "p",
  number: "n",
  function: "f",
  decorator: "f",
  bool: "n",
  punctuation: "p",
  escape: "p",
  link: "l",
  raw: "s",
  label: "l",
  ref: "l",
  heading: "h",
  marker: "k",
  term: "b",
  delim: "m",
  pol: "f",
  error: "",
};

/** The colours of `src`, from Typst's own reading of it: [[from, to, classes], …], a heading's whole line first. */
async function colours(src) {
  compiler.addSource("/colours.typ", src);
  const data = (await compiler.getSemanticTokens({ mainFilePath: "/colours.typ" }))?.data || [];
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] == "\n") starts.push(i + 1);
  const types = legend.tokenTypes,
    list = [];
  let line = 0,
    col = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    line += data[i];
    col = data[i] ? data[i + 1] : col + data[i + 1];
    const kind = KIND[types[data[i + 3]]],
      mods = data[i + 4];
    const c = [mods & 4 && kind != "f" ? "m" : kind && kind != "h" ? kind : "", mods & 1 ? "b" : "", mods & 2 ? "i" : ""]
      .filter(Boolean)
      .join(" ");
    const from = (starts[line] ?? src.length) + col;
    if (kind == "h") list.unshift([from, from + data[i + 2], "h"]);
    else if (c) list.push([from, from + data[i + 2], c]);
  }
  return list;
}

/** Whether the place `at` of `text` is in raw text (between backticks), where a dollar sign is only itself. */
function literal(text, at) {
  let open = 0;
  for (let i = 0; i < at; i++) {
    if (text[i] != "`") continue;
    let n = 1;
    while (text[i + n] == "`") n++;
    // (Two backticks are raw text with nothing in it.)
    if (open) open = n >= open ? 0 : open;
    else if (n != 2) open = n;
    i += n - 1;
  }
  return open > 0;
}

/** The paper's title, from its source: what #set document(title: …) says, or its first heading; "" with neither. */
function title(src) {
  const set = /#set\s+document\([^)]*\btitle:\s*(?:"([^"]*)"|\[([^\]]*)\])/.exec(src);
  const head = /^=\s+(.+)$/m.exec(src);
  return (set ? set[1] || set[2] : head ? head[1].replace(/<[\w:.-]+>\s*$/, "").replace(/[*_`#$\\]/g, "") : "").trim();
}

/** The plug: what typeset.js knows of this engine. */
export const engine = {
  name: "Typst",
  /** The files that it typesets. */
  files: /\.typ$/i,
  /** The characters for the row above a phone's keyboard. */
  keys: [..."$#_*()[]=^"],
  /** Typst's own pairs, beside brackets and quotes: the dollar signs of math. */
  pairs: { $: "$" },
  /** literal(text, at): whether that place is in raw text, where the engine's pairs are not kept. */
  literal,
  /** What an empty block says. */
  hint: "Typst, for example  $ a^2 + b^2 = c^2 $",
  /** load(root, progress): loads the engine one time. */
  load,
  /** split(src): the source's blocks, [{ from, to, item, one, rule }]. */
  split,
  /** next(text): what Enter does at the end of a block of one line. */
  next,
  /** typeset(src, blocks, { w, ink }): the page for a screen, { svg, map, marked } or { error: { message, hint, line } }. */
  typeset,
  /** pdf(src): the paper as a PDF's bytes; it throws an error with `message` and `line`. */
  pdf,
  /** colours(src): [[from, to, classes], …]. */
  colours,
  /** title(src): the paper's title, or "". */
  title,
  /** Files of the document's folder changed ("/figure.png"): the next page has them anew. */
  changed: (paths) => files?.forget(paths),
};

(window.ergaEngines ||= []).push(engine);
window.dispatchEvent(new Event("erga-engine"));
