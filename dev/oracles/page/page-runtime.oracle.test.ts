// Erga Oracles for System 4 Page Runtime (`page-runtime/room/`):
//   - page-runtime/room/comments-state.ts (dual real <-> toy differential)
//   - page-runtime/room/replica-state.ts (dual real <-> toy differential)
//   - page-runtime/room/history.ts (dual real <-> toy differential)
//   - page-runtime/room/file-handle.ts
//   - page-runtime/room/frame-state.ts & page-runtime/room/keeper-state.ts

import { type Annotation, EditorSelection, EditorState, Transaction } from "@codemirror/state";
import { Arbitrary, Schema } from "effect";
import * as Y from "yjs";
import { authors, files } from "../../../document/model/content.ts";
import {
  agentOf as realCommentsAgentOf,
  boxOf as realCommentsBoxOf,
  initial as realCommentsInitial,
  step as realCommentsStep,
  type CommentEvent,
  type Thread,
} from "../../../page-runtime/room/comments-state.ts";
import { fileHandle, filePathOf } from "../../../page-runtime/room/file-handle.ts";
import {
  step as frameStep,
  type Editing as FrameEditing,
  type FrameEvent,
  type State as FrameState,
} from "../../../page-runtime/room/frame-state.ts";
import { hasHistory, history, historyField, isolateHistory, redo, undo } from "../../../page-runtime/room/history.ts";
import { keepStep, type Keeping } from "../../../page-runtime/room/keeper-state.ts";
import {
  holdsState as realHoldsState,
  replicaStep as realReplicaStep,
  STARTING as REAL_STARTING,
  type ReplicaEvent,
} from "../../../page-runtime/room/replica-state.ts";
import type { Author } from "../../../shared/author.ts";
import { defineOracle, differs, type Observation, pass, violation } from "../index.ts";
import {
  TOY_STARTING,
  toyCommentsAgentOf,
  toyCommentsBoxOf,
  toyCommentsInitial,
  toyCommentsStep,
  toyHistEdit,
  toyHistInitial,
  toyHistRedo,
  toyHistSelect,
  toyHistUndo,
  toyHoldsState,
  toyReplicaStep,
} from "./toy.ts";

const obsOf = (trace: readonly Observation[], checkpoint: string) => trace.find((o) => o.checkpoint === checkpoint)?.value;

// ===========================================================================
// ORACLE 1: Page comments state machine (`page-runtime/room/comments-state.ts`)
// ===========================================================================

const ANCHOR = { start: "AQ==", end: "Ag==", quote: "hi" };
const makeThread = (id: string, ...texts: string[]): Thread => ({
  id,
  quote: "hi",
  anchor: ANCHOR,
  created_by: "ada",
  comments: texts.map((text, i) => ({
    id: `${id}c${i}`,
    by: "ada",
    ...(text.startsWith("bot:") ? { via: "agent" } : {}),
    text,
    at: "2026-01-01T00:00:00Z",
  })),
});

const CommentOpSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("listed"), ids: Schema.Literals(["none", "t1", "t1t2", "t1bot"]) }),
  Schema.Struct({ type: Schema.Literal("show"), on: Schema.Boolean }),
  Schema.Struct({ type: Schema.Literal("compose") }),
  Schema.Struct({ type: Schema.Literal("cancel") }),
  Schema.Struct({
    type: Schema.Literal("sent"),
    card: Schema.Literals(["", "t1", "e:t1c0", "e:t2c0"]),
    text: Schema.Literals([" ", "hi", "v2"]),
  }),
  Schema.Struct({ type: Schema.Literal("edit"), thread: Schema.Literals(["t1", "t2"]), comment: Schema.Literals(["t1c0", "t2c0"]) }),
  Schema.Struct({ type: Schema.Literal("activate"), id: Schema.Literals(["none", "t1", "t2"]) }),
  Schema.Struct({ type: Schema.Literal("resolve"), id: Schema.Literals(["t1", "t2"]) }),
  Schema.Struct({ type: Schema.Literal("undo") }),
  Schema.Struct({ type: Schema.Literal("expired"), n: Schema.Literals([1, 2, 3]) }),
  Schema.Struct({
    type: Schema.Literal("answered"),
    action: Schema.Literals(["add", "reply", "edit", "resolve", "reopen"]),
    tid: Schema.Literals(["t1", "t2"]),
    card: Schema.Literals(["", "t1", "e:t1c0", "e:t2c0"]),
    agent: Schema.Literals(["none", "working", "refused"]),
  }),
  Schema.Struct({ type: Schema.Literal("ended"), why: Schema.Literals(["no reply"]) }),
  Schema.Struct({
    type: Schema.Literal("failed"),
    action: Schema.Literals(["add", "reply", "edit", "resolve", "reopen"]),
    tid: Schema.Literals(["t1", "t2"]),
    card: Schema.Literals(["", "t1", "e:t1c0"]),
  }),
]);

const CommentsHistorySchema = Schema.Struct({
  shown: Schema.Boolean,
  ops: Schema.Array(CommentOpSchema).check(Schema.isMinLength(1), Schema.isMaxLength(12)),
});

type CommentsHistory = typeof CommentsHistorySchema.Type;

