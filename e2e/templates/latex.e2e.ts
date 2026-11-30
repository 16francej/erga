// The LaTeX template: a paper that pdfTeX typesets in the browser from the file beside its page (main.tex), on the
// same typeset page as the Typst template (typst.e2e.ts has that page's own checks). In the editor a key in a block
// is an edit of that file, an agent's edit shows at once, and the PDF is a download. A reader gets the typeset paper
// with its words. And the same page runs on a plain server.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../helpers/env";
import { expect, journey, servers, test, type Page } from "../helpers/fixtures";
import { clickInPage } from "../helpers/press";
import { idOf, runTool } from "../helpers/tools";
import { editorReady, ergaScripts, inPage, newDoc, openTab, servedAsItIs } from "./templates";

const s = await servers.main();

/** In the paper's own root, `r` (templates/shared/typeset.js: a shadow root on the page's element). */
const inPaper = (expr: string) =>
  `(() => { const r = document.querySelector("[data-typeset]")?.shadowRoot; return r ? (${expr}) : null; })()`;
/** pdfTeX's page is drawn: the first part of it that has a place is a canvas (templates/shared/latex/picture.js). */
const DRAWN = (where: string) => `!!r.querySelector("${where} .tex-in canvas") && !r.querySelector(".paper.plain")`;
/** The words that lie over the reader's page. */
const WORDS = `r.querySelector(".master .tex-doc")?.textContent ?? ""`;

journey("the LaTeX template: a paper that pdfTeX typesets in the browser", () => {
  let page: Page;
  let address = "";
  const paper = <T>(expr: string) => inPage<T>(page, inPaper(expr));
  const click = (selector: string, n = 0) => clickInPage(page, page.frameLocator("#frame").locator(`[data-typeset] ${selector}`).nth(n));

  test("/new?template=latex makes a paper; in the editor a key in a block is an edit of main.tex, a new last block goes before \\end{document}, an agent's edit shows, and PDF is a download", async ({
    tab,
  }) => {
    page = tab.page;
    const made = await newDoc(s, "latex");
    address = made.address;
    const id = await idOf(address);
    const file = async () => (await fetch(`${s.root}/d/${id}/doc/main.tex`)).text();
    expect(await file()).toBe(readFileSync(join(ROOT, "templates/latex/main.tex"), "utf8"));
    await openTab(tab, `${address}?edit`, { width: 1100, height: 800 });
    await editorReady(page);
    // The page has an editor of its own, and says so (ergaEditor.register): Erga loads room sync, never its text editor.
    expect(await ergaScripts(page)).toEqual({ room: true, text: false, inline: 1 });
    await expect.poll(() => paper<boolean>(DRAWN(".blk")), { timeout: 20_000 }).toBe(true);
    await expect.poll(() => paper<string>(`r.querySelector(".bar").textContent`)).toBe("Line by lineSourceSide by sidePDF");
    // The lines that set the paper up have no place on the page. A click on a block of the text opens its source
    // under it, and a key there is an edit of the file itself.
    await click(".blk:not(.rule)", 1);
    await expect.poll(() => paper<string>(`r.querySelector(".strip .ta")?.value ?? ""`)).toMatch(/^Write in \\LaTeX/);
    await page.keyboard.type(" Now $x^2");
    await expect.poll(file).toContain("a new section. Now $x^2$\n");
    // A click under the last block makes a new one where the paper's text ends: the file keeps its last line.
    await click(".tail");
    await page.keyboard.type("Last.");
    await expect.poll(file).toMatch(/\\\]\n\nLast\.\n+\\end\{document\}\n$/);
    // An agent's edit of the file shows in the open paper, with no reload.
    expect(
      (await runTool(s.root, "edit", { document: id, path: "main.tex", edits: [{ oldText: "Untitled paper", newText: "Thesis" }] })).ok
    ).toBe(true);
    await click('.erga-choice[data-id="source"]');
    await expect.poll(() => paper<string>(`r.querySelector(".panes").dataset.mode`)).toBe("source");
    await expect.poll(async () => (await paper<string>(`r.querySelector(".code.full .ta").value`)) == (await file())).toBe(true);
    expect(await file()).toContain("\\title{Thesis}");
    // The PDF is pdfTeX's own, made in the browser, with the paper's title as its name.
    const [download] = await Promise.all([page.waitForEvent("download"), click(".erga-btn")]);
    expect(download.suggestedFilename()).toBe("Thesis.pdf");
    expect(
      readFileSync(await download.path())
        .subarray(0, 5)
        .toString()
    ).toBe("%PDF-");
  });

  test("a reader gets the typeset paper, with its words to select, and the PDF alone", async ({ tab }) => {
    await openTab(tab, address);
    await expect.poll(() => paper<boolean>(DRAWN(".master")), { timeout: 20_000 }).toBe(true);
    await expect.poll(() => paper<string>(`r.querySelector(".bar").textContent`)).toBe("PDF");
    await expect.poll(() => paper<string>(WORDS)).toContain("Thesis");
    expect(await paper<string>(WORDS)).toContain("Last.");
  });
});

journey("the LaTeX template served as it is, on a plain server", () => {
  const SITE = "https://site.example/";

  test("the page typesets its file with a pencil of its own, and keeps an edit in the browser", async ({ tab }) => {
    const page = tab.page;
    await servedAsItIs(page, s, SITE);
    const paper = <T>(expr: string) => page.evaluate(inPaper(expr)) as Promise<T>;
    await page.goto(`${SITE}latex/index.html`);
    await expect.poll(() => paper<boolean>(DRAWN(".master")), { timeout: 20_000 }).toBe(true);
    expect(await paper<string>(`r.querySelector(".bar").textContent`)).toBe("EditPDF");
    await page.locator("[data-typeset] .erga-btn").first().click();
    await page.locator("[data-typeset] .blk:not(.rule)").nth(1).click();
    await page.keyboard.type(" Kept.");
    await expect
      .poll(() =>
        page.evaluate(() => (JSON.parse(localStorage.getItem("erga-typeset:/latex/main.tex") ?? "null") as { text: string } | null)?.text)
      )
      .toContain("a new section. Kept.\n");
    // The pencil off: the reader's page is drawn again, with the new words.
    await page.keyboard.press("Escape");
    await page.locator("[data-typeset] .bar .erga-btn").last().click();
    await expect.poll(() => paper<string>(WORDS)).toContain("Kept.");
    expect(await paper<boolean>(DRAWN(".master"))).toBe(true);
  });
});
