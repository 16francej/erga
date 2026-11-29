// What a new document can start from: the templates the + button offers
// (the viewer's, a published site's, the editor's and the documents page's New), and /new?template=<id>
// makes. A template is a folder of the repo, templates/<name>/: its starting files (index.html and the text files
// beside it, which the Worker reads as text), and template.json, which says what the picker shows ({id, name,
// description, order}). The build lists them (client/build.ts, templates): a new template is a new folder, and no
// code names it. templates/shared is no template: its files are the parts every Erga gives out at /erga/ (shared.ts).

import { asset } from "./assets.ts";
import { esc } from "../../shared/html.ts";
import { inlineStyle } from "./inline.ts";
import { TEMPLATES as BUILT } from "../../.build/inline-code.ts";

/** A template: what the picker shows, and the files a new document starts with. */
export interface Template {
  /** Its name in /new?template=<id>: lowercase letters, digits and dashes. Never changes once it's out (links name it). */
  id: string;
  /** What the picker calls it. */
  name: string;
  /** A line under its name. */
  description: string;
  /** The starting document: its folder's name under templates/, copied whole (text files only), whose page is its index.html. */
  files: string;
}

/** The templates, in the picker's order. The first is what /new makes when no template is named. */
export const TEMPLATES: Template[] = BUILT;

export const templateById = (id: string | null | undefined): Template | undefined => TEMPLATES.find((t) => t.id == id);


export const PLUS = `<svg viewBox="0 0 24 24" aria-hidden="true"><g transform="translate(12 12) scale(1.1538) translate(-12 -12)" stroke-width="1.3867"><path d="M12 5.5v13M5.5 12h13"/></g></svg>`;

/**
 * The + button: `cls` gives it the look of the controls it sits with (the viewer's erga-view-button, the editor's icon-btn,
 * the documents page's pill), and `label` a word beside the + (the documents page's "New").
 */
export const newDocButton = (cls: string, label = "") =>
  `<button type="button" class="${cls} erga-new-btn" aria-label="New document"${label ? "" : ` data-tip="New document"`} aria-haspopup="menu" aria-expanded="false" aria-controls="erga-new-menu">${PLUS}${esc(label)}</button>`;

/**
 * The picker, one on each page (or shadow root) whatever + buttons it has:
 * each template a link to /new?template=<id> (`href` adds what the page's
 * links keep, ?user=). /new asks someone signed out to sign in first, and
 * comes back to make it. Last, under a line, Clone, on a document's page:
 * your own copy, at `clone`.
 */
export function newDocMenu(href: (path: string) => string, clone?: string): string {
  const item = (t: Template) =>
    `<a role="menuitem" href="${esc(href(`/new?template=${encodeURIComponent(t.id)}`))}" data-template="${esc(t.id)}"><b>${esc(t.name)}</b><span>${esc(t.description)}</span></a>`;
  return `<div class="erga-new-menu" id="erga-new-menu" role="menu" aria-label="New document" data-fonts="${esc(asset("inter.css"))}" hidden><p class="erga-new-title">New document</p>${TEMPLATES.map(item).join("")}${clone ? `<hr class="erga-new-sep"><a role="menuitem" class="erga-new-clone" href="${esc(clone)}"><b>Clone</b><span>Your own copy of this document.</span></a>` : ""}</div>`;
}

/** The menu's look (client/inline/new-doc.css). */
export const NEW_DOC_STYLE = `<style>${inlineStyle("new-doc")}</style>`;
