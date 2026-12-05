// Dual-target Erga Oracles (real + toy) for System 3: The Document's Host / Room (`document/`).
// Owned production files for mutation-gap checking (`gaps.ts`):
//   - document/api/permissions.ts
//   - document/room/writes.ts
//   - document/life/expiry.ts
// Plus live Yjs Room session, sync, attribution, and conditional push laws against `document/room/room.ts`.

import { Arbitrary, Schema } from "effect";
import { DOC_HEADERS } from "../../../contracts/http/document.ts";
import { Permissions } from "../../../document/api/permissions.ts";
import { expiryOf, expiryStep, type Expiry, type ExpiryEvent } from "../../../document/life/expiry.ts";
import type { Asker, PersonRole, Role } from "../../../document/model/access.ts";
import { NOTHING, nextWrites, retryIn, type Commit, type Look, type Writes } from "../../../document/room/writes.ts";
import { MemoryStorage } from "../../../tests/helpers/memory-store.ts";
import { defineOracle, differs, pass, type Observation, type OracleSpec, type OracleTarget } from "../index.ts";
import { RoomHistorySchema, realRoomTarget, toyRoomTarget, type RoomHistory } from "./room-driver.ts";
import { ToyPermissions, toyExpiryOf, toyExpiryStep, toyNextWrites, toyRetryIn } from "./toy.ts";

const runSyncModel = <H>(target: OracleTarget<H>, plan: H): Observation[] => {
  const trace: Observation[] = [];
  target.drive(plan, (checkpoint, value) => {
    if (checkpoint !== "reach") trace.push({ checkpoint, value });
  });
  return trace;
};
const publicTrace = (trace: readonly Observation[]) => trace.filter((o) => o.checkpoint !== "reach");

// ============================================================================
// Oracle 1 (registered first): Document Permissions & share revocation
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
    omitShares: Schema.Boolean,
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
        if (!s.omitShares) headers.set(DOC_HEADERS.shares, String(curShares + s.sharesDelta));
        const res = await perms.authorize(new Request(`http://doc${s.pathname}`, { method: s.method, headers }));
        if (res instanceof Response) {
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
        const sharesHdr = s.omitShares ? null : String(perms.shares() + s.sharesDelta);
        const status = perms.authorizePass(s.method, s.pathname, s.upgrade, sharesHdr);
        const routeOk = (s.method === "GET" || s.method === "HEAD") && s.pathname.startsWith("/doc/") && !s.upgrade;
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
  sharesDelta: -1 | 0 | 1 | 99 = 0
): PermHistory[number] => ({ op: "authorizePass", method, pathname, upgrade, sharesDelta, omitShares: false });

