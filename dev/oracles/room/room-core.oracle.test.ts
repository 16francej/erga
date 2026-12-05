// Oracles for Room core, write scheduler, and participants/presence.
// Owned modules: document/room/{room,writes,participants}.ts.

import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { Arbitrary, Schema } from "effect";
import { Encoder, MSG_AWARENESS, roomMessage } from "../../../contracts/room/yjs.ts";
import type { Role } from "../../../document/model/access.ts";
import { files } from "../../../document/model/content.ts";
import {
  Participants,
  RESTING,
  step as workStep,
  working,
  type Tab,
  type TabSocket,
  type Work,
  type WorkEvent,
} from "../../../document/room/participants.ts";
import { Room, digest, type Participant } from "../../../document/room/room.ts";
import { NOTHING, nextWrites, retryIn, type Commit, type Look, type Writes } from "../../../document/room/writes.ts";
import { FileStore, StateStore, fileStoreOf, stateStoreOf } from "../../../document/store/storage.ts";
import type { Author } from "../../../shared/author.ts";
import { MemoryStorage } from "../../../tests/helpers/memory-store.ts";
import { defineOracle, differs, pass, type Observation, type OracleTarget } from "../index.ts";
import { RoomHistorySchema, realRoomTarget, toyRoomTarget, type RoomHistory } from "./room-driver.ts";
import { toyNextWrites, toyRetryIn, toyWorkStep, toyWorking } from "./toy.ts";

const runSyncModel = <H>(target: OracleTarget<H>, plan: H): Observation[] => {
  const trace: Observation[] = [];
  target.drive(plan, (checkpoint, value) => {
    if (checkpoint !== "reach") trace.push({ checkpoint, value });
  });
  return trace;
};
const publicTrace = (trace: readonly Observation[]) => trace.filter((o) => o.checkpoint !== "reach");

// ============================================================================
// 1. Room session, Yjs sync, attribution, live revocation, epoch & move(p,p)
// ============================================================================

defineOracle<RoomHistory, RoomHistory, Observation[]>({
  id: "room.session-sync-attribution",
  owns: ["document/room/room.ts"],
  law: {
    id: "room.session-sync-attribution",
    statement:
      "Room enforces epoch admission & immutability, live canEdit revocation, read-only drop, authentic author tags, awareness attribution & slot protection, server door refusal, conditional push, move(p,p) preservation, and convergence on flush.",
    authority: "document/room/room.ts",
  },
  arbitrary: Arbitrary.schema(RoomHistorySchema),
  states: [
    "epoch-rejected",
    "live-revoked",
    "epoch-protected",
    "readonly-dropped",
    "author-restored",
    "awareness-authenticated",
    "awareness-slot-protected",
    "server-refused",
    "push-refused",
    "push-stale",
    "push-binary",
    "move-self-noop",
    "flushed-converged",
  ],
  histories: {
    fixedSeeds: [0, 1],
    runs: 30,
    constructed: [
      {
        name: "epoch-revocation-tamper-and-spoof",
        enters: ["epoch-rejected", "live-revoked", "epoch-protected", "readonly-dropped", "author-restored", "flushed-converged"],
        build: () => [
          { op: "connect", peer: "ada", readOnly: false, epochMode: "stale" },
          { op: "connect", peer: "ada", readOnly: false, epochMode: "none" },
          { op: "tabEdit", peer: "ada", path: "index.html", kind: "append", text: "A", spoofVictim: false },
          { op: "tamperEpoch", peer: "ada", action: "overwrite" },
          { op: "tamperEpoch", peer: "ada", action: "delete" },
          { op: "connect", peer: "bo", readOnly: false, epochMode: "current" },
          { op: "tabEdit", peer: "bo", path: "index.html", kind: "prepend", text: "B", spoofVictim: true },
          { op: "revoke", peer: "bo" },
          { op: "tabEdit", peer: "bo", path: "index.html", kind: "append", text: "!", spoofVictim: false },
          { op: "connect", peer: "dee", readOnly: true, epochMode: "current" },
          { op: "tabEdit", peer: "dee", path: "index.html", kind: "append", text: "x", spoofVictim: false },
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
        name: "server-refused-push-guards-and-self-move",
        enters: ["server-refused", "push-refused", "push-stale", "push-binary", "move-self-noop"],
        build: () => [
          { op: "serverAs", peer: "dee", canEdit: false, path: "index.html", text: "<p>s1</p>" },
          { op: "push", path: "index.html", text: "<p>p1</p>", etagMode: "none", canEdit: false },
          { op: "push", path: "index.html", text: "<p>p1</p>", etagMode: "stale", canEdit: true },
          { op: "push", path: "pic.png", text: "body", etagMode: "none", canEdit: true },
          { op: "push", path: "index.html", text: "<p>p2</p>", etagMode: "current", canEdit: true },
          { op: "moveSelf", path: "index.html", canEdit: true },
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
      history: "epoch-revocation-tamper-and-spoof",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "step:8" ? { ...o, value: { ...(o.value as Record<string, unknown>), applied: true } } : o)),
    },
    {
      name: "catches-epoch-tamper",
      law: "room.session-sync-attribution",
      history: "epoch-revocation-tamper-and-spoof",
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "step:3" ? { ...o, value: { op: "tamperEpoch", epochIntact: false } } : o)),
    },
  ],
  determinism: true,
});

