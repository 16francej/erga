// canvas/local.js: the canvas on a plain server, where no editor comes with the page (canvas.js loads it there).
// The canvas makes its own edits (the page's api.js, the same ones that Erga makes), keeps the drawing in this
// browser (localStorage), and gives the page as a file to put back on the server. An image goes into the page itself
// (a data: address), made smaller if it is large.

import { applyOps, downloadHtml, hashText, loadApi, storeGet, storeSet } from "../local.js";

/** The page's own edits: the module that its <meta name="erga-api"> names, beside the page. */
const edits = () => loadApi({ errorMessage: "This page's own edits (api.js) did not load: put the file beside the page." });

const KEY = `canvas:${location.pathname.replace(/index\.html$/, "")}`;

export default function local(C) {
  const base = hashText(C.root.innerHTML),
    blank = !C.root.children.length;
  let said = null;
  const store = (name, value) => (value === undefined ? storeGet(name) : storeSet(name, value));

  /** The canvas as the page's source has it, with each thing on a line of its own. */
  function tidy() {
    const copy = C.clean();
    for (const n of [...copy.childNodes]) if (n.nodeType == 3 && !n.data.trim()) n.remove();
    for (const k of [...copy.children]) k.before("\n  ");
    if (copy.children.length) copy.append("\n");
    return copy;
  }

  return {
    /** The drawing as this browser left it, if the page's source is still the one it was made from. */
    restore() {
      try {
        const kept = JSON.parse(store(KEY) ?? "null");
        if (kept?.base == base && typeof kept.html == "string") C.root.innerHTML = kept.html;
      } catch {
        /* nothing kept */
      }
    },
    save() {
      const ok = store(KEY, JSON.stringify({ base, html: tidy().innerHTML }));
      if (!ok && said != "full") C.say?.("This browser has no room to keep the drawing. Download a copy of the page.");
      said = ok ? null : "full";
    },
    /** Whether the pencil is on (and sets it). At first: on for a page that is empty as written, off for a drawing. */
    editing(on) {
      if (on != null) store(`${KEY}:edit`, on ? "1" : "0");
      const kept = store(`${KEY}:edit`),
        is = on ?? (kept != null ? kept == "1" : blank);
      // (With the pencil on, the edits load now, so that the first one does not wait for them. If they do not come,
      // the first edit says so. A reader's page asks for nothing.)
      if (is) edits().catch(() => {});
      return is;
    },
    /** One of the canvas's edits, made here. Answers whether it was made. */
    async call(edit, input) {
      let ops;
      try {
        ops = (await edits()).apply(C.clean().outerHTML, edit, input);
        if (!Array.isArray(ops)) throw new Error(ops?.refused ?? "the edit gave no operations");
        applyOps(ops);
      } catch (e) {
        console.warn(`canvas: the edit ${edit} was not made: ${e.message}`);
        C.say?.(e.message);
        return false;
      }
      this.save();
      return true;
    },
    /** An image file as an address to write in the page: its bytes, smaller if the file is large. */
    async image(file) {
      const url = URL.createObjectURL(file);
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        const { naturalWidth: w, naturalHeight: h } = img;
        if (!w || !h) return null;
        const k = Math.min(1, 1600 / Math.max(w, h));
        if (file.size < 300_000 && k == 1) {
          const src = await new Promise((done) => {
            const r = new FileReader();
            r.onload = () => done(r.result);
            r.onerror = () => done(null);
            r.readAsDataURL(file);
          });
          return src ? { src, width: w, height: h } : null;
        }
        const c = document.createElement("canvas");
        c.width = Math.round(w * k);
        c.height = Math.round(h * k);
        const g = c.getContext("2d");
        // A picture with see-through parts stays a PNG; any other becomes a JPEG, which is much smaller.
        g.drawImage(img, 0, 0, c.width, c.height);
        const px = g.getImageData(0, 0, c.width, c.height).data;
        let clear = false;
        for (let i = 3; i < px.length && !clear; i += 4 * 97) clear = px[i] < 250;
        return { src: clear ? c.toDataURL("image/png") : c.toDataURL("image/jpeg", 0.85), width: c.width, height: c.height };
      } catch {
        return null;
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    /** The page with the drawing in it, as a file. */
    download() {
      const page = document.implementation.createHTMLDocument("").importNode(document.documentElement, true);
      // (The classes that the canvas's scripts put on the page while it runs.)
      for (const c of [...page.classList]) if (c.startsWith("canvas-") || c == "stage-pan") page.classList.remove(c);
      if (!page.getAttribute("class")) page.removeAttribute("class");
      for (const made of page.querySelectorAll(".canvas-under, .canvas-ui, style[data-canvas]")) made.remove();
      page.querySelector(".canvas").replaceWith(tidy());
      const name = location.pathname.split("/").pop() || "index.html";
      downloadHtml(`<!doctype html>\n${page.outerHTML}\n`, name.includes(".") ? name : `${name}.html`);
    },
  };
}
