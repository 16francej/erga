// LaTeX as text, for the LaTeX engine (engine.js): a file's blocks, what pdfTeX gets to set them for a screen, what
// its log says of the result, and the source's colours. Pure functions: no browser, no engine, so that tests run
// them alone (tests/latex-engine.test.ts).
//
// A screen has no pages. pdfTeX still makes pages (of SCREEN.pageHeight, so that each is a small picture), and the
// lines here make them join with no seam: nothing is stretched or shrunk to fill a page, the space that TeX drops at
// a page's top stays, and each page says where its content ends. Marks say where each block starts.

export const SCREEN = {
  /** The text's height on one of pdfTeX's pages, in points. */
  pageHeight: 800,
  /** Room at the left and right of the text for ink that hangs out of it, in points. */
  margin: 4,
  /** Room under the last line, in points. */
  foot: 2,
};

// Two things that every run gets, the paged PDF too. The PDF says which letter each glyph is (so its text can be
// found, selected and copied: ligatures and maths too). And the text symbols (an asterisk, a degree) come from one
// design at every size: their typefaces are large files, and this set has the 10pt designs only. (fontenc.sty and
// the .fd files of the set do the same for T1.)
const ONE_SIZE = String.raw`\input{glyphtounicode}\pdfgentounicode=1 \DeclareFontShape{TS1}{cmr}{m}{n}{<->tcrm1000}{}\DeclareFontShape{TS1}{cmr}{m}{it}{<->tcti1000}{}\DeclareFontShape{TS1}{cmr}{m}{sl}{<->tcsl1000}{}\DeclareFontShape{TS1}{cmr}{bx}{n}{<->tcbx1000}{}\DeclareFontShape{TS1}{cmr}{bx}{it}{<->tcbi1000}{}\DeclareFontShape{TS1}{cmr}{bx}{sl}{<->tcbl1000}{}\DeclareFontShape{TS1}{cmr}{b}{n}{<->ssub*cmr/bx/n}{}`;

/** Where `command` is in the file, not counting one in a comment: the first place (or the last, with `last`), or -1. */
function find(tex, command, last = false) {
  for (
    let i = last ? tex.lastIndexOf(command) : tex.indexOf(command);
    i >= 0;
    i = last ? (i ? tex.lastIndexOf(command, i - 1) : -1) : tex.indexOf(command, i + 1)
  ) {
    const line = tex.slice(tex.lastIndexOf("\n", i - 1) + 1, i);
    if (!/(^|[^\\])(\\\\)*%/.test(line)) return i;
  }
  return -1;
}
/** Where the body ends, and so where a new last block goes: at \end{document}, or at the file's end. */
export function end(tex) {
  const begin = find(tex, "\\begin{document}"),
    end = find(tex, "\\end{document}", true);
  return end > begin && begin >= 0 ? end : tex.length;
}

const LIST = /^\\(?:begin|end)\{(?:itemize|enumerate|description)\}/;
const HEAD =
  /^\\(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph|maketitle|tableofcontents|listoffigures|listoftables|appendix)\b/;