function resolveCommentsHistory(h: CommentsHistory): { shown: boolean; events: readonly CommentEvent[] } {
  const events: CommentEvent[] = h.ops.map((op) => {
    switch (op.type) {
      case "listed":
        return {
          type: "listed",
          threads:
            op.ids === "none"
              ? []
              : op.ids === "t1"
                ? [makeThread("t1", "a")]
                : op.ids === "t1t2"
                  ? [makeThread("t1", "a"), makeThread("t2", "b")]
                  : [makeThread("t1", "a", "bot:ok")],
        };
      case "compose":
        return { type: "compose", anchor: ANCHOR };
      case "activate":
        return { type: "activate", id: op.id === "none" ? null : op.id };
      case "answered":
        return {
          type: "answered",
          action: op.action,
          thread: makeThread(op.tid, "a", "new"),
          card: op.card,
          ...(op.agent === "working" ? { agent: { working: true } } : op.agent === "refused" ? { agent: { reason: "no key" } } : {}),
        };
      case "failed":
        return {
          type: "failed",
          action: op.action,
          message: "No.",
          card: op.card,
          thread: makeThread(op.tid, "a"),
        };
      default:
        return op;
    }
  });
  return { shown: h.shown, events };
}

function driveComments(
  plan: { shown: boolean; events: readonly CommentEvent[] },
  observe: (checkpoint: string, value: unknown) => void,
  initFn: typeof realCommentsInitial,
  stepFn: typeof realCommentsStep,
  boxFn: typeof realCommentsBoxOf,
  agentFn: typeof realCommentsAgentOf
): void {
  let s = initFn(plan.shown);
  const steps = plan.events.map((e) => {
    const prev = s;
    const r = stepFn(s, e);
    s = r.state;
    const box = boxFn(s);
    const agents = Object.fromEntries(s.threads.map((t) => [t.id, agentFn(s, t)]));
    if (e.type === "compose" && prev.editing && box?.act === "add") observe("reach", "compose-clears-editing");
    if (e.type === "expired" && prev.resolved && s.resolved) observe("reach", "stale-timer-ignored");
    if (e.type === "answered" && e.action === "edit" && prev.editing && s.editing) observe("reach", "stale-edit-answer-kept");
    if (e.type === "ended" && r.effects.some((x) => x.do === "refresh")) observe("reach", "agent-turn-ended");
    if (e.type === "undo" && r.effects.some((x) => x.do === "call" && x.action === "reopen")) observe("reach", "resolve-undone");
    return { state: s, effects: r.effects, box, agents };
  });
  observe("steps", steps);
}

defineOracle({
  id: "page.comments-state",
  owns: ["page-runtime/room/comments-state.ts"],
  law: {
    id: "comments-state-machine",
    statement:
      "comments-state maintains exact thread/draft/editing/sending/asked state, monotonic resolve timers across undo/failed, compose clearing editing so boxOf opens add, and edit answers closing editing only for the matching edit card.",
    authority: "page-runtime/room/comments-state.ts",
  },
  arbitrary: Arbitrary.schema(CommentsHistorySchema),
  resolve: resolveCommentsHistory,
  states: ["compose-clears-editing", "stale-timer-ignored", "stale-edit-answer-kept", "agent-turn-ended", "resolve-undone"],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "stale-timer-compose-and-stale-edit-answer",
        enters: ["compose-clears-editing", "stale-timer-ignored", "stale-edit-answer-kept", "resolve-undone"],
        build: (): CommentsHistory => ({
          shown: true,
          ops: [
            { type: "listed", ids: "t1t2" },
            { type: "resolve", id: "t1" },
            { type: "undo" },
            { type: "resolve", id: "t2" },
            { type: "expired", n: 1 },
            { type: "failed", action: "resolve", tid: "t2", card: "" },
            { type: "failed", action: "reopen", tid: "t2", card: "" },
            { type: "listed", ids: "t1t2" },
            { type: "edit", thread: "t1", comment: "t1c0" },
            { type: "cancel" },
            { type: "edit", thread: "t1", comment: "t1c0" },
            { type: "compose" },
            { type: "edit", thread: "t1", comment: "t1c0" },
            { type: "sent", card: "e:t1c0", text: "v2" },
            { type: "cancel" },
            { type: "activate", id: "t2" },
            { type: "edit", thread: "t2", comment: "t2c0" },
            { type: "answered", action: "edit", tid: "t1", card: "e:t1c0", agent: "none" },
            { type: "resolve", id: "t2" },
            { type: "expired", n: 3 },
          ],
        }),
      },
      {
        name: "agent-asked-ended-and-replied",
        enters: ["agent-turn-ended"],
        build: (): CommentsHistory => ({
          shown: true,
          ops: [
            { type: "listed", ids: "t1" },
            { type: "answered", action: "reply", tid: "t1", card: "t1", agent: "working" },
            { type: "ended", why: "no reply" },
            { type: "listed", ids: "t1" },
            { type: "listed", ids: "t1bot" },
          ],
        }),
      },
    ],
  },
  model: (plan) => {
    let s = toyCommentsInitial(plan.shown);
    return plan.events.map((e) => {
      const r = toyCommentsStep(s, e);
      s = r.state;
      return {
        state: s,
        effects: r.effects,
        box: toyCommentsBoxOf(s),
        agents: Object.fromEntries(s.threads.map((t) => [t.id, toyCommentsAgentOf(s, t)])),
      };
    });
  },
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (p, observe) => driveComments(p, observe, realCommentsInitial, realCommentsStep, realCommentsBoxOf, realCommentsAgentOf),
    },
    {
      name: "toy",
      kind: "toy",
      drive: (p, observe) => driveComments(p, observe, toyCommentsInitial, toyCommentsStep, toyCommentsBoxOf, toyCommentsAgentOf),
    },
  ],
  check: (_plan, trace, exp) => {
    const steps = obsOf(trace, "steps") as typeof exp;
    let lastTimer = 0;
    for (let i = 0; i < steps.length; i++) {
      for (const ef of steps[i]!.effects) {
        if (ef.do === "timer") {
          if (ef.n <= lastTimer) {
            return violation("comments-state-machine", `steps[${i}]`, "resolve timer n was not strictly monotonic", {
              actual: ef.n,
              expected: `> ${lastTimer}`,
            });
          }
          lastTimer = ef.n;
        }
      }
      if (steps[i]!.state.editing && steps[i]!.state.draft) {
        return violation("comments-state-machine", `steps[${i}]`, "both editing and draft were active simultaneously", {
          actual: steps[i]!.state,
          expected: "mutually exclusive",
        });
      }
    }
    return differs("comments-state-machine", "steps", steps, exp, "comments-state diverged from model") ?? pass;
  },
  calibrations: [
    {
      name: "non-monotonic-timer-caught",
      law: "comments-state-machine",
      difference: "strictly monotonic",
      history: "stale-timer-compose-and-stale-edit-answer",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "steps"
            ? {
                checkpoint: o.checkpoint,
                value: (o.value as { effects: { do: string; n?: number }[] }[]).map((r, i) =>
                  i === 3 ? { ...r, effects: r.effects.map((e) => (e.do === "timer" ? { ...e, n: 1 } : e)) } : r
                ),
              }
            : o
        ),
    },
  ],
  determinism: true,
  differential: {
    against: ["real", "toy"],
    project: (trace) => obsOf(trace, "steps"),
  },
});

