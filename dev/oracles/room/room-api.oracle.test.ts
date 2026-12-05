// Oracles for Document API subsystems: Permissions, Upload Waits, and Uploads/Host/HTTP integration.
// Owned modules: document/api/{permissions,waits,uploads,host,http}.ts.

import * as Effect from "effect/Effect";
import { Arbitrary, Schema } from "effect";
import * as Y from "yjs";
import { DOC_HEADERS } from "../../../contracts/http/document.ts";
import { MSG_SYNC, roomMessage, writeUpdate } from "../../../contracts/room/yjs.ts";
import { DocumentHost } from "../../../document/api/host.ts";
import { failed, relativeUrl } from "../../../document/api/http.ts";
import { Permissions } from "../../../document/api/permissions.ts";
import { pendingOf, step as waitStep, waitingFor, type Waits, type Writer } from "../../../document/api/waits.ts";
import type { DocumentDeps, DocumentDirectory } from "../../../document/life/document.ts";
import type { Asker, PersonRole, Role } from "../../../document/model/access.ts";
import { files } from "../../../document/model/content.ts";
import type { Sockets, Tab, TabSocket } from "../../../document/room/participants.ts";
import { TEXT_MAX, type BlobRef } from "../../../document/store/blobs.ts";
import { KEYS } from "../../../document/store/storage.ts";
import { sha256Hex } from "../../../shared/bytes.ts";
import { MemoryBlobs, MemoryStorage } from "../../../tests/helpers/memory-store.ts";
import { defineOracle, differs, pass, type Observation, type OracleTarget } from "../index.ts";
import { ToyPermissions, toyPendingOf, toyWaitingFor, toyWaitsStep } from "./toy.ts";

const runSyncModel = <H>(target: OracleTarget<H>, plan: H): Observation[] => {
  const trace: Observation[] = [];
  target.drive(plan, (checkpoint, value) => {
    if (checkpoint !== "reach") trace.push({ checkpoint, value });
  });
  return trace;
};
const publicTrace = (trace: readonly Observation[]) => trace.filter((o) => o.checkpoint !== "reach");

function makeHostDeps(storage: MemoryStorage, blobs: MemoryBlobs): DocumentDeps {
  const row = {
    id: "doc1",
    owner: "ada",
    title: "Doc",
    slug: "doc",
    titleSet: false,
    slugSet: false,
    created: 1,
    modified: null,
    expires: null,
  };
  const directory: DocumentDirectory = {
    get: async () => row,
    rename: async (_id, patch) => ({
      doc: { ...row, ...(patch.title != null ? { title: patch.title, titleSet: true } : {}) },
    }),
    add: async () => ({ doc: row }),
    edited: async () => ({ doc: row, renamed: false }),
    setPages: async () => {},
    setExpires: async () => {},
    keep: async () => {},
    remove: async () => {},
    decide: async (who, doc, perms) =>
      who ? (perms.find((p) => p.login === who.login)?.role ?? (who.login === doc.owner ? "owner" : null)) : null,
    permissions: async () => [{ login: "ada", role: "owner" }],
    activity: { add: async () => {} },
    config: { get: async (k) => (k === "max_file_mb" ? 100 : k === "max_project_gb" ? 5 : null) },
  };
  return {
    storage,
    blobs,
    directory,
    tabs: { count: () => 0, closeAll: () => {} },
    sandbox: async () => {
      throw new Error("no sandbox");
    },
    descriptionKey: async () => "",
    sites: { forget: async () => {} },
    timing: { idleMs: 60_000, maxMs: 300_000, writeDelay: 60_000, fileDelay: 60_000 },
    background: () => {},
    log: () => {},
  };
}

// ============================================================================
// 1. Document Permissions & share revocation (`document/api/permissions.ts`)
// ============================================================================

const LOGINS = ["ada", "bo", "cal", "*"] as const;
const ROLES = ["owner", "editor", "commenter", "viewer"] as const;
const PermEntrySchema = Schema.Struct({ login: Schema.Literals(LOGINS), role: Schema.Literals(ROLES) });

