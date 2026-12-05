// Oracles for Document Life (expiry, idle, phase) and History (cuts, versions, history restore).
// Owned modules: document/life/{expiry,idle,phase}.ts, document/history/{cuts,versions,history}.ts.

import * as Effect from "effect/Effect";
import { Arbitrary, Schema } from "effect";
import { nextCut, type CutEvent, type Cuts } from "../../../document/history/cuts.ts";
import { History, type Open as HistoryOpen } from "../../../document/history/history.ts";
import {
  cleanDescription,
  fallbackDescription,
  unifiedDiff,
  versionId,
  versionNumber,
  Versions,
} from "../../../document/history/versions.ts";
import type { DocumentDeps, DocumentDirectory, DocumentInfo, FileData } from "../../../document/life/document.ts";
import { expiryOf, expiryStep, type Expiry, type ExpiryEvent } from "../../../document/life/expiry.ts";
import { idleStep, RESTING as IDLE_RESTING, type Idle, type IdleEvent } from "../../../document/life/idle.ts";
import { next as phaseNext, type Phase, type PhaseDo, type PhaseEvent } from "../../../document/life/phase.ts";
import { kvOf } from "../../../document/store/storage.ts";
import { MemoryBlobs, MemoryStorage } from "../../../tests/helpers/memory-store.ts";
import { defineOracle, differs, pass, violation, type Observation, type OracleTarget } from "../index.ts";
import { toyExpiryOf, toyExpiryStep, toyIdleStep, toyNextCut, toyPhaseNext } from "./toy.ts";

const runSyncModel = <H>(target: OracleTarget<H>, plan: H): Observation[] => {
  const trace: Observation[] = [];
  target.drive(plan, (checkpoint, value) => {
    if (checkpoint !== "reach") trace.push({ checkpoint, value });
  });
  return trace;
};
const publicTrace = (trace: readonly Observation[]) => trace.filter((o) => o.checkpoint !== "reach");

// ============================================================================
// 1. Document expiry lifecycle (`document/life/expiry.ts`)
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
  owns: ["document/life/expiry.ts"],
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
          events: [{ type: "save" }, alarmEv(0, 0, true), alarmEv(1, 0), alarmEv(0, 1), alarmEv(0, 0, false, 50_000), { type: "edit" }],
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
        build: () => ({ init: { scratch: false, modified: false, disk: false }, events: [{ type: "edit" }, alarmEv()] }),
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
  check: (_p, trace, expected) =>
    differs("room.expiry-lifecycle", "trace", publicTrace(trace), expected, "expiry trace differs from toy") ?? pass,
  differential: { against: ["real", "toy"], project: publicTrace },
  calibrations: [
    {
      name: "catches-resurrected-deleted-doc",
      law: "room.expiry-lifecycle",
      history: "unedited-postpone-save-noop-and-destroy",
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "step:5" ? { ...o, value: { state: "kept", effects: [] } } : o)),
    },
  ],
  determinism: true,
});

// ============================================================================
// 2. Document idle close lifecycle (`document/life/idle.ts`)
// ============================================================================

const IdleStepSchema = Schema.Union([
  Schema.Struct({ on: Schema.Literal("activity"), dt: Schema.Literals([0, 500, 5000]) }),
  Schema.Struct({ on: Schema.Literal("hold") }),
  Schema.Struct({ on: Schema.Literal("release"), dt: Schema.Literals([0, 500]) }),
  Schema.Struct({ on: Schema.Literal("timer") }),
  Schema.Struct({ on: Schema.Literal("cut"), dt: Schema.Literals([0, 2000, 60_000]), closable: Schema.Boolean, quiet: Schema.Boolean }),
  Schema.Struct({
    on: Schema.Literal("flushed"),
    dt: Schema.Literals([0, 2000, 60_000]),
    same: Schema.Boolean,
    quiet: Schema.Boolean,
    saved: Schema.Boolean,
  }),
]);
const IdleHistorySchema = Schema.Struct({
  ms: Schema.Literals([500, 60_000]),
  events: Schema.Array(IdleStepSchema).check(Schema.isMinLength(1), Schema.isMaxLength(18)),
});
type IdleHistory = typeof IdleHistorySchema.Type;