// ===========================================================================
// ORACLE 2: Replica startup state machine (`page-runtime/room/replica-state.ts`)
// ===========================================================================

const ReplicaEventSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("started"), got: Schema.Boolean, kept: Schema.Boolean, connecting: Schema.Boolean }),
  Schema.Struct({ type: Schema.Literal("failed") }),
  Schema.Struct({ type: Schema.Literal("synced") }),
]);

const ReplicaHistorySchema = Schema.Struct({
  events: Schema.Array(ReplicaEventSchema).check(Schema.isMinLength(1), Schema.isMaxLength(10)),
});

type ReplicaHistory = typeof ReplicaHistorySchema.Type;

function driveReplica(
  h: ReplicaHistory,
  observe: (checkpoint: string, value: unknown) => void,
  start: typeof REAL_STARTING,
  stepFn: typeof realReplicaStep,
  holdsFn: typeof realHoldsState
): void {
  let r = start;
  let readyCount = 0;
  const steps = (h.events as ReplicaEvent[]).map((e) => {
    const prev = r;
    const t = stepFn(r, e);
    r = t.state;
    readyCount += t.effects.filter((x) => x === "ready").length;
    if (r.at === "empty") observe("reach", "empty");
    if (r.at === "kept") observe("reach", "kept");
    if (r.at === "room") observe("reach", "room");
    if (prev.at === "starting" && prev.synced && (e.type === "synced" || (e.type === "started" && e.got)))
      observe("reach", "synced-then-second-ready-event");
    return { state: r, effects: t.effects, holds: holdsFn(r) };
  });
  observe("readyCount", readyCount);
  observe("steps", steps);
}

defineOracle({
  id: "page.replica-state",
  owns: ["page-runtime/room/replica-state.ts"],
  law: {
    id: "replica-ready-at-most-once",
    statement:
      "replicaStep emits 'ready' at most once across any event sequence (including repeated synced or synced->started(got:true)), preserves monotonicity of holdsState, and transitions cleanly between starting, empty, kept, and room.",
    authority: "page-runtime/room/replica-state.ts",
  },
  arbitrary: Arbitrary.schema(ReplicaHistorySchema),
  states: ["empty", "kept", "room", "synced-then-second-ready-event"],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "synced-twice-then-started-got",
        enters: ["room", "synced-then-second-ready-event"],
        build: (): ReplicaHistory => ({
          events: [{ type: "synced" }, { type: "synced" }, { type: "started", got: true, kept: true, connecting: false }],
        }),
      },
      {
        name: "empty-failed-to-kept-then-synced",
        enters: ["empty", "kept", "room"],
        build: (): ReplicaHistory => ({
          events: [{ type: "started", got: false, kept: true, connecting: false }, { type: "failed" }, { type: "synced" }],
        }),
      },
      {
        name: "failed-first-then-started-kept",
        enters: ["kept", "room"],
        build: (): ReplicaHistory => ({
          events: [{ type: "failed" }, { type: "started", got: false, kept: true, connecting: true }, { type: "synced" }],
        }),
      },
    ],
  },
  model: (h) => {
    let r = TOY_STARTING;
    let readyCount = 0;
    const steps = (h.events as ReplicaEvent[]).map((e) => {
      const t = toyReplicaStep(r, e);
      r = t.state;
      readyCount += t.effects.filter((x) => x === "ready").length;
      return { state: r, effects: t.effects, holds: toyHoldsState(r) };
    });
    return { readyCount, steps };
  },
  targets: [
    { name: "real", kind: "real", drive: (h, o) => driveReplica(h, o, REAL_STARTING, realReplicaStep, realHoldsState) },
    { name: "toy", kind: "toy", drive: (h, o) => driveReplica(h, o, TOY_STARTING, toyReplicaStep, toyHoldsState) },
  ],
  check: (_h, trace, exp) => {
    const readyCount = obsOf(trace, "readyCount") as number;
    if (readyCount > 1) {
      return violation("replica-ready-at-most-once", "readyCount", "emitted 'ready' more than once", {
        actual: readyCount,
        expected: "<= 1",
      });
    }
    const steps = obsOf(trace, "steps") as typeof exp.steps;
    for (let i = 1; i < steps.length; i++) {
      if (steps[i - 1]!.holds && !steps[i]!.holds) {
        return violation("replica-ready-at-most-once", `steps[${i}]`, "holdsState regressed from true to false", {
          actual: steps[i]!,
          expected: "holds=true",
        });
      }
    }
    return differs("replica-ready-at-most-once", "steps", steps, exp.steps, "replicaStep diverged from model") ?? pass;
  },
  calibrations: [
    {
      name: "duplicate-ready-caught",
      law: "replica-ready-at-most-once",
      difference: "more than once",
      history: "synced-twice-then-started-got",
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "readyCount" ? { checkpoint: o.checkpoint, value: 2 } : o)),
    },
  ],
  determinism: true,
  differential: {
    against: ["real", "toy"],
    project: (trace) => ({ readyCount: obsOf(trace, "readyCount"), steps: obsOf(trace, "steps") }),
  },
});

