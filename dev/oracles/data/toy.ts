// Pure executable toy model for Erga Storage & Data (System 7): file/blob/journal store,
// directory slugs/history/permissions/access rules, and site redirects. Zero IO, zero runtime prod imports.

import type { Role } from "../../../document/model/access.ts";
import type { Access, Anyone, RuleKind } from "../../../server/directory/access.ts";
import type { Grant } from "../../../server/directory/model.ts";

// 1. File, Blob & Journal Store ------------------------------------------------

export const makeToyStore = () => ({
  files: new Map<string, { blob: boolean; data: string }>(),
  folders: new Set<string>(),
  blobs: new Set<string>(),
  touches: 0,
  snap: null as string | null,
  log: [] as string[],
  unwritten: [] as string[],
  orphanSnap: false,
});
export type ToyStore = ReturnType<typeof makeToyStore>;

export function toyFileStep(
  s: ToyStore,
  a:
    | { t: "write"; path: string; data: string; asBlob: boolean }
    | { t: "copy"; from: string; to: string }
    | { t: "remove" | "mkdir" | "rmdir"; path: string }
): boolean {
  if (a.t === "write") {
    if (a.asBlob) s.blobs.add(a.data);
    s.files.set(a.path, { blob: a.asBlob, data: a.data });
  } else if (a.t === "copy") {
    const src = s.files.get(a.from);
    if (!src) return false;
    s.files.set(a.to, { ...src });
  } else if (a.t === "remove") {
    if (!s.files.delete(a.path)) return false;
  } else if (a.t === "mkdir") {
    a.path.split("/").forEach((_, i, parts) => s.folders.add(parts.slice(0, i + 1).join("/")));
  } else {
    for (const p of [...s.files.keys()]) if (p.startsWith(`${a.path}/`)) s.files.delete(p);
    for (const d of [...s.folders]) if (d === a.path || d.startsWith(`${a.path}/`)) s.folders.delete(d);
  }
  s.touches++;
  return true;
}

export function toyJournalStep(s: ToyStore, kind: "commit" | "compact" | "crash", payload: string | null, unwritten?: readonly string[]) {
  if (kind === "crash") return void (s.orphanSnap = true);
  if (kind === "commit") {
    if (payload !== null) s.log.push(payload);
    s.unwritten = [...(unwritten ?? [])].sort();
  } else [s.snap, s.log] = [payload ?? "", []];
  s.orphanSnap = false;
}
export function toyJournalWants(
  s: ToyStore,
  when: "log" | "cut" | "always",
  lim: { logEntries: number; logBytes: number; cutEntries: number; cutBytes: number }
): boolean {
  if (when === "always") return true;
  if (!s.log.length) return false;
  const bytes = s.log.reduce((n, u) => n + u.length, 0);
  const snap = s.snap?.length ?? 0;
  return when === "log"
    ? s.log.length >= lim.logEntries || bytes >= Math.max(lim.logBytes, snap)
    : s.log.length >= lim.cutEntries || bytes >= Math.max(lim.cutBytes, snap / 4);
}
export const toyJournalLoad = (s: ToyStore) =>
  s.snap === null && !s.log.length && !s.unwritten.length && !s.orphanSnap
    ? null
    : { updates: [...(s.snap !== null ? [s.snap] : []), ...s.log], unwritten: [...s.unwritten] };
export function toyByteRange(header: string, size: number): { start: number; end: number } | "unsatisfiable" | null {
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) return Number(m[2]) === 0 || size === 0 ? "unsatisfiable" : { start: Math.max(0, size - Number(m[2])), end: size - 1 };
  const start = Number(m[1]);
  const end = !m[2] ? size - 1 : Math.min(Number(m[2]), size - 1);
  return start >= size || end < start ? "unsatisfiable" : { start, end };
}
export function toyServeBlob(content: string | null, method: "GET" | "HEAD", ifNoneMatch: boolean, range: string | null) {
  const size = content?.length ?? 0;
  if (ifNoneMatch) return { status: 304, body: "", contentRange: null, contentLength: null };
  const r = range ? toyByteRange(range, size) : null;
  if (r === "unsatisfiable") return { status: 416, body: "", contentRange: `bytes */${size}`, contentLength: null };
  if (content === null) return { status: 404, body: "Not found", contentRange: null, contentLength: null };
  const body = method === "HEAD" ? "" : r ? content.slice(r.start, r.end + 1) : content;
  return r
    ? { status: 206, body, contentRange: `bytes ${r.start}-${r.end}/${size}`, contentLength: r.end - r.start + 1 }
    : { status: 200, body, contentRange: null, contentLength: size };
}

// 2. Directory: Slugs, History, Access Rules & Sharing -------------------------