function driveIdle(stepFn: typeof idleStep, plan: IdleHistory, observe: (c: string, v: unknown) => void): void {
  let state: Idle = IDLE_RESTING;
  let now = 100_000;
  for (let i = 0; i < plan.events.length; i++) {
    const raw = plan.events[i]!;
    if ("dt" in raw) now += raw.dt;
    const ev: IdleEvent =
      raw.on === "activity"
        ? { on: "activity", now }
        : raw.on === "hold"
          ? { on: "hold" }
          : raw.on === "release"
            ? { on: "release", now }
            : raw.on === "timer"
              ? { on: "timer" }
              : raw.on === "cut"
                ? { on: "cut", now, closable: raw.closable, quiet: raw.quiet }
                : { on: "flushed", now, same: raw.same, quiet: raw.quiet, saved: raw.saved };
    const prevBusy = state.busy;
    const res = stepFn(state, ev, plan.ms);
    state = res.state;
    if (ev.on === "release" && prevBusy === 0 && state.busy === 0) observe("reach", "release-clamped-zero");
    if (res.do?.do === "cut") observe("reach", "entered-cutting");
    if (res.do?.do === "flush") observe("reach", "entered-flushing");
    if (res.do?.do === "close") observe("reach", "closed-idle");
    if (ev.on === "cut" && !ev.closable && state.at === "resting") observe("reach", "not-closable-rest");
    if (ev.on === "flushed" && !ev.same && state.at === "resting") observe("reach", "other-room-rest");
    if (ev.on === "flushed" && ev.same && !ev.saved && res.do?.do === "wait") observe("reach", "unsaved-retry");
    observe(`step:${i}`, { state, do: res.do ?? null });
  }
}

const realIdleTarget: OracleTarget<IdleHistory> = { name: "real", kind: "real", drive: (p, o) => driveIdle(idleStep, p, o) };
const toyIdleTarget: OracleTarget<IdleHistory> = { name: "toy", kind: "toy", drive: (p, o) => driveIdle(toyIdleStep, p, o) };

defineOracle<IdleHistory, IdleHistory, Observation[]>({
  id: "room.idle-lifecycle",
  owns: ["document/life/idle.ts"],
  law: {
    id: "room.idle-lifecycle",
    statement:
      "idleStep clamps busy >= 0 on release, transitions waiting->cutting->flushing->resting(close) iff idle & saved & quiet & same, rests when unclosable/other-room, and re-arms wait on remaining time or min(ms, 1000).",
    authority: "document/life/idle.ts",
  },
  arbitrary: Arbitrary.schema(IdleHistorySchema),
  states: [
    "release-clamped-zero",
    "entered-cutting",
    "entered-flushing",
    "closed-idle",
    "not-closable-rest",
    "other-room-rest",
    "unsaved-retry",
  ],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "idle-close-retry-and-unbalanced-release",
        enters: [
          "release-clamped-zero",
          "entered-cutting",
          "entered-flushing",
          "closed-idle",
          "not-closable-rest",
          "other-room-rest",
          "unsaved-retry",
        ],
        build: () => ({
          ms: 60_000,
          events: [
            { on: "release", dt: 0 },
            { on: "timer" },
            { on: "cut", dt: 60_000, closable: true, quiet: true },
            { on: "flushed", dt: 0, same: true, quiet: true, saved: false },
            { on: "timer" },
            { on: "cut", dt: 60_000, closable: true, quiet: true },
            { on: "flushed", dt: 0, same: true, quiet: true, saved: true },
            { on: "activity", dt: 0 },
            { on: "timer" },
            { on: "cut", dt: 60_000, closable: false, quiet: true },
            { on: "activity", dt: 0 },
            { on: "timer" },
            { on: "cut", dt: 60_000, closable: true, quiet: true },
            { on: "flushed", dt: 0, same: false, quiet: true, saved: true },
          ],
        }),
      },
    ],
  },
  targets: [realIdleTarget, toyIdleTarget],
  model: (plan) => runSyncModel(toyIdleTarget, plan),
  check: (_p, trace, expected) =>
    differs("room.idle-lifecycle", "trace", publicTrace(trace), expected, "idle trace differs from toy") ?? pass,
  differential: { against: ["real", "toy"], project: publicTrace },
  calibrations: [
    {
      name: "catches-negative-busy-underflow",
      law: "room.idle-lifecycle",
      history: "idle-close-retry-and-unbalanced-release",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "step:0" ? { ...o, value: { ...(o.value as object), state: { at: "waiting", busy: -1, last: 100_000 } } } : o
        ),
    },
  ],
  determinism: true,
});