const PermStepSchema = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("setPermissions"),
    list: Schema.Array(PermEntrySchema).check(Schema.isMinLength(0), Schema.isMaxLength(4)),
    atOffset: Schema.Literals([-500_000, -10_000, -5_000, 5_000, 20_000]),
  }),
  Schema.Struct({
    op: Schema.Literal("authorizeUser"),
    login: Schema.Literals(["ada", "bo", "cal", "stranger", "none", "badJson"]),
    forgedAccess: Schema.Literals(["none", "edit", "view"]),
  }),
  Schema.Struct({
    op: Schema.Literal("authorizePass"),
    method: Schema.Literals(["GET", "HEAD", "POST", "PUT"]),
    pathname: Schema.Literals(["/doc/index.html", "/api/doc", "/doc/sub/a.css"]),
    upgrade: Schema.Boolean,
    sharesDelta: Schema.Literals([-1, 0, 1, 99]),
    sharesMode: Schema.Literals(["number", "omit", "empty", "garbage"]),
  }),
  Schema.Struct({
    op: Schema.Literal("setDirList"),
    list: Schema.Array(PermEntrySchema).check(Schema.isMinLength(0), Schema.isMaxLength(4)),
  }),
  Schema.Struct({ op: Schema.Literal("toggleDoc"), exists: Schema.Boolean }),
  Schema.Struct({ op: Schema.Literal("queryOwner") }),
  Schema.Struct({ op: Schema.Literal("queryRole"), login: Schema.Literals(["ada", "bo", "cal", "stranger"]) }),
  Schema.Struct({ op: Schema.Literal("forget") }),
]);

const PermHistorySchema = Schema.Array(PermStepSchema).check(Schema.isMinLength(1), Schema.isMaxLength(16));
type PermHistory = typeof PermHistorySchema.Type;

function dedupPerms(list: readonly PersonRole[]): PersonRole[] {
  const seen = new Set<string>();
  const out: PersonRole[] = [];
  for (const p of list) {
    if (!seen.has(p.login)) {
      seen.add(p.login);
      out.push({ login: p.login, role: p.role });
    }
  }
  return out;
}