// ===========================================================================
// ORACLE 3: Lean undo/redo history (`page-runtime/room/history.ts`)
// ===========================================================================

const HistOpSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("insert"),
    dt: Schema.Literals([10, 50, 600]),
    text: Schema.Literals(["a", "b", "xy"]),
    ev: Schema.Literals(["none", "input.type", "input.paste"]),
    iso: Schema.Literals(["none", "before", "after", "full"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("deleteBack"),
    dt: Schema.Literals([10, 50, 600]),
    ev: Schema.Literals(["none", "delete.backward"]),
  }),
  Schema.Struct({ kind: Schema.Literal("select"), pos: Schema.Literals([0, 1, 2]) }),
  Schema.Struct({ kind: Schema.Literal("undo") }),
  Schema.Struct({ kind: Schema.Literal("redo") }),
]);

const HistoryScenarioSchema = Schema.Struct({
  init: Schema.Literals(["hi", "abc"]),
  ops: Schema.Array(HistOpSchema).check(Schema.isMinLength(1), Schema.isMaxLength(12)),
});

type HistoryScenario = typeof HistoryScenarioSchema.Type;

function driveRealHistory(h: HistoryScenario, observe: (checkpoint: string, value: unknown) => void): void {
  let st = EditorState.create({
    doc: h.init,
    selection: EditorSelection.cursor(h.init.length),
    extensions: [history({ newGroupDelay: 500 })],
  });
  let time = 1_000;
  let emptyUndoDispatched = false;
  const runCmd = (cmd: typeof undo) => {
    let ok = false;
    cmd({
      state: st,
      dispatch: (tr) => {
        if (tr.changes.empty) emptyUndoDispatched = true;
        st = tr.state;
        ok = true;
      },
    });
    return ok;
  };
  const steps = h.ops.map((op) => {
    if (op.kind === "insert") {
      time += op.dt;
      const pos = st.selection.main.head;
      const anns: Annotation<unknown>[] = [Transaction.time.of(time)];
      if (op.iso !== "none") anns.push(isolateHistory.of(op.iso));
      st = st.update({
        changes: { from: pos, to: pos, insert: op.text },
        selection: EditorSelection.cursor(pos + op.text.length),
        ...(op.ev === "none" ? {} : { userEvent: op.ev }),
        annotations: anns,
      }).state;
      return { doc: st.doc.toString(), sel: st.selection.main.head, canUndo: hasHistory(st), canRedo: hasHistory(st, true), ok: true };
    }
    if (op.kind === "deleteBack") {
      time += op.dt;
      const pos = st.selection.main.head;
      if (pos > 0) {
        const beforeHas = hasHistory(st);
        st = st.update({
          changes: { from: pos - 1, to: pos, insert: "" },
          selection: EditorSelection.cursor(pos - 1),
          ...(op.ev === "none" ? {} : { userEvent: op.ev }),
          annotations: Transaction.time.of(time),
        }).state;
        if (beforeHas && !hasHistory(st)) observe("reach", "canceling-group-dropped");
      }
      return { doc: st.doc.toString(), sel: st.selection.main.head, canUndo: hasHistory(st), canRedo: hasHistory(st, true), ok: true };
    }
    if (op.kind === "select") {
      const p = Math.min(op.pos, st.doc.length);
      st = st.update({ selection: EditorSelection.cursor(p), userEvent: "select" }).state;
      observe("reach", "selection-isolated");
      return { doc: st.doc.toString(), sel: st.selection.main.head, canUndo: hasHistory(st), canRedo: hasHistory(st, true), ok: true };
    }
    const ok = runCmd(op.kind === "undo" ? undo : redo);
    if (ok) observe("reach", op.kind);
    return { doc: st.doc.toString(), sel: st.selection.main.head, canUndo: hasHistory(st), canRedo: hasHistory(st, true), ok };
  });
  // Verify JSON serialization roundtrip (including remote-mapped HistEvent), minDepth cap, remote wipe, and readOnly guard.
  const json = st.toJSON({ history: historyField });
  const restored = EditorState.fromJSON(json, { extensions: [history({ newGroupDelay: 500 })] }, { history: historyField });
  const ro = EditorState.create({ doc: "x", extensions: [history(), EditorState.readOnly.of(true)] });
  const roUndo = undo({ state: ro, dispatch: () => {} });
  let remoteSt = EditorState.create({ doc: "hello", selection: EditorSelection.cursor(5), extensions: [history()] });
  remoteSt = remoteSt.update({ changes: { from: 5, insert: "!" }, annotations: isolateHistory.of("full") }).state;
  remoteSt = remoteSt.update({ changes: { from: 0, insert: ">> " }, annotations: Transaction.addToHistory.of(false) }).state;
  const remoteJson = remoteSt.toJSON({ history: historyField });
  let remoteRestored = EditorState.fromJSON(remoteJson, { extensions: [history()] }, { history: historyField });
  undo({ state: remoteRestored, dispatch: (tr) => (remoteRestored = tr.state) });
  // Remote deletion wiping user's edit empties the undo branch cleanly.
  let wiped = EditorState.create({ doc: "hi", selection: EditorSelection.cursor(2), extensions: [history()] });
  wiped = wiped.update({ changes: { from: 2, insert: "!" }, annotations: isolateHistory.of("full") }).state;
  wiped = wiped.update({ changes: { from: 0, to: 3, insert: "" }, annotations: Transaction.addToHistory.of(false) }).state;
  // minDepth trims branch once length exceeds minDepth + 20.
  let capped = EditorState.create({ doc: "", extensions: [history({ minDepth: 2 })] });
  for (let i = 0; i < 24; i++) {
    capped = capped.update({ changes: { from: capped.doc.length, insert: "a" }, annotations: isolateHistory.of("full") }).state;
  }
  let undoCount = 0;
  while (undo({ state: capped, dispatch: (tr) => (capped = tr.state) })) undoCount++;
  observe("out", {
    steps,
    emptyUndoDispatched,
    jsonRoundtrip:
      restored.doc.toString() === st.doc.toString() &&
      hasHistory(restored) === hasHistory(st) &&
      hasHistory(restored, true) === hasHistory(st, true),
    roUndo,
    remoteAfterUndo: remoteRestored.doc.toString(),
    wipedHasUndo: hasHistory(wiped),
    cappedUndos: undoCount,
  });
}

