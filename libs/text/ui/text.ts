// The text editor's half of a document's page (the build's text.js): the keys, the caret, the styles, the "/" menu and
// the clipboard, for a page whose text people type in. Room sync (page-runtime/room/frame.ts, the build's frame.js) is
// on every page that is edited, and imports this half only where the page takes typing: a page with an editor of its
// own never loads it.

export { createTextEditor } from "./editor";
export { mountControls } from "./controls";
export { mountSlash, pickImages } from "./slash";
export { drawCaret } from "./caret";