const realPermTarget: OracleTarget<PermHistory> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    const rawStorage = new MemoryStorage();
    let permsReads = 0;
    const storage: MemoryStorage = new Proxy(rawStorage, {
      get(target, prop, receiver) {
        if (prop === "get") {
          return (key: string | string[]) => {
            if (key === "perms") permsReads++;
            return target.get(key as never);
          };
        }
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    let dirList: PersonRole[] = [{ login: "ada", role: "owner" }];
    let docExists = true;
    const bg: Promise<unknown>[] = [];
    const t0 = Date.now();
    const perms = new Permissions({
      storage,
      directory: {
        decide: async (who: Asker | null, doc: { id: string; owner: string }, list: readonly PersonRole[]): Promise<Role | null> =>
          who
            ? (list.find((p) => p.login === who.login)?.role ??
              list.find((p) => p.login === "*")?.role ??
              (who.login === doc.owner ? "owner" : null))
            : null,
        permissions: async () => dirList.map((p) => ({ ...p })),
      },
      info: async () => (docExists ? { id: "doc1", owner: "ada" } : null),
      background: (work) => void bg.push(work),
      log: () => {},
    });
    const drainBg = async () => {
      while (bg.length) await Promise.allSettled(bg.splice(0, bg.length));
    };

    for (let i = 0; i < plan.length; i++) {
      const s = plan[i]!;
      if (s.op === "setPermissions") {
        const list = dedupPerms(s.list);
        const beforeShares = await perms.shares();
        const beforeList = await rawStorage.get<{ list: PersonRole[]; at: number }>("perms");
        const at = t0 + s.atOffset;
        await perms.setPermissions(list, at);
        const afterShares = await perms.shares();
        const afterList = await rawStorage.get<{ list: PersonRole[]; at: number }>("perms");
        if (beforeList && beforeList.at > at && afterList?.at === beforeList.at) observe("reach", "stale-push-ignored");
        if (afterShares > beforeShares) observe("reach", "share-revoked-bump");
        observe(`step:${i}`, { op: "setPermissions", shares: afterShares, permsReads });
      } else if (s.op === "authorizeUser") {
        const headers = new Headers();
        if (s.login === "badJson") headers.set(DOC_HEADERS.who, "{bad");
        else if (s.login !== "none") headers.set(DOC_HEADERS.who, JSON.stringify({ login: s.login }));
        if (s.forgedAccess !== "none") headers.set(DOC_HEADERS.access, s.forgedAccess);
        const res = await perms.authorize(new Request("http://doc/api/doc", { headers }));
        const bgCount = bg.length;
        await drainBg();
        if (bgCount > 0) observe("reach", "stale-cache-refreshed");
        if (res instanceof Response) {
          if (res.status === 401) observe("reach", "auth-401");
          if (res.status === 404) observe("reach", "auth-404");
          if (res.status === 403) observe("reach", "auth-403");
          observe(`step:${i}`, { op: "authorizeUser", status: res.status, access: null, permsReads });
        } else {
          const access = res.headers.get(DOC_HEADERS.access);
          if (s.forgedAccess === "edit" && access === "view") observe("reach", "forged-access-stripped");
          observe(`step:${i}`, { op: "authorizeUser", status: 200, access, permsReads });
        }
      } else if (s.op === "authorizePass") {
        const headers = new Headers({ [DOC_HEADERS.checked]: "files", [DOC_HEADERS.who]: JSON.stringify({ login: "ada" }) });
        if (s.upgrade) headers.set("upgrade", "websocket");
        const curShares = await perms.shares();
        if (s.sharesMode === "number") headers.set(DOC_HEADERS.shares, String(curShares + s.sharesDelta));
        else if (s.sharesMode === "empty") headers.set(DOC_HEADERS.shares, "");
        else if (s.sharesMode === "garbage") headers.set(DOC_HEADERS.shares, "abc");
        const res = await perms.authorize(new Request(`http://doc${s.pathname}`, { method: s.method, headers }));
        if (res instanceof Response) {
          if (s.sharesMode === "omit" && res.status === 403) observe("reach", "pass-missing-shares-rejected");
          observe("reach", (await res.text()).includes("expired") ? "pass-expired" : "pass-denied-route");
          observe(`step:${i}`, { op: "authorizePass", status: res.status, whoStripped: true });
        } else {
          observe("reach", "pass-allowed");
          observe(`step:${i}`, { op: "authorizePass", status: 200, whoStripped: !res.headers.has(DOC_HEADERS.who) });
        }
      } else if (s.op === "setDirList") {
        dirList = dedupPerms(s.list);
        observe(`step:${i}`, { op: "setDirList", count: dirList.length });
      } else if (s.op === "toggleDoc") {
        docExists = s.exists;
        observe(`step:${i}`, { op: "toggleDoc", exists: docExists });
      } else if (s.op === "queryOwner") {
        const owner = await perms.owner();
        await drainBg();
        observe(`step:${i}`, { op: "queryOwner", owner, permsReads });
      } else if (s.op === "queryRole") {
        const role = await perms.roleOf({ login: s.login });
        await drainBg();
        observe(`step:${i}`, { op: "queryRole", role, permsReads });
      } else if (s.op === "forget") {
        perms.forget();
        observe("reach", "cache-forgotten");
        observe(`step:${i}`, { op: "forget", shares: await perms.shares() });
      }
    }
  },
};

const toyPermTarget: OracleTarget<PermHistory> = {
  name: "toy",
  kind: "toy",
  drive(plan, observe) {
    const t0 = 1_000_000;
    const perms = new ToyPermissions("ada", [{ login: "ada", role: "owner" }]);
    let lastAt: number | null = null;
    for (let i = 0; i < plan.length; i++) {
      const s = plan[i]!;
      if (s.op === "setPermissions") {
        const list = dedupPerms(s.list);
        const beforeShares = perms.shares();
        const at = t0 + s.atOffset;
        const stale = lastAt != null && lastAt > at;
        perms.setPermissions(list, at);
        if (!stale) lastAt = at;
        else observe("reach", "stale-push-ignored");
        const afterShares = perms.shares();
        if (afterShares > beforeShares) observe("reach", "share-revoked-bump");
        observe(`step:${i}`, { op: "setPermissions", shares: afterShares, permsReads: perms.permsReads });
      } else if (s.op === "authorizeUser") {
        const login = s.login === "none" || s.login === "badJson" ? null : s.login;
        const wasStale = lastAt != null && t0 - lastAt >= 300_000;
        const r = perms.authorizeUser(login, t0);
        if (login && perms.docExists && wasStale) {
          observe("reach", "stale-cache-refreshed");
          if (perms.dirList.length) lastAt = t0;
        }
        if (r.status === 401) observe("reach", "auth-401");
        if (r.status === 404) observe("reach", "auth-404");
        if (r.status === 403) observe("reach", "auth-403");
        if (r.status === 200 && s.forgedAccess === "edit" && r.access === "view") observe("reach", "forged-access-stripped");
        observe(`step:${i}`, { op: "authorizeUser", status: r.status, access: r.access, permsReads: perms.permsReads });
      } else if (s.op === "authorizePass") {
        const sharesHdr =
          s.sharesMode === "omit"
            ? null
            : s.sharesMode === "empty"
              ? ""
              : s.sharesMode === "garbage"
                ? "abc"
                : String(perms.shares() + s.sharesDelta);
        const status = perms.authorizePass(s.method, s.pathname, s.upgrade, sharesHdr);
        const routeOk = (s.method === "GET" || s.method === "HEAD") && s.pathname.startsWith("/doc/") && !s.upgrade;
        if (s.sharesMode === "omit" && status === 403) observe("reach", "pass-missing-shares-rejected");
        observe("reach", status === 200 ? "pass-allowed" : routeOk ? "pass-expired" : "pass-denied-route");
        observe(`step:${i}`, { op: "authorizePass", status, whoStripped: true });
      } else if (s.op === "setDirList") {
        perms.dirList = dedupPerms(s.list);
        observe(`step:${i}`, { op: "setDirList", count: perms.dirList.length });
      } else if (s.op === "toggleDoc") {
        perms.docExists = s.exists;
        observe(`step:${i}`, { op: "toggleDoc", exists: perms.docExists });
      } else if (s.op === "queryOwner") {
        const owner = perms.owner(t0);
        if (perms.docExists && (lastAt == null || t0 - lastAt >= 300_000) && perms.dirList.length) lastAt = t0;
        observe(`step:${i}`, { op: "queryOwner", owner, permsReads: perms.permsReads });
      } else if (s.op === "queryRole") {
        const role = perms.roleOf(s.login, t0);
        if (perms.docExists && (lastAt == null || t0 - lastAt >= 300_000) && perms.dirList.length) lastAt = t0;
        observe(`step:${i}`, { op: "queryRole", role, permsReads: perms.permsReads });
      } else if (s.op === "forget") {
        perms.forget();
        observe("reach", "cache-forgotten");
        observe(`step:${i}`, { op: "forget", shares: perms.shares() });
      }
    }
  },
};

const passOp = (
  method: "GET" | "HEAD" | "POST" | "PUT",
  pathname: "/doc/index.html" | "/api/doc" | "/doc/sub/a.css" = "/doc/index.html",
  upgrade = false,
  sharesDelta: -1 | 0 | 1 | 99 = 0,
  sharesMode: "number" | "omit" | "empty" | "garbage" = "number"
): PermHistory[number] => ({ op: "authorizePass", method, pathname, upgrade, sharesDelta, sharesMode });

defineOracle<PermHistory, PermHistory, Observation[]>({
  id: "room.permissions-and-revocation",
  owns: ["document/api/permissions.ts"],
  law: {
    id: "room.permissions-and-revocation",
    statement:
      "Permissions enforces timestamp-ordered cache updates, monotonic share counters, strict x-erga-shares header validation (rejecting missing/empty/garbage), pass route/method/upgrade checks, forged x-erga-access stripping, 401/403/404 auth, stale background refresh, owner lookup, and forget reload.",
    authority: "document/api/permissions.ts",
  },
  arbitrary: Arbitrary.schema(PermHistorySchema),
  states: [
    "stale-push-ignored",
    "share-revoked-bump",
    "pass-allowed",
    "pass-expired",
    "pass-missing-shares-rejected",
    "pass-denied-route",
    "forged-access-stripped",
    "auth-401",
    "auth-403",
    "auth-404",
    "stale-cache-refreshed",
    "cache-forgotten",
  ],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "revocation-missing-shares-and-passes",
        enters: [
          "stale-push-ignored",
          "share-revoked-bump",
          "pass-allowed",
          "pass-expired",
          "pass-missing-shares-rejected",
          "pass-denied-route",
          "cache-forgotten",
        ],
        build: () => [
          passOp("GET", "/doc/index.html", false, 0, "omit"),
          passOp("GET", "/doc/index.html", false, 0, "empty"),
          passOp("GET", "/doc/index.html", false, 0, "garbage"),
          {
            op: "setPermissions",
            list: [
              { login: "ada", role: "owner" },
              { login: "bo", role: "viewer" },
            ],
            atOffset: 5_000,
          },
          {
            op: "setPermissions",
            list: [
              { login: "ada", role: "owner" },
              { login: "bo", role: "editor" },
            ],
            atOffset: 5_000,
          },
          { op: "queryRole", login: "bo" },
          passOp("GET"),
          passOp("HEAD"),
          passOp("POST"),
          passOp("GET", "/api/doc"),
          passOp("GET", "/doc/index.html", true),
          { op: "setPermissions", list: [{ login: "ada", role: "owner" }], atOffset: -5_000 },
          { op: "setPermissions", list: [{ login: "ada", role: "owner" }], atOffset: 20_000 },
          passOp("GET", "/doc/index.html", false, -1),
          passOp("GET"),
          { op: "forget" },
          { op: "queryOwner" },
        ],
      },
      {
        name: "auth-codes-forged-header-and-stale-refresh",
        enters: ["auth-401", "auth-403", "auth-404", "forged-access-stripped", "stale-cache-refreshed"],
        build: () => [
          {
            op: "setPermissions",
            list: [
              { login: "ada", role: "owner" },
              { login: "bo", role: "viewer" },
            ],
            atOffset: -500_000,
          },
          { op: "authorizeUser", login: "none", forgedAccess: "edit" },
          { op: "authorizeUser", login: "badJson", forgedAccess: "edit" },
          {
            op: "setDirList",
            list: [
              { login: "ada", role: "owner" },
              { login: "bo", role: "editor" },
            ],
          },
          { op: "authorizeUser", login: "bo", forgedAccess: "edit" },
          { op: "authorizeUser", login: "stranger", forgedAccess: "edit" },
          { op: "toggleDoc", exists: false },
          { op: "authorizeUser", login: "ada", forgedAccess: "none" },
          { op: "queryOwner" },
          { op: "queryRole", login: "ada" },
        ],
      },
    ],
  },
  targets: [realPermTarget, toyPermTarget],
  model: (plan) => runSyncModel(toyPermTarget, plan),
  check: (_plan, trace, expected) =>
    differs("room.permissions-and-revocation", "trace", publicTrace(trace), expected, "permissions trace differs from toy") ?? pass,
  differential: { against: ["real", "toy"], project: publicTrace },
  calibrations: [
    {
      name: "catches-missing-shares-accepted",
      law: "room.permissions-and-revocation",
      history: "revocation-missing-shares-and-passes",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "step:0" ? { ...o, value: { op: "authorizePass", status: 200, whoStripped: true } } : o)),
    },
  ],
  determinism: true,
});