// ============================================================================
// 2. Room merged push etag, folder self-move, and lazy fileDelay timing
// ============================================================================

const PushEdgeSchema = Schema.Struct({
  roomSuffix: Schema.Literals([" room", " edited", "!"]),
  pushedText: Schema.Literals(["line1\nline2", "PUSHED\nline2"]),
  followupText: Schema.Literals(["final1", "final2"]),
  checkLazyTiming: Schema.Literal(false),
});
type PushEdge = {
  readonly roomSuffix: " room" | " edited" | "!";
  readonly pushedText: "line1\nline2" | "PUSHED\nline2";
  readonly followupText: "final1" | "final2";
  readonly checkLazyTiming: boolean;
};

const realPushEdgeTarget: OracleTarget<PushEdge> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    const storeData = new Map<string, Uint8Array>([
      ["index.html", new TextEncoder().encode("line1\nline2")],
      ["docs/a.html", new TextEncoder().encode("<p>a</p>")],
    ]);
    const fileLayer = Layer.succeed(FileStore, {
      list: Effect.sync(() => [...storeData.keys()]),
      read: (p) => Effect.sync(() => storeData.get(p) ?? null),
      write: (p, text) => Effect.sync(() => void storeData.set(p, new TextEncoder().encode(text))),
      remove: (p) => Effect.sync(() => void storeData.delete(p)),
    });
    const scope = Effect.runSync(Scope.make());
    try {
      const room = await Effect.runPromise(
        Room.make({ writeDelay: 60_000, fileDelay: 60_000 }).pipe(
          Effect.provide(StateStore.none.pipe(Layer.provideMerge(fileLayer))),
          Scope.provide(scope)
        )
      );
      const author: Author = { user: "ada", name: "Ada", color: "#2f6fec", kind: "person" };
      const ada: Participant = { act: { login: "ada" }, author, canEdit: () => true };
      const initialEtag = digest(storeData.get("index.html")!);
      room.as(ada, () => {
        const t = files(room.doc).get("index.html")!;
        t.insert(t.length, plan.roomSuffix);
      });
      const r1 = await Effect.runPromise(room.push("index.html", plan.pushedText, initialEtag, ada));
      const storageEtagAfterFirst = digest(storeData.get("index.html")!);
      const r2 = r1.ok ? await Effect.runPromise(room.push("index.html", plan.followupText, r1.etag, ada)) : null;

      // Self-move on folder preserves its file and folder entry.
      await Effect.runPromise(room.mkdir("docs", ada));
      await Effect.runPromise(room.move("docs", "docs", ada));
      const folderPreserved = room.exists("docs") === "folder" && room.text("docs/a.html") === "<p>a</p>";

      let noDoubleSleep = true;
      if (plan.checkLazyTiming) {
        const st = new MemoryStorage();
        await st.put("files/index.html", new TextEncoder().encode("<p>a</p>"));
        let wroteAt = 0;
        let done!: () => void;
        const waited = new Promise<void>((r) => {
          done = r;
        });
        const inner = stateStoreOf(st);
        const wrapped: typeof inner = {
          ...inner,
          commit: (c) =>
            Effect.tap(inner.commit(c), () =>
              Effect.sync(() => {
                if (c.write.length > 0 && wroteAt === 0) {
                  wroteAt = performance.now();
                  done();
                }
              })
            ),
        };
        const tScope = Effect.runSync(Scope.make());
        try {
          const timed = await Effect.runPromise(
            Room.make({ writeDelay: 40, fileDelay: 80 }).pipe(
              Effect.provideService(FileStore, fileStoreOf(st, { touch: async () => {} })),
              Effect.provideService(StateStore, wrapped),
              Scope.provide(tScope)
            )
          );
          const t0 = performance.now();
          timed.as(ada, () => files(timed.doc).get("index.html")!.insert(3, "z"));
          await waited;
          // Single sleep fires around writeDelay+fileDelay (~120ms); double sleep would be >= 160ms.
          noDoubleSleep = wroteAt - t0 < 155;
          observe("reach", "lazy-delay-timed");
        } finally {
          await Effect.runPromise(Scope.close(tScope, Exit.void));
        }
      }

      observe("out", {
        firstOk: r1.ok,
        etagMatchesStorage: r1.ok && r1.etag === storageEtagAfterFirst,
        secondOk: r2?.ok ?? false,
        folderPreserved,
        noDoubleSleep,
      });
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  },
};