// ============================================================================
// 3. Document phase lifecycle (`document/life/phase.ts`)
// ============================================================================

const PhaseEvSchema = Schema.Union([
  Schema.Struct({ on: Schema.Literal("use") }),
  Schema.Struct({ on: Schema.Literal("load"), succeeds: Schema.Boolean }),
  Schema.Struct({ on: Schema.Literal("loaded"), ok: Schema.Boolean }),
  Schema.Struct({ on: Schema.Literal("closing") }),
  Schema.Struct({ on: Schema.Literal("closed") }),
  Schema.Struct({ on: Schema.Literal("destroy") }),
  Schema.Struct({ on: Schema.Literal("destroying") }),
  Schema.Struct({ on: Schema.Literal("destroyed") }),
]);
const PhaseHistorySchema = Schema.Array(PhaseEvSchema).check(Schema.isMinLength(1), Schema.isMaxLength(16));
type PhaseHistory = typeof PhaseHistorySchema.Type;

function drivePhase(stepFn: typeof phaseNext, plan: PhaseHistory, observe: (c: string, v: unknown) => void): void {
  let phase: Phase<string> = { is: "closed" };
  let seq = 0;
  const loadTags = new WeakMap<Promise<unknown>, string | null>();
  const doneTags = new WeakMap<Promise<unknown>, string>();
  for (let i = 0; i < plan.length; i++) {
    const raw = plan[i]!;
    const roomTag = `room-${++seq}`;
    let ev: PhaseEvent<string>;
    if (raw.on === "load") {
      const p = raw.succeeds ? Promise.resolve(roomTag) : Promise.reject(new Error("fail"));
      p.catch(() => {});
      loadTags.set(p, raw.succeeds ? roomTag : null);
      ev = { on: "load", load: p };
    } else if (raw.on === "loaded") {
      ev = { on: "loaded", opened: raw.ok ? roomTag : null };
    } else if (raw.on === "closing") {
      const p = Promise.resolve();
      doneTags.set(p, `close-${seq}`);
      ev = { on: "closing", done: p };
    } else if (raw.on === "destroying") {
      const p = Promise.resolve();
      doneTags.set(p, `destroy-${seq}`);
      ev = { on: "destroying", done: p };
    } else {
      ev = { on: raw.on };
    }
    const prevPhase = phase;
    const res: { phase: Phase<string>; do?: PhaseDo<string> } = stepFn(phase, ev);
    phase = res.phase;
    let action: Record<string, unknown> | null = null;
    if (res.do) {
      if (res.do.do === "teardown") {
        const tag = prevPhase.is === "open" ? prevPhase.opened : prevPhase.is === "opening" ? (loadTags.get(prevPhase.load) ?? null) : null;
        observe("reach", tag ? "teardown-with-room" : "teardown-null");
        action = { do: "teardown", isPromise: res.do.room instanceof Promise, expectedRoom: tag };
      } else if (res.do.do === "await") {
        observe("reach", "use-await");
        action = { do: "await", load: loadTags.get(res.do.load) ?? "unknown" };
      } else if (res.do.do === "wait") {
        observe("reach", "wait-done");
        action = { do: "wait", done: doneTags.get(res.do.done) ?? "unknown" };
      } else if (res.do.do === "refuse") {
        observe("reach", "use-refused");
        action = { do: "refuse" };
      } else if (res.do.do === "load") {
        observe("reach", "use-load");
        action = { do: "load" };
      } else {
        observe("reach", "use-open");
        action = { do: "use", opened: res.do.opened };
      }
    }
    observe(`step:${i}`, { phase: phase.is, action });
  }
}

const realPhaseTarget: OracleTarget<PhaseHistory> = { name: "real", kind: "real", drive: (p, o) => drivePhase(phaseNext, p, o) };
const toyPhaseTarget: OracleTarget<PhaseHistory> = { name: "toy", kind: "toy", drive: (p, o) => drivePhase(toyPhaseNext, p, o) };