defineOracle<PermHistory, PermHistory, Observation[]>({
  id: "room.permissions-and-revocation",
  law: {
    id: "room.permissions-and-revocation",
    statement:
      "Permissions enforces timestamp-ordered cache updates, monotonic share-revocation counters, pass route/method/upgrade/share checks, forged x-erga-access stripping, 401/403/404 authorization, stale background refresh, owner lookup, and forget reload.",
    authority: "document/api/permissions.ts",
  },
  arbitrary: Arbitrary.schema(PermHistorySchema),
  states: [
    "stale-push-ignored",
    "share-revoked-bump",
    "pass-allowed",
    "pass-expired",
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
        name: "revocation-and-stale-push-and-passes",
        enters: ["stale-push-ignored", "share-revoked-bump", "pass-allowed", "pass-expired", "pass-denied-route", "cache-forgotten"],
        build: () => [
          {
            op: "setPermissions",
            list: [
              { login: "ada", role: "owner" },
              { login: "bo", role: "editor" },
            ],
            atOffset: 5_000,
          },
          {
            op: "setPermissions",
            list: [
              { login: "ada", role: "owner" },
              { login: "bo", role: "viewer" },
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
        name: "empty-dir-not-cached",
        enters: ["auth-403"],
        build: () => [
          { op: "setDirList", list: [] },
          { op: "authorizeUser", login: "bo", forgedAccess: "none" },
          {
            op: "setDirList",
            list: [
              { login: "ada", role: "owner" },
              { login: "bo", role: "editor" },
            ],
          },
          { op: "authorizeUser", login: "bo", forgedAccess: "none" },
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
          { op: "authorizeUser", login: "bo", forgedAccess: "none" },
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
    differs("room.permissions-and-revocation", "trace", publicTrace(trace), expected, "permissions trace differs from reference model") ??
    pass,
  differential: { against: ["real", "toy"], project: publicTrace },
  calibrations: [
    {
      name: "catches-unbumped-share-counter",
      law: "room.permissions-and-revocation",
      history: "revocation-and-stale-push-and-passes",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "step:9" ? { ...o, value: { op: "setPermissions", shares: 0, permsReads: 1 } } : o)),
    },
    {
      name: "catches-forged-edit-header-surviving",
      law: "room.permissions-and-revocation",
      history: "auth-codes-forged-header-and-stale-refresh",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "step:4" ? { ...o, value: { op: "authorizeUser", status: 200, access: "edit", permsReads: 1 } } : o
        ),
    },
  ],
  determinism: true,
});

// ============================================================================
// Oracle 2: Room dirty-file write scheduler & retry backoff (`writes.ts`)
// ============================================================================

const WPATHS = ["a.html", "b.css", "c.md", "img.png"] as const;
const LOOKS = ["text", "same", "gone", "asset"] as const;

const WriteStepSchema = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("edited"),
    paths: Schema.Array(Schema.Literals(WPATHS)).check(Schema.isMinLength(1), Schema.isMaxLength(3)),
  }),
  Schema.Struct({
    op: Schema.Literal("waiting"),
    paths: Schema.Array(Schema.Literals(WPATHS)).check(Schema.isMinLength(0), Schema.isMaxLength(3)),
  }),
  Schema.Struct({ op: Schema.Literal("removed"), path: Schema.Literals(WPATHS) }),
  Schema.Struct({ op: Schema.Literal("stored"), path: Schema.Literals(WPATHS) }),
  Schema.Struct({
    op: Schema.Literal("write"),
    dt: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3000 })),
    all: Schema.Boolean,
    fileDelay: Schema.Literals([0, 1000, 2000]),
    lookA: Schema.Literals(LOOKS),
    lookB: Schema.Literals(LOOKS),
    lookC: Schema.Literals(LOOKS),
    lookImg: Schema.Literals(LOOKS),
  }),
  Schema.Struct({ op: Schema.Literal("committed") }),
  Schema.Struct({ op: Schema.Literal("failed") }),
  Schema.Struct({ op: Schema.Literal("retryIn"), writeDelay: Schema.Literals([100, 400, 10_000]) }),
]);

const WriteHistorySchema = Schema.Array(WriteStepSchema).check(Schema.isMinLength(1), Schema.isMaxLength(20));
type WriteHistory = typeof WriteHistorySchema.Type;

function driveWrites(
  stepFn: typeof nextWrites,
  retryFn: typeof retryIn,
  plan: WriteHistory,
  observe: (checkpoint: string, value: unknown) => void
): void {
  let w: Writes = NOTHING;
  let now = 1000;
  let lastCommit: Commit = { write: [], remove: [], later: [] };
  const snap = (state: Writes, extra: Record<string, unknown>) => ({
    paths: Object.fromEntries([...state.paths.entries()].sort(([a], [b]) => a.localeCompare(b))),
    since: state.since,
    failures: state.failures,
    ...extra,
  });

  for (let i = 0; i < plan.length; i++) {
    const s = plan[i]!;
    if (s.op === "edited") {
      if (s.paths.some((p) => w.paths.get(p) === "waiting")) observe("reach", "waiting-preserved-on-edit");
      w = stepFn(w, { on: "edited", paths: s.paths }).writes;
      observe(`step:${i}`, snap(w, { op: "edited" }));
    } else if (s.op === "waiting") {
      w = stepFn(w, { on: "waiting", paths: s.paths }).writes;
      if (s.paths.length > 0) observe("reach", "waiting-seeded");
      observe(`step:${i}`, snap(w, { op: "waiting" }));
    } else if (s.op === "removed") {
      w = stepFn(w, { on: "removed", path: s.path }).writes;
      observe(`step:${i}`, snap(w, { op: "removed" }));
    } else if (s.op === "stored") {
      w = stepFn(w, { on: "stored", path: s.path }).writes;
      observe(`step:${i}`, snap(w, { op: "stored" }));
    } else if (s.op === "write") {
      now += s.dt;
      const looks: Record<string, Look> = { "a.html": s.lookA, "b.css": s.lookB, "c.md": s.lookC, "img.png": s.lookImg };
      const r = stepFn(w, { on: "write", now, all: s.all, fileDelay: s.fileDelay, look: (p) => looks[p] ?? "text" });
      w = r.writes;
      lastCommit = r.commit!;
      if (lastCommit.later.length > 0) observe("reach", "deferred-waiting");
      if (lastCommit.write.length > 0) observe("reach", "due-written");
      if (lastCommit.remove.length > 0) observe("reach", "removed-flushed");
      observe(`step:${i}`, snap(w, { op: "write", commit: lastCommit }));
    } else if (s.op === "committed") {
      const hadFailures = w.failures > 0;
      w = stepFn(w, { on: "committed" }).writes;
      if (hadFailures && w.failures === 0) observe("reach", "recovered-committed");
      observe(`step:${i}`, snap(w, { op: "committed" }));
    } else if (s.op === "failed") {
      const hadW = lastCommit.write.some((p) => w.paths.get(p) === "edited");
      const hadR = lastCommit.remove.some((p) => w.paths.get(p) === "edited");
      w = stepFn(w, { on: "failed", commit: lastCommit }).writes;
      if (lastCommit.write.length > 0 || lastCommit.remove.length > 0) observe("reach", "failed-recovered");
      if (hadW) observe("reach", "concurrent-edit-preserved");
      if (hadR) observe("reach", "concurrent-remove-reedit-preserved");
      observe(`step:${i}`, snap(w, { op: "failed" }));
    } else if (s.op === "retryIn") {
      const ms = retryFn(w, s.writeDelay);
      if (w.failures > 0 && ms === 60_000) observe("reach", "backoff-capped");
      observe(`step:${i}`, { op: "retryIn", ms });
    }
  }
}