defineOracle<
  PushEdge,
  PushEdge,
  { firstOk: boolean; etagMatchesStorage: boolean; secondOk: boolean; folderPreserved: boolean; noDoubleSleep: boolean }
>({
  id: "room.push-etag-folder-move-and-delay",
  owns: ["document/room/room.ts"],
  law: {
    id: "room.push-etag-folder-move-and-delay",
    statement:
      "Room.push returns the digest of the merged bytes written to storage so chained conditional pushes succeed; Room.move(dir,dir) preserves folders; lazy file writes do not double-sleep writeDelay after fileDelay.",
    authority: "document/room/room.ts",
  },
  arbitrary: Arbitrary.schema(PushEdgeSchema),
  states: ["lazy-delay-timed"],
  histories: {
    fixedSeeds: [0],
    runs: 8,
    fixed: [
      {
        name: "chained-push-and-lazy-timing",
        enters: ["lazy-delay-timed"],
        history: { roomSuffix: " edited", pushedText: "PUSHED\nline2", followupText: "final1", checkLazyTiming: true },
      },
    ],
  },
  targets: [realPushEdgeTarget],
  model: () => ({ firstOk: true, etagMatchesStorage: true, secondOk: true, folderPreserved: true, noDoubleSleep: true }),
  check: (_p, trace, expected) =>
    differs("room.push-etag-folder-move-and-delay", "out", trace.find((o) => o.checkpoint === "out")?.value, expected) ?? pass,
  calibrations: [
    {
      name: "catches-stale-merged-etag",
      law: "room.push-etag-folder-move-and-delay",
      history: "chained-push-and-lazy-timing",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "out" ? { ...o, value: { ...(o.value as Record<string, unknown>), etagMatchesStorage: false } } : o
        ),
    },
  ],
  determinism: true,
});

// ============================================================================
// 3. Dirty-file write scheduler (`document/room/writes.ts`)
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
      const beforeSince = w.since;
      const hadPaths = w.paths.size > 0;
      w = stepFn(w, { on: "waiting", paths: s.paths }).writes;
      if (s.paths.length > 0) observe("reach", "waiting-seeded");
      if (s.paths.length === 0 && hadPaths && w.since === beforeSince) observe("reach", "empty-waiting-preserves-since");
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
  owns: ["document/room/writes.ts"],
  law: {
    id: "room.write-scheduler",
    statement:
      "Dirty-file write scheduler preserves one state per path, preserves since on empty waiting([]), batches lazy writes for fileDelay without extending wait on re-edit, dispatches due/all writes & removals, recovers failed commits without clobbering concurrent edits, and caps retry backoff at 60s.",
    authority: "document/room/writes.ts",
  },
  arbitrary: Arbitrary.schema(WriteHistorySchema),
  states: [
    "waiting-seeded",
    "empty-waiting-preserves-since",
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
        name: "lazy-delay-empty-waiting-reedit-and-flush",
        enters: [
          "waiting-seeded",
          "empty-waiting-preserves-since",
          "waiting-preserved-on-edit",
          "deferred-waiting",
          "due-written",
          "removed-flushed",
        ],
        build: () => [
          { op: "waiting", paths: ["c.md"] },
          { op: "stored", path: "c.md" },
          { op: "edited", paths: ["a.html", "b.css", "img.png"] },
          { op: "removed", path: "c.md" },
          wOp(0, false, "same", "asset"),
          { op: "waiting", paths: [] },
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
      name: "catches-empty-waiting-clobbering-since",
      law: "room.write-scheduler",
      history: "lazy-delay-empty-waiting-reedit-and-flush",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "step:5" ? { ...o, value: { ...(o.value as Record<string, unknown>), since: 1 } } : o)),
    },
  ],
  determinism: true,
});