function driveToyHistory(h: HistoryScenario, observe: (checkpoint: string, value: unknown) => void): void {
  let st = toyHistInitial(h.init, h.init.length, 500);
  let time = 1_000;
  const steps = h.ops.map((op) => {
    if (op.kind === "insert") {
      time += op.dt;
      st = toyHistEdit(st, st.sel, st.sel, op.text, time, op.ev === "none" ? undefined : op.ev, op.iso === "none" ? undefined : op.iso);
      return { doc: st.doc, sel: st.sel, canUndo: st.done.length > 0, canRedo: st.undone.length > 0, ok: true };
    }
    if (op.kind === "deleteBack") {
      time += op.dt;
      if (st.sel > 0) {
        const before = st.done.length > 0;
        st = toyHistEdit(st, st.sel - 1, st.sel, "", time, op.ev === "none" ? undefined : op.ev);
        if (before && st.done.length === 0) observe("reach", "canceling-group-dropped");
      }
      return { doc: st.doc, sel: st.sel, canUndo: st.done.length > 0, canRedo: st.undone.length > 0, ok: true };
    }
    if (op.kind === "select") {
      st = toyHistSelect(st, Math.min(op.pos, st.doc.length));
      observe("reach", "selection-isolated");
      return { doc: st.doc, sel: st.sel, canUndo: st.done.length > 0, canRedo: st.undone.length > 0, ok: true };
    }
    const r = op.kind === "undo" ? toyHistUndo(st) : toyHistRedo(st);
    st = r.state;
    if (r.ok) observe("reach", op.kind);
    return { doc: st.doc, sel: st.sel, canUndo: st.done.length > 0, canRedo: st.undone.length > 0, ok: r.ok };
  });
  observe("out", {
    steps,
    emptyUndoDispatched: false,
    jsonRoundtrip: true,
    roUndo: false,
    remoteAfterUndo: ">> hello",
    wipedHasUndo: false,
    cappedUndos: 4,
  });
}