const RESERVED = new Set(
  "d docs documents new scratch auth setup tokens api bridge fonts doc t delete rename page.js frame.js style.css assets static settings admin login logout help about share members".split(
    " "
  )
);
const ROLE_RANK: Record<Role, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 };
const ACC_RANK: Record<Access, number> = { none: 0, read: 1, write: 2 };
const slugify = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
export const makeToyDir = () => ({
  docs: new Map<string, { id: string; owner: string; slug: string; title: string; slugSet: boolean }>(),
  history: new Map<string, string>(),
  perms: new Map<string, Map<string, Role>>(),
  users: new Map<string, { admin: boolean; access: "write" | "read" | null; groups: string[] }>(),
  rules: new Map<string, "read" | "write">(),
  anyone: "none" as Anyone,
  publicSharing: false,
});
export type ToyDir = ReturnType<typeof makeToyDir>;
export const toySharing = (d: ToyDir) => d.publicSharing && d.anyone !== "none";
export function toyAccessOf(d: ToyDir, login: string): Access {
  const u = d.users.get(login.toLowerCase());
  if (!u || u.admin) return "write";
  const all: Access[] = [
    u.access ?? "none",
    d.anyone === "read" || d.anyone === "write" ? d.anyone : "none",
    ...u.groups.map((g) => d.rules.get(g) ?? "none"),
  ];
  return all.reduce((a, b) => (ACC_RANK[a] >= ACC_RANK[b] ? a : b), "none");
}
function freeSlug(d: ToyDir, owner: string, id: string, base: string, explicit: boolean): string | null {
  const taken = new Set([...d.docs.values()].filter((x) => x.owner === owner && x.id !== id).flatMap((x) => [x.slug, x.id]));
  if (explicit) return RESERVED.has(base) || taken.has(base) ? null : base;
  if (!taken.has(base) && !RESERVED.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}
export function toyDirAdd(d: ToyDir, id: string, owner: string, title: string, slug?: string) {
  const ex = d.docs.get(id);
  if (ex) return { doc: { ...ex }, added: false };
  const s = freeSlug(d, owner, id, slugify(slug ?? title) || "untitled", false)!;
  d.history.delete(`${owner}/${s}`);
  const doc = { id, owner, slug: s, title: title.trim() || "Untitled", slugSet: slug !== undefined };
  d.docs.set(id, doc);
  d.perms.set(id, new Map([[owner, "owner"]]));
  return { doc: { ...doc }, added: true };
}
export function toyDirRename(d: ToyDir, id: string, title: string | undefined, slugIn: string | null | undefined) {
  const doc = d.docs.get(id);
  if (!doc) return null;
  const nextTitle = title !== undefined ? title.trim() || "Untitled" : doc.title;
  const explicit = typeof slugIn === "string" && slugIn.trim().length > 0;
  const raw = explicit ? slugify(slugIn) : slugIn !== undefined || !doc.slugSet ? slugify(nextTitle) || "untitled" : doc.slug;
  if (!raw || (explicit && RESERVED.has(raw))) return null;
  const slug = raw === doc.slug ? doc.slug : freeSlug(d, doc.owner, id, raw, explicit);
  if (!slug) return null;
  if (slug !== doc.slug) {
    d.history.set(`${doc.owner}/${doc.slug}`, id);
    d.history.delete(`${doc.owner}/${slug}`);
  }
  return Object.assign(doc, { title: nextTitle, slug, slugSet: explicit ? true : slugIn !== undefined ? false : doc.slugSet });
}
export function toyDirRole(d: ToyDir, who: { login: string; onlyDoc?: string } | null, id: string): Role | null {
  if (!who || (who.onlyDoc != null && who.onlyDoc !== id)) return null;
  const pm = d.perms.get(id);
  if (!pm) return null;
  const own = pm.get(who.login) ?? null;
  const any = toySharing(d) ? (pm.get("*") ?? null) : null;
  const best = own && any ? (ROLE_RANK[own] >= ROLE_RANK[any] ? own : any) : (own ?? any);
  return best && best !== "viewer" && toyAccessOf(d, who.login) !== "write" ? "viewer" : best;
}
export function toyDirShare(d: ToyDir, who: { login: string; onlyDoc?: string }, id: string, target: string, role: Grant | null): boolean {
  const doc = d.docs.get(id);
  if (!doc || toyDirRole(d, who, id) !== "owner" || target === doc.owner) return false;
  if (target === "*" && role !== null && !toySharing(d)) return false;
  if (target !== "*" && role !== null && toyAccessOf(d, target) === "none") return false;
  if (role === null) d.perms.get(id)!.delete(target);
  else d.perms.get(id)!.set(target, role);
  return true;
}
export function toyDirRemove(d: ToyDir, id: string): void {
  d.docs.delete(id);
  d.perms.delete(id);
  for (const [k, v] of [...d.history]) if (v === id) d.history.delete(k);
}
export function toyDirLocate(d: ToyDir, owner: string, seg: string): { id: string; via: "slug" | "id" | "history" } | null {
  for (const x of d.docs.values()) if (x.owner === owner && x.slug === seg) return { id: x.id, via: "slug" };
  for (const x of d.docs.values()) if (x.owner === owner && x.id === seg) return { id: x.id, via: "id" };
  const h = d.history.get(`${owner}/${seg}`);
  return h && d.docs.has(h) ? { id: h, via: "history" } : null;
}
export const toySetRule = (d: ToyDir, kind: RuleKind, value: string, access: "read" | "write" | null) =>
  access === null ? d.rules.delete(`${kind}:${value.toLowerCase()}`) : d.rules.set(`${kind}:${value.toLowerCase()}`, access);
export function toyRedirect(rules: readonly { from: string; to: string; status: number }[], path: string, search: string) {
  for (const r of rules) {
    const stem = r.from.endsWith("*") ? r.from.slice(0, -1) : null;
    if (stem !== null && !path.startsWith(stem)) continue;
    if (stem === null && path !== r.from && path !== `${r.from}/`) continue;
    const to = stem !== null ? r.to.replace(":splat", () => path.slice(stem.length)) : r.to;
    return { to: to.includes("?") ? to : to + search, status: r.status };
  }
  return null;
}
