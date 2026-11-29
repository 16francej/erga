// `ergaEditor`, for the page's own script (server/pages/reader.ts puts it in a document's page): whether the editor is
// on it now (`editing`, and data-erga-editing on its <html>, which the editor sets and takes off: libs/text/ui/frame.ts), with
// the event erga-editing on the window as it changes, `call(edit, input)` for one of the page's own edits (its API:
// document/api/page-api.ts, agents/document/PROMPT.md, "A page's own edits"), which waits for the editor (window.__ergaCall:
// libs/text/ui/render.ts), `cleanClone(el)` for a copy of an element without the editor's own elements or attributes,
// and `file(path)` for a text file of the document beside the page (main.typ): its live text, to edit key by key
// (libs/text/ui/file-handle.ts: { text, replace(from, to, insert), subscribe(listener) }). It answers null while the
// editor is not on the page, or for a file that the document has not as text: ask again at the event erga-editing.

type CallWindow = Window & {
  __ergaCallQueue?: [unknown, unknown, (r: unknown) => void][];
  __ergaCall?: (edit: unknown, input: unknown) => Promise<unknown>;
  ergaEditor?: {
    readonly editing: boolean;
    call(edit: string, input?: unknown): Promise<unknown>;
    cleanClone<T extends Element>(el: T): T;
    file(path: string): Promise<unknown>;
  };
  __ergaFile?: (path: string) => unknown;
};

export default function pageEditingApi(): void {
  const w = window as CallWindow;
  const q: [unknown, unknown, (r: unknown) => void][] = [];
  w.__ergaCallQueue = q;
  w.ergaEditor = Object.freeze({
    get editing() {
      return document.documentElement.hasAttribute("data-erga-editing");
    },
    call: (edit: string, input?: unknown) =>
      new Promise<unknown>((done) => {
        if (w.__ergaCall) void w.__ergaCall(edit, input ?? {}).then(done);
        else q.push([edit, input ?? {}, done]);
      }),
    file: (path: string) => Promise.resolve(w.__ergaFile?.(path) ?? null),
    cleanClone: <T extends Element>(el: T): T => {
      const copy = el.cloneNode(true) as T;
      for (const e of [copy, ...copy.querySelectorAll("*")]) {
        if (e != copy && e.localName.startsWith("erga-")) {
          e.remove();
          continue;
        }
        for (const a of [...e.attributes]) if (a.name.startsWith("data-erga") || a.name == "contenteditable") e.removeAttribute(a.name);
      }
      return copy;
    },
  });
}