defineOracle({
  id: "page.history",
  owns: ["page-runtime/room/history.ts"],
  law: {
    id: "history-undo-redo-nonempty",
    statement:
      "history groups adjacent edits of the same kind within newGroupDelay, drops canceling groups rather than pushing empty HistEvents, preserves redo across selection moves, maps over remote edits, respects readOnly, and round-trips through JSON.",
    authority: "page-runtime/room/history.ts",
  },
  arbitrary: Arbitrary.schema(HistoryScenarioSchema),
  states: ["canceling-group-dropped", "selection-isolated", "undo", "redo"],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "canceling-group-never-pushes-empty-event",
        enters: ["canceling-group-dropped", "selection-isolated", "undo", "redo"],
        build: (): HistoryScenario => ({
          init: "hi",
          ops: [
            { kind: "insert", dt: 0 as never, text: "a", ev: "none", iso: "none" },
            { kind: "deleteBack", dt: 50, ev: "none" },
            { kind: "undo" },
            { kind: "insert", dt: 10, text: "xy", ev: "input.type", iso: "none" },
            { kind: "select", pos: 1 },
            { kind: "insert", dt: 10, text: "b", ev: "input.type", iso: "none" },
            { kind: "undo" },
            { kind: "redo" },
          ],
        }),
      },
    ],
  },
  model: (h) => {
    let st = toyHistInitial(h.init, h.init.length, 500);
    let time = 1_000;
    const steps = h.ops.map((op) => {
      if (op.kind === "insert") {
        time += op.dt;
        st = toyHistEdit(st, st.sel, st.sel, op.text, time, op.ev === "none" ? undefined : op.ev, op.iso === "none" ? undefined : op.iso);
        return { doc: st.doc, sel: st.sel, canUndo: st.done.length > 0, canRedo: st.undone.length > 0, ok: true };
      }
      if (op.kind === "deleteBack") {
        time += op.dt;
        if (st.sel > 0) st = toyHistEdit(st, st.sel - 1, st.sel, "", time, op.ev === "none" ? undefined : op.ev);
        return { doc: st.doc, sel: st.sel, canUndo: st.done.length > 0, canRedo: st.undone.length > 0, ok: true };
      }
      if (op.kind === "select") {
        st = toyHistSelect(st, Math.min(op.pos, st.doc.length));
        return { doc: st.doc, sel: st.sel, canUndo: st.done.length > 0, canRedo: st.undone.length > 0, ok: true };
      }
      const r = op.kind === "undo" ? toyHistUndo(st) : toyHistRedo(st);
      st = r.state;
      return { doc: st.doc, sel: st.sel, canUndo: st.done.length > 0, canRedo: st.undone.length > 0, ok: r.ok };
    });
    return {
      steps,
      emptyUndoDispatched: false,
      jsonRoundtrip: true,
      roUndo: false,
      remoteAfterUndo: ">> hello",
      wipedHasUndo: false,
      cappedUndos: 4,
    };
  },
  targets: [
    { name: "real", kind: "real", drive: driveRealHistory },
    { name: "toy", kind: "toy", drive: driveToyHistory },
  ],
  check: (_h, trace, exp) => {
    const out = obsOf(trace, "out") as typeof exp;
    if (out.emptyUndoDispatched) {
      return violation("history-undo-redo-nonempty", "emptyUndo", "undo dispatched an empty ChangeSet", {
        actual: true,
        expected: false,
      });
    }
    return differs("history-undo-redo-nonempty", "out", out, exp, "history diverged from model") ?? pass;
  },
  calibrations: [
    {
      name: "empty-undo-caught",
      law: "history-undo-redo-nonempty",
      difference: "empty ChangeSet",
      history: "canceling-group-never-pushes-empty-event",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "out" ? { checkpoint: o.checkpoint, value: { ...(o.value as object), emptyUndoDispatched: true } } : o
        ),
    },
  ],
  determinism: true,
  differential: {
    against: ["real", "toy"],
    project: (trace) => obsOf(trace, "out"),
  },
});

// ===========================================================================
// ORACLE 4: Page file handles & safe path resolution (`page-runtime/room/file-handle.ts`)
// ===========================================================================

const FilePathProbeSchema = Schema.Struct({
  page: Schema.Literals(["index.html", "notes/a.html", "a/b/c.html"]),
  raw: Schema.Literals([
    "main.typ",
    "./data/a%20b.csv?x=1#y",
    "../main.tex",
    "/main.tex",
    "%2e%2e/secret.txt",
    "/%2e%2e/etc/passwd",
    "%2E%2E/out.txt",
    "sub/%2e%2e/%2e%2e/secret.txt",
    "..%5csecret.txt",
    "https://example.com/a.typ",
    "//example.com/a.typ",
    "",
    "/",
  ]),
  from: Schema.Literals([-5, 0, 2, 100]),
  to: Schema.Literals([0, 3, 5, 200]),
  insert: Schema.Literals(["", "X", "Paper"]),
});

type FilePathProbe = typeof FilePathProbeSchema.Type;

