// deck/bars.js: the bars of the deck editor (deck/editor.js), as HTML.
//
// editor.js puts them in and handles the presses: the deck's bar (a desktop, at the
// bottom), the bar of a selected box (a desktop, over the box), and a phone's one row under the slide, which is the
// deck's bar with nothing selected and the box's with a box. Pure: what is selected in, HTML out.

import { button as make, icons as icon, sep } from "../controls.js";

/** A button, as HTML: the bars are written as one string, and the editor hears their clicks by data-act. */
const button = (o) => make(o).html;

/** The three text styles, and the words for them. */
export const ROLE = { title: "Title", heading: "Heading", body: "Body" };
/** A box that a person types in (not a picture, and not a drawing marked data-erga-noedit), and its text style. */
export const isText = (el) => el.localName == "div" && !el.hasAttribute("data-erga-noedit");
export const roleOf = (el) => Object.keys(ROLE).find((r) => el.classList.contains(r)) ?? "body";
const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
/** The modifier key's name, for a tooltip. */
export const MOD = mac ? "⌘" : "Ctrl+";

/**
 * The bars' HTML. `box`: one is selected; `text`: it is a text box (then `role` and `align` are its style);
 * `typing`: the caret is in it; `undo` and `redo`: whether there is a step to take back, or to make again.
 */
export function bars({ box, text, typing, role, align, undo, redo }) {
  const history =
    button({ act: "undo", icon: icon.undo, name: `Undo  ${MOD}Z`, disabled: !undo }) +
    button({ act: "redo", icon: icon.redo, name: `Redo  ${mac ? "⇧⌘Z" : "Ctrl+Y"}`, disabled: !redo });
  const style = text
    ? button({ act: "role", label: ROLE[role], name: "Text style", menu: true }) +
      button({ act: "align", icon: icon[align], name: `Align: ${align}` })
    : "";
  const tools =
    button({ act: "dup-box", icon: icon.dup, name: `Duplicate  ${MOD}D` }) +
    button({ act: "del-box", icon: icon.trash, name: "Delete  ⌫" });
  const present = button({ act: "present", icon: icon.present, label: "Present", name: "Present", cls: "primary" });
  return {
    deck:
      button({ act: "add-slide", icon: icon.plus, label: "Slide", name: `New slide  ${mac ? "⇧⌘" : "Ctrl+Shift+"}Enter` }) +
      button({ act: "add-text", icon: icon.text, label: "Text box", name: "New text box" }) +
      sep +
      history +
      sep +
      present,
    box: `<span class="grip" data-grip title="Move" aria-hidden="true">${icon.grip}</span>` + style + (text ? sep : "") + tools,
    dock: box
      ? style +
        tools +
        '<span class="grow"></span>' +
        (text && !typing ? button({ act: "edit-text", label: "Edit text", name: "Edit text", cls: "strong" }) : "") +
        button({ act: "done", label: "Done", name: typing ? "Stop typing" : "Let go of the box", cls: typing || !text ? "strong" : "" })
      : button({ act: "add-slide", icon: icon.plus, label: "Slide", name: "New slide" }) +
        button({ act: "add-text", icon: icon.text, label: "Text", name: "New text box" }) +
        sep +
        history +
        '<span class="grow"></span>' +
        present,
  };
}

/** The items of a slide's menu in the list: slide i (from 0) of n. A phone's list is a row, and shows no keys. */
export const slideItems = (i, n, phone) => [
  { label: "Duplicate", act: "slide-dup", data: { i }, key: phone ? "" : `${MOD}D` },
  ...(i > 0 ? [{ label: phone ? "Move left" : "Move up", act: "slide-up", data: { i }, key: phone ? "" : `${MOD}↑` }] : []),
  ...(i < n - 1 ? [{ label: phone ? "Move right" : "Move down", act: "slide-down", data: { i }, key: phone ? "" : `${MOD}↓` }] : []),
  ...(n > 1 ? [{ label: "Delete", act: "slide-del", data: { i }, danger: true, key: phone ? "" : "⌫" }] : []),
];

/**
 * The look of the grey words in an empty box: the box's own type, at the size it shows (`k`: how much the slide is
 * zoomed), lined up as its text is.
 */
export function hintLook(el, k, align) {
  const c = getComputedStyle(el),
    px = (v) => (parseFloat(v) || 0) * k + "px";
  return {
    font: c.font,
    fontSize: px(c.fontSize),
    lineHeight: c.lineHeight == "normal" ? "normal" : px(c.lineHeight),
    letterSpacing: c.letterSpacing == "normal" ? "normal" : px(c.letterSpacing),
    textAlign: align,
    color: c.color,
    padding: `${px(c.paddingTop)} ${px(c.paddingRight)} ${px(c.paddingBottom)} ${px(c.paddingLeft)}`,
  };
}
