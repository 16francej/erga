// The text editor on a document's page: the page itself is the editing surface. It is the page with its source
// (page.ts) and the keys, the caret, the styles and the clipboard on it. The page's text is found by the deterministic
// analysis in manuscript.ts, which gives every text node a source range.
//
// One editing host: the page's <body> is contenteditable, and everything that is not editable text (widgets, pictures,
// scripts' parts, data-erga-noedit regions) is marked as a contenteditable="false" island so the browser moves the
// caret and selection naturally across blocks while buttons, links and widgets work as usual. Every input event in
// manuscript is cancelled and turned into a transaction on the source; the DOM is then patched in place (text runs
// directly, smallest enclosing region via mirror.ts, or a full reload via onReload when a script or unpatchable
// structure changed). IME composition is the one case where the browser edits the DOM first; the text is read back
// into the model when it ends.
//
// PageEditor is one flat class over the page's EditorCore state bag (core.ts), delegating to plain module functions in
// libs/text/ui/: core.ts (state and DOM/source positions), edit.ts (the keys, through the rules), format.ts (styles and
// links), markdown.ts (slash menu and table-row adapter), clipboard.ts (paste, cut, copy), and input.ts (DOM events,
// held input). The pure editing, formatting, list, block and Markdown rules live in Layer 1 (libs/text/api/).
//
// Trap: the page's own half (page.ts and what it imports) loads on every page that is edited; this half loads only
// where people type in the text (text.ts). Nothing that room sync loads first may import this file, or a file that
// only the text editor needs (tests/browser-imports.test.ts refuses it).

import type { HeldInput, LinkEdit, LinkInfo, PageEditorConfig, PageUpdate, Peer, TypingAgent } from "./types";
import type { InlineStyle } from "../api/source";
import type { BlockType } from "../api/block-type";
import { focus, hasFocus, leaveText, syncDOMSelection, type TextHalf } from "./core";
import { Page } from "./page";
import { canIndent, deleteChar, enter, indentItem, insertText, replaceRange } from "./edit";
import {
  blockType,
  clearStyles,
  hasStyle,
  linkAt,
  selectedText,
  selectionRect,
  setBlockType,
  setLink,
  styleBlocker,
  styleKey,
  styleOn,
  styleStop,
  toggleStyle,
} from "./format";
import { slashBlock, slashText } from "./markdown";
import { bind, handOver, insertFiles, release, takeHeld, textDrop } from "./input";

export type { HeldInput, InlineStyle, LinkEdit, LinkInfo, PageEditorConfig, PageUpdate, Peer, TypingAgent };

/** The text editor's half, as the page takes it (core.ts). */
const TEXT: TextHalf = { bind, release, dropAt: textDrop };

export class PageEditor extends Page {
  constructor(config: PageEditorConfig) {
    super(config, TEXT);
  }

  get hasFocus(): boolean {
    return hasFocus(this.core);
  }

  get composing(): boolean {
    return this.core.composing;
  }

  focus(): void {
    focus(this.core);
  }

  leaveText(): void {
    leaveText(this.core);
  }

  syncDOMSelection(force = false): void {
    syncDOMSelection(this.core, force);
  }

  insertText(text: string, range: { from: number; to: number } | null, userEvent = "input.type"): boolean {
    return insertText(this.core, text, range, userEvent);
  }

  replaceRange(from: number, to: number, text: string, userEvent: string): boolean {
    return replaceRange(this.core, from, to, text, userEvent);
  }

  deleteChar(forward: boolean): boolean {
    return deleteChar(this.core, forward);
  }

  enter(shift: boolean): boolean {
    return enter(this.core, shift);
  }

  indentItem(out: boolean): boolean {
    return indentItem(this.core, out);
  }

  styleBlocker(): string | null {
    return styleBlocker(this.core);
  }

  hasStyle(style: InlineStyle): boolean {
    return hasStyle(this.core, style);
  }

  toggleStyle(style: InlineStyle): string | null {
    return toggleStyle(this.core, style);
  }

  /** A style's key or button: on the selection; at a caret, on the text typed next. */
  styleKey(style: InlineStyle): void {
    styleKey(this.core, style);
  }

  /** Whether the style is on: on the whole selection, or at a caret on the text typed next. */
  styleOn(style: InlineStyle): boolean {
    return styleOn(this.core, style);
  }

  /** Why the text here can't be styled (a selection's, or the text typed next at a caret); null if it can. */
  styleStop(): string | null {
    return styleStop(this.core);
  }

  /** Whether Tab (`out`: Shift+Tab) would change the text here. */
  canIndent(out: boolean): boolean {
    return canIndent(this.core, out);
  }

  clearStyles(): string | null {
    return clearStyles(this.core);
  }

  blockType(): BlockType | "mixed" | null {
    return blockType(this.core);
  }

  setBlockType(to: BlockType): string | null {
    return setBlockType(this.core, to);
  }

  linkAt(): LinkInfo | null {
    return linkAt(this.core);
  }

  setLink(edit: LinkEdit): string | null {
    return setLink(this.core, edit);
  }

  selectedText(): string {
    return selectedText(this.core);
  }

  selectionRect(): DOMRect | null {
    return selectionRect(this.core);
  }

  slashText(): string | null {
    return slashText(this.core);
  }

  slashBlock(kind: "heading" | "list" | "todo" | "quote" | "code" | "table" | "image" | "divider"): number | false {
    return slashBlock(this.core, kind);
  }

  handOver(): void {
    handOver(this.core);
  }

  takeHeld(): HeldInput[] {
    return takeHeld(this.core);
  }

  insertFiles(at: number, items: { href: string; name: string; image: boolean; width?: number; height?: number }[]): boolean {
    return insertFiles(this.core, at, items);
  }
}