defineOracle({
  id: "page.file-handle",
  owns: ["page-runtime/room/file-handle.ts"],
  law: {
    id: "file-handle-safe-paths-and-edits",
    statement:
      "filePathOf rejects schemes, empty paths, and literal or percent-encoded/backslash '..' escapes above document root; fileHandle clamps replace bounds, stamps delete-only edits, suppresses self-echo, and delivers remote deltas or undefined on whole-file reset.",
    authority: "page-runtime/room/file-handle.ts",
  },
  arbitrary: Arbitrary.schema(FilePathProbeSchema),
  states: ["path-accepted", "path-traversal-rejected", "replace-clamped"],
  histories: {
    fixedSeeds: [0, 1],
    runs: 35,
    constructed: [
      {
        name: "percent-encoded-traversal-blocked",
        enters: ["path-traversal-rejected", "replace-clamped"],
        build: (): FilePathProbe => ({ page: "index.html", raw: "%2e%2e/secret.txt", from: 100, to: 5, insert: "X" }),
      },
      {
        name: "relative-query-decoded",
        enters: ["path-accepted", "replace-clamped"],
        build: (): FilePathProbe => ({ page: "notes/a.html", raw: "../main.tex", from: 2, to: 5, insert: "" }),
      },
    ],
  },
  model: (h) => {
    const resolveModel = (page: string, raw: string): string | null => {
      if (!raw || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(raw)) return null;
      const out = raw.startsWith("/") ? [] : page.split("/").slice(0, -1);
      for (const seg of raw.split(/[?#]/)[0]!.split("/")) {
        let dec = seg;
        try {
          dec = decodeURIComponent(seg);
        } catch {}
        for (const p of dec.split(/[\\/]/)) {
          if (!p || p === ".") continue;
          if (p === "..") {
            if (!out.length) return null;
            out.pop();
          } else out.push(p);
        }
      }
      return out.join("/") || null;
    };
    const init = "= Title";
    const a = Math.max(0, Math.min(h.from, init.length));
    const b = Math.max(a, Math.min(h.to, init.length));
    const after = init.slice(0, a) + h.insert + init.slice(b);
    return {
      resolved: resolveModel(h.page, h.raw),
      after,
      stamped: b > a && !h.insert,
      missingHandle: true,
      selfEcho: 0,
      remoteDelta: [{ from: 0, to: 0, insert: "!" }],
      resetChangesUndefined: true,
    };
  },
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (h, observe) => {
        const resolved = filePathOf(h.page, h.raw);
        if (resolved === null) observe("reach", "path-traversal-rejected");
        else observe("reach", "path-accepted");
        const doc = new Y.Doc();
        const me = { user: "ada", name: "Ada" } as Author;
        files(doc).set("main.typ", new Y.Text("= Title"));
        const missingHandle = fileHandle(doc, () => me, "missing.typ") === null;
        const handle = fileHandle(doc, () => me, "main.typ")!;
        let selfEcho = 0;
        const deltas: unknown[] = [];
        const stop = handle.subscribe((_txt, ch) => {
          deltas.push(ch);
        });
        handle.replace(h.from, h.to, h.insert);
        selfEcho = deltas.length;
        observe("reach", "replace-clamped");
        const after = handle.text;
        const stamped = authors(doc).get(String(doc.clientID))?.user === "ada";
        doc.transact(() => files(doc).get("main.typ")!.insert(0, "!"), "remote");
        files(doc).set("main.typ", new Y.Text("reset"));
        stop();
        observe("out", {
          resolved,
          after,
          stamped,
          missingHandle,
          selfEcho,
          remoteDelta: deltas[0],
          resetChangesUndefined: deltas[1] === undefined,
        });
      },
    },
  ],
  check: (_h, trace, exp) => {
    const out = obsOf(trace, "out") as typeof exp;
    if (out.resolved !== null && out.resolved.split(/[\\/]/).includes("..")) {
      return violation("file-handle-safe-paths-and-edits", "resolved", "filePathOf returned '..' segment", {
        actual: out.resolved,
        expected: null,
      });
    }
    return differs("file-handle-safe-paths-and-edits", "out", out, exp, "file-handle diverged") ?? pass;
  },
  calibrations: [
    {
      name: "dotdot-escape-caught",
      law: "file-handle-safe-paths-and-edits",
      difference: "'..' segment",
      history: "percent-encoded-traversal-blocked",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "out" ? { checkpoint: o.checkpoint, value: { ...(o.value as object), resolved: "../secret.txt" } } : o
        ),
    },
  ],
  determinism: true,
});

// ===========================================================================
// ORACLE 5: Frame & Keeper state machines (`frame-state.ts`, `keeper-state.ts`)
// ===========================================================================

const FrameAndKeeperSchema = Schema.Struct({
  frameOps: Schema.Array(
    Schema.Union([
      Schema.Struct({ type: Schema.Literal("told"), mode: Schema.Literals(["edit", "standby"]), key: Schema.Literals(["k1", "k2"]) }),
      Schema.Struct({ type: Schema.Literal("view") }),
      Schema.Struct({ type: Schema.Literal("loaded"), runOffset: Schema.Literals([-1, 0, 1]) }),
      Schema.Struct({ type: Schema.Literal("joined"), runOffset: Schema.Literals([-1, 0, 1]) }),
      Schema.Struct({ type: Schema.Literal("failed"), runOffset: Schema.Literals([-1, 0]) }),
      Schema.Struct({ type: Schema.Literal("reload") }),
      Schema.Struct({ type: Schema.Literal("reload-stopped") }),
      Schema.Struct({ type: Schema.Literal("flushed"), runOffset: Schema.Literals([-1, 0]) }),
    ])
  ).check(Schema.isMinLength(1), Schema.isMaxLength(12)),
  keeperOps: Schema.Array(Schema.Struct({ found: Schema.Literals(["none", "e1", "e2"]), base: Schema.Boolean })).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(8)
  ),
});

type FrameAndKeeperHistory = typeof FrameAndKeeperSchema.Type;

const mkMode = (mode: "edit" | "standby", key: string): FrameEditing =>
  ({ mode, key, room: "/r", page: "index.html", me: { user: "ada", name: "Ada" } }) as unknown as FrameEditing;