// ============================================================================
// 2. Upload Waits state machine (`document/api/waits.ts`)
// ============================================================================

const WAIT_PATHS = ["a.png", "b.pdf", "__proto__", "dir/c.bin"] as const;
const WAIT_HASHES = ["a".repeat(64), "b".repeat(64)] as const;
const WAIT_ORIGINS = ["https://a.example.com", "https://b.example.com"] as const;

const WaitStepSchema = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("write"),
    path: Schema.Literals(WAIT_PATHS),
    hash: Schema.Literals(WAIT_HASHES),
    size: Schema.Literals([10, 500]),
    origin: Schema.Literals(WAIT_ORIGINS),
    via: Schema.NullOr(Schema.Literal("their agent")),
    dt: Schema.Literals([0, 60_000, 900_000]),
  }),
  Schema.Struct({
    op: Schema.Literal("bytes"),
    hash: Schema.Literals(WAIT_HASHES),
    origin: Schema.Literals(WAIT_ORIGINS),
    dt: Schema.Literals([0, 60_000, 900_000]),
  }),
  Schema.Struct({
    op: Schema.Literal("remove"),
    path: Schema.Literals(WAIT_PATHS),
    dt: Schema.Literals([0, 60_000]),
  }),
  Schema.Struct({
    op: Schema.Literal("query"),
    hash: Schema.Literals(WAIT_HASHES),
    origin: Schema.Literals(WAIT_ORIGINS),
    dt: Schema.Literals([0, 900_000]),
  }),
]);
const WaitHistorySchema = Schema.Array(WaitStepSchema).check(Schema.isMinLength(1), Schema.isMaxLength(16));
type WaitHistory = typeof WaitHistorySchema.Type;

