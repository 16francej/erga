// The LaTeX engine's reading of a source file (templates/shared/latex/tex.js): its blocks, what pdfTeX gets, and
// what pdfTeX's log says. Pure functions: no browser and no engine. And the LaTeX template's page: its links are
// Erga's shared parts only.

import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "bun:test";
interface Block {
  from: number;
  to: number;
  item: number;
  one: boolean;
  rule: boolean;
  kind: string;
}

/** A layout of pdfTeX's log (layoutOf). */
interface Layout {
  pages: { top: number; height: number }[];
  cuts: number[];
  wide: number[];
  height: number;
  unsettled: string;
}
type Colour = [number, number, string];

// (A shared part's plain script, with no types.)
const lib = (await import("../templates/shared/latex/tex.js" as string)) as {
  SCREEN: { pageHeight: number; foot: number };
  split(tex: string): Block[];
  next(text: string, indent?: string): { insert?: string; leave?: boolean };
  leave(tex: string, blocks: Block[], i: number): [number, number, string, number] | null;
  end(tex: string): number;
  screenSource(tex: string, blocks: Block[], width: number): string;
  paperSource(tex: string): string;
  layoutOf(log: string, tex: string, blocks: Block[]): Layout | null;
  errorOf(log: string): { message: string; line: number };
  colours(src: string): Colour[];
  headingOf(text: string): number;
  title(tex: string): string;
};
const { colours, end, errorOf, headingOf, layoutOf, leave, next, paperSource, screenSource, split, title, SCREEN } = lib;

const DOC = String.raw`\documentclass{article}
\title{T}
\begin{document}
\maketitle

A paragraph
of two lines.
\[ a = b \]
Text after the display.

\begin{itemize}
  \item One
  \item[x] Two \footnote{A note

with a blank line.}
\end{itemize}

\section{Head}
\begin{table}
  \begin{tabular}{l}
    a \\

    b
  \end{tabular}
\end{table}
% a comment
\end{document}
after the end
`;
const kinds = (tex: string) => split(tex).map((b) => [b.kind, tex.slice(b.from, b.to).split("\n")[0]]);

test("a file's blocks: the preamble, then each heading, paragraph, display, item and environment; every line is in one", () => {
  expect(kinds(DOC)).toEqual([
    ["rule", "\\documentclass{article}"],
    ["head", "\\maketitle"],
    ["text", "A paragraph"],
    ["env", "\\[ a = b \\]"],
    ["text", "Text after the display."],
    ["rule", "\\begin{itemize}"],
    ["item", "\\item One"],
    ["item", "\\item[x] Two \\footnote{A note"],
    ["rule", "\\end{itemize}"],
    ["head", "\\section{Head}"],
    ["env", "\\begin{table}"],
    ["text", "% a comment"],
    ["rule", "\\end{document}"],
  ]);
  const blocks = split(DOC);
  // An argument and an environment keep their blank lines in one block.
  expect(DOC.slice(blocks[7].from, blocks[7].to)).toContain("with a blank line.}");
  expect(DOC.slice(blocks[10].from, blocks[10].to)).toEndWith("\\end{table}");
  // What is on no line of the page has no place (`rule`); a heading is one line; an item says how long its marker is.
  expect(blocks.filter((b) => b.rule).map((b) => b.kind)).toEqual(["rule", "rule", "rule", "rule"]);
  expect(blocks.map((b) => b.item)).toEqual([0, 0, 0, 0, 0, 0, 6, 9, 0, 0, 0, 0, 0]);
  expect(blocks.filter((b) => b.one).map((b) => b.kind)).toEqual(["head", "head"]);
  // Between two blocks there is only white space, so a block that joins the one before it deletes nothing else.
  let at = 0;
  for (const b of blocks) {
    expect(DOC.slice(at, b.from).trim()).toBe("");
    at = b.to;
  }
  expect(DOC.slice(at).trim()).toBe("");
  // The last block is \end{document} with what follows it.
  expect(DOC.slice(blocks[12].from, blocks[12].to)).toBe("\\end{document}\nafter the end");
});