defineOracle<PhaseHistory, PhaseHistory, Observation[]>({
  id: "room.phase-lifecycle",
  owns: ["document/life/phase.ts"],
  law: {
    id: "room.phase-lifecycle",
    statement:
      "phase.next serializes opens, awaits in-flight loads/closes, refuses use while destroying, ignores stale loaded/closed/destroyed transitions, and resolves teardown room promises to the live room or null.",
    authority: "document/life/phase.ts",
  },
  arbitrary: Arbitrary.schema(PhaseHistorySchema),
  states: ["use-load", "use-await", "use-open", "wait-done", "use-refused", "teardown-with-room", "teardown-null"],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "full-phase-cycle-and-destroy-races",
        enters: ["use-load", "use-await", "use-open", "wait-done", "use-refused", "teardown-with-room", "teardown-null"],
        build: () => [
          { on: "use" },
          { on: "load", succeeds: true },
          { on: "use" },
          { on: "destroy" },
          { on: "loaded", ok: false },
          { on: "load", succeeds: false },
          { on: "loaded", ok: true },
          { on: "use" },
          { on: "destroy" },
          { on: "closing" },
          { on: "use" },
          { on: "destroy" },
          { on: "closed" },
          { on: "destroy" },
          { on: "destroying" },
          { on: "use" },
          { on: "destroy" },
          { on: "destroyed" },
        ],
      },
    ],
  },
  targets: [realPhaseTarget, toyPhaseTarget],
  model: (plan) => runSyncModel(toyPhaseTarget, plan),
  check: (_p, trace, expected) =>
    differs("room.phase-lifecycle", "trace", publicTrace(trace), expected, "phase trace differs from toy") ?? pass,
  differential: { against: ["real", "toy"], project: publicTrace },
  calibrations: [
    {
      name: "catches-use-allowed-while-destroying",
      law: "room.phase-lifecycle",
      history: "full-phase-cycle-and-destroy-races",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "step:15" ? { ...o, value: { phase: "destroying", action: { do: "load" } } } : o)),
    },
  ],
  determinism: true,
});

// ============================================================================
// 4. History cuts state machine (`document/history/cuts.ts`)
// ============================================================================

const CutEventSchema = Schema.Union([
  Schema.Struct({ on: Schema.Literal("edit"), author: Schema.NullOr(Schema.Literals(["ada", "bo"])) }),
  Schema.Struct({ on: Schema.Literal("cut") }),
  Schema.Struct({ on: Schema.Literal("cut-ended"), ok: Schema.Boolean }),
  Schema.Struct({ on: Schema.Literal("reset") }),
]);
const CutHistorySchema = Schema.Array(CutEventSchema).check(Schema.isMinLength(1), Schema.isMaxLength(18));
type CutHistory = typeof CutHistorySchema.Type;

function driveCuts(stepFn: typeof nextCut, plan: CutHistory, observe: (c: string, v: unknown) => void): void {
  let state: Cuts = { is: "clean" };
  for (let i = 0; i < plan.length; i++) {
    const ev = plan[i]! as CutEvent;
    const prev = state;
    const res = stepFn(state, ev);
    state = res.cuts;
    if (prev.is === "clean" && ev.on === "edit") observe("reach", "burst-started");
    if (prev.is === "cutting" && ev.on === "edit") observe("reach", "edit-during-cut");
    if (prev.is === "cutting" && ev.on === "cut") observe("reach", "reentrant-cut-ignored");
    if (prev.is === "cutting" && ev.on === "cut-ended" && ev.ok && state.is === "clean") observe("reach", "cut-cleaned");
    if (prev.is === "cutting" && ev.on === "cut-ended" && !ev.ok && prev.taken) observe("reach", "cut-failed-restored");
    if (ev.on === "reset") observe("reach", "reset-clean");
    observe(`step:${i}`, { cuts: state, effects: res.effects });
  }
}

const realCutsTarget: OracleTarget<CutHistory> = { name: "real", kind: "real", drive: (p, o) => driveCuts(nextCut, p, o) };
const toyCutsTarget: OracleTarget<CutHistory> = { name: "toy", kind: "toy", drive: (p, o) => driveCuts(toyNextCut, p, o) };

