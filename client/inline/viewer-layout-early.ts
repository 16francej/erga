// The agent's layout as this browser keeps it, put on the page as its body starts (viewing, for someone with an agent:
// server/pages/viewer.ts; opened with ?edit, viewer-editing-body.ts), so the first frame already has the document where
// it stays: the agent open or not on this document (client/common/agent-panel.ts, panelOpen), its side and width
// (client/agent/layout.ts), and the document's zoom (client/viewer/zoom.ts), which the frame takes
// (client/inline/viewer-band.css, html.erga-zoomed).

import { layoutVars, load, NARROW, sideOf, windowView } from "../agent/layout";
import { pageDoc, panelOpen } from "../common/agent-panel";
import { clampZoom } from "../../shared/browser/zoom";

export default function viewerLayoutEarly(): void {
  try {
    const root = document.documentElement,
      body = document.body;
    const layout = load(localStorage);
    const view = windowView();
    const narrow = view.width < NARROW;
    const hasAgent = typeof window != "undefined" && !!window.ergaAgent;
    // (On a phone the agent starts closed: open, it covers the page. On resize after load, keep the user's open state.)
    const open = hasAgent ? window.ergaAgent!.open() : panelOpen(pageDoc()) && !narrow;
    const vars = layoutVars(layout, view, { agent: open });
    for (const k in vars) root.style.setProperty(k, `${Math.round(vars[k])}px`);
    body.classList.toggle("agent-open", open);
    body.classList.toggle("agent-right", sideOf(layout.order, "agent") == "right");
    body.classList.toggle("layout-narrow", narrow);
  } catch {}
  if (typeof window == "undefined" || !window.ergaAgent)
    try {
      // (Within the zoom's limits, whatever the browser kept — first paint only, never clobber live zoom on resize.)
      const z = clampZoom(
        Number(localStorage.getItem("erga:zoom:v1:" + document.querySelector<HTMLMetaElement>('meta[name="erga-doc"]')!.content) || 1)
      );
      if (z != 1) {
        const narrow = (document.documentElement.clientWidth || innerWidth) < NARROW;
        document.documentElement.style.setProperty("--erga-zoom", String(z));
        // (Editing on wide screens keeps its 100% width; narrow phones reflow to fill screen width: shared/browser/zoom.ts.)
        const keepWidth = document.body.classList.contains("erga-editing") && !narrow;
        document.documentElement.style.setProperty("--erga-lay-w", keepWidth ? "1" : String(z));
        if (keepWidth) document.documentElement.style.setProperty("--erga-x", `${((1 - z) / 2) * 100}%`);
        document.documentElement.style.setProperty("--erga-lay-h", String(z));
        document.documentElement.classList.add("erga-zoomed");
      }
    } catch {}
}