test("verbatim text and a brace left open do not take the rest of the file", () => {
  const verb =
    "\\documentclass{article}\n\\begin{document}\nBefore \\verb|{| it.\n\n\\begin{verbatim}\n{ \\begin{x} $$ \\[\n\\end{verbatim}\n\nAfter.\n\n\\begin{figure}\n\\begin{lstlisting}\nif (a) {\n\\end{lstlisting}\n\\end{figure}\n\nLast.\n\\end{document}\n";
  expect(kinds(verb)).toEqual([
    ["rule", "\\documentclass{article}"],
    ["text", "Before \\verb|{| it."],
    ["env", "\\begin{verbatim}"],
    ["text", "After."],
    ["env", "\\begin{figure}"],
    ["text", "Last."],
    ["rule", "\\end{document}"],
  ]);
  const open = "\\documentclass{article}\n\\begin{document}\nA \\emph{word\n\n\\section{Next}\n\nText.\n\\end{document}\n";
  expect(kinds(open)).toEqual([
    ["rule", "\\documentclass{article}"],
    ["text", "A \\emph{word"],
    ["head", "\\section{Next}"],
    ["text", "Text."],
    ["rule", "\\end{document}"],
  ]);
});

test("a \\begin{document} or \\end{document} in a comment is not the document's; a file with none is one block", () => {
  const tex =
    "\\documentclass{article}\n% \\begin{document} later\n\\title{T}\n\\begin{document}\nText.\n% \\end{document}\nMore.\n\\end{document}\n";
  expect(kinds(tex)).toEqual([
    ["rule", "\\documentclass{article}"],
    ["text", "Text."],
    ["rule", "\\end{document}"],
  ]);
  expect(split(tex)[0].to).toBe(tex.indexOf("\nText."));
  expect(screenSource(tex, split(tex), 300).indexOf("\\makeatletter")).toBeGreaterThan(tex.indexOf("\\title"));
  // A new last block goes before \end{document}.
  expect(end(tex)).toBe(tex.lastIndexOf("\\end{document}"));
  expect(end("no document")).toBe(11);
  expect(kinds("Hello")).toEqual([["rule", "Hello"]]);
  expect(split("")).toEqual([]);
});

test("what pdfTeX gets for a screen keeps the file's lines, and marks each block that has a place", () => {
  const blocks = split(DOC);
  const src = screenSource(DOC, blocks, 394);
  expect(src.split("\n").length).toBe(DOC.split("\n").length);
  expect(src.match(/\\ergamark\{\d+\}/g)?.length).toBe(blocks.filter((b) => !b.rule).length);
  expect(src).toContain("\\item \\ergamark{6}One");
  expect(src).toContain("\\item[x] \\ergamark{7}Two");
  expect(src.indexOf("\\makeatletter")).toBeLessThan(src.indexOf("\\begin{document}"));
  // The paged PDF gets the file as it is, but for one line about the text symbols' typefaces.
  const paper = paperSource(DOC);
  expect(paper.split("\n").length).toBe(DOC.split("\n").length);
  expect(paper).not.toContain("ergamark");
  expect(paper.replace(/\\input\{glyphtounicode\}[^\n]*?(?=\\begin\{document\})/, "")).toBe(DOC);
});