function driveWaits(
  stepFn: typeof waitStep,
  pendingFn: typeof pendingOf,
  waitingFn: typeof waitingFor,
  plan: WaitHistory,
  observe: (c: string, v: unknown) => void
): void {
  let waits: Waits = Object.create(null);
  let now = 10_000;
  const norm = (w: Waits) =>
    Object.entries(w)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([p, v]) => [p, v.hash.slice(0, 4), v.size, v.origin, v.until, v.who.via ?? null]);
  for (let i = 0; i < plan.length; i++) {
    const s = plan[i]!;
    now += s.dt;
    if (s.op === "write") {
      const by: Writer = { who: s.via ? { login: "ada", via: s.via } : { login: "ada" }, name: "Ada", origin: s.origin };
      const filesObj: Record<string, { hash: string; size: number }> = Object.create(null);
      filesObj[s.path] = { hash: s.hash, size: s.size };
      const r = stepFn(waits, { on: "write", files: filesObj, by, now });
      waits = r.waits;
      if (s.path === "__proto__" && Object.hasOwn(waits, "__proto__")) observe("reach", "proto-key-preserved");
      observe(`step:${i}`, { op: "write", waits: norm(waits), hasOwnPath: Object.hasOwn(waits, s.path) });
    } else if (s.op === "bytes") {
      const r = stepFn(waits, { on: "bytes", hash: s.hash, origin: s.origin, now });
      waits = r.waits;
      if (r.put.length > 0) observe("reach", "bytes-matched");
      observe(`step:${i}`, { op: "bytes", put: r.put.map(([p]) => p).sort(), waits: norm(waits) });
    } else if (s.op === "remove") {
      const had = Object.hasOwn(waits, s.path);
      waits = stepFn(waits, { on: "remove", path: s.path, now }).waits;
      if (had && !Object.hasOwn(waits, s.path)) observe("reach", "wait-removed");
      observe(`step:${i}`, { op: "remove", waits: norm(waits) });
    } else {
      const found = waitingFn(waits, s.hash, s.origin, now);
      const pending = pendingFn(waits, now, (h) => (h === WAIT_HASHES[0] ? 4 : undefined));
      if (Object.keys(waits).length > 0 && Object.keys(pending.files).length === 0) observe("reach", "expired-hidden");
      observe(`step:${i}`, {
        op: "query",
        type: pending.type,
        found: found.map(([p]) => p).sort(),
        pending: Object.entries(pending.files).sort(([a], [b]) => a.localeCompare(b)),
      });
    }
  }
}