defineOracle<CutHistory, CutHistory, Observation[]>({
  id: "room.history-cuts",
  owns: ["document/history/cuts.ts"],
  law: {
    id: "room.history-cuts",
    statement:
      "nextCut deduplicates burst authors, ignores re-entrant cut while cutting, queues concurrent after-edits, restores taken ∪ after on failure, and emits exact uncut/max/idle/stop/clean effects.",
    authority: "document/history/cuts.ts",
  },
  arbitrary: Arbitrary.schema(CutHistorySchema),
  states: ["burst-started", "edit-during-cut", "reentrant-cut-ignored", "cut-cleaned", "cut-failed-restored", "reset-clean"],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "burst-concurrent-failure-and-reset",
        enters: ["burst-started", "edit-during-cut", "reentrant-cut-ignored", "cut-cleaned", "cut-failed-restored", "reset-clean"],
        build: () => [
          { on: "cut" },
          { on: "edit", author: "bo" },
          { on: "cut-ended", ok: false },
          { on: "edit", author: "ada" },
          { on: "edit", author: "ada" },
          { on: "cut" },
          { on: "cut" },
          { on: "cut-ended", ok: false },
          { on: "cut" },
          { on: "edit", author: "bo" },
          { on: "cut-ended", ok: false },
          { on: "cut" },
          { on: "cut-ended", ok: true },
          { on: "edit", author: null },
          { on: "reset" },
        ],
      },
    ],
  },
  targets: [realCutsTarget, toyCutsTarget],
  model: (plan) => runSyncModel(toyCutsTarget, plan),
  check: (_p, trace, expected) =>
    differs("room.history-cuts", "trace", publicTrace(trace), expected, "cuts trace differs from toy") ?? pass,
  differential: { against: ["real", "toy"], project: publicTrace },
  calibrations: [
    {
      name: "catches-lost-burst-on-failed-cut",
      law: "room.history-cuts",
      history: "burst-concurrent-failure-and-reset",
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "step:7" ? { ...o, value: { cuts: { is: "clean" }, effects: [] } } : o)),
    },
  ],
  determinism: true,
});

// ============================================================================
// 5. Versions store & helpers (`document/history/versions.ts`)
// ============================================================================

const VersionsPlanSchema = Schema.Struct({
  text1: Schema.Literals(["<h1>One</h1>", "line1\nline2"]),
  text2: Schema.Literals(["<h1>Two</h1>", "line1\nline2\nline3"]),
  includeProto: Schema.Boolean,
  useBlobs: Schema.Boolean,
  descRaw: Schema.Literals(['"Tightened pricing intro."', "  One two three four five six seven eight nine  ", ""]),
});
type VersionsPlan = typeof VersionsPlanSchema.Type;