// ============================================================================
// 4. Participant work state machine + permissionsChanged + closed-room presence
// ============================================================================

const WorkEventSchema = Schema.Union([
  Schema.Struct({ on: Schema.Literal("call"), turn: Schema.NullOr(Schema.Literals(["t1", "t2"])) }),
  Schema.Struct({ on: Schema.Literal("answered") }),
  Schema.Struct({ on: Schema.Literal("idle") }),
  Schema.Struct({ on: Schema.Literal("done") }),
]);
const WorkHistorySchema = Schema.Array(WorkEventSchema).check(Schema.isMinLength(1), Schema.isMaxLength(16));
type WorkHistory = typeof WorkHistorySchema.Type;

function driveWork(stepFn: typeof workStep, workingFn: typeof working, plan: WorkHistory, observe: (c: string, v: unknown) => void): void {
  let w: Work = RESTING;
  for (let i = 0; i < plan.length; i++) {
    const e = plan[i]! as WorkEvent;
    const prev = w;
    const r = stepFn(w, e);
    w = r.work;
    if (r.effects.includes("mark")) observe("reach", "turn-marked");
    if (r.effects.includes("wait")) observe("reach", "idle-wait-started");
    if (r.effects.includes("stop") && e.on === "call") observe("reach", "wait-cancelled-by-call");
    if (r.effects.includes("ended") && e.on === "idle") observe("reach", "ended-by-idle");
    if (r.effects.includes("ended") && e.on === "done") observe("reach", "ended-by-done");
    if (e.on === "done" && !prev.waiting) observe("reach", "done-ignored-not-waiting");
    observe(`step:${i}`, { work: w, effects: r.effects, working: workingFn(w) });
  }
}

const realWorkTarget: OracleTarget<WorkHistory> = { name: "real", kind: "real", drive: (p, o) => driveWork(workStep, working, p, o) };
const toyWorkTarget: OracleTarget<WorkHistory> = { name: "toy", kind: "toy", drive: (p, o) => driveWork(toyWorkStep, toyWorking, p, o) };

defineOracle<WorkHistory, WorkHistory, Observation[]>({
  id: "room.participant-work",
  owns: ["document/room/participants.ts"],
  law: {
    id: "room.participant-work",
    statement:
      "Participants.step marks each new non-null turn once, tracks concurrent call depth, starts/stops idle wait around calls, and emits ended iff transitioning out of waiting.",
    authority: "document/room/participants.ts#step,#working",
  },
  arbitrary: Arbitrary.schema(WorkHistorySchema),
  states: ["turn-marked", "idle-wait-started", "wait-cancelled-by-call", "ended-by-idle", "ended-by-done", "done-ignored-not-waiting"],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "turn-lifecycle-and-overlapping-calls",
        enters: [
          "turn-marked",
          "idle-wait-started",
          "wait-cancelled-by-call",
          "ended-by-idle",
          "ended-by-done",
          "done-ignored-not-waiting",
        ],
        build: () => [
          { on: "done" },
          { on: "call", turn: "t1" },
          { on: "call", turn: "t1" },
          { on: "done" },
          { on: "answered" },
          { on: "answered" },
          { on: "call", turn: null },
          { on: "answered" },
          { on: "idle" },
          { on: "call", turn: "t2" },
          { on: "answered" },
          { on: "done" },
        ],
      },
    ],
  },
  targets: [realWorkTarget, toyWorkTarget],
  model: (plan) => runSyncModel(toyWorkTarget, plan),
  check: (_p, trace, expected) =>
    differs("room.participant-work", "trace", publicTrace(trace), expected, "participant work trace differs from toy") ?? pass,
  differential: { against: ["real", "toy"], project: publicTrace },
  calibrations: [
    {
      name: "catches-missed-mark",
      law: "room.participant-work",
      history: "turn-lifecycle-and-overlapping-calls",
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "step:1" ? { ...o, value: { ...(o.value as object), effects: [] } } : o)),
    },
  ],
  determinism: true,
});