const realWaitsTarget: OracleTarget<WaitHistory> = {
  name: "real",
  kind: "real",
  drive: (p, o) => driveWaits(waitStep, pendingOf, waitingFor, p, o),
};
const toyWaitsTarget: OracleTarget<WaitHistory> = {
  name: "toy",
  kind: "toy",
  drive: (p, o) => driveWaits(toyWaitsStep, toyPendingOf, toyWaitingFor, p, o),
};

defineOracle<WaitHistory, WaitHistory, Observation[]>({
  id: "room.uploads-waits",
  owns: ["document/api/waits.ts"],
  law: {
    id: "room.uploads-waits",
    statement:
      "waits.step, pendingOf, and waitingFor preserve own keys including '__proto__', isolate origins, expire waits strictly at until <= now (15m), and resolve matching bytes.",
    authority: "document/api/waits.ts",
  },
  arbitrary: Arbitrary.schema(WaitHistorySchema),
  states: ["proto-key-preserved", "bytes-matched", "wait-removed", "expired-hidden"],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "proto-origin-expiry-and-remove",
        enters: ["proto-key-preserved", "bytes-matched", "wait-removed", "expired-hidden"],
        build: () => [
          { op: "write", path: "__proto__", hash: WAIT_HASHES[0], size: 10, origin: WAIT_ORIGINS[0], via: "their agent", dt: 0 },
          { op: "write", path: "a.png", hash: WAIT_HASHES[0], size: 10, origin: WAIT_ORIGINS[0], via: null, dt: 0 },
          { op: "bytes", hash: WAIT_HASHES[0], origin: WAIT_ORIGINS[1], dt: 0 },
          { op: "bytes", hash: WAIT_HASHES[0], origin: WAIT_ORIGINS[0], dt: 0 },
          { op: "write", path: "b.pdf", hash: WAIT_HASHES[1], size: 500, origin: WAIT_ORIGINS[0], via: null, dt: 0 },
          { op: "remove", path: "b.pdf", dt: 0 },
          { op: "write", path: "dir/c.bin", hash: WAIT_HASHES[1], size: 500, origin: WAIT_ORIGINS[0], via: null, dt: 0 },
          { op: "query", hash: WAIT_HASHES[1], origin: WAIT_ORIGINS[0], dt: 900_000 },
        ],
      },
    ],
  },
  targets: [realWaitsTarget, toyWaitsTarget],
  model: (plan) => runSyncModel(toyWaitsTarget, plan),
  check: (_p, trace, expected) =>
    differs("room.uploads-waits", "trace", publicTrace(trace), expected, "waits trace differs from toy") ?? pass,
  differential: { against: ["real", "toy"], project: publicTrace },
  calibrations: [
    {
      name: "catches-dropped-proto-key",
      law: "room.uploads-waits",
      history: "proto-origin-expiry-and-remove",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "step:0" ? { ...o, value: { ...(o.value as object), hasOwnPath: false } } : o)),
    },
  ],
  determinism: true,
});

// ============================================================================
// 3. Uploads, DocumentHost & HTTP integration (`uploads.ts`, `host.ts`, `http.ts`)
// ============================================================================

const HostHttpPlanSchema = Schema.Struct({
  relFrom: Schema.Literals(["blog", "blog/", "a/b/c", "a/b/"]),
  relTo: Schema.Literals(["blog.html", "blog/index.html", "a/b/d.html", "index.html"]),
  forgedLen: Schema.Literals([TEXT_MAX + 1, TEXT_MAX + 100]),
});
type HostHttpPlan = typeof HostHttpPlanSchema.Type;

function modelRelativeUrl(from: string, to: string): string {
  const dir = from.split("/").filter(Boolean);
  if (!from.endsWith("/")) dir.pop();
  const target = to.split("/");
  let k = 0;
  while (k < dir.length && k < target.length - 1 && dir[k] === target[k]) k++;
  return "../".repeat(dir.length - k) + target.slice(k).map(encodeURIComponent).join("/");
}

