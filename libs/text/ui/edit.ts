// The text editor's edits: the keys through the pure Layer 1 rules (rules.ts, format.ts, markdown.ts), each one
// transaction on the source (change.ts).

import * as M from "../../../shared/manuscript";
import { EditorSelection } from "@codemirror/state";
import { blockRange, rules, type Intent, type Page, type Step } from "../api/rules";
import * as F from "../api/format";
import * as MD from "../api/markdown";
import type * as C from "../api/clipboard";
import { elOf, sameSpot, src, type EditorCore } from "./core";
import { verify } from "./render";
import { currentSelection, dispatch } from "./change";

/** The page as the editing rules know it (rules.ts): its HTML, its text blocks, and what the page says about them. */
export function page(ed: EditorCore): Page {
  return {
    src: src(ed),
    units: ed.units,
    decode: ed.decoder,
    editable: (u) => verify(ed, u),
    open: (u) => !!(elOf(ed, u)?.parentElement as HTMLDetailsElement | null)?.open,
  };
}

/** A key, through the editing rules (rules.ts); false if the editor doesn't take it. */
export function apply(ed: EditorCore, intent: Intent, sel: { anchor: number; head: number } = ed.state.selection.main): boolean {
  const step = rules(page(ed), sel, intent);
  if (step && step != "stay") take(ed, step);
  return !!step;
}

/** Whether Tab (`out`: Shift+Tab) would change the text here: for a button's state. */
export function canIndent(ed: EditorCore, out: boolean): boolean {
  const step = rules(page(ed), currentSelection(ed), { kind: "indent", out });
  return !!step && step != "stay" && step.changes.length > 0;
}

/** Makes a step of the editing rules: one transaction, one undo step as the step says. */
export function take(ed: EditorCore, step: Step): void {
  const { anchor, head } = step.selection;
  dispatch(
    ed,
    { changes: step.changes, selection: EditorSelection.single(anchor, head ?? anchor), userEvent: step.userEvent, scrollIntoView: true },
    step.undo
  );
}

function typeStored(ed: EditorCore, pos: number, text: string): boolean {
  const s = ed.stored;
  ed.stored = null;
  if (!s || s.at != pos || s.doc != ed.state.doc) return false;
  const step = F.typeWithStored(page(ed), pos, text, s.styles);
  if (!step) return false;
  take(ed, step);
  return true;
}

function typeAtLinkEdge(ed: EditorCore, pos: number, text: string, userEvent: string): boolean {
  const step = F.typeAtLinkEdge(page(ed), pos, text, userEvent);
  if (!step) return false;
  take(ed, step);
  return true;
}

export function insertText(ed: EditorCore, text: string, range: { from: number; to: number } | null, userEvent = "input.type"): boolean {
  const sel = currentSelection(ed);
  // The browser's target range is a DOM caret; if it's the same spot as the model's, the model's wins (see sameSpot).
  if (range && range.from == range.to && sameSpot(ed, EditorSelection.cursor(range.from), sel)) range = null;
  const { from, to } = blockRange(ed.units, range ? range.from : sel.from, range ? range.to : sel.to);
  const done =
    (from == to && userEvent == "input.type" && typeStored(ed, from, text)) ||
    (from == to && (userEvent == "input.type" || userEvent == "input.paste") && typeAtLinkEdge(ed, from, text, userEvent)) ||
    replaceRange(ed, from, to, text, userEvent);
  if (done && userEvent == "input.type" && /^[*_`~)]$/.test(text)) {
    const step = MD.inputRule(page(ed), ed.state.selection.main.head);
    if (step) take(ed, step);
  }
  if (done && userEvent == "input.type" && /[ \u00a0]$/.test(text)) {
    const link = MD.linkRule(page(ed), ed.state.selection.main.head, ed.typedSpan);
    if (link) take(ed, link);
    if (text == " ") {
      const block = MD.blockRule(page(ed), ed.state.selection.main.head);
      if (block) take(ed, block);
    }
  }
  return done;
}

/** Replaces [from, to) of the text with typed text (rules.ts, replace); false if it can't be replaced. */
export function replaceRange(ed: EditorCore, from: number, to: number, text: string, userEvent: string): boolean {
  return apply(ed, { kind: "type", from, to, text, userEvent });
}

/** Backspace / Delete. */
export function deleteChar(ed: EditorCore, forward: boolean): boolean {
  return apply(ed, { kind: "delete", forward }, currentSelection(ed));
}

/** Enter: split the block (Shift: a line break). Markdown rules (enterRule, linkRule) go first. */
export function enter(ed: EditorCore, shift: boolean): boolean {
  let sel = currentSelection(ed);
  if (sel.empty && !shift) {
    const rule = MD.enterRule(page(ed), sel.head);
    if (rule) {
      take(ed, rule);
      return true;
    }
  }
  if (sel.empty) {
    const link = MD.linkRule(page(ed), sel.head, ed.typedSpan, false);
    if (link) {
      take(ed, link);
      sel = ed.state.selection.main;
    }
  }
  return apply(ed, { kind: "enter", shift }, sel);
}

/** Tab and Shift+Tab (rules.ts, indent): the editor always takes the key. */
export function indentItem(ed: EditorCore, out: boolean): boolean {
  apply(ed, { kind: "indent", out }, currentSelection(ed));
  return true;
}

/** A paste of blocks, in place of the selection (rules.ts, paste). */
export function pasteBlocks(ed: EditorCore, blocks: C.Block[]): void {
  apply(ed, { kind: "paste", blocks }, currentSelection(ed));
}

export function selectAll(ed: EditorCore): boolean {
  const sel = currentSelection(ed);
  const u = M.unitAt(ed.units, sel.from);
  if (!u) return false;
  const whole = M.textStart(u) == sel.from && M.textEnd(u) == sel.to;
  const editableUnits = ed.units.filter((x) => x.runs.some((r) => r.editable && r.text));
  if (!editableUnits.length) return true;
  const range = whole
    ? EditorSelection.single(M.textStart(editableUnits[0]), M.textEnd(editableUnits[editableUnits.length - 1]))
    : EditorSelection.single(M.textStart(u), M.textEnd(u));
  dispatch(ed, { selection: range, userEvent: "select" });
  return true;
}