const realWritesTarget: OracleTarget<WriteHistory> = {
  name: "real",
  kind: "real",
  drive: (p, o) => driveWrites(nextWrites, retryIn, p, o),
};
const toyWritesTarget: OracleTarget<WriteHistory> = {
  name: "toy",
  kind: "toy",
  drive: (p, o) => driveWrites(toyNextWrites, toyRetryIn, p, o),
};
const wOp = (dt: number, all: boolean, lookB: Look = "text", lookImg: Look = "text"): WriteHistory[number] => ({
  op: "write",
  dt,
  all,
  fileDelay: 2000,
  lookA: "text",
  lookB,
  lookC: "text",
  lookImg,
});

defineOracle<WriteHistory, WriteHistory, Observation[]>({
  id: "room.write-scheduler",
  law: {
    id: "room.write-scheduler",
    statement:
      "Dirty-file write scheduler preserves one state per path, batches lazy writes for fileDelay without extending wait on re-edit, dispatches due/all writes & removals, recovers failed commits without clobbering concurrent edits, and backs off exponentially up to 60s.",
    authority: "document/room/writes.ts",
  },
  arbitrary: Arbitrary.schema(WriteHistorySchema),
  states: [
    "waiting-seeded",
    "waiting-preserved-on-edit",
    "deferred-waiting",
    "due-written",
    "removed-flushed",
    "failed-recovered",
    "concurrent-edit-preserved",
    "concurrent-remove-reedit-preserved",
    "backoff-capped",
    "recovered-committed",
  ],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "lazy-delay-and-reedit-and-flush",
        enters: ["waiting-seeded", "waiting-preserved-on-edit", "deferred-waiting", "due-written", "removed-flushed"],
        build: () => [
          { op: "waiting", paths: [] },
          { op: "waiting", paths: ["c.md"] },
          { op: "stored", path: "c.md" },
          { op: "edited", paths: ["a.html", "b.css", "img.png"] },
          { op: "removed", path: "c.md" },
          wOp(0, false, "same", "asset"),
          { op: "edited", paths: ["a.html"] },
          wOp(1999, false),
          wOp(1, false),
        ],
      },
      {
        name: "failure-recovery-concurrent-edit-and-backoff-cap",
        enters: [
          "failed-recovered",
          "concurrent-edit-preserved",
          "concurrent-remove-reedit-preserved",
          "backoff-capped",
          "recovered-committed",
        ],
        build: () => [
          { op: "edited", paths: ["a.html", "b.css"] },
          { op: "removed", path: "c.md" },
          { op: "removed", path: "img.png" },
          wOp(0, true),
          { op: "edited", paths: ["b.css", "c.md"] },
          { op: "failed" },
          { op: "retryIn", writeDelay: 10_000 },
          { op: "failed" },
          { op: "failed" },
          { op: "failed" },
          { op: "retryIn", writeDelay: 10_000 },
          { op: "committed" },
          { op: "retryIn", writeDelay: 10_000 },
        ],
      },
    ],
  },
  targets: [realWritesTarget, toyWritesTarget],
  model: (plan) => runSyncModel(toyWritesTarget, plan),
  check: (_plan, trace, expected) =>
    differs("room.write-scheduler", "trace", publicTrace(trace), expected, "write scheduler trace differs from reference model") ?? pass,
  differential: { against: ["real", "toy"], project: publicTrace },
  calibrations: [
    {
      name: "catches-dropped-failed-write",
      law: "room.write-scheduler",
      history: "failure-recovery-concurrent-edit-and-backoff-cap",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "step:5" ? { ...o, value: { ...(o.value as Record<string, unknown>), paths: {} } } : o)),
    },
    {
      name: "catches-uncapped-retry-backoff",
      law: "room.write-scheduler",
      history: "failure-recovery-concurrent-edit-and-backoff-cap",
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "step:10" ? { ...o, value: { op: "retryIn", ms: 160_000 } } : o)),
    },
  ],
  determinism: true,
});

