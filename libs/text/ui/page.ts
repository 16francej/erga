// A document's page in the editor, with any editor on it: the page's HTML source is the model, an EditorState with its
// change sets and undo history. It runs in the page's own window (frame.ts), which the pages origin served from the
// same text (shared/page-html.ts). Every change to the source shows on the page in place (render.ts, through
// mirror.ts), or the page loads again (onReload) when a script or a structure changed that no patch can show: a change
// that the page's own edit made (ergaEditor.call: change.ts), one from elsewhere (applyExternal), an undo.
//
// A page whose text people type in has the text editor too: PageEditor (editor.ts), which is this page with the keys,
// the caret, the styles and the clipboard, and with its text blocks marked. A page with an editor of its own (it said
// so: ergaEditor.register) is this page alone: nothing in it is the text editor's, and its script edits it by its own
// edits and its files.

import type { ChangeSet, EditorSelection, EditorState } from "@codemirror/state";
import type { PageEditorConfig, Peer, TypingAgent } from "./types";
import { stepTypedSpan } from "../api/source";
import { bindDrops, dropEdit, placeAt, type DropFile, type PagePlace } from "./drop";
import {
  analyze,
  carrySrc,
  coordsAtPos,
  createCore,
  domAtPos,
  hasFocus,
  noHistory,
  notify,
  posFromDOM,
  readSelection,
  setReadOnly,
  src,
  syncDOMSelection,
  type EditorCore,
  type TextHalf,
} from "./core";
import { mapMarks, paintMarks, playTyping, rangesIn, setPeers } from "./marks";
import { applyChanges, changed, isStale, keepView, render, restoreView, teardown, topText, upToDate } from "./render";
import { currentSelection, make, redo, takePageEdits, undo } from "./change";
import { hasHistory } from "./history";
import { wholeTags } from "./mirror";

export class Page {
  readonly core: EditorCore;

  /** `text`: the text editor's half (editor.ts gives it); null on a page with an editor of its own. */
  constructor(config: PageEditorConfig, text: TextHalf | null = null) {
    this.core = createCore(config, text);
    if (config.headless) {
      const a = analyze(this.core, src(this.core));
      this.core.units = a.units;
      this.core.tree = a.tree;
    } else {
      this.render();
    }
  }

  get state(): EditorState {
    return this.core.state;
  }

  set state(next: EditorState) {
    this.core.state = next;
  }

  get lastUndoRedo(): boolean {
    return this.core.lastUndoRedo;
  }

  get readOnly(): boolean {
    return this.core.readOnly;
  }

  get stale(): boolean {
    return isStale(this.core);
  }

  get upToDate(): boolean {
    return upToDate(this.core);
  }

  render(): void {
    const ed = this.core;
    render(
      ed,
      () => {
        takePageEdits(ed);
        bindDrops(ed);
        ed.text?.bind(ed);
      },
      () => ed.text?.release(ed)
    );
  }

  /** Keeps the page as it is when a requested reload is stopped (reload-loop guard). */
  keepAsIs(): void {
    const ed = this.core;
    ed.rendering = false;
    if (ed.doc) ed.text?.release(ed);
  }

  stop(): void {
    const ed = this.core;
    if (ed.stopped) return;
    ed.stopped = true;
    for (const f of ed.cleanup.splice(0)) f();
    teardown(ed);
  }

  restoreView(view: { pos: number; top: number }): void {
    restoreView(this.core, view);
  }

  topText(): { pos: number; top: number } | null {
    return topText(this.core);
  }

  setReadOnly(on: boolean): void {
    setReadOnly(this.core, on);
  }

  readSelection(): EditorSelection | null {
    return readSelection(this.core);
  }

  /** The selection now, in the source: the DOM's, which is ahead of the model until selectionchange fires. */
  selectionNow(): { from: number; to: number } {
    const { from, to } = currentSelection(this.core);
    return { from, to };
  }

  /** DOM ranges over the page's text of source [from, to): the comments' highlights (comments.ts). */
  textRanges(from: number, to: number): Range[] {
    return this.core.doc && !this.core.rendering ? rangesIn(this.core, from, to) : [];
  }

  posFromDOM(node: Node, offset: number): number | null {
    return posFromDOM(this.core, node, offset);
  }

  domAtPos(pos: number, side = 1): { node: Node; offset: number } | null {
    return domAtPos(this.core, pos, side);
  }

  coordsAtPos(pos: number, side = 1): DOMRect | null {
    return coordsAtPos(this.core, pos, side);
  }

  setPeers(peers: Peer[]): void {
    setPeers(this.core, peers);
  }

  make(changes: { from: number; to: number; insert: string }[], userEvent = "input.page", caret?: { at: number; select: boolean }): void {
    make(this.core, changes, userEvent, caret);
  }

  undo(): boolean {
    return undo(this.core);
  }

  redo(): boolean {
    return redo(this.core);
  }

  /** Whether there is a step to undo (`redo`: to redo). */
  hasHistory(redo = false): boolean {
    return hasHistory(this.core.state, redo);
  }

  placeAt(x: number, y: number, files: DropFile[], final: boolean): PagePlace | null {
    return placeAt(this.core, x, y, files, final);
  }

  dropEdit(edit: string, input: unknown): Promise<string | null> {
    return dropEdit(this.core, edit, input);
  }

  /**
   * Applies changes made elsewhere (a collaborator, an agent, an edit on disk) on top of the current document, with no
   * highlight: an agent's new text plays as typing behind its caret (marks.ts). The caret stays where it was, and focus
   * stays wherever it is. They stay out of this editor's undo history, which is mapped over them: ⌘Z only ever undoes
   * your own edits.
   */
  applyExternal(changes: ChangeSet, agent: TypingAgent | null = null): void {
    if (changes.empty) return;
    const ed = this.core;
    // (A block put in before another stays apart from it: the other one is the element that it was.)
    changes = wholeTags(changes, src(ed));
    const tr = ed.state.update({ changes, annotations: noHistory(), userEvent: "external" });
    const oldSrc = src(ed);
    const oldUnits = ed.units;
    carrySrc(ed, changes, tr.startState.doc, tr.newDoc);
    ed.state = tr.state;
    ed.typedSpan = stepTypedSpan(ed.typedSpan, { kind: "external", changes });
    mapMarks(ed, changes);
    // (Read first: a change that replaces the block with the caret takes the focus with it, and this puts it back.)
    const hadFocus = hasFocus(ed);
    keepView(ed, () => applyChanges(ed, tr, oldUnits, oldSrc, true), changes);
    if (hadFocus) syncDOMSelection(ed, true);
    changed(ed);
    notify(ed, { docChanged: true, selectionSet: false, rendered: false, changes, remote: true });
    if (ed.staleSince == null && ed.unshown) ed.staleSince = oldSrc;
    // The view stays where the reader put it: a change off screen is not followed.
    if (agent) playTyping(ed, changes, agent);
    paintMarks(ed);
  }
}
