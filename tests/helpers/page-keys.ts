// The page editor's keys with no browser: Page + createTextEditor in headless mode (page-runtime/room/page.ts,
// templates/shared/text/ui/editor.ts), run on a source string with no DOM. The source shows the caret as "|", and a selection
// as "[" (anchor) and "]" (head) or "]" … "[" for one made backwards.

// shared/browser/app-keys.ts checks `navigator` at import time.
const g = globalThis as Record<string, unknown>;
g.navigator ??= { platform: "MacIntel", userAgent: "bun" };

import { expect } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import type * as C from "../../contracts/page/clipboard";
import type { SlashKind } from "../../contracts/page/editor";
import { stepTypedSpan } from "../../contracts/page/source";
import { history } from "../../page-runtime/room/history";
import { Page } from "../../page-runtime/room/page";
import { createTextEditor } from "../../templates/shared/text/ui/editor";
import { pasteBlocks, type TextState } from "../../templates/shared/text/ui/edit";
import { styleKey } from "../../templates/shared/text/ui/format";
import { tableRow } from "../../templates/shared/text/ui/markdown";
import { cellStep } from "../../templates/shared/text/ui/input";
import { cut, paste } from "../../templates/shared/text/ui/clipboard";
// (The editor's globals, for the type check: page-runtime/room/frame.ts declares them.)
import type {} from "../../page-runtime/room/frame";

/** Marks the selection in `src`: "|" for a caret, else "[" at the anchor and "]" at the head. */
export function show(src: string, sel: { anchor: number; head: number }): string {
  if (sel.anchor == sel.head) return src.slice(0, sel.anchor) + "|" + src.slice(sel.anchor);
  const marks = [
    [sel.anchor, "["],
    [sel.head, "]"],
  ] as const;
  const [a, b] = [...marks].sort((x, y) => x[0] - y[0]);
  return src.slice(0, a[0]) + a[1] + src.slice(a[0], b[0]) + b[1] + src.slice(b[0]);
}

/** Reads the marks out of a marked source (see show). */
export function parse(marked: string): { src: string; anchor: number; head: number } {
  const caret = marked.indexOf("|");
  if (caret >= 0) return { src: marked.slice(0, caret) + marked.slice(caret + 1), anchor: caret, head: caret };
  const a = marked.indexOf("["),
    h = marked.indexOf("]");
  if (a < 0 || h < 0) throw new Error(`no caret in ${marked}`);
  const src = marked.replace("[", "").replace("]", "");
  return { src, anchor: a < h ? a : a - 1, head: h < a ? h : h - 1 };
}

class Keys {
  readonly page: Page;
  readonly editor: ReturnType<typeof createTextEditor>;
  readonly ts: TextState;

  constructor(marked: string) {
    const { src, anchor, head } = parse(marked);
    const state = EditorState.create({ doc: src, selection: EditorSelection.single(anchor, head), extensions: [history()] });
    let mounted!: ReturnType<typeof createTextEditor>;
    this.page = new Page({ state, headless: true }, (host) => (mounted = createTextEditor(host)));
    this.editor = mounted;
    this.ts = mounted.ts;
  }

  get state() {
    return this.page.state;
  }

  get text() {
    return show(this.page.state.doc.toString(), this.page.state.selection.main);
  }

  slashText(): string | null {
    return this.editor.slashText();
  }

  slashBlock(kind: SlashKind): number | false {
    return this.editor.slashBlock(kind);
  }

  make(changes: { from: number; to: number; insert: string }[], userEvent = "input.page", caret?: { at: number; select: boolean }): void {
    this.page.make(changes, userEvent, caret);
  }

  key(name: string): this {
    const ed = this.editor;
    const ts = this.ts;
    const run: Record<string, () => unknown> = {
      Enter: () => ed.enter(false),
      "Shift+Enter": () => ed.enter(true),
      Backspace: () => ed.deleteChar(false),
      Delete: () => ed.deleteChar(true),
      // (As the editor's keydown: Tab in a table's last cell adds a row, in another cell it goes to the next one.)
      Tab: () => tableRow(ts) || cellStep(ts, false) || ed.indentItem(false),
      "Shift+Tab": () => cellStep(ts, true) || ed.indentItem(true),
      "Mod+b": () => styleKey(ts, "strong"),
      "Mod+i": () => styleKey(ts, "em"),
      "Mod+u": () => styleKey(ts, "u"),
      "Mod+Shift+x": () => styleKey(ts, "s"),
      "Mod+e": () => styleKey(ts, "code"),
      "Mod+\\": () => ed.clearStyles(),
      Undo: () => ed.undo(),
      Redo: () => ed.redo(),
    };
    if (run[name]) run[name]();
    else for (const ch of name) ed.insertText(ch, null);
    return this;
  }

  pasteIn(blocks: C.Block[]): this {
    pasteBlocks(this.ts, blocks);
    return this;
  }

  /**
   * Puts the caret or the selection where a marked source shows it, as a click, the arrows or a drag do on a page (the
   * browser's work, which this has none of). The source must be the editor's now: a test says the source it selects in.
   */
  select(marked: string): this {
    const { src, anchor, head } = parse(marked);
    if (src != this.page.state.doc.toString()) throw new Error(`select: the source is\n${this.text}\nnot\n${marked}`);
    this.page.state = this.page.state.update({ selection: EditorSelection.single(anchor, head), userEvent: "select" }).state;
    this.page.core.typedSpan = stepTypedSpan(this.page.core.typedSpan, { kind: "select", empty: anchor == head, head });
    return this;
  }

  /** A paste of plain text, through the editor's own paste handler (templates/shared/text/ui/clipboard.ts), with an event made for it. */
  pasteText(text: string): this {
    paste(this.ts, clip({ "text/plain": text }));
    return this;
  }

  /** A cut of the selection, through the editor's own handler. (Its copy reads the page: with no page it copies nothing.) */
  cutOut(): this {
    cut(this.ts, clip({}));
    return this;
  }
}

/** A clipboard event as a browser hands it to the page, with only what the editor reads of it. */
const clip = (data: Record<string, string>) =>
  ({
    preventDefault() {},
    clipboardData: { getData: (type: string) => data[type] ?? "", setData() {}, files: [] },
  }) as unknown as ClipboardEvent;

/** An editor on a marked source (see show): press keys with `key`, paste with `pasteIn`, read the marked source with `text`. */
export const keys = (marked: string) => new Keys(marked);

/**
 * A case of more than one step, on an editor on `start`. A step is keys and the marked source after them; or a marked
 * source alone, for a click or the arrows (see select). Returns the editor.
 */
export function walk(start: string, ...steps: ([string[], string] | string)[]) {
  const ed = keys(start);
  for (const step of steps) {
    if (typeof step == "string") ed.select(step);
    else {
      for (const k of step[0]) ed.key(k);
      expect(ed.text).toBe(step[1]);
    }
  }
  return ed;
}