const realVersionsTarget: OracleTarget<VersionsPlan> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    const st = new MemoryStorage();
    const blobs = plan.useBlobs ? new MemoryBlobs() : undefined;
    const enc = (s: string) => new TextEncoder().encode(s);
    let clock = 1_700_000_000_000;
    const vs = new Versions(kvOf(st), () => (clock += 1000), blobs);

    const m1 = new Map<string, Uint8Array>([["index.html", enc(plan.text1)]]);
    if (plan.includeProto) m1.set("__proto__", enc("proto-data"));
    const c1 = await Effect.runPromise(vs.cut(m1, "index.html", ["ada"], "First version", ["drafts"]));
    const dedup = await Effect.runPromise(vs.cut(m1, "index.html", ["bo"], null, ["drafts"]));
    const m2 = new Map<string, Uint8Array>([
      ["index.html", enc(plan.text2)],
      ["bin.dat", new Uint8Array([0xff, 0x00, 0xfe])],
    ]);
    if (plan.includeProto) m2.set("__proto__", enc("proto-data-2"));
    const c2 = await Effect.runPromise(vs.cut(m2, "index.html", ["bo", "ada", "bo"]));
    await Effect.runPromise(vs.describe(c2!.version.n, "Updated page"));
    const got2 = await Effect.runPromise(vs.get(2));
    const listedNan = await Effect.runPromise(vs.list({ limit: Number.NaN }));
    const listed1 = await Effect.runPromise(vs.list({ before: 2, limit: 1 }));
    const changes = await Effect.runPromise(vs.changes(c1!.version, c2!.version));
    const udiff = unifiedDiff(m1, m2);
    const fallback = fallbackDescription(changes);
    const cleaned = cleanDescription(plan.descRaw);
    const protoFileRead = plan.includeProto ? await Effect.runPromise(vs.file(c1!.version, "__proto__")) : null;
    const toStringRead = await Effect.runPromise(vs.file(c1!.version, "toString"));
    const entries2 = await Effect.runPromise(vs.entries(c2!.version));
    const files2 = await Effect.runPromise(vs.files(c2!.version));
    const filteredDiff = unifiedDiff(m1, m2, { path: "index.html", context: 1 });
    const truncDiff = unifiedDiff(m1, m2, { maxChars: 20 });
    const fbFirst = fallbackDescription({ added: [], removed: [], changed: [] }, true);
    const fbNone = fallbackDescription({ added: [], removed: [], changed: [] }, false);
    const fbMany = fallbackDescription({ added: ["a", "b", "c"], removed: ["d"], changed: ["e", "f"] });
    const badVerNums = [0, -1, 1.5, "0", "abc", null, {}, "v0", "100000000", 100_000_000].every((x) => versionNumber(x) === null);

    observe("out", {
      v1Id: c1?.version.id === versionId(1),
      dedupNull: dedup === null,
      v2AuthorsSorted: JSON.stringify(c2?.version.authors) === JSON.stringify(["ada", "bo"]),
      described: got2?.description === "Updated page",
      nanLimitClamped: listedNan.versions.length === 2 && listedNan.total === 2,
      beforePageOk: listed1.versions.length === 1 && listed1.versions[0]!.n === 1,
      protoKept:
        !plan.includeProto || (Object.hasOwn(c1!.version.files, "__proto__") && new TextDecoder().decode(protoFileRead!) === "proto-data"),
      noProtoLeak: toStringRead === null,
      nineDigitAgrees: badVerNums && versionNumber(99_999_999) === 99_999_999 && versionNumber("v99999999") === 99_999_999,
      diffHasBin:
        udiff.diff.includes("Binary file bin.dat added") &&
        changes.added.includes("bin.dat") &&
        filteredDiff.files.length === 1 &&
        filteredDiff.files[0] === "index.html" &&
        truncDiff.diff.includes("diff is cut here"),
      fallbackValid:
        fallback.startsWith("Edited ") &&
        fallback.includes("index.html") &&
        fallback.includes("added bin.dat") &&
        fbFirst === "First version" &&
        fbNone === "No changes" &&
        fbMany === "Edited e and f, added a and 2 more files",
      cleanedValid: plan.descRaw === "" ? cleaned === null : cleaned != null && cleaned.split(" ").length <= 8 && !cleaned.endsWith("."),
      entriesCountOk: entries2.size === m2.size && files2.size === m2.size,
    });
  },
};

defineOracle<
  VersionsPlan,
  VersionsPlan,
  {
    v1Id: boolean;
    dedupNull: boolean;
    v2AuthorsSorted: boolean;
    described: boolean;
    nanLimitClamped: boolean;
    beforePageOk: boolean;
    protoKept: boolean;
    noProtoLeak: boolean;
    nineDigitAgrees: boolean;
    diffHasBin: boolean;
    fallbackValid: boolean;
    cleanedValid: boolean;
    entriesCountOk: boolean;
  }