// ============================================================================
// Oracle 3: Document expiry lifecycle (`document/life/expiry.ts`)
// ============================================================================

const ExpiryEventSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("edit") }),
  Schema.Struct({ type: Schema.Literal("save") }),
  Schema.Struct({ type: Schema.Literal("delete") }),
  Schema.Struct({
    type: Schema.Literal("alarm"),
    now: Schema.Literals([1000, 50_000]),
    tabs: Schema.Literals([0, 1, 2]),
    busy: Schema.Literals([0, 1]),
    setting: Schema.Literals([24, 0, -1]),
    settingNull: Schema.Boolean,
  }),
]);
const ExpiryHistorySchema = Schema.Struct({
  init: Schema.Struct({ scratch: Schema.Boolean, modified: Schema.Boolean, disk: Schema.Boolean }),
  events: Schema.Array(ExpiryEventSchema).check(Schema.isMinLength(1), Schema.isMaxLength(12)),
});
type ExpiryHistory = typeof ExpiryHistorySchema.Type;

function driveExpiry(
  ofFn: typeof expiryOf,
  stepFn: typeof expiryStep,
  plan: ExpiryHistory,
  observe: (checkpoint: string, value: unknown) => void
): void {
  let state: Expiry = ofFn({
    ...(plan.init.scratch ? { scratch: true as const } : {}),
    ...(plan.init.modified ? { modified: 1234 } : {}),
    ...(plan.init.disk ? { disk: { path: "/tmp/doc" } } : {}),
  });
  observe("init", { state });
  observe(
    "reach",
    plan.init.disk ? "init-disk-kept" : plan.init.scratch ? "init-scratch" : plan.init.modified ? "init-modified-kept" : "init-unedited"
  );

  for (let i = 0; i < plan.events.length; i++) {
    const raw = plan.events[i]!;
    const ev: ExpiryEvent =
      raw.type === "alarm"
        ? { type: "alarm", now: raw.now, tabs: raw.tabs, busy: raw.busy, setting: raw.settingNull ? null : raw.setting }
        : raw;
    const prev = state;
    const res = stepFn(state, ev);
    state = res.state;
    if (prev === "deleted") observe("reach", "deleted-absorbing");
    if (prev === "unedited" && ev.type === "edit" && state === "kept") observe("reach", "unedited-edited-kept");
    if (prev === "scratch" && ev.type === "save" && state === "kept") observe("reach", "scratch-saved");
    if (prev === "kept" && ev.type === "save") observe("reach", "kept-resaved");
    if (prev === "unedited" && ev.type === "save") observe("reach", "unedited-save-noop");
    if (ev.type === "alarm" && res.effects.some((e) => e.type === "neverExpires")) observe("reach", "never-expires");
    if (ev.type === "alarm" && res.effects.some((e) => e.type === "alarmAt")) observe("reach", "unedited-postponed");
    if (ev.type === "alarm" && prev === "scratch" && state === "deleted") observe("reach", "scratch-destroyed");
    if (ev.type === "alarm" && prev === "unedited" && state === "deleted") observe("reach", "unedited-destroyed");
    if (ev.type === "delete" && prev !== "deleted" && state === "deleted") observe("reach", "owner-deleted");
    observe(`step:${i}`, { state, effects: res.effects });
  }
}

