# Erga's LaTeX engine

This folder is the LaTeX engine of Erga's LaTeX template. A page links `engine.js` before `../typeset.js`, which uses
it. Every file here is a plain file: no server runs TeX, no server finds a TeX file, and nothing comes from another
server.

## What is here

| File | What it is |
| --- | --- |
| `engine.js` | The engine as `typeset.js` uses it: it loads the files, runs pdfTeX, and gives the paged PDF. |
| `tex.js` | LaTeX as text: a file's blocks, the lines that set it for a screen, what pdfTeX's log says. Pure functions. |
| `picture.js` | The page's picture: PDF.js draws each part of pdfTeX's pages on a canvas, with the words over it. |
| `latex.json` | The size of each file below, and which pack has each TeX Live file. |
| `pdftex.bin` | pdfTeX 1.40.21 as WebAssembly: SwiftLaTeX's build, not changed. |
| `pdftex-worker.bin` | pdfTeX's JavaScript part, for a worker: SwiftLaTeX's file, with the changes that its first lines say. |
| `pdfjs.bin`, `pdfjs-worker.bin` | PDF.js 4.10.38 (`pdf.min.mjs`, `pdf.worker.min.mjs`), not changed. |
| The other `.bin` files | Packs of TeX Live 2020 files. |

Each `.bin` file is one gzip stream, which the browser unpacks. A pack is, unpacked: 4 bytes (the length of its list,
little-endian), the list as JSON (`{"files": [[name, bytes], …]}`, a name as pdfTeX asks for it: `<kind>/<file>`),
then each file's bytes in the list's order.

## The packs

`core` comes with the engine. Each other pack comes the first time pdfTeX asks for a file that it has.

| Pack | Download | What it has |
| --- | --- | --- |
| `core` | 4.0 MB | The engine's own pack: the format, article, report, book, letter, amsart and proc, the usual packages, and the Computer Modern typefaces that the usual documents use |
| `cm` | 1.0 MB | Computer Modern and the AMS typefaces at every size and shape |
| `t1` | 1.9 MB | The T1 font encoding, and text symbols (TS1) that are not upright roman: the cm-super typefaces, at one design size |
| `ps` | 0.8 MB | Times, Helvetica, Courier and Palatino: times, mathptmx, helvet, courier, palatino, mathpazo |
| `newtx` | 1.3 MB | newtxtext and newtxmath |
| `tikz` | 0.5 MB | TikZ and its libraries, tikz-cd, tcolorbox, todonotes |
| `pgfplots` | 0.4 MB | pgfplots |
| `more` | 1.2 MB | Every other package of the set, the listings languages, the symbol typefaces, and the other BibTeX styles |

Classes in the set: amsart, article, book, letter, proc, report.

Packages in `core`: abstract, afterpage, algorithm, algorithmic, algorithmicx, algpseudocode, amsbsy, amscd, amsfonts, amsgen, amsmath, amsopn, amssymb, amstext, amsthm, amsxtra, appendix, array, atbegshi, atveryend, authblk, auxhook, babel, bigintcalc, bigstrut, bitset, bm, booktabs, calc, caption, caption3, cases, cite, color, colortbl, comment, dcolumn, defpattern, diagbox, enumerate, enumitem, etexcmds, etoolbox, everysel, expl3, fancyhdr, float, footmisc, fp, fp-addons, fp-basic, fp-eqn, fp-eval, fp-exp, fp-pas, fp-random, fp-snap, fp-trigo, fp-upn, geometry, gettitlestring, graphics, graphicx, hhline, hycolor, hyperref, ifpdf, iftex, ifthen, ifvtex, indentfirst, infwarerr, inputenc, intcalc, keyval, kvdefinekeys, kvoptions, kvsetkeys, lastpage, letltxmacro, lipsum, listings, longtable, lstmisc, ltxcmds, makecell, mathtools, mhsetup, multicol, multirow, nameref, natbib, parskip, pdfescape, pdftexcmds, pict2e, placeins, ragged2e, refcount, rerunfilecheck, setspace, subcaption, tabularx, tabulary, textcomp, threeparttable, titlesec, titling, trig, uniquecounter, url, verbatim, wrapfig, xcolor, xkeyval, xparse, xspace.

Packages in `more`: adjcalc, adjustbox, algorithm2e, alltt, bbold, blindtext, bookmark, braket, cancel, changepage, cleveref, collectbox, csquotes, currfile, datetime2, dsfont, empheq, epstopdf, epstopdf-base, esint, eso-pic, eurosym, extarrows, fancybox, fancyvrb, filehook, filehook-scrlfile, filemod-expmin, framed, gensymb, gincltex, grfext, hypcap, ifmtarg, ifoddpage, import, l3keys2e, latexsym, lscape, lstlang1, lstlang2, lstlang3, marvosym, mathrsfs, mdframed, microtype, moreverb, nccmath, needspace, nicefrac, paralist, pdflscape, pdfpages, physics, pifont, relsize, rotating, scrbase, scrextend, scrkbase, scrlfile, siunitx, soul, standalone, stmaryrd, subfig, subfiles, suffix, svn-prov, titletoc, tocbibind, tocloft, tracklang, translator, trimclip, ulem, units, upgreek, varioref, varwidth, wasysym, xifthen, xr, xstring, zref, zref-abspage, zref-base.

BibTeX styles: IEEEtran, abbrv, abbrvnat, acm, alpha, amsalpha, amsplain, apalike, ieeetr, plain, plainnat, siam, unsrt, unsrtnat.

A package that is in no pack gives the message "The package … is not in this LaTeX's set".

## What is different from TeX Live

1. The files are from TeX Live 2020 (LaTeX2e 2020-02-02), as SwiftLaTeX's format needs.
2. T1 text and the text symbols of `textcomp` use the cm-super typefaces at one design size (10pt), scaled. TeX Live
   has a design for each size, and those files are large. `fontenc.sty`, `t1cmss.fd`, `t1cmtt.fd`, `ts1cmss.fd` and
   `ts1cmtt.fd` here do this, and `tex.js` adds one line for the text symbols.
3. `lmodern.sty` here changes nothing: Computer Modern stands in for Latin Modern.
4. Every run gets one line from `tex.js` in front of `\begin{document}`: it makes the PDF say which letter each
   glyph is (`glyphtounicode`), so the text of the page and of the PDF can be found, selected and copied. It also
   holds the one design size of item 2.
5. On the screen, `tex.js` adds the screen's look in front of `\begin{document}`: one column as wide as the window,
   no page breaks, figures and tables where they are written, footnotes at the end, a long table's head one time.
   The PDF does not have that.
6. On the screen, LaTeX's 10pt type has the size of the page's 11pt.
7. pgfplots is 1.16. `pgfplots.code.tex` here takes a newer `compat` level (1.17, 1.18) as its newest, with no
   error: papers of today name those.

## Licences

- `pdftex.bin` and `pdftex-worker.bin`: SwiftLaTeX, AGPL-3.0. Source: https://github.com/SwiftLaTeX/SwiftLaTeX
  (release v20022022). The worker's changes are in the file itself, in its first lines.
- `pdfjs.bin`, `pdfjs-worker.bin`: PDF.js, Apache-2.0. Source: https://github.com/mozilla/pdf.js
- The TeX Live files keep their own licences: most are LPPL 1.3c; the Computer Modern and AMS typefaces are OFL 1.1;
  cm-super is GPL. The packs hold the files as they are, but for the five files named above.
- `engine.js`, `tex.js`, `picture.js` and this file: Erga's licence.