>({
  id: "room.history-versions",
  owns: ["document/history/versions.ts"],
  law: {
    id: "room.history-versions",
    statement:
      "Versions deduplicates identical cuts, preserves '__proto__' without leaking Object.prototype keys, clamps NaN limits, bounds versionNumber to 8 digits consistently for numbers and strings, computes text/binary diffs, and cleans descriptions to <= 8 words.",
    authority: "document/history/versions.ts",
  },
  arbitrary: Arbitrary.schema(VersionsPlanSchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 20,
    fixed: [
      {
        name: "kv-proto-9digit-nan",
        history: {
          text1: "<h1>One</h1>",
          text2: "<h1>Two</h1>",
          includeProto: true,
          useBlobs: false,
          descRaw: '"Tightened pricing intro."',
        },
      },
      {
        name: "blobs-mode",
        history: {
          text1: "line1\nline2",
          text2: "line1\nline2\nline3",
          includeProto: false,
          useBlobs: true,
          descRaw: "  One two three four five six seven eight nine  ",
        },
      },
    ],
  },
  targets: [realVersionsTarget],
  model: () => ({
    v1Id: true,
    dedupNull: true,
    v2AuthorsSorted: true,
    described: true,
    nanLimitClamped: true,
    beforePageOk: true,
    protoKept: true,
    noProtoLeak: true,
    nineDigitAgrees: true,
    diffHasBin: true,
    fallbackValid: true,
    cleanedValid: true,
    entriesCountOk: true,
  }),
  check: (_p, trace, expected) => {
    const got = trace.find((o) => o.checkpoint === "out")?.value;
    if (!got) return violation("room.history-versions", "out", "missing observation");
    return differs("room.history-versions", "out", got, expected) ?? pass;
  },
  calibrations: [
    {
      name: "catches-9digit-versionNumber-mismatch",
      law: "room.history-versions",
      history: "kv-proto-9digit-nan",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "out" ? { ...o, value: { ...(o.value as object), nineDigitAgrees: false } } : o)),
    },
  ],
  determinism: true,
});

// ============================================================================
// 6. History restore including folder/file collision (`document/history/history.ts`)
// ============================================================================

const RestorePlanSchema = Schema.Struct({
  mode: Schema.Literals(["folder-replaced-by-file", "file-replaced-by-folder", "single-file-restore"]),
});
type RestorePlan = typeof RestorePlanSchema.Type;