// Participants stateful runtime invariants: permissionsChanged updates canEdit(), closed-room presence anti-spoof + shell JSON presence, done() cuts version when resting.
const ParticipantsOpsSchema = Schema.Struct({
  newRole: Schema.Literals(["viewer", "none"]),
  spoofNull: Schema.Boolean,
});
type ParticipantsOps = typeof ParticipantsOpsSchema.Type;

const realParticipantsTarget: OracleTarget<ParticipantsOps> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    interface FakeSock extends TabSocket {
      tab: Tab;
      closedCode: number | null;
      sent: (string | Uint8Array)[];
    }
    const makeSock = (tab: Tab): FakeSock => ({
      tab,
      closedCode: null,
      sent: [],
      send(m) {
        this.sent.push(m);
      },
      close(code) {
        this.closedCode = code ?? 1000;
        socks.delete(this);
      },
    });
    const socks = new Set<FakeSock>();
    let open = false;
    let cutCalls = 0;
    const participants = new Participants<FakeSock>(
      {
        all: () => [...socks],
        tabOf: (s) => s.tab,
        keep: (s, t) => {
          s.tab = t;
        },
      },
      {
        isOpen: () => open,
        reopen: () => Effect.succeed(false),
        activity: () => {},
        viewed: () => Effect.succeed(null),
        greet: () => {},
        avatarOf: () => undefined,
        hello: async () => ({ type: "hello" }),
        joined: () => {},
        left: () => {},
        cutVersion: async () => {
          cutCalls++;
          return `v${cutCalls}`;
        },
        setTitle: async () => true,
      }
    );

    // 1. Closed-room presence anti-spoof + shell JSON presence (zero binary frames to shell).
    const adaWs = makeSock({ id: "t-ada", readOnly: false, epoch: null, person: { id: "ada", name: "Ada" }, events: true });
    const bobWs = makeSock({ id: "t-bob", readOnly: false, epoch: null, person: { id: "bob", name: "Bob" }, events: true });
    const shellWs = makeSock({
      id: "t-shell",
      readOnly: false,
      epoch: null,
      person: { id: "ada", name: "Ada" },
      events: true,
      shell: true,
    });
    socks.add(adaWs);
    socks.add(bobWs);
    socks.add(shellWs);

    const encAw = (client: number, clock: number, state: unknown) => {
      const e = new Encoder();
      e.writeUint(1);
      e.writeUint(client);
      e.writeUint(clock);
      e.writeString(JSON.stringify(state));
      return roomMessage(MSG_AWARENESS, (w) => w.writeBytes(e.toBytes()));
    };
    await Effect.runPromise(participants.message(adaWs, encAw(111, 1, { user: { name: "Ada" }, cursor: null })));
    const bobFrame = plan.spoofNull ? encAw(111, 2, null) : encAw(111, 2, { user: { name: "Bob" }, cursor: null });
    const adaBefore = adaWs.sent.length;
    await Effect.runPromise(participants.message(bobWs, bobFrame));
    const bobBlocked = adaWs.sent.length === adaBefore;
    const shellBinaryCount = shellWs.sent.filter((m) => m instanceof Uint8Array).length;
    const shellPresenceMsgs = shellWs.sent
      .filter((m): m is string => typeof m === "string")
      .map((s) => JSON.parse(s) as { type?: string; list?: { client: number; user: Author }[] })
      .filter((m) => m.type === "presence");
    const shellHasAdaOnly =
      shellPresenceMsgs.length > 0 && shellPresenceMsgs.at(-1)!.list!.some((p) => p.client === 111 && p.user.user === "ada");

    // 2. Open room -> permissionsChanged updates Entry.canEdit() & closes socket; done() on resting participant cuts version.
    const storeData = new Map<string, Uint8Array>([["index.html", new TextEncoder().encode("<p>hi</p>")]]);
    const fileLayer = Layer.succeed(FileStore, {
      list: Effect.sync(() => [...storeData.keys()]),
      read: (p) => Effect.sync(() => storeData.get(p) ?? null),
      write: (p, text) => Effect.sync(() => void storeData.set(p, new TextEncoder().encode(text))),
      remove: (p) => Effect.sync(() => void storeData.delete(p)),
    });
    const scope = Effect.runSync(Scope.make());
    try {
      const room = await Effect.runPromise(
        Room.make({ writeDelay: 60_000, fileDelay: 60_000 }).pipe(
          Effect.provide(StateStore.none.pipe(Layer.provideMerge(fileLayer))),
          Scope.provide(scope)
        )
      );
      open = true;
      participants.opened(room, null);
      const boWs = makeSock({
        id: "t-bo",
        readOnly: false,
        epoch: null,
        person: { id: "bo", name: "Bo" },
        events: true,
        who: { login: "bo" },
      });
      socks.add(boWs);
      participants.join(boWs, boWs.tab);
      const boEntry = participants.of({ id: "bo", name: "Bo" });
      const boAgent = participants.of({ id: "bo", name: "Bo" }, "their agent");
      const newRole: Role | null = plan.newRole === "none" ? null : "viewer";
      await participants.permissionsChanged(async () => newRole);
      const cutsBeforeDone = cutCalls;
      participants.done(boAgent);
      await participants.lastTurn(boAgent);
      observe("out", {
        bobBlocked,
        shellBinaryCount,
        shellHasAdaOnly,
        socketClosedCode: boWs.closedCode,
        entryCanEdit: boEntry.canEdit(),
        agentCanEdit: boAgent.canEdit(),
        doneCutVersion: cutCalls === cutsBeforeDone + 1,
      });
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  },
};

