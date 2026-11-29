// canvas/editor-edits.js: the canvas's edits as its editor makes them (editor.js), in turn, each with its undo.
// Each change of a person is one call of the canvas's own edits (the page's api.js: add, change, delete), with the
// call that undoes it and the one that makes it again.
// A thing is named by its id; one that has none by its place ("@3"), and the first edit to it gives it an id.
// The steps of undo are the editor's own, of this visit: the canvas may change under them (somebody else, the agent),
// so a step that no longer has its things is dropped, with the ones beyond it.

const PREFIX = { box: "b", text: "t", image: "i", arrow: "a", other: "x" };
const POINT = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/;

/**
 * The edits of the canvas `C` (canvas.js). `host` is the editor: its selection (`sel()`, `select(refs)`), whether a
 * gesture or a label keeps it busy (`busy()`), and `paint()`.
 */
export function createEdits(C, host) {
  const kids = C.kids;
  const refOf = (el) => el.id || `@${kids().indexOf(el) + 1}`;
  const elOf = (ref) => (ref?.[0] == "@" ? kids()[ref.slice(1) - 1] : kids().find((k) => k.id == ref)) ?? null;
  const isThing = (el) => C.kind(el) != "arrow";
  const real = (el) => !el.hasAttribute("data-draft");
  const taken = () => new Set([...document.querySelectorAll("[id]")].map((e) => e.id));
  function fresh(kind, used = taken()) {
    for (let n = 1; ; n++)
      if (!used.has(PREFIX[kind] + n)) {
        used.add(PREFIX[kind] + n);
        return PREFIX[kind] + n;
      }
  }
  /** The steps of undo: each a call that undoes it, and one that makes it again. */
  const hist = [];
  let at = 0,
    clip = null,
    tail = Promise.resolve();
  /**
   * Runs `f` when the edits before it are done, so each one sees the page as the last one left it: an edit's answer
   * may come later than the next press.
   */
  const inTurn = (f) => (tail = tail.then(f, f));
  function keep(entry) {
    hist.length = at;
    hist.push(entry);
    if (hist.length > 200) hist.shift();
    at = hist.length;
  }
  /** Makes an edit, and keeps how to undo it and how to make it again. */
  async function act(call, undo, redo = call, more = {}) {
    if (!(await C.call(...call))) return false;
    keep({ undo, redo, ...more });
    return true;
  }
  /** The last step, when nothing was undone since: a new box's name becomes a part of it. */
  const last = () => (at == hist.length ? (hist[at - 1] ?? null) : null);
  /**
   * Makes an edit that is a part of the step `entry` (the name of the box that the step made): the step's undo takes
   * both back, and its redo makes the box with what `more` says (its text, its height).
   */
  async function amend(entry, call, more) {
    if (!(await C.call(...call))) return false;
    const box = entry.redo[0] == "add" && entry.redo[1].things.find((t) => t.kind == "box");
    if (box) Object.assign(box, more);
    return true;
  }
  /** Makes an "add", and answers the new things (their elements) as the page has them now; null if it was not made. */
  async function added(input) {
    const els = new Set(kids()),
      ids = new Set(
        kids()
          .map((k) => k.id)
          .filter(Boolean)
      );
    if (!(await C.call("add", input))) return null;
    return kids().filter((k) => real(k) && !els.has(k) && !(k.id && ids.has(k.id)));
  }
  /** The ids of the things a call is about. */
  const idsIn = ([edit, input]) => (edit == "delete" ? input.ids : input.things.map((t) => t.name ?? t.id).filter(Boolean));
  /** Whether the canvas still has what a call is about. */
  const possible = (call) => (call[0] == "add" ? idsIn(call).every((id) => !elOf(id)) : idsIn(call).every(elOf));
  /** One step back (-1) or forward (1). */
  async function step(by) {
    if (host.busy()) return;
    const e = by < 0 ? hist[at - 1] : hist[at];
    if (!e) return;
    const call = by < 0 ? e.undo : e.redo;
    if (!possible(call)) {
      // This step is gone, and the ones beyond it.
      if (by < 0) hist.splice(0, at), (at = 0);
      else hist.length = at;
      return host.paint();
    }
    if (call[0] == "add") {
      // (The things may come back under other ids: the step that takes them off again names those.)
      const made = await added(call[1]);
      if (!made) return;
      if (by > 0) e.undo = ["delete", { ids: made.map(refOf) }];
      host.select(made.filter(isThing).map(refOf));
    } else {
      if (!(await C.call(...call))) return;
      host.select(call[0] == "delete" ? [] : idsIn(call).filter(elOf));
    }
    at += by;
    host.paint();
  }
  /** Things' new places (or an arrow's ends) as the three calls: to make the change, to undo it, to make it again. */
  function changes(list) {
    const used = taken(),
      things = [],
      back = [],
      again = [],
      ids = new Map();
    for (const { el, was, now } of list) {
      const ref = refOf(el),
        name = el.id ? null : fresh(C.kind(el), used),
        id = name ?? ref;
      ids.set(ref, id);
      things.push({ id: ref, ...(name ? { name } : {}), ...now });
      back.push({ id, ...was });
      again.push({ id, ...now });
    }
    return { call: ["change", { things }], undo: ["change", { things: back }], redo: ["change", { things: again }], ids };
  }
  async function change(list, more) {
    if (!list.length) return false;
    const c = changes(list);
    if (!(await act(c.call, c.undo, c.redo, more))) return false;
    host.select(host.sel().map((r) => c.ids.get(r) ?? r));
    return true;
  }
  /**
   * Adds new things, and selects those that are not arrows. `name`: ids for the things without one that the new
   * arrows join ({ "@3": "b9" }). Answers the new elements; null if they were not added.
   */
  async function add(things, name) {
    const made = await added({ things, ...(name ? { name } : {}) });
    if (!made) return null;
    // (To make it again, the things that got a name have it: the arrows name them by it.)
    const again = name
      ? things.map((t) => (t.kind == "arrow" ? { ...t, from: name[t.from] ?? t.from, to: name[t.to] ?? t.to } : t))
      : things;
    keep({ undo: ["delete", { ids: made.map(refOf) }], redo: ["add", { things: again }] });
    host.select(made.filter(isThing).map(refOf));
    return made;
  }
  async function del(refs = host.sel()) {
    const els = refs.map(elOf).filter(Boolean);
    if (!els.length) return;
    // The arrows joined to them go too; all come back in their places.
    const goes = new Set(els),
      names = new Set(els.map((el) => el.id).filter(Boolean)),
      used = taken();
    for (const a of C.arrows()) if (names.has(a.dataset.from) || names.has(a.dataset.to)) goes.add(a);
    const idOf = new Map();
    const things = kids()
      .filter((k) => goes.has(k))
      .map((el) => {
        const copy = C.clean(el);
        if (!copy.id) copy.id = fresh(C.kind(el), used);
        idOf.set(el, copy.id);
        let next = el.nextElementSibling;
        while (next && (goes.has(next) || !real(next))) next = next.nextElementSibling;
        return { html: copy.outerHTML, id: copy.id, ...(next?.id ? { before: next.id } : {}) };
      });
    const ok = await act(["delete", { ids: els.map(refOf) }], ["add", { things }], ["delete", { ids: els.map((el) => idOf.get(el)) }]);
    if (ok) host.select([]);
    host.paint();
  }
  /** Copies of things (clean, out of the page) as new things, `by` px down and right: new ids, and the arrows between them. */
  function copies(clones, by) {
    const used = taken(),
      map = new Map(),
      out = [];
    for (const c of clones) {
      if (C.kind(c) == "arrow") continue;
      const id = fresh(C.kind(c), used);
      if (c.id) map.set(c.id, id);
      c.id = id;
      c.style.left = `${(parseFloat(c.style.left) || 0) + by}px`;
      c.style.top = `${(parseFloat(c.style.top) || 0) + by}px`;
      // (As the page's own edits write a style: with no ";" after its last part.)
      c.setAttribute("style", c.getAttribute("style").replace(/;\s*$/, ""));
      out.push({ html: c.outerHTML, id });
    }
    for (const c of clones) {
      if (C.kind(c) != "arrow") continue;
      const end = (v) => {
        const m = POINT.exec(v ?? "");
        return m ? `${Math.round(+m[1] + by)},${Math.round(+m[2] + by)}` : map.get(v);
      };
      const from = end(c.dataset.from),
        to = end(c.dataset.to);
      if (!from || !to) continue;
      c.id = fresh("arrow", used);
      c.dataset.from = from;
      c.dataset.to = to;
      out.push({ html: c.outerHTML, id: c.id });
    }
    return out;
  }
  /** The selection with the arrows between its things, in the page's order, as clean copies. */
  function picked() {
    const set = new Set(host.sel().map(elOf).filter(Boolean)),
      names = new Set([...set].map((el) => el.id).filter(Boolean));
    return kids()
      .filter((k) => set.has(k) || (C.kind(k) == "arrow" && names.has(k.dataset.from) && names.has(k.dataset.to)))
      .map((k) => C.clean(k));
  }
  async function duplicate() {
    const things = copies(picked(), 24);
    if (things.length) await add(things);
    host.paint();
  }
  /** Keeps the selection to paste: its things as written, and their words for the clipboard. */
  function copy() {
    const els = picked();
    if (!els.length) return false;
    clip = {
      html: els.map((c) => c.outerHTML),
      text:
        els
          .map((c) => c.textContent)
          .filter(Boolean)
          .join("\n") || " ",
      n: 0,
      t: performance.now(),
    };
    return true;
  }
  async function paste() {
    if (!clip) return;
    const t = document.createElement("template");
    t.innerHTML = clip.html.join("");
    const things = copies([...t.content.children], 24 * ++clip.n);
    if (things.length) await add(things);
    host.paint();
  }
  /** Moves the selected things a little. Presses one after another are one step of undo. */
  async function nudge(dx, dy) {
    const els = host
      .sel()
      .map(elOf)
      .filter((el) => el && isThing(el));
    if (!els.length) return;
    const list = els.map((el) => ({
      el,
      was: { x: el.offsetLeft, y: el.offsetTop },
      now: { x: el.offsetLeft + dx, y: el.offsetTop + dy },
    }));
    const last = hist[at - 1],
      mark = els.map(refOf).join(),
      now = performance.now();
    if (last?.nudge == mark && at == hist.length && now - last.t < 1200) {
      const c = changes(list);
      if (await C.call(...c.call)) (last.redo = c.redo), (last.t = now);
    } else await change(list, { nudge: mark, t: now });
  }

  return {
    refOf,
    elOf,
    isThing,
    real,
    taken,
    fresh,
    inTurn,
    act,
    last,
    amend,
    step,
    change,
    add,
    del,
    duplicate,
    copy,
    paste,
    nudge,
    /** What was copied last: its words (`text`), and whether the clipboard took them (`out`). */
    get clip() {
      return clip;
    },
    /** A thing that came by another way (an image that Erga put on the canvas after a drop) is a step of undo too. */
    took(el) {
      keep({ undo: ["delete", { ids: [el.id] }], redo: ["add", { things: [{ html: C.clean(el).outerHTML, id: el.id }] }] });
    },
    canUndo: () => at > 0,
    canRedo: () => at < hist.length,
  };
}