const realHostHttpTarget: OracleTarget<HostHttpPlan> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    const storage = new MemoryStorage();
    const blobs = new MemoryBlobs();
    const socks = new Map<TabSocket, Tab>();
    const sockets: Sockets<TabSocket> = {
      all: () => [...socks.keys()],
      tabOf: (s) => socks.get(s) ?? null,
      keep: (s, t) => void socks.set(s, t),
    };
    const host = new DocumentHost(makeHostDeps(storage, blobs), sockets);

    // A: Closed-room clean URL for >2MB HTML blob matches open room (F8)
    const bigHtml = new TextEncoder().encode(`<p>${"x".repeat(TEXT_MAX + 100)}</p>`);
    await Effect.runPromise(
      host.create("ada", "doc1", { "index.html": "<p>before</p>", "big.html": bigHtml }, "index.html", { expires: null })
    );
    const passHdr = { [DOC_HEADERS.checked]: "files", [DOC_HEADERS.shares]: "0" };
    const closedClean = await Effect.runPromise(host.handle(new Request("https://example.com/doc/big", { headers: passHdr })));

    // B: Uploads.write multi-byte >2MB UTF-8 string stored as blob, not refused (F6)
    const jpText = "あ".repeat(700_000); // 700k UTF-16 <= TEXT_MAX, 2.1MB UTF-8 > TEXT_MAX
    const jpRes = await Effect.runPromise(host.write({ "jp.html": jpText }, [], { login: "ada" }));

    // C: PUT /api/files rejects forged Content-Length against existing blob size (F7)
    const realBin = new Uint8Array(TEXT_MAX + 500_000);
    const binHash = await sha256Hex(realBin);
    await blobs.put(binHash, realBin, realBin.length);
    const forgedRes = await Effect.runPromise(
      host.handle(
        new Request("https://example.com/api/files/forged.bin", {
          method: "PUT",
          headers: {
            [DOC_HEADERS.who]: JSON.stringify({ login: "ada" }),
            [DOC_HEADERS.person]: JSON.stringify({ id: "ada", name: "Ada" }),
            "content-length": String(plan.forgedLen),
            "x-erga-sha256": binHash,
          },
        })
      )
    );
    const forgedRef = await storage.get<BlobRef>(KEYS.ref + "forged.bin");

    // Open-room clean URL for big.html
    const openClean = await Effect.runPromise(host.handle(new Request("https://example.com/doc/big", { headers: passHdr })));

    // D: POST /api/turn-done cuts a version after bridge Yjs WebSocket edit (F9)
    const opened = (await Effect.runPromise(
      host.admit(
        new Request("https://example.com/api/doc", {
          headers: { [DOC_HEADERS.person]: JSON.stringify({ id: "ada", name: "Ada" }), [DOC_HEADERS.access]: "edit" },
        })
      )
    ))!;
    const ws: TabSocket = { send: () => {}, close: () => {} };
    const tab: Tab = {
      id: "bridge-1",
      readOnly: false,
      epoch: opened.room.epoch,
      person: { id: "ada", name: "Ada" },
      via: "a shared agent (Bridge)",
      events: false,
    };
    socks.set(ws, tab);
    host.participants.join(ws);
    const tabDoc = new Y.Doc();
    Y.applyUpdate(tabDoc, Y.encodeStateAsUpdate(opened.room.doc));
    const sv = Y.encodeStateVector(tabDoc);
    tabDoc.transact(() => files(tabDoc).get("index.html")!.insert(3, "bridge "));
    await Effect.runPromise(
      host.participants.message(
        ws,
        roomMessage(MSG_SYNC, (e) => writeUpdate(e, Y.encodeStateAsUpdate(tabDoc, sv)))
      )
    );
    const beforeVer = (await Effect.runPromise(host.versionsState()))!.current.n;
    const td = await Effect.runPromise(
      host.handle(
        new Request("https://example.com/api/turn-done", {
          method: "POST",
          headers: {
            [DOC_HEADERS.who]: JSON.stringify({ login: "ada" }),
            [DOC_HEADERS.person]: JSON.stringify({ id: "ada", name: "Ada" }),
            [DOC_HEADERS.via]: JSON.stringify("a shared agent (Bridge)"),
          },
        })
      )
    );
    const afterState = (await Effect.runPromise(host.versionsState()))!;

    // E: HTTP & Uploads error/arrival/host checks
    const rel = relativeUrl(plan.relFrom, plan.relTo);
    const badStatus = failed({ _tag: "SchemaError", message: "bad" }).status;
    const errStatus = failed(new Error("boom")).status;
    const adaHdrs = {
      [DOC_HEADERS.who]: JSON.stringify({ login: "ada" }),
      [DOC_HEADERS.person]: JSON.stringify({ id: "ada", name: "Ada" }),
    };
    const storedGet = await Effect.runPromise(host.handle(new Request("https://example.com/api/stored/index.html", { headers: adaHdrs })));
    const storedMissing = await Effect.runPromise(
      host.handle(new Request("https://example.com/api/stored/missing.html", { headers: adaHdrs }))
    );
    const badPathPut = await Effect.runPromise(
      host.handle(
        new Request("https://example.com/api/files/.hidden", { method: "PUT", headers: { ...adaHdrs, "content-length": "1" }, body: "x" })
      )
    );
    const missingLenPut = await Effect.runPromise(
      host.handle(new Request("https://example.com/api/files/small.txt", { method: "PUT", headers: adaHdrs, body: "x" }))
    );
    const smallPut = await Effect.runPromise(
      host.handle(
        new Request("https://example.com/api/files/small.txt", {
          method: "PUT",
          headers: { ...adaHdrs, "content-length": "5" },
          body: "hello",
        })
      )
    );
    // Two-step wait + PUT /api/blobs/<hash> arrival
    const arriveBytes = new TextEncoder().encode("arrived-data");
    const arriveHash = await sha256Hex(arriveBytes);
    const noWaitRes = await Effect.runPromise(
      host.handle(
        new Request(`https://example.com/api/blobs/${arriveHash}`, {
          method: "PUT",
          headers: { "content-length": String(arriveBytes.length) },
          body: arriveBytes,
        })
      )
    );
    const waitRes = await Effect.runPromise(
      host.write(
        { "arrived.txt": { hash: arriveHash, size: arriveBytes.length, at: 1 } },
        [],
        { login: "ada" },
        { who: { login: "ada" }, name: "Ada", origin: "https://example.com" }
      )
    );
    const arriveRes = await Effect.runPromise(
      host.handle(
        new Request(`https://example.com/api/blobs/${arriveHash}`, {
          method: "PUT",
          headers: { "content-length": String(arriveBytes.length) },
          body: arriveBytes,
        })
      )
    );
    const hostPaths = await Effect.runPromise(host.paths());
    const snap = await Effect.runPromise(host.snapshot());
    const viewAns = await Effect.runPromise(host.view({ login: "ada" }, { page: "" }));
    await Effect.runPromise(host.flush());

    observe("out", {
      closedCleanStatus: closedClean.status,
      openCleanStatus: openClean.status,
      jpWritten: jpRes.written.includes("jp.html") && jpRes.refused.length === 0,
      forgedRejected: forgedRes.status === 400 && forgedRef === undefined,
      turnDoneCutVersion: td.status === 200 && afterState.current.n > beforeVer && !afterState.pending,
      relMatches: rel === modelRelativeUrl(plan.relFrom, plan.relTo),
      failedStatuses: [badStatus, errStatus],
      storedGetOk:
        storedGet.status === 200 &&
        storedMissing.status === 404 &&
        badPathPut.status === 400 &&
        missingLenPut.status === 411 &&
        smallPut.status === 200 &&
        noWaitRes.status === 404 &&
        waitRes.waiting?.includes("arrived.txt") === true &&
        arriveRes.status === 200 &&
        hostPaths.includes("arrived.txt") &&
        snap?.files["small.txt"] === "hello" &&
        viewAns?.file === "index.html",
    });
  },
};