const realHistoryRestoreTarget: OracleTarget<RestorePlan> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    const storage = new MemoryStorage();
    const enc = (s: string) => new TextEncoder().encode(s);
    const fileMap = new Map<string, Uint8Array>([["index.html", enc("<h1>Home</h1>")]]);
    const folderSet = new Set<string>();
    let info: DocumentInfo = { id: "doc1", owner: "ada", index: "index.html", created: 1 };

    if (plan.mode === "folder-replaced-by-file") {
      // v1 has FILE "notes"
      fileMap.set("notes", enc("plain notes file"));
    } else if (plan.mode === "file-replaced-by-folder") {
      // v1 has FOLDER "notes" with "notes/a.html"
      folderSet.add("notes");
      fileMap.set("notes/a.html", enc("<p>inside</p>"));
    } else {
      fileMap.set("extra.html", enc("<p>v1</p>"));
    }

    const opened: HistoryOpen = {
      current: async () => new Map(fileMap),
      entries: async () => new Map(fileMap),
      folders: () => [...folderSet].sort(),
      isFolder: (p) => folderSet.has(p) || [...fileMap.keys()].some((k) => k.startsWith(`${p}/`)),
      removeFolder: (p) =>
        Effect.sync(() => {
          folderSet.delete(p);
          for (const d of [...folderSet]) if (d.startsWith(`${p}/`)) folderSet.delete(d);
          for (const k of [...fileMap.keys()]) if (k.startsWith(`${p}/`)) fileMap.delete(k);
        }),
      makeFolder: (p) => Effect.sync(() => void folderSet.add(p)),
      settle: () => Effect.void,
    };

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
      rename: async () => ({ doc: row }),
      add: async () => ({ doc: row }),
      edited: async () => ({ doc: row, renamed: false }),
      setPages: async () => {},
      setExpires: async () => {},
      keep: async () => {},
      remove: async () => {},
      decide: async () => "owner",
      permissions: async () => [{ login: "ada", role: "owner" }],
      activity: { add: async () => {} },
      config: { get: async () => null },
    };
    const deps: DocumentDeps = {
      storage,
      directory,
      tabs: { count: () => 0, closeAll: () => {} },
      sandbox: async () => null,
      descriptionKey: async () => "",
      sites: { forget: async () => {} },
      timing: { idleMs: 60_000, maxMs: 300_000 },
      background: () => {},
      log: () => {},
    };

    const history = new History({
      deps,
      opened: () => opened,
      room: async () => opened,
      info: async () => info,
      updateInfo: async (fn) => (info = fn(info) ?? info),
      activity: () => {},
      write: (put: Record<string, FileData>, remove: string[]) =>
        Effect.sync(() => {
          const refused: { path: string; why: string }[] = [];
          for (const [p, data] of Object.entries(put)) {
            if (opened.isFolder(p)) {
              refused.push({ path: p, why: "folder collision" });
              continue;
            }
            const parts = p.split("/");
            const parentFile = parts
              .slice(0, -1)
              .map((_, idx) => parts.slice(0, idx + 1).join("/"))
              .find((d) => fileMap.has(d));
            if (parentFile) {
              refused.push({ path: p, why: `parent ${parentFile} is a file` });
              continue;
            }
            fileMap.set(p, typeof data === "string" ? enc(data) : (data as Uint8Array));
          }
          for (const p of remove) fileMap.delete(p);
          return { refused };
        }),
      working: () => false,
      tell: () => {},
    });

    // Cut v1
    await history.cutSoon("first");

    // Mutate into colliding v2 state
    if (plan.mode === "folder-replaced-by-file") {
      fileMap.delete("notes");
      folderSet.add("notes");
      fileMap.set("notes/sub.html", enc("<p>sub</p>"));
    } else if (plan.mode === "file-replaced-by-folder") {
      folderSet.delete("notes");
      fileMap.delete("notes/a.html");
      fileMap.set("notes", enc("now a file"));
    } else {
      fileMap.set("extra.html", enc("<p>v2</p>"));
    }
    history.noteEdit("ada");
    await history.cutSoon("second");

    // Restore v1, plus check query & error paths
    const missingVer = await Effect.runPromise(history.restore(99, { login: "ada" }));
    const missingPath = await Effect.runPromise(history.restore(1, { login: "ada" }, "nonexistent.html"));
    const v1Meta = await Effect.runPromise(history.version(1));
    const v1Index = await Effect.runPromise(history.versionFile(1, "index.html"));
    const curFiles = await Effect.runPromise(history.currentFiles());
    const res = await Effect.runPromise(
      history.restore(1, { login: "ada" }, plan.mode === "single-file-restore" ? "extra.html" : undefined)
    );
    const vState = await Effect.runPromise(history.versionsState());
    const ok =
      !missingVer.ok &&
      missingVer.status === 404 &&
      !missingPath.ok &&
      missingPath.status === 404 &&
      v1Meta?.n === 1 &&
      v1Index != null &&
      curFiles?.index === "index.html" &&
      vState != null &&
      vState.total >= 2 &&
      !vState.pending &&
      res.ok &&
      (plan.mode === "folder-replaced-by-file"
        ? !opened.isFolder("notes") && new TextDecoder().decode(fileMap.get("notes") ?? new Uint8Array()) === "plain notes file"
        : plan.mode === "file-replaced-by-folder"
          ? opened.isFolder("notes") &&
            !fileMap.has("notes") &&
            new TextDecoder().decode(fileMap.get("notes/a.html") ?? new Uint8Array()) === "<p>inside</p>"
          : new TextDecoder().decode(fileMap.get("extra.html") ?? new Uint8Array()) === "<p>v1</p>");

    observe("out", { ok });
  },
};

defineOracle<RestorePlan, RestorePlan, { ok: boolean }>({
  id: "room.history-restore",
  owns: ["document/history/history.ts"],
  law: {
    id: "room.history-restore",
    statement:
      "History.restore cleanly restores both full versions and single files even when a path changed between a file and a folder across versions.",
    authority: "document/history/history.ts#History.restore",
  },
  arbitrary: Arbitrary.schema(RestorePlanSchema),
  histories: {
    fixedSeeds: [0],
    runs: 6,
    fixed: [
      { name: "folder-replaced-by-file", history: { mode: "folder-replaced-by-file" } },
      { name: "file-replaced-by-folder", history: { mode: "file-replaced-by-folder" } },
      { name: "single-file-restore", history: { mode: "single-file-restore" } },
    ],
  },
  targets: [realHistoryRestoreTarget],
  model: () => ({ ok: true }),
  check: (_p, trace, expected) =>
    differs("room.history-restore", "out", trace.find((o) => o.checkpoint === "out")?.value, expected) ?? pass,
  calibrations: [
    {
      name: "catches-folder-file-collision-failure",
      law: "room.history-restore",
      history: "folder-replaced-by-file",
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "out" ? { ...o, value: { ok: false } } : o)),
    },
  ],
  determinism: true,
});
