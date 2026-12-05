// Pure executable toy model of Erga's Document Host / Room (System 3).
// Zero IO, zero production runtime imports (`import type` only).

import type { Role } from "../../../document/model/access.ts";
import type { Expiry, ExpiryEffect, ExpiryEvent } from "../../../document/life/expiry.ts";
import type { Commit, Look, PathState, WriteEvent, Writes } from "../../../document/room/writes.ts";

export interface ToyAuthor {
  readonly user: string;
  readonly name: string;
  readonly kind: "person" | "agent" | "disk";
}
export interface ToyPerm {
  readonly login: string;
  readonly role: Role;
}

const TEXT_RE = /\.(html?|md|markdown|css|js|mjs|cjs|ts|json|svg|txt|xml|csv|ya?ml|toml|typ|tex)$/i;

// 1. Room session, sync & attribution
export class ToyRoom {
  readonly files = new Map<string, string>();
  readonly stored = new Map<string, string>();
  readonly authors = new Map<number, ToyAuthor>();
  readonly awareness = new Map<number, { user?: ToyAuthor; cursor?: string }>();
  readonly tabs = new Map<string, { author: ToyAuthor; readOnly: boolean; canEdit: () => boolean; clients: Set<number> }>();
  private dirty = new Set<string>();

  constructor(
    initial: Record<string, string>,
    readonly epoch = "toy-epoch-1"
  ) {
    for (const [p, t] of Object.entries(initial)) {
      this.files.set(p, t);
      this.stored.set(p, t);
    }
  }
  get saved(): boolean {
    return this.dirty.size === 0;
  }
  etagOf(path: string): string | null {
    const t = this.stored.get(path);
    return t == null ? null : `toy:${t.length}:${t}`;
  }
  connect(id: string, author: ToyAuthor, canEdit: () => boolean, opts: { epoch?: string | null; readOnly?: boolean } = {}): boolean {
    if (opts.epoch && opts.epoch !== this.epoch) return false;
    this.tabs.set(id, { author, readOnly: !!opts.readOnly, canEdit, clients: new Set() });
    return true;
  }
  leave(id: string): void {
    const tab = this.tabs.get(id);
    if (!tab) return;
    for (const c of tab.clients) this.awareness.delete(c);
    this.tabs.delete(id);
  }
  tabEdit(id: string, clientId: number, path: string, op: { kind: "append" | "prepend"; text: string }): boolean {
    const tab = this.tabs.get(id);
    const cur = tab && !tab.readOnly && tab.canEdit() ? this.files.get(path) : undefined;
    if (!tab || cur == null) return false;
    this.files.set(path, op.kind === "append" ? cur + op.text : op.text + cur);
    this.dirty.add(path);
    this.authors.set(clientId, tab.author);
    return true;
  }
  tabAwareness(id: string, clientId: number, state: { user?: ToyAuthor | null; cursor?: string }): boolean {
    const tab = this.tabs.get(id);
    if (!tab) return false;
    const shown = tab.clients.has(clientId) ? undefined : this.awareness.get(clientId)?.user;
    if (shown && (shown.user !== tab.author.user || shown.kind !== tab.author.kind)) return false;
    tab.clients.add(clientId);
    this.awareness.set(clientId, {
      ...(state.user != null ? { user: tab.author } : {}),
      ...(state.cursor ? { cursor: state.cursor } : {}),
    });
    return true;
  }
  serverAs(canEdit: boolean, path: string, text: string): boolean {
    if (!canEdit) return false;
    this.files.set(path, text);
    this.dirty.add(path);
    return true;
  }
  push(path: string, text: string, ifMatch: string | null, canEdit: boolean) {
    if (!canEdit) return { ok: false as const, reason: "view" as const, etag: null };
    if (!TEXT_RE.test(path)) return { ok: false as const, reason: "binary" as const, etag: null };
    const current = this.etagOf(path);
    if (ifMatch != null && ifMatch !== current) return { ok: false as const, reason: "stale" as const, etag: current };
    const base = this.stored.get(path),
      cur = this.files.get(path);
    const merged = cur != null && base != null && cur !== base ? (text === base ? cur : `${text}|${cur}`) : text;
    this.files.set(path, merged);
    this.stored.set(path, merged);
    this.dirty.delete(path);
    return { ok: true as const, etag: this.etagOf(path)! };
  }
  flush(): void {
    for (const p of this.dirty) this.files.has(p) ? this.stored.set(p, this.files.get(p)!) : this.stored.delete(p);
    this.dirty.clear();
  }
}