test("pdfTeX's marks give each block its part of the joined column", () => {
  const tex = "\\documentclass{article}\n\\begin{document}\nOne.\n\nTwo is too wide.\n\nThree.\n\\end{document}\n";
  const blocks = split(tex);
  const H = SCREEN.pageHeight * 2,
    sp = (pt: number) => Math.round(pt * 65536);
  const log = [
    `ERGA 1 v 0 ${sp(H)}`,
    `ERGA 2 v 0 ${sp(H - 20)}`,
    `ERGAEND 0 ${sp(H - 700)} ${sp(2)}`,
    "Overfull \\hbox (12.5pt too wide) in paragraph at lines 5--5",
    `ERGA 3 v 1 ${sp(H - 10)}`,
    "Overfull \\hbox (30pt too wide) in paragraph at lines 8--8",
    `ERGA -1 v 1 ${sp(H - 40)}`,
  ].join("\n");
  const L = layoutOf(log, tex, blocks)!;
  expect(L.pages).toEqual([
    { top: 0, height: 702 },
    { top: 702, height: 42 },
  ]);
  // (The picture ends a little under the last line.)
  expect(L.height).toBe(742 + SCREEN.foot);
  // The preamble and \end{document} have no height; the last block with a place goes to the column's foot.
  expect(L.cuts).toEqual([0, 0, 21.5, 713.5, 744, 744]);
  // What is too wide at \end{document}'s line (the notes) is the last block's.
  expect(L.wide).toEqual([0, 0, 12.5, 30, 0]);
  expect(L.unsettled).toBe("");
  // A run that leaves numbers open says which.
  const open = layoutOf(
    `${log}\nLaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.\nNo file x.toc.`,
    tex,
    blocks
  )!;
  expect(open.unsettled).toContain("Label(s) may have changed");
  expect(open.unsettled).toContain("No file x.toc.");
  expect(layoutOf("no marks", tex, blocks)).toBeNull();
});

test("LaTeX's first error, in plain words, with the file's line", () => {
  expect(errorOf("! Undefined control sequence.\nl.7 A \\foo\n          b\n")).toEqual({ message: "Undefined command \\foo", line: 7 });
  expect(errorOf("! LaTeX Error: File `tikzz.sty' not found.\n\nl.3 \\begin")).toEqual({
    message: "The package tikzz is not in this LaTeX's set",
    line: 3,
  });
  expect(errorOf("! LaTeX Error: File `plot.png' not found.\n\nl.9 x")).toEqual({
    message: "The file plot.png is not beside this document",
    line: 9,
  });
  expect(errorOf("! Missing $ inserted.\n<inserted text>\nl.4 a^2")).toEqual({ message: "Maths outside of $ … $", line: 4 });
  expect(errorOf("! Package pdftex.def Error: File `nope.png' not found: using draft setting.\n\nl.5 x").message).toBe(
    "The file nope.png is not beside this document"
  );
  expect(errorOf("! Package inputenc Error: Unicode character ^^f0^^9f^^98^^80 (U+1F600)\n(inputenc) not set up.\n\nl.3 x").message).toBe(
    "This LaTeX has no character 😀 (U+1F600)"
  );
  expect(errorOf("! File ended while scanning use of \\emph .\n")).toEqual({
    message: "An argument of \\emph is not closed: a } is missing",
    line: 0,
  });
  // pdfTeX breaks a long line at 79 characters: the message is whole again.
  const long = "! LaTeX Error: File `a-package-with-a-very-long-name-that-goes-past-the-edge-of-the-line.sty' not found.";
  expect(errorOf(`${long.slice(0, 79)}\n${long.slice(79)}\n\nl.2 x`).message).toBe(
    "The package a-package-with-a-very-long-name-that-goes-past-the-edge-of-the-line is not in this LaTeX's set"
  );
  expect(errorOf("nothing").message).toBe("LaTeX stopped");
});