const ITEM = /^\\item\b(?:\[[^\]]*\])?[ \t]*/;
const OPAQUE = /^(?:\\\[|\\begin\{|\$\$)/;

/** A line without its comment, its escaped characters and its short verbatim (\verb|…|). */
const code = (line) =>
  line
    .replace(/\\(?:verb|lstinline)\*?([^a-zA-Z\s*])[^\n]*?\1/g, "")
    .replace(/\\[\\{}$%]/g, "")
    .replace(/%.*$/, "");
/** The environments whose text is not LaTeX: nothing in them opens or closes anything. */
const RAW = /\\begin\{(verbatim\*?|Verbatim\*?|lstlisting|minted|alltt|comment|filecontents\*?)\}/;
/** How far a line of code goes into environments, displays and braces (less what it closes). */
function depthOf(c) {
  const count = (re) => (c.match(re) || []).length;
  return {
    env: count(/\\begin\{|\\\[/g) - count(/\\end\{|\\\]/g),
    brace: count(/\{/g) - count(/\}/g),
    display: count(/\$\$/g) % 2,
  };
}

/**
 * The file's blocks: [{ from, to, item, one, rule, kind }], each a range of it. The preamble (to the end of
 * \begin{document}'s line) is one block; then each heading, paragraph, display, list item and environment of the
 * body. `item`: the length of a list item's marker. `one`: a block of one line always (a heading). `rule`: a block
 * with no place on the page: the preamble, a list's \begin or \end line, \end{document} and what follows it. `kind`
 * is this file's own: "text", "item", "head", "env". Every line that is not blank is in a block.
 */
export function split(tex) {
  const rule = (from, to) => ({ from, to, item: 0, one: false, rule: true, kind: "rule" });
  const begin = find(tex, "\\begin{document}");
  if (begin < 0) return tex.trim() ? [rule(0, tex.length)] : [];
  let bodyS = tex.indexOf("\n", begin);
  if (bodyS < 0) bodyS = tex.length;
  const last = find(tex, "\\end{document}", true);
  const bodyE = last > bodyS ? last : tex.length;
  const blocks = [rule(0, bodyS)];
  let pos = bodyS + 1,
    cur = null,
    env = 0,
    brace = 0,
    display = false,
    raw = "";
  const flush = () => {
    if (cur) blocks.push(cur);
    cur = null;
  };
  const inside = () => env > 0 || brace > 0 || display;
  while (pos < bodyE) {
    let nl = tex.indexOf("\n", pos);
    if (nl < 0 || nl > bodyE) nl = bodyE;
    const line = tex.slice(pos, nl),
      t = line.trim(),
      at = pos + (line.length - line.trimStart().length),
      d = depthOf(code(t));
    const step = () => {
      env = Math.max(0, env + d.env);
      brace = Math.max(0, brace + d.brace);
      if (d.display) display = !display;
    };
    if (raw) {
      // Verbatim text: the block goes on to the environment's end, whatever is in it.
      cur.to = nl;
      if (t.includes(`\\end{${raw}}`)) {
        raw = "";
        if (!inside() && cur.kind != "text" && cur.kind != "item") flush();
      }
    } else if (cur && inside() && !(brace > 0 && env == 0 && !display && HEAD.test(t))) {
      // Inside an environment, a display or an argument: the block goes on, blank lines too. (But a heading is never
      // inside an argument: a brace that was left open ends there, and the rest of the file keeps its blocks.)
      cur.to = nl;
      const m = RAW.exec(t);
      if (m && !t.includes(`\\end{${m[1]}}`)) raw = m[1];
      else {
        step();
        if (!inside() && cur.kind != "text" && cur.kind != "item") flush();
      }
    } else if (!t) flush();
    else if (LIST.test(t)) {
      flush();
      blocks.push(rule(at, nl));
    } else {
      const kind = ITEM.test(t) ? "item" : HEAD.test(t) ? "head" : OPAQUE.test(t) ? "env" : "text";
      if (kind == "head") brace = 0;
      if (kind != "text" || !cur) {
        flush();
        cur = { from: at, to: nl, item: kind == "item" ? ITEM.exec(t)[0].length : 0, one: kind == "head", rule: false, kind };
      } else cur.to = nl;
      const m = RAW.exec(t);
      if (m && !t.includes(`\\end{${m[1]}}`)) raw = m[1];
      else {
        step();
        if (!inside() && (kind == "head" || kind == "env")) flush();
      }
    }
    pos = nl + 1;
  }
  flush();
  const after = tex.slice(bodyE).trimEnd();
  if (after) blocks.push(rule(bodyE, bodyE + after.length));
  return blocks;
}

/**
 * What Enter does at the end of a block of one line: the text that starts the next block. A list item starts the
 * next item, with the same `indent`, and an item with no text goes away (`leave`).
 */
export function next(text, indent = "") {
  const item = ITEM.exec(text);
  if (!item) return { insert: "\n\n" };
  return text.trim() == item[0].trim() ? { leave: true } : { insert: `\n${indent}\\item ` };
}

/**
 * Enter in a list's last item, when it has no text, ends the list: the item goes, and the caret goes under the
 * list's \end line. An only item takes its list with it. `blocks[i]` is the item. Answers the replacement in `tex`
 * and the caret after it, [from, to, insert, caret]; null when the item is not the list's last.
 */
export function leave(tex, blocks, i) {
  const line = (b, re) => (b?.rule && re.test(tex.slice(b.from, b.to)) ? b : null),
    last = line(blocks[i + 1], /^\\end\{(?!document\})/),
    first = line(blocks[i - 1], /^\\begin\{(?!document\})/);
  if (!last) return null;
  if (first) return [first.from, last.to, "", first.from];
  // (The item's whole line goes; the \end line keeps its indent.)
  const start = (at) => tex.lastIndexOf("\n", at - 1) + 1,
    from = start(blocks[i].from),
    closed = `${tex.slice(start(last.from), last.to)}\n\n`;
  return [from, last.to, closed, from + closed.length];
}

/**
 * The lines that make pdfTeX set the file for a screen. They go in front of \begin{document}, on its line, so that an
 * error's line number is the file's own. `width` is the text's width in points.
 */
export function screenLook(width) {
  const m = SCREEN.margin,
    H = SCREEN.pageHeight;
  const R = String.raw;
  return (
    R`\makeatletter\newcount\erga@pg \newif\iferga@blank ` +
    // The page: as wide as the text and three times that for what is too wide, no margins, no head, no foot.
    R`\def\erga@layout{\pdfpagewidth=${(width * 3 + 2 * m).toFixed(2)}pt \pdfpageheight=${H * 2}pt \pdfhorigin=\z@ \pdfvorigin=\z@ \hoffset=\z@ \voffset=\z@ ` +
    R`\oddsidemargin=${m}pt \evensidemargin=${m}pt \textwidth=${width.toFixed(2)}pt \topmargin=\z@ \headheight=\z@ \headsep=\z@ \footskip=\z@ \textheight=${H}pt \topskip=1sp ` +
    R`\@colht\textheight \@colroom\textheight \vsize\textheight \columnwidth\textwidth \hsize\columnwidth \linewidth\hsize \@twocolumnfalse \hbadness=\@M \vbadness=\@M ` +
    (width < 300 ? R`\rightskip=\z@ \@plus 3em \@rightskip=\rightskip ` : "") +
    R`}\erga@layout\AtBeginDocument{\erga@layout}\pagestyle{empty}\let\thispagestyle\@gobble\let\pagestyle\@gobble ` +
    ONE_SIZE +
    // Each page is as tall as its content, says where that ends, and the next keeps the space at its top.
    R`\def\@textbottom{\edef\erga@x{\write\@unused{ERGAEND \noexpand\the\erga@pg\space\noexpand\the\pdflastypos\space\number\dimen@}}\pdfsavepos\erga@x\vskip\z@\@plus1filll\@minus1filll}\let\@texttop\relax\let\raggedbottom\relax\let\flushbottom\relax ` +
    R`\let\erga@ship\@outputpage\def\@outputpage{\erga@ship\global\advance\erga@pg\@ne}` +
    R`\output=\expandafter{\expandafter\erga@pre\the\output\erga@post}` +
    R`\def\erga@pre{\ifnum\outputpenalty<-\@M\else\setbox\z@\vbox{\unvcopy\@cclv}\ifdim\ht\z@<\p@\global\erga@blanktrue\else\global\erga@blankfalse\fi\setbox\z@\box\voidb@x\fi}` +
    R`\def\erga@post{\iferga@blank\else\ifnum\outputpenalty<-\@Mi\else\hrule\@height\z@\fi\fi}` +
    // A new page is only a break here: LaTeX's own also takes the last line's depth off the page, and fills the page.
    R`\def\newpage{\if@noskipsec\ifx\@nodocument\relax\leavevmode\global\@noskipsecfalse\fi\fi\if@inlabel\leavevmode\global\@inlabelfalse\fi\if@nobreak\@nobreakfalse\everypar{}\fi\par\penalty-\@M}` +
    // Where a block starts: its number, the page, and how far up the page (and the line's size, inside a paragraph).
    R`\def\ergamark#1{\ifvmode\skip@=\lastskip\ifdim\skip@=\z@\else\vskip-\skip@\fi\pdfsavepos\write\@unused{ERGA #1 v \the\erga@pg\space\the\pdflastypos}\ifdim\skip@=\z@\else\vskip\skip@\fi` +
    R`\else\pdfsavepos\edef\erga@x{\write\@unused{ERGA #1 h \noexpand\the\erga@pg\space\noexpand\the\pdflastypos\space\number\ht\strutbox\space\number\dp\strutbox}}\erga@x\fi}` +
    // Nothing floats, nothing is in a margin, and notes go to the end: a screen has no page to put them on.
    R`\def\end@float{\@endfloatbox\ifnum\@floatpenalty<\z@\ifhmode\vadjust{\vskip\intextsep\box\@currbox\vskip\intextsep}\@Esphack\else\par\addvspace\intextsep\box\@currbox\par\addvspace\intextsep\fi\@cons\@freelist\@currbox\fi}` +
    R`\renewcommand\twocolumn[1][]{#1}\renewcommand\marginpar[2][]{\footnote{#2}}` +
    R`\def\erga@mc[#1]{#1\par\@ifnextchar[{\erga@mcb}{}}\def\erga@mcb[#1]{}\@ifundefined{multicols}{}{\renewenvironment{multicols}[1]{\@ifnextchar[{\erga@mc}{}}{\par}\renewenvironment{multicols*}[1]{\@ifnextchar[{\erga@mc}{}}{\par}}` +
    R`\@ifundefined{landscape}{}{\renewenvironment{landscape}{}{}}` +
    // A long table has its head one time, at its top: where pdfTeX's page ends in it, the rows go on.
    R`\@ifundefined{LT@output}{}{\let\erga@lt\LT@output\def\LT@output{\ifnum\outputpenalty<-\@Mi\erga@lt\else\setbox\@cclv\vbox{\unvbox\@cclv}\@makecol\@outputpage\global\vsize\@colroom\fi}}` +
    R`\let\erga@notes\@empty\long\def\@footnotetext#1{\toks@\expandafter{\erga@notes}\protected@xdef\erga@notes{\the\toks@\noexpand\erga@note{\@thefnmark}{\unexpanded{#1}}}}` +
    R`\@ifundefined{H@@footnotetext}{}{\let\H@@footnotetext\@footnotetext}\def\thepage{}\def\@dotsep{10000}` +
    R`\long\def\erga@note#1#2{\par\noindent\hangindent=1.5em\hangafter=\@ne\hb@xt@1.5em{\textsuperscript{\normalfont#1}\hss}#2\par}` +
    R`\AtEndDocument{\ifx\erga@notes\@empty\else\par\addvspace\bigskipamount\hrule\@width.3\columnwidth\vskip\smallskipamount{\footnotesize\erga@notes\par}\fi\par\ergamark{-1}}\makeatother `
  );
}

/** What pdfTeX gets for the paged PDF: the file as it is, but for the text symbols' one design size. */
export function paperSource(tex) {
  const begin = find(tex, "\\begin{document}");
  return begin < 0 ? tex : tex.slice(0, begin) + ONE_SIZE + tex.slice(begin);
}

/** What pdfTeX gets: the file, with the screen's look and a mark at the start of each block that has a place. */
export function screenSource(tex, blocks, width) {
  const ins = [];
  const begin = find(tex, "\\begin{document}");
  if (begin >= 0) ins.push([begin, screenLook(width)]);
  blocks.forEach((b, i) => {
    if (!b.rule && b.to > b.from) ins.push([b.from + b.item, `\\ergamark{${i}}`]);
  });
  ins.sort((a, b) => a[0] - b[0]);
  let out = "",
    at = 0;
  for (const [p, text] of ins) {
    out += tex.slice(at, p) + text;
    at = p;
  }
  return out + tex.slice(at);
}

/**
 * Where everything is, from pdfTeX's log for screenSource, all in points: the pages (each its place in the joined
 * column, and its content's height), the whole height, where each block's part of the column starts (`cuts`: one
 * more than the blocks, the last is the height; a block with no place has no height), and how much too wide each
 * block is (`wide`). Null: the log has no end mark (pdfTeX made no page).
 */
export function layoutOf(log, tex, blocks) {
  const H = SCREEN.pageHeight * 2,
    sp = (n) => Number(n) / 65536;
  const ends = new Map(),
    marks = new Map();
  for (const m of log.matchAll(/^ERGAEND (\d+) (-?\d+) (-?\d+)$/gm)) ends.set(Number(m[1]), H - sp(m[2]) + sp(m[3]));
  for (const m of log.matchAll(/^ERGA (-?\d+) ([hv]) (\d+) (-?\d+)(?: (\d+) (\d+))?$/gm))
    marks.set(Number(m[1]), { h: m[2] == "h", page: Number(m[3]), y: H - sp(m[4]), ht: sp(m[5] || 0), dp: sp(m[6] || 0) });
  const end = marks.get(-1);
  if (!end) return null;
  // The pages, joined: each starts where the content of the one before ends.
  const pages = [];
  for (let p = 0, top = 0; p <= end.page; p++) {
    // (The last line's letters go a little under its foot: the picture ends a little under it.)
    const height = Math.max(0, p == end.page ? end.y + SCREEN.foot : (ends.get(p) ?? SCREEN.pageHeight));
    pages.push({ top, height });
    top += height;
  }
  const height = pages[end.page].top + pages[end.page].height;
  const n = blocks.length,
    cuts = new Array(n + 1).fill(height);
  let edge = 0,
    first = true;
  const tops = blocks.map((b, i) => {
    const m = marks.get(i);
    if (!m || m.page >= pages.length) return null;
    let y = pages[m.page].top + m.y;
    // A mark inside a paragraph is on a line's baseline: text starts above it, anything else starts under it.
    if (m.h) y += b.kind == "text" || b.kind == "item" ? -m.ht : m.dp;
    // (Between two blocks the mark is at the foot of the upper one: the cut goes a little into the space under it.)
    else y += 1.5;
    edge = first ? 0 : Math.min(height, Math.max(edge, y));
    first = false;
    return edge;
  });
  for (let i = n - 1; i >= 0; i--) cuts[i] = tops[i] ?? cuts[i + 1];
  // (What is above the first block with a place is nobody's: nothing, on a page that starts with a block.)
  for (let i = 0; i < n && tops[i] == null; i++) cuts[i] = 0;
  // What is too wide: pdfTeX names the lines, and a line is in one block.
  const wide = new Array(n).fill(0);
  const lineStarts = [0];
  for (let i = tex.indexOf("\n"); i >= 0; i = tex.indexOf("\n", i + 1)) lineStarts.push(i + 1);
  for (const m of log.matchAll(
    /^Overfull \\hbox \(([\d.]+)pt too wide\) (?:in (?:paragraph|alignment) at lines (\d+)--\d+|detected at line (\d+))/gm
  )) {
    const at = lineStarts[Number(m[2] || m[3]) - 1];
    if (at == null) continue;
    const text = at + Math.max(0, tex.slice(at).search(/\S|$/));
    let i = blocks.findIndex((b, j) => tops[j] != null && b.from <= text && at <= b.to);
    // (A line of no block with a place, as the notes at \end{document}: the last block above it has that part.)
    if (i < 0) i = blocks.findLastIndex((b, j) => tops[j] != null && b.from <= text);
    if (i >= 0) wide[i] = Math.max(wide[i], Number(m[1]));
  }
  return { pages, cuts, wide, height, unsettled: unsettledOf(log) };
}

/**
 * What a run left open, which one more run may settle: a table of contents, the numbers of \ref and \cite. In the
 * run's own words; "" when nothing is open. (A run that says the same again has nothing more to settle.)
 */
export const unsettledOf = (log) =>
  (
    log.match(
      /^(?:LaTeX|Package \w+) Warning: (?:Label\(s\) may have changed|There were undefined|Citation|Reference)[^\n]*|^No file \S+\.(?:toc|lof|lot|bbl|aux)\.|Rerun to get[^\n]*/gm
    ) || []
  ).join("\n");

/** A heading's level, for a reader that hears the page: 1 for a chapter or a title, 2 for a section, …; 0: no heading. */
export function headingOf(text) {
  const m = /^\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph|maketitle)\b/.exec(text);
  return m ? { part: 1, chapter: 1, maketitle: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 }[m[1]] : 0;
}

/** LaTeX's own first error: one line of words, and the file's line that it is at (0: none). */
export function errorOf(log) {
  // (pdfTeX breaks its lines at 79 characters: a line of that length goes on in the next.)
  const lines = [];
  for (const l of log.split("\n")) {
    if (lines.length && lines.at(-1).length % 79 == 0 && lines.at(-1).length > 0 && lines.at(-1).startsWith("! "))
      lines[lines.length - 1] += l;
    else lines.push(l);
  }
  const i = lines.findIndex((l) => l.startsWith("! ") && !l.includes("Fatal error occurred"));
  if (i < 0)
    return {
      message: /no legal \\end found|Emergency stop/.test(log) ? "The file ends too early: it needs \\end{document}" : "LaTeX stopped",
      line: 0,
    };
  let message = lines[i]
    .slice(2)
    .replace(/^LaTeX Error: /, "")
    .replace(/^Package (\S+) Error: /, "$1: ")
    .replace(/\.$/, "");
  const where = lines.slice(i + 1, i + 14).find((l) => /^l\.\d+/.test(l));
  if (/^Undefined control sequence/.test(message) && where)
    message = `Undefined command ${/(\\(?:[a-zA-Z@]+|.))\s*$/.exec(where)?.[1] || ""}`.trim();
  const file = /^File `([^']+)' not found/.exec(message);
  if (file)
    message = /\.(sty|cls)$/.test(file[1])
      ? `The ${file[1].endsWith("cls") ? "class" : "package"} ${file[1].replace(/\.\w+$/, "")} is not in this LaTeX's set`
      : `The file ${file[1]} is not beside this document`;
  const picture = /^pdftex\.def: File `([^']+)' not found/.exec(message);
  if (picture) message = `The file ${picture[1]} is not beside this document`;
  const char = /^inputenc: Unicode character .*\(U\+([0-9A-F]+)\)/.exec(message);
  if (char) message = `This LaTeX has no character ${String.fromCodePoint(parseInt(char[1], 16))} (U+${char[1]})`;
  if (/^Missing \$ inserted/.test(message)) message = "Maths outside of $ … $";
  const open = /^(?:File ended|Paragraph ended) (?:while scanning use of|before) (\S+)/.exec(message);
  if (open) message = `An argument of ${open[1]} is not closed: a } is missing`;
  if (/^Runaway argument/.test(message)) message = "An argument is not closed: a } is missing";
  if (/^Emergency stop|^\*\*\* \(job aborted/.test(message)) message = "The file ends too early";
  if (/^TeX capacity exceeded/.test(message)) message = "LaTeX ran out of room (a command that calls itself?)";
  return { message, line: where ? Number(/^l\.(\d+)/.exec(where)[1]) : 0 };
}

/**
 * The source's colours: [[from, to, class], …]. k: a command, c: a comment, p: a mark of structure, h: a heading's
 * whole line (first in the list). Verbatim text is no LaTeX: it has no colour.
 */
export function colours(src) {
  const out = [];
  const re =
    /(%[^\n]*)|(\\begin\{(verbatim\*?|Verbatim\*?|lstlisting|minted|alltt|comment)\}(?:\[[^\]\n]*\])?)([\s\S]*?)(?=\\end\{\3\}|$)|(\\(?:verb|lstinline)\*?)([^a-zA-Z\s*])([^\n]*?)\6|(\\(?:[a-zA-Z@]+\*?|[^a-zA-Z]))|([{}[\]$&])|([^\\%{}[\]$&]+)|(\\)/g;
  const put = (from, n, cls) => n > 0 && out.push([from, from + n, cls]);
  for (let m; (m = re.exec(src)); ) {
    const at = m.index;
    if (m[2]) put(at, 6, "k"), put(at + 6, 1, "p"), put(at + 7 + m[3].length, 1, "p");
    else if (m[5]) put(at, m[5].length, "k"), put(at + m[5].length, 1, "p"), put(at + m[0].length - 1, 1, "p");
    else if (m[1]) put(at, m[0].length, "c");
    else if (m[8] || m[11]) put(at, m[0].length, "k");
    else if (m[9]) put(at, 1, "p");
  }
  const heads = [];
  for (const m of src.matchAll(/^[ \t]*(\\(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\b[^\n]*)/gm))
    heads.push([m.index + m[0].length - m[1].length, m.index + m[0].length, "h"]);
  return [...heads, ...out];
}

/** The document's title (\title{…}), as plain words: a name for the PDF. "" when it has none. */
export function title(tex) {
  const at = find(tex, "\\title");
  const open = at < 0 ? -1 : tex.indexOf("{", at);
  if (open < 0 || !/^\\title\s*(?:\[[^\]]*\])?\s*$/.test(tex.slice(at, open))) return "";
  let depth = 0,
    i = open;
  for (; i < tex.length; i++) {
    if (tex[i] == "\\") i++;
    else if (tex[i] == "{") depth++;
    else if (tex[i] == "}" && --depth == 0) break;
  }
  return plain(tex.slice(open + 1, i).replace(/\\\\|\\thanks\{[^}]*\}/g, " "))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

/** LaTeX as plain words: no commands, no braces. */
function plain(text) {
  let t = text.replace(/(^|[^\\])%.*$/gm, "$1");
  t = t.replace(/\\(?:label|ref|cite[a-z]*|vspace|hspace)\*?(?:\[[^\]]*\])?\{[^}]*\}/g, "");
  return t
    .replace(/\\((?:La)?TeX|BibTeX)(?![a-zA-Z])/g, "$1")
    .replace(/\\[a-zA-Z@]+\*?(?:\[[^\]]*\])?/g, "")
    .replace(/\\(.)/g, "$1")
    .replace(/[{}]/g, "")
    .replace(/~/g, " ");
}