defineOracle<
  HostHttpPlan,
  HostHttpPlan,
  {
    closedCleanStatus: number;
    openCleanStatus: number;
    jpWritten: boolean;
    forgedRejected: boolean;
    turnDoneCutVersion: boolean;
    relMatches: boolean;
    failedStatuses: [number, number];
    storedGetOk: boolean;
  }
>({
  id: "room.uploads-host-and-http",
  owns: ["document/api/uploads.ts", "document/api/host.ts", "document/api/http.ts"],
  law: {
    id: "room.uploads-host-and-http",
    statement:
      "Closed-room clean URLs resolve >2MB HTML blobs consistently with open room; Uploads.write measures UTF-8 bytes (storing >2MB multi-byte strings as blobs); PUT /api/files rejects forged Content-Length against existing blobs; POST /api/turn-done cuts a version after Yjs edits; relativeUrl/failed/stored routes behave faithfully.",
    authority: "document/api/{uploads,host,http}.ts",
  },
  arbitrary: Arbitrary.schema(HostHttpPlanSchema),
  histories: {
    fixedSeeds: [0],
    runs: 4,
    fixed: [{ name: "host-uploads-and-turn-done", history: { relFrom: "blog/", relTo: "blog/index.html", forgedLen: TEXT_MAX + 1 } }],
  },
  targets: [realHostHttpTarget],
  model: () => ({
    closedCleanStatus: 302,
    openCleanStatus: 302,
    jpWritten: true,
    forgedRejected: true,
    turnDoneCutVersion: true,
    relMatches: true,
    failedStatuses: [400, 500],
    storedGetOk: true,
  }),
  check: (_p, trace, expected) =>
    differs("room.uploads-host-and-http", "out", trace.find((o) => o.checkpoint === "out")?.value, expected) ?? pass,
  calibrations: [
    {
      name: "catches-forged-content-length-accepted",
      law: "room.uploads-host-and-http",
      history: "host-uploads-and-turn-done",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "out" ? { ...o, value: { ...(o.value as object), forgedRejected: false } } : o)),
    },
  ],
  determinism: true,
});
