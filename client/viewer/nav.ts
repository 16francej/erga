// Which of the document's pages is shown, for everyone on a document's page (server/pages/viewer.ts): the frame says
// when the page in it goes to another of the document's pages (a link followed: server/pages/reader.ts), and the
// address bar follows, without a reload: /<owner>/<slug>/<page>, ?edit kept while editing. ergaPageAddress() is the
// page's address now. And a link that leaves the document, and the document's address, which the frame's copy needs.
//
// Trap: a link in the frame opens another page with no reload, so the page shown is the meta `erga-page`, not the
// address the frame opened with. Code that loads the frame again takes the address from `ergaFrames.src()`, never a
// copy made at load.

import { decodeFromPage } from "../../contracts/page/messages";

export function mountNav(iconBase?: string): void {
  const meta = (name: string) => document.querySelector<HTMLMetaElement>('meta[name="' + name + '"]');
  const suffix = (file: string) => {
    let s = file.replace(/\.html$/i, "");
    s = s == "index" ? "" : s.replace(/\/index$/, "");
    return s ? "/" + s.split("/").map(encodeURIComponent).join("/") : "";
  };
  const tellAddress = () => {
    const addr = meta("erga-address")?.content;
    if (addr) ergaFrames.send({ type: "erga-address", address: location.origin + addr });
  };
  window.ergaPageAddress = () => meta("erga-address")!.content + (meta("erga-page") ? suffix(meta("erga-page")!.content) : "");
  // The page shown has one owner, the meta erga-page; the rest follows it here: the address, its entry in the history
  // (ergaPage: which page the entry is for, client/viewer/edit-boot.ts and client/shell/main.ts read it), and the
  // pencil's link. The editor, opening another page in place, says so here too (client/shell/main.ts, swapTo).
  window.ergaShowPage = (path) => {
    let m = meta("erga-page");
    if (!m) {
      m = document.head.appendChild(document.createElement("meta"));
      m.name = "erga-page";
      m.content = "";
    }
    if (m.content == path || (!path && !suffix(m.content))) return;
    m.content = path;
    const here = ergaPageAddress();
    history.replaceState({ ...history.state, ergaPage: path || undefined }, "", here + location.search + location.hash);
    document.querySelector(".erga-view-buttons a[aria-pressed]")?.setAttribute("href", ergaWithEdit(here, true));
  };
  // The page's head (reader.ts): the tab's title is the page's own <title>, else the document's (erga-title); its icon is
  // the page's, else Erga's (the one the page came with).
  const erga = document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.cloneNode() as HTMLLinkElement | undefined;
  // Back: the tab's hash changed by itself (typed in the address bar, Back, a link to it), so the page goes there.
  addEventListener("hashchange", () => ergaFrames.send({ type: "erga-hash", hash: location.hash }));
  // The page's script says it is up (reader.ts): it learns the document's public address, for the links in a copy.
  // (Now too, in case the page said hello before this module loaded.)
  tellAddress();
  addEventListener("message", (e) => {
    if (!ergaFrames.from(e)) return;
    const m = decodeFromPage(e.data);
    if (!m) return;
    switch (m.type) {
      case "erga-nav":
        ergaShowPage(m.path);
        return;
      case "erga-head": {
        document.documentElement.dataset.pageTitle = m.title.toLowerCase() == "untitled" ? "" : m.title;
        document.title = document.documentElement.dataset.pageTitle || meta("erga-title")?.content || document.title;
        const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
        if (m.icon) {
          if (link) {
            // Document-relative favicons go through same-origin /d/<id>/doc/ (or public path), never cross-site pages origin.
            const pages = meta("erga-pages")?.content;
            const href = iconBase && pages && m.icon.startsWith(pages) ? iconBase + m.icon.slice(pages.length) : m.icon;
            link.removeAttribute("type");
            link.href = href;
          }
        } else if (link && erga) link.replaceWith(erga.cloneNode());
        return;
      }
      case "erga-hash": {
        if (m.hash == location.hash) return;
        // As the page changed it: a new place is a new entry (reader.ts, push), so Back goes to the page's last place.
        const url = location.pathname + location.search + m.hash;
        if (m.push) history.pushState(history.state, "", url);
        else history.replaceState(history.state, "", url);
        return;
      }
      case "erga-hello":
        tellAddress();
        return;
      case "erga-go": {
        // A link that leaves the document (reader.ts): an address outside Erga always gets a new tab.
        const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
        if (activation?.isActive === false) return;
        if (m.tab == "new" || new URL(m.url).origin != location.origin) window.open(m.url, "_blank", "noopener,noreferrer");
        else location.assign(m.url);
        return;
      }
    }
  });
}