defineOracle<
  ParticipantsOps,
  ParticipantsOps,
  {
    bobBlocked: boolean;
    shellBinaryCount: number;
    shellHasAdaOnly: boolean;
    socketClosedCode: number;
    entryCanEdit: boolean;
    agentCanEdit: boolean;
    doneCutVersion: boolean;
  }
>({
  id: "room.participants-permissions-presence-and-done",
  owns: ["document/room/participants.ts", "document/room/room.ts"],
  law: {
    id: "room.participants-permissions-presence-and-done",
    statement:
      "Closed-room awareness blocks cross-user clientID overwrite/erasure and sends JSON presence (never binary) to shell tabs; permissionsChanged updates Entry.canEdit() for person & agents and closes downgraded sockets; Participants.done() cuts a version even when no HTTP call is waiting.",
    authority: "document/room/participants.ts",
  },
  arbitrary: Arbitrary.schema(ParticipantsOpsSchema),
  histories: {
    fixedSeeds: [0],
    runs: 8,
    fixed: [
      { name: "downgrade-viewer-and-null-spoof", history: { newRole: "viewer", spoofNull: true } },
      { name: "revoke-none-and-overwrite-spoof", history: { newRole: "none", spoofNull: false } },
    ],
  },
  targets: [realParticipantsTarget],
  model: (plan) => ({
    bobBlocked: true,
    shellBinaryCount: 0,
    shellHasAdaOnly: true,
    socketClosedCode: plan.newRole === "none" ? 4403 : 4408,
    entryCanEdit: false,
    agentCanEdit: false,
    doneCutVersion: true,
  }),
  check: (_p, trace, expected) =>
    differs("room.participants-permissions-presence-and-done", "out", trace.find((o) => o.checkpoint === "out")?.value, expected) ?? pass,
  calibrations: [
    {
      name: "catches-stale-canEdit-after-downgrade",
      law: "room.participants-permissions-presence-and-done",
      history: "downgrade-viewer-and-null-spoof",
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "out" ? { ...o, value: { ...(o.value as object), entryCanEdit: true } } : o)),
    },
  ],
  determinism: true,
});