const realExpiryTarget: OracleTarget<ExpiryHistory> = {
  name: "real",
  kind: "real",
  drive: (p, o) => driveExpiry(expiryOf, expiryStep, p, o),
};
const toyExpiryTarget: OracleTarget<ExpiryHistory> = {
  name: "toy",
  kind: "toy",
  drive: (p, o) => driveExpiry(toyExpiryOf, toyExpiryStep, p, o),
};
const alarmEv = (
  tabs: 0 | 1 | 2 = 0,
  busy: 0 | 1 = 0,
  settingNull = false,
  now: 1000 | 50_000 = 1000
): ExpiryHistory["events"][number] => ({
  type: "alarm",
  now,
  tabs,
  busy,
  setting: 24,
  settingNull,
});

defineOracle<ExpiryHistory, ExpiryHistory, Observation[]>({
  id: "room.expiry-lifecycle",
  law: {
    id: "room.expiry-lifecycle",
    statement:
      "Document expiry classifies disk/scratch/modified/unedited deterministically, postpones open or busy unedited docs by 1h, destroys unedited idle and unsaved scratch docs, honors setting=null, and makes deleted absorbing.",
    authority: "document/life/expiry.ts",
  },
  arbitrary: Arbitrary.schema(ExpiryHistorySchema),
  states: [
    "init-disk-kept",
    "init-scratch",
    "init-modified-kept",
    "init-unedited",
    "unedited-edited-kept",
    "scratch-saved",
    "kept-resaved",
    "unedited-save-noop",
    "never-expires",
    "unedited-postponed",
    "scratch-destroyed",
    "unedited-destroyed",
    "owner-deleted",
    "deleted-absorbing",
  ],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "unedited-postpone-save-noop-and-destroy",
        enters: ["init-unedited", "unedited-save-noop", "never-expires", "unedited-postponed", "unedited-destroyed", "deleted-absorbing"],
        build: () => ({
          init: { scratch: false, modified: false, disk: false },
          events: [
            { type: "save" },
            alarmEv(0, 0, true),
            alarmEv(1, 0),
            alarmEv(0, 1),
            alarmEv(0, 0, false, 50_000),
            { type: "edit" },
            { type: "save" },
          ],
        }),
      },
      {
        name: "scratch-saved-and-owner-deleted",
        enters: ["init-scratch", "scratch-saved", "kept-resaved", "owner-deleted", "deleted-absorbing"],
        build: () => ({
          init: { scratch: true, modified: true, disk: false },
          events: [{ type: "edit" }, { type: "save" }, { type: "save" }, alarmEv(), { type: "delete" }, { type: "delete" }],
        }),
      },
      {
        name: "scratch-destroyed-even-when-open",
        enters: ["init-scratch", "scratch-destroyed"],
        build: () => ({ init: { scratch: true, modified: false, disk: false }, events: [alarmEv(2, 1)] }),
      },
      {
        name: "unedited-edited-to-kept",
        enters: ["init-unedited", "unedited-edited-kept"],
        build: () => ({ init: { scratch: false, modified: false, disk: false }, events: [{ type: "edit" }, { type: "edit" }, alarmEv()] }),
      },
      {
        name: "disk-init-kept",
        enters: ["init-disk-kept"],
        build: () => ({ init: { scratch: true, modified: false, disk: true }, events: [alarmEv()] }),
      },
      {
        name: "modified-init-kept",
        enters: ["init-modified-kept"],
        build: () => ({ init: { scratch: false, modified: true, disk: false }, events: [alarmEv()] }),
      },
    ],
  },
  targets: [realExpiryTarget, toyExpiryTarget],
  model: (plan) => runSyncModel(toyExpiryTarget, plan),
  check: (_plan, trace, expected) =>
    differs("room.expiry-lifecycle", "trace", publicTrace(trace), expected, "expiry trace differs from reference model") ?? pass,
  differential: { against: ["real", "toy"], project: publicTrace },
  calibrations: [
    {
      name: "catches-resurrected-deleted-doc",
      law: "room.expiry-lifecycle",
      history: "unedited-postpone-save-noop-and-destroy",
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "step:5" ? { ...o, value: { state: "kept", effects: [] } } : o)),
    },
    {
      name: "catches-wrong-postpone-delay",
      law: "room.expiry-lifecycle",
      history: "unedited-postpone-save-noop-and-destroy",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "step:2" ? { ...o, value: { state: "unedited", effects: [{ type: "alarmAt", at: 2000 }] } } : o
        ),
    },
  ],
  determinism: true,
});

