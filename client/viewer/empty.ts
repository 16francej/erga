// A document with no page of its own, for someone who may edit (server/pages/viewer.ts, emptyState): the ways to get
// one, in the page's place. Restore: the newest version that has the page (the operation versions says which have it),
// named on the button and in the line under it. With no page left in the document, the whole version comes back; else
// that page alone, and the other pages stay as they are. Version history: the editor's settings, which hold the
// versions (viewing, into the editor first). New page: a blank page in its place. The tab loads again when one of them
// worked, and when a change of someone else's brought or took a page (the document's watcher socket,
// document/api/view.ts): the server then says what the document has.

import { runTool } from "../common/tools";
import { liveSocket } from "../live/socket";
import { clock, type Version, type Versions } from "../pages/versions";
import { DELETED_NOTE } from "../../shared/room-socket";

/** `index`: the file of the document's own page; `pages`: the document has other pages. */
export interface Empty {
  index: string;
  pages: boolean;
}

export function mountEmpty(docId: string, o: Empty): void {
  const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
  const restore = button("ee-restore"),
    fresh = button("ee-new"),
    note = document.getElementById("ee-note")!;
  const say = (text: string, error = false) => {
    note.textContent = text;
    note.classList.toggle("error", error);
  };
  /** The newest version that has the document's page: the versions, a hundred at a time, back to the first. */
  async function find(): Promise<Version | null> {
    for (let before: string | undefined; ; ) {
      const { versions } = await runTool<Versions>("versions", { document: docId, limit: 100, ...(before ? { before } : {}) });
      const v = versions.find((v) => v.page),
        last = versions.at(-1);
      if (v || !last || last.n <= 1) return v ?? null;
      before = last.id;
    }
  }
  let found: Version | null = null;
  void find().then(
    (v) => {
      found = v;
      if (!v) return say(o.pages ? "No earlier version has this page." : "No earlier version has pages.");
      restore.textContent = o.pages ? `Restore ${o.index} from version ${v.n}` : `Restore version ${v.n}`;
      restore.hidden = false;
      const by = v.authors.length ? `, by ${v.authors.join(", ")}` : "";
      say(
        `Version ${v.n} is the last one with ${o.pages ? "this page" : "pages"}: ${v.description ?? "no description"}, ${clock(v.at)}${by}.`
      );
    },
    (e: Error) => say(`Couldn't read the versions: ${e.message}`, true)
  );
  /** One of the ways: the tab loads again when it worked; else its error, here. */
  async function act(b: HTMLButtonElement, doing: string, failed: string, run: () => Promise<unknown>) {
    b.disabled = true;
    say(doing);
    try {
      await run();
      location.reload();
    } catch (e) {
      b.disabled = false;
      say(`${failed}: ${(e as Error).message}`, true);
    }
  }
  restore.addEventListener("click", () => {
    const v = found;
    if (v)
      void act(restore, `Restoring version ${v.n}…`, `Couldn't restore version ${v.n}`, () =>
        runTool("restore_version", { document: docId, version: v.id, ...(o.pages ? { path: o.index } : {}) })
      );
  });
  fresh.addEventListener(
    "click",
    () => void act(fresh, "Making a page…", "Couldn't make a page", () => runTool("new", { document: docId, path: o.index }))
  );
  // The versions are in the editor's settings, behind its gear (client/shell/chrome.ts): the gear's own click, once the
  // editor is up and its actions are in their places.
  button("ee-history").addEventListener("click", async () => {
    const up = () => !!window.ergaPage && !!document.getElementById("edit-group")?.classList.contains("settled");
    if (!document.body.classList.contains("erga-editing")) document.querySelector<HTMLElement>(".erga-edit-button")?.click();
    if (!up())
      await new Promise<void>((done) => {
        const seen = new MutationObserver(() => {
          if (!up()) return;
          seen.disconnect();
          done();
        });
        seen.observe(document.body, { attributes: true, attributeFilter: ["class"], subtree: true });
      });
    if (document.getElementById("doc-settings")?.hidden !== false) document.getElementById("btn-settings")?.click();
  });
  // A change of someone else's (their agent's restore, say) that brings or takes a page: the server says what there is now.
  const ver = document.querySelector<HTMLMetaElement>('meta[name="erga-ver"]')?.content;
  if (ver)
    liveSocket({
      name: "view",
      path: `/d/${docId}/api/room?watch=view`,
      rules: { final: { 4404: "deleted", 4403: "unshared" } },
      ping: true,
      ended: (why) => (why == "deleted" ? DELETED_NOTE : "This document is no longer shared with you."),
      message(e) {
        if (typeof e.data != "string") return;
        try {
          const m = JSON.parse(e.data) as { type?: string; ver?: string; paths?: unknown };
          if (m.type != "view" || !m.ver || m.ver == ver) return;
          if (!Array.isArray(m.paths) || m.paths.some((p) => /\.html$/i.test(String(p)))) location.reload();
        } catch {
          /* not ours */
        }
      },
    }).start();
}