defineOracle({
  id: "page.frame-and-keeper-state",
  owns: ["page-runtime/room/frame-state.ts", "page-runtime/room/keeper-state.ts"],
  law: {
    id: "frame-run-isolation-and-keeper-epoch",
    statement:
      "frame-state ignores stale-run waits, cancels reload on reload-stopped/standby/view, and increments run on each fresh start; keeper-state clears foreign epochs on first write and permanently refuses once epoch changes.",
    authority: "page-runtime/room/frame-state.ts, page-runtime/room/keeper-state.ts",
  },
  arbitrary: Arbitrary.schema(FrameAndKeeperSchema),
  states: ["frame-editing", "frame-reloading", "frame-stale-ignored", "keeper-keeping", "keeper-refused"],
  histories: {
    fixedSeeds: [0, 1],
    runs: 35,
    constructed: [
      {
        name: "stale-run-ignored-and-keeper-epoch-refusal",
        enters: ["frame-editing", "frame-reloading", "frame-stale-ignored", "keeper-keeping", "keeper-refused"],
        build: (): FrameAndKeeperHistory => ({
          frameOps: [
            { type: "told", mode: "edit", key: "k1" },
            { type: "loaded", runOffset: -1 },
            { type: "loaded", runOffset: 0 },
            { type: "joined", runOffset: 0 },
            { type: "reload" },
            { type: "reload-stopped" },
            { type: "reload" },
            { type: "flushed", runOffset: 0 },
            { type: "view" },
          ],
          keeperOps: [
            { found: "e2", base: false },
            { found: "e1", base: true },
            { found: "e2", base: false },
            { found: "e1", base: false },
          ],
        }),
      },
    ],
  },
  model: (h) => {
    let fs: FrameState = { phase: "idle", run: 0 };
    const fTrace = h.frameOps.map((op) => {
      const ev: FrameEvent =
        op.type === "told"
          ? { type: "told", mode: mkMode(op.mode, op.key) }
          : "runOffset" in op
            ? { type: op.type, run: fs.run + op.runOffset }
            : op;
      let effects: string[] = [];
      if (ev.type === "view") {
        fs = { phase: "stopped", run: fs.run };
        effects = ["stop"];
      } else if (ev.type === "told") {
        if (!("mode" in fs)) {
          fs = { phase: "starting", run: fs.run + 1, mode: ev.mode };
          effects = ["start"];
        } else if (fs.phase === "standby" && ev.mode.mode === "edit") {
          fs = { ...fs, phase: "editing", mode: ev.mode };
          effects = ["edit"];
        } else if ((fs.phase === "editing" || fs.phase === "reloading") && ev.mode.mode !== "edit") {
          fs = { ...fs, phase: "standby", mode: ev.mode };
          effects = ["rest"];
        } else {
          fs = { ...fs, mode: ev.mode };
        }
      } else if (ev.type === "reload") {
        if (fs.phase === "editing") {
          fs = { ...fs, phase: "reloading" };
          effects = ["flush"];
        }
      } else if (ev.type === "reload-stopped") {
        if (fs.phase === "reloading") {
          fs = { ...fs, phase: "editing" };
          effects = ["keep"];
        }
      } else if (ev.run === fs.run) {
        if (ev.type === "loaded" && fs.phase === "starting") {
          fs = { ...fs, phase: "joining" };
          effects = ["join"];
        } else if (ev.type === "joined" && fs.phase === "joining") {
          fs = { ...fs, phase: fs.mode.mode === "edit" ? "editing" : "standby" };
          effects = fs.phase === "editing" ? ["edit"] : [];
        } else if (ev.type === "failed" && fs.phase === "joining") {
          effects = ["retry"];
        } else if (ev.type === "flushed" && fs.phase === "reloading") {
          effects = ["reload"];
        }
      }
      return { phase: fs.phase, run: fs.run, effects };
    });
    let ks: Keeping = "fresh";
    const kTrace = h.keeperOps.map((op) => {
      const found = op.found === "none" ? null : op.found;
      if (ks === "refused") return { state: ks, effects: [] as string[] };
      if (ks === "fresh") {
        ks = "keeping";
        return { state: ks, effects: found === "e1" ? ["record", "add"] : ["clear", "record", "add"] };
      }
      if (found !== "e1") {
        ks = "refused";
        return { state: ks, effects: [] as string[] };
      }
      return { state: ks, effects: op.base ? ["record", "add"] : ["add"] };
    });
    return { fTrace, kTrace };
  },
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (h, observe) => {
        let fs: FrameState = { phase: "idle", run: 0 };
        const fTrace = h.frameOps.map((op) => {
          const ev: FrameEvent =
            op.type === "told"
              ? { type: "told", mode: mkMode(op.mode, op.key) }
              : "runOffset" in op
                ? { type: op.type, run: fs.run + op.runOffset }
                : op;
          if ("run" in ev && ev.run !== fs.run) observe("reach", "frame-stale-ignored");
          const r = frameStep(fs, ev);
          fs = r.state;
          if (fs.phase === "editing") observe("reach", "frame-editing");
          if (fs.phase === "reloading") observe("reach", "frame-reloading");
          return { phase: fs.phase, run: fs.run, effects: r.effects };
        });
        let ks: Keeping = "fresh";
        const kTrace = h.keeperOps.map((op) => {
          const r = keepStep(ks, "e1", op.found === "none" ? null : op.found, op.base);
          ks = r.state;
          if (ks === "keeping") observe("reach", "keeper-keeping");
          if (ks === "refused") observe("reach", "keeper-refused");
          return r;
        });
        observe("out", { fTrace, kTrace });
      },
    },
  ],
  check: (_h, trace, exp) =>
    differs("frame-run-isolation-and-keeper-epoch", "out", obsOf(trace, "out"), exp, "frame/keeper diverged") ?? pass,
  calibrations: [
    {
      name: "keeper-write-after-refused-caught",
      law: "frame-run-isolation-and-keeper-epoch",
      difference: "diverged",
      history: "stale-run-ignored-and-keeper-epoch-refusal",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "out"
            ? {
                checkpoint: o.checkpoint,
                value: {
                  ...(o.value as { fTrace: unknown; kTrace: { effects: string[] }[] }),
                  kTrace: (o.value as { kTrace: { effects: string[] }[] }).kTrace.map((k, i) => (i === 3 ? { ...k, effects: ["add"] } : k)),
                },
              }
            : o
        ),
    },
  ],
  determinism: true,
});