// ============================================================================
// Oracle 4: Room session admission, Yjs sync convergence, attribution & push
// ============================================================================

const roomSessionSpec: OracleSpec<RoomHistory, RoomHistory, Observation[]> = {
  id: "room.session-sync-attribution",
  law: {
    id: "room.session-sync-attribution",
    statement:
      "Room enforces epoch admission, read-only drop, authentic author tags, awareness attribution & slot protection, server door refusal, conditional push, and peer/storage convergence on flush.",
    authority: "document/room/room.ts",
  },
  arbitrary: Arbitrary.schema(RoomHistorySchema),
  states: [
    "epoch-rejected",
    "readonly-dropped",
    "author-restored",
    "awareness-authenticated",
    "awareness-slot-protected",
    "server-refused",
    "push-refused",
    "push-stale",
    "push-binary",
    "flushed-converged",
  ],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "epoch-and-readonly-and-spoof",
        enters: ["epoch-rejected", "readonly-dropped", "author-restored", "flushed-converged"],
        build: () => [
          { op: "connect", peer: "ada", readOnly: false, epochMode: "stale" },
          { op: "connect", peer: "ada", readOnly: false, epochMode: "none" },
          { op: "tabEdit", peer: "ada", path: "index.html", kind: "append", text: "A", spoofVictim: false },
          { op: "connect", peer: "bo", readOnly: false, epochMode: "current" },
          { op: "tabEdit", peer: "bo", path: "index.html", kind: "prepend", text: "B", spoofVictim: true },
          { op: "connect", peer: "dee", readOnly: true, epochMode: "current" },
          { op: "tabEdit", peer: "dee", path: "index.html", kind: "append", text: "!", spoofVictim: false },
          { op: "flush" },
        ],
      },
      {
        name: "awareness-spoof-and-slot-protection",
        enters: ["awareness-authenticated", "awareness-slot-protected"],
        build: () => [
          { op: "connect", peer: "ada", readOnly: false, epochMode: "none" },
          { op: "awareness", peer: "ada", targetPeer: "ada", spoofName: true, withUser: true },
          { op: "connect", peer: "bo", readOnly: true, epochMode: "current" },
          { op: "awareness", peer: "bo", targetPeer: "ada", spoofName: false, withUser: true },
          { op: "leave", peer: "ada" },
        ],
      },
      {
        name: "server-refused-and-push-guards",
        enters: ["server-refused", "push-refused", "push-stale", "push-binary"],
        build: () => [
          { op: "serverAs", peer: "dee", canEdit: false, path: "index.html", text: "<p>s1</p>" },
          { op: "push", path: "index.html", text: "<p>p1</p>", etagMode: "none", canEdit: false },
          { op: "push", path: "index.html", text: "<p>p1</p>", etagMode: "stale", canEdit: true },
          { op: "push", path: "pic.png", text: "body", etagMode: "none", canEdit: true },
          { op: "push", path: "index.html", text: "<p>p2</p>", etagMode: "current", canEdit: true },
        ],
      },
    ],
  },
  targets: [realRoomTarget, toyRoomTarget],
  model: (plan) => runSyncModel(toyRoomTarget, plan),
  check: (_plan, trace, expected) =>
    differs("room.session-sync-attribution", "trace", publicTrace(trace), expected, "room step trace differs from reference model") ?? pass,
  differential: { against: ["real", "toy"], project: publicTrace },
  calibrations: [
    {
      name: "catches-readonly-edit-leak",
      law: "room.session-sync-attribution",
      history: "epoch-and-readonly-and-spoof",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "step:6" ? { ...o, value: { ...(o.value as Record<string, unknown>), applied: true } } : o)),
    },
    {
      name: "catches-unrestored-author-tag",
      law: "room.session-sync-attribution",
      history: "epoch-and-readonly-and-spoof",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "step:4"
            ? { ...o, value: { ...(o.value as Record<string, unknown>), authors: { "101": "evil:person", "102": "bo:person" } } }
            : o
        ),
    },
  ],
  determinism: true,
};

defineOracle<RoomHistory, RoomHistory, Observation[]>(roomSessionSpec);
