// keys.js: what the keys do in a source box of typeset.js, beyond what the browser does itself: a bracket comes with
// its other half, Tab moves the lines in and out, and undo and redo are the file's.

import { inEmptyPair, indent, paired, typeChar } from "./text.js";

/**
 * Hears the keys of the source boxes (textarea.ta) under `root`. `pairs(ta)` gives the pairs that typing keeps in a
 * box, and `undo` and `redo` are the file's own. Answers:
 *   put1(ta, ch)                  one character into a box, as a key types it (a phone's row of keys)
 *   retext(ta, text, from, to)    a box's text after a key that a script handles itself
 *   own                           whether the change now is such a script's: a step of its own for undo
 */
export function boxKeys(root, { pairs, undo, redo }) {
  const keys = { own: false, put1, retext };
  function put1(ta, ch) {
    const a = ta.selectionStart,
      r = a == ta.selectionEnd ? typeChar(ta.value, a, ch, pairs(ta)) : null;
    if (!r) ta.setRangeText(ch, a, ta.selectionEnd, "end");
    else if (r.src != ta.value) ta.setRangeText(r.src.slice(a, a + r.src.length - ta.value.length), a, a, "end");
    if (r) ta.setSelectionRange(r.sel, r.sel);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function retext(ta, text, from, to = from) {
    ta.value = text;
    ta.setSelectionRange(from, to);
    keys.own = true;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    keys.own = false;
  }
  root.addEventListener("beforeinput", (e) => {
    const ta = e.target;
    if (!ta.classList?.contains("ta")) return;
    // Undo and redo are the file's (the menu's and a phone's, too): a box's own history knows one box only.
    if (e.inputType == "historyUndo" || e.inputType == "historyRedo") {
      e.preventDefault();
      return e.inputType == "historyUndo" ? undo() : redo();
    }
    if (e.inputType != "insertText" || e.isComposing || e.data?.length != 1 || ta.selectionStart != ta.selectionEnd) return;
    if (!paired(e.data, pairs(ta))) return;
    e.preventDefault();
    put1(ta, e.data);
  });
  root.addEventListener(
    "keydown",
    (e) => {
      const ta = e.target;
      if (!ta.classList?.contains("ta") || e.isComposing) return;
      const a = ta.selectionStart,
        z = ta.selectionEnd,
        mod = e.metaKey || e.ctrlKey;
      if (mod && !e.altKey && e.key.toLowerCase() == "z") {
        e.preventDefault();
        return e.shiftKey ? redo() : undo();
      }
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() == "y") {
        e.preventDefault();
        return redo();
      }
      // Backspace between the two halves of an empty pair takes both.
      if (e.key == "Backspace" && !mod && a == z && inEmptyPair(ta.value, a, pairs(ta))) {
        e.preventDefault();
        return retext(ta, ta.value.slice(0, a - 1) + ta.value.slice(a + 1), a - 1);
      }
      // Tab moves the lines in and out. (Esc first, to leave the box with Tab.)
      if (e.key == "Tab" && !mod && !e.altKey) {
        e.preventDefault();
        const r = indent(ta.value, a, z, e.shiftKey);
        return retext(ta, r.src, r.from, r.to);
      }
    },
    true
  );
  return keys;
}