test("the source's colours, what Enter starts, a heading's level and the paper's title", () => {
  const text = "\\emph{a} $x$ % c\n\\section{S}\n";
  const runs = colours(text);
  // A heading's whole line is first; then each command, mark and comment, in the file's order.
  expect(runs[0]).toEqual([text.indexOf("\\section"), text.indexOf("\\section") + 11, "h"]);
  expect(runs[1]).toEqual([0, 5, "k"]);
  expect(runs.filter((r) => r[2] == "c").map((r) => text.slice(r[0], r[1]))).toEqual(["% c"]);
  expect(
    runs
      .filter((r) => r[2] == "p")
      .map((r) => text.slice(r[0], r[1]))
      .join("")
  ).toBe("{}$${}");
  // Verbatim text is no LaTeX: only its \begin, its marks and \verb's own have a colour.
  const verb = "\\begin{verbatim}\n% {x} \\y\n\\end{verbatim} \\verb|{%| z";
  const v = colours(verb);
  expect(v.some((r) => r[2] == "c")).toBe(false);
  expect(v.map((r) => verb.slice(r[0], r[1]))).toEqual(["\\begin", "{", "}", "\\end", "{", "}", "\\verb", "|", "|"]);

  expect(next("A paragraph")).toEqual({ insert: "\n\n" });
  expect(next("\\item One")).toEqual({ insert: "\n\\item " });
  expect(next("\\item One", "  ")).toEqual({ insert: "\n  \\item " });
  expect(next("\\item ")).toEqual({ leave: true });
  // Enter in a list's last item, with no text: the item goes, and the caret goes under the list's \\end line.
  const after = (tex: string, i: number) => {
    const [from, to, insert, caret] = leave(tex, split(tex), i)!;
    const out = tex.slice(0, from) + insert + tex.slice(to);
    return `${out.slice(0, caret)}|${out.slice(caret)}`;
  };
  const list = "\\begin{document}\n\\begin{itemize}\n\\item One\n\\item\n\\end{itemize}\n\nText.\n\\end{document}\n";
  expect(after(list, 3)).toBe("\\begin{document}\n\\begin{itemize}\n\\item One\n\\end{itemize}\n\n|\n\nText.\n\\end{document}\n");
  // An only item takes its list with it; an item in the middle of a list only goes.
  expect(after("\\begin{document}\nA.\n\n\\begin{itemize}\n\\item\n\\end{itemize}\n\\end{document}\n", 3)).toBe(
    "\\begin{document}\nA.\n\n|\n\\end{document}\n"
  );
  expect(leave(list.replace("\\item\n", "\\item\n\\item Two\n"), split(list.replace("\\item\n", "\\item\n\\item Two\n")), 3)).toBe(null);
  expect([headingOf("\\section{A}"), headingOf("\\subsection*{B}"), headingOf("\\chapter{C}"), headingOf("Text")]).toEqual([2, 3, 1, 0]);
  expect(title("\\title{Quantum \\emph{Field} Notes\\thanks{To all.}}\n\\begin{document}")).toBe("Quantum Field Notes");
  expect(title("% \\title{No}\n\\begin{document}")).toBe("");
  expect(title("\\title{A Paper with \\LaTeX{} and \\TeX}")).toBe("A Paper with LaTeX and TeX");
});

test("the LaTeX template is a page, a source file and what the picker shows; it links Erga's shared parts only", () => {
  const dir = new URL("../templates/latex/", import.meta.url);
  expect(readdirSync(dir).sort()).toEqual(["index.html", "main.tex", "template.json"]);
  const html = readFileSync(new URL("index.html", dir), "utf8");
  const links = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  expect(links).toEqual(["/erga/erga.css", "/erga/latex/engine.js", "/erga/typeset.js"]);
  expect(html).toContain('<main data-typeset="main.tex" data-erga-noedit></main>');
  // Each engine file that engine.js asks for is in the folder, and no file is too large for a static file.
  const shared = new URL("../templates/shared/latex/", import.meta.url);
  const list = JSON.parse(readFileSync(new URL("latex.json", shared), "utf8")) as {
    bytes: Record<string, number>;
    index: Record<string, string>;
  };
  const files = readdirSync(shared);
  for (const [name, bytes] of Object.entries(list.bytes)) {
    expect(files).toContain(`${name}.bin`);
    expect(readFileSync(new URL(`${name}.bin`, shared)).length).toBe(bytes);
    expect(bytes).toBeLessThan(25 * 1024 * 1024);
  }
  for (const name of ["pdftex", "pdftex-worker", "pdfjs", "pdfjs-worker", "core"]) expect(list.bytes[name]).toBeGreaterThan(0);
  expect(new Set(Object.values(list.index)).size).toBe(Object.keys(list.bytes).length - 5);
  // The source is a whole LaTeX file with its body's blocks.
  const tex = readFileSync(new URL("main.tex", dir), "utf8");
  expect(split(tex).filter((b) => !b.rule).length).toBeGreaterThan(1);
  expect(title(tex)).not.toBe("");
});