// 2. Permissions & share revocation
export class ToyPermissions {
  private cache: { list: ToyPerm[]; at: number } | null | undefined = undefined;
  private diskPerms: { list: ToyPerm[]; at: number } | null = null;
  private diskShares = 0;
  private memShares: number | undefined = undefined;
  permsReads = 0;
  docExists = true;
  constructor(
    public docOwner: string,
    public dirList: ToyPerm[]
  ) {}
  forget(): void {
    this.cache = this.memShares = undefined;
  }
  shares(): number {
    return (this.memShares ??= this.diskShares);
  }
  private loadCache() {
    if (this.cache === undefined) {
      this.permsReads++;
      this.cache = this.diskPerms ? { list: [...this.diskPerms.list], at: this.diskPerms.at } : null;
    }
    return this.cache;
  }
  setPermissions(list: readonly ToyPerm[], at: number): void {
    const cur = this.loadCache();
    if (cur && cur.at > at) return;
    const ended = cur?.list.some((had) => !list.some((p) => p.login === had.login)) ?? false;
    this.cache = { list: list.map((p) => ({ login: p.login, role: p.role })), at };
    this.diskPerms = { list: [...this.cache.list], at };
    if (ended) this.diskShares = this.memShares = this.shares() + 1;
  }
  private effectiveList(now: number): ToyPerm[] {
    const kept = this.loadCache();
    if (kept && now - kept.at < 300_000) return kept.list;
    const fresh = this.dirList.map((p) => ({ ...p }));
    if (fresh.length) this.setPermissions(fresh, now);
    return kept ? kept.list : fresh;
  }
  roleOf(login: string, now: number): Role | null {
    if (!this.docExists) return null;
    const list = this.effectiveList(now);
    return (
      list.find((p) => p.login === login)?.role ?? list.find((p) => p.login === "*")?.role ?? (login === this.docOwner ? "owner" : null)
    );
  }
  owner(now: number): string | null {
    return this.docExists ? (this.effectiveList(now).find((p) => p.role === "owner")?.login ?? this.docOwner) : null;
  }
  authorizePass(method: string, pathname: string, upgrade: boolean, sharesHeader: string | null): number {
    return (method === "GET" || method === "HEAD") && pathname.startsWith("/doc/") && !upgrade && Number(sharesHeader) === this.shares()
      ? 200
      : 403;
  }
  authorizeUser(login: string | null, now: number): { status: number; access: "edit" | "view" | null } {
    if (!login) return { status: 401, access: null };
    if (!this.docExists) return { status: 404, access: null };
    const r = this.roleOf(login, now);
    const access = r === "owner" || r === "editor" ? "edit" : r === "commenter" || r === "viewer" ? "view" : null;
    return access ? { status: 200, access } : { status: 403, access: null };
  }
}

// 3. Dirty-file write scheduler & document expiry
export function toyNextWrites(w: Writes, e: WriteEvent): { writes: Writes; commit?: Commit } {
  const paths = new Map<string, PathState>(w.paths);
  if (e.on === "edited") {
    for (const p of e.paths) if (paths.get(p) !== "waiting") paths.set(p, "edited");
    return { writes: { ...w, paths } };
  }
  if (e.on === "waiting") {
    for (const p of e.paths) paths.set(p, "waiting");
    return { writes: { ...w, paths, since: paths.size ? 1 : w.since } };
  }
  if (e.on === "removed") return { writes: { ...w, paths: paths.set(e.path, "removed") } };
  if (e.on === "stored") return { writes: { ...w, paths: (paths.delete(e.path), paths) } };
  if (e.on === "committed") return { writes: { ...w, failures: 0 } };
  if (e.on === "failed") {
    for (const p of e.commit.write) if (!paths.has(p)) paths.set(p, "waiting");
    for (const p of e.commit.remove) if (!paths.has(p)) paths.set(p, "removed");
    return { writes: { paths, since: w.since, failures: w.failures + 1 } };
  }
  const vals = [...w.paths.values()];
  const since = vals.includes("edited") && !vals.includes("waiting") ? e.now : w.since;
  const due = e.all || e.now - since >= e.fileDelay;
  const commit: Commit = { write: [], remove: [], later: [] };
  paths.clear();
  for (const [p, st] of w.paths) {
    const look: Look = st === "removed" ? "gone" : e.look(p);
    if (look === "gone") commit.remove.push(p);
    else if (look === "text") {
      if (due) commit.write.push(p);
      else commit.later.push(p), paths.set(p, "waiting");
    }
  }
  return { writes: { ...w, paths, since: commit.later.length ? since : 0 }, commit };
}

export const toyRetryIn = (w: Writes, writeDelay: number): number =>
  w.failures ? Math.min(writeDelay * 2 ** w.failures, 60_000) : writeDelay;

export const toyExpiryOf = (info: { scratch?: true; modified?: number; disk?: unknown }): Expiry =>
  info.disk ? "kept" : info.scratch ? "scratch" : info.modified ? "kept" : "unedited";

export function toyExpiryStep(state: Expiry, event: ExpiryEvent): { state: Expiry; effects: ExpiryEffect[] } {
  if (state === "deleted") return { state, effects: [] };
  if (event.type === "edit") return state === "unedited" ? { state: "kept", effects: [{ type: "deleteAlarm" }] } : { state, effects: [] };
  if (event.type === "save")
    return state === "scratch"
      ? { state: "kept", effects: [{ type: "deleteAlarm" }, { type: "saved" }] }
      : { state, effects: state === "kept" ? [{ type: "saved" }] : [] };
  if (event.type === "delete") return { state: "deleted", effects: [{ type: "destroy", why: "deleted by its owner" }] };
  if (state === "kept") return { state, effects: [] };
  if (event.setting == null) return { state, effects: [{ type: "neverExpires" }] };
  if (state === "scratch") return { state: "deleted", effects: [{ type: "destroy", why: "scratch, not saved" }] };
  return event.tabs > 0 || event.busy > 0
    ? { state, effects: [{ type: "alarmAt", at: event.now + 3_600_000 }] }
    : { state: "deleted", effects: [{ type: "destroy", why: "never edited" }] };
}
