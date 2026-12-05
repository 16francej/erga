// Dual-target and stateful behavioral oracles for System 6: agents/checkpoint.ts & agents/chat-store.ts.
import { Arbitrary, Schema } from "effect";
import { ChatTables, GIVE_UP_MS, STALE_MS, tableStore, wakeRuns } from "../../../agents/chat-store.ts";
import {
  type ChatMessage,
  type ChatSave,
  type ChatStore,
  Checkpoints,
  restoredLog as realRestoredLog,
  type StoredChat,
  type ToolResultMessage,
} from "../../../agents/checkpoint.ts";
import { emptyLog, type Log, type LogItem } from "../../../contracts/http/agent-log.ts";
import { objectSql } from "../../../tests/helpers/memory-sql.ts";
import { defineOracle, differs, pass, type Verdict } from "../index.ts";
import { toyRestoredLog } from "./toy.ts";

// ================================================================ 1. Checkpoint Transcript Restoration (agents/checkpoint.ts)

const ToolOutcomeSchema = Schema.Literals(["none", "ok", "fail"]);
const RestoredItemSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user"), text: Schema.Literals(["hi", "fix"]) }),
  Schema.Struct({ kind: Schema.Literal("assistant"), text: Schema.Literals(["ans", "partial"]) }),
  Schema.Struct({ kind: Schema.Literal("thinking"), text: Schema.Literals(["plan"]) }),
  Schema.Struct({
    kind: Schema.Literal("tool"),
    id: Schema.Literals(["c1", "c2"]),
    status: Schema.Literals(["running", "asking", "done", "error"]),
    result: ToolOutcomeSchema,
  }),
]);

const RestorePlanSchema = Schema.Struct({
  running: Schema.Boolean,
  queuedCount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
  stableOffset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })),
  items: Schema.Array(RestoredItemSchema).check(Schema.isMaxLength(6)),
});

type RestorePlan = typeof RestorePlanSchema.Type;

function toStoredChat(plan: RestorePlan): StoredChat {
  const calls: StoredChat["state"]["calls"] = {};
  const log: LogItem[] = plan.items.map((it) => {
    if (it.kind === "tool") {
      if (it.result !== "none") {
        const res: ToolResultMessage = {
          role: "tool",
          content: [
            {
              type: "tool-result",
              id: it.id,
              name: "read",
              isFailure: it.result === "fail",
              result: it.result === "fail" ? "err" : "ok",
              providerExecuted: false,
            },
          ],
        };
        calls[it.id] = { result: res };
      }
      return {
        kind: "tool",
        id: it.id,
        name: "read",
        path: "a.html",
        status: it.status,
        ...(it.status === "asking" ? { detail: "Allow?", call: { tool: "read", args: {} } } : {}),
      };
    }
    return it;
  });
  const queued: ChatMessage[] = Array.from({ length: plan.queuedCount }, (_, i) => ({
    role: "user" as const,
    content: [{ type: "text" as const, text: `q${i}` }],
  }));
  return {
    messages: [],
    log,
    state: {
      running: plan.running,
      queued,
      calls,
      model: "opus",
      bound: null,
      stable: Math.min(plan.stableOffset, log.length),
      meta: {},
      at: 100,
    },
  };
}

function driveRestore(fn: (s: StoredChat) => Log, plan: RestorePlan, observe: (checkpoint: string, value: unknown) => void): void {
  const stored = toStoredChat(plan);
  const res = fn(stored);
  observe("restored", res);

  if (stored.state.running && stored.log.some((it, i) => i >= stored.state.stable && (it.kind === "assistant" || it.kind === "thinking"))) {
    observe("reach", "trimmed-unstable");
  }
  if (stored.log.some((it) => it.kind === "tool" && it.status === "asking")) observe("reach", "closed-asking");
  if (stored.log.some((it) => it.kind === "tool" && it.status === "running" && stored.state.calls[it.id]?.result)) {
    observe("reach", "settled-running-from-result");
  }
  if (stored.log.some((it) => it.kind === "tool" && it.status === "running" && !stored.state.calls[it.id]?.result)) {
    observe("reach", "stopped-running-without-result");
  }
  if (!stored.state.running && stored.state.queued.length > 0) observe("reach", "busy-from-queued");
}

defineOracle<RestorePlan, RestorePlan, Log>({
  id: "agents.checkpoint.restored-log",
  owns: ["agents/checkpoint.ts"],
  law: {
    id: "AGENTS-CKPT-01",
    statement:
      "restoredLog drops only post-stable assistant/thinking items when running, closes asking tools as error with ASK_LOST, resolves running tools from saved call results (done/error) or marks them STOPPED_SHOWN, and sets busy iff running || queued.length > 0.",
    authority: "agents/checkpoint.ts (`restoredLog`)",
  },
  arbitrary: Arbitrary.schema(RestorePlanSchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "running-trims-unstable-and-settles-tools",
        enters: ["trimmed-unstable", "closed-asking", "settled-running-from-result", "stopped-running-without-result"],
        build: () => ({
          running: true,
          queuedCount: 0,
          stableOffset: 1,
          items: [
            { kind: "user", text: "hi" },
            { kind: "assistant", text: "partial" },
            { kind: "thinking", text: "plan" },
            { kind: "tool", id: "c1", status: "asking", result: "none" },
            { kind: "tool", id: "c1", status: "running", result: "ok" },
            { kind: "tool", id: "c2", status: "running", result: "none" },
          ],
        }),
      },
      {
        name: "idle-with-queued-still-busy",
        enters: ["busy-from-queued"],
        build: () => ({
          running: false,
          queuedCount: 1,
          stableOffset: 0,
          items: [{ kind: "assistant", text: "ans" }],
        }),
      },
    ],
  },
  states: ["trimmed-unstable", "closed-asking", "settled-running-from-result", "stopped-running-without-result", "busy-from-queued"],
  model: (plan) => toyRestoredLog(toStoredChat(plan)),
  targets: [
    { name: "real", kind: "real", drive: (p, obs) => driveRestore(realRestoredLog, p, obs) },
    { name: "toy", kind: "toy", drive: (p, obs) => driveRestore(toyRestoredLog, p, obs) },
  ],
  check: (_p, trace, exp): Verdict => {
    const actual = trace.find((o) => o.checkpoint === "restored")?.value;
    return differs("AGENTS-CKPT-01", "restored", actual, exp, "restoredLog diverged from specification") ?? pass;
  },
  differential: {
    against: ["real", "toy"],
    project: (trace) => trace.find((o) => o.checkpoint === "restored")?.value ?? null,
  },
  calibrations: [
    {
      name: "leaves-asking-open-on-restart",
      law: "AGENTS-CKPT-01",
      difference: "restoredLog diverged",
      history: "running-trims-unstable-and-settles-tools",
      corrupt: (trace) => {
        const i = trace.findIndex((o) => o.checkpoint === "restored");
        if (i >= 0) {
          const log = trace[i]!.value as Log;
          trace[i] = {
            checkpoint: "restored",
            value: {
              ...log,
              items: log.items.map((it) => (it.kind === "tool" && it.id === "c1" ? { ...it, status: "asking" } : it)),
            },
          };
        }
        return trace;
      },
    },
  ],
  determinism: true,
});

// ================================================================ 2. Checkpoints Incremental Lifecycle (agents/checkpoint.ts)

const CkptOpSchema = Schema.Union([
  Schema.Struct({ op: Schema.Literal("queue"), text: Schema.Literals(["u1", "u2"]) }),
  Schema.Struct({ op: Schema.Literal("started") }),
  Schema.Struct({ op: Schema.Literal("took") }),
  Schema.Struct({ op: Schema.Literal("answered") }),
  Schema.Struct({ op: Schema.Literal("beforeTool"), id: Schema.Literals(["c1", "c2"]) }),
  Schema.Struct({ op: Schema.Literal("toolEnded"), id: Schema.Literals(["c1", "c2"]), fail: Schema.Boolean }),
  Schema.Struct({ op: Schema.Literal("unqueue") }),
  Schema.Struct({ op: Schema.Literal("ended") }),
  Schema.Struct({ op: Schema.Literal("drop") }),
  Schema.Struct({ op: Schema.Literal("resumed"), running: Schema.Boolean }),
  Schema.Struct({ op: Schema.Literal("clear") }),
]);

type CkptOp = typeof CkptOpSchema.Type;

defineOracle<readonly CkptOp[]>({
  id: "agents.checkpoint.incremental-store",
  owns: ["agents/checkpoint.ts"],
  law: {
    id: "AGENTS-CKPT-02",
    statement:
      "Checkpoints incrementally persists exact diffs (from index) to ChatStore so replaying every ChatSave reconstructs the exact current messages, log items, running/queued/calls state, and clear() resets store and indices cleanly.",
    authority: "agents/checkpoint.ts (`Checkpoints`)",
  },
  arbitrary: Arbitrary.schema(Schema.Array(CkptOpSchema).check(Schema.isMaxLength(12))),
  histories: {
    fixedSeeds: [0, 1],
    runs: 30,
    constructed: [
      {
        name: "full-turn-and-clear",
        enters: ["queued", "tool-ended", "cleared"],
        build: () => [
          { op: "queue", text: "u1" },
          { op: "started" },
          { op: "took" },
          { op: "answered" },
          { op: "beforeTool", id: "c1" },
          { op: "toolEnded", id: "c1", fail: false },
          { op: "ended" },
          { op: "clear" },
        ],
      },
      {
        name: "unqueue-drop-resumed",
        enters: ["unqueued", "dropped", "resumed"],
        build: () => [
          { op: "queue", text: "u1" },
          { op: "queue", text: "u2" },
          { op: "unqueue" },
          { op: "queue", text: "u1" },
          { op: "drop" },
          { op: "queue", text: "u2" },
          { op: "resumed", running: true },
        ],
      },
    ],
  },
  states: ["queued", "tool-ended", "cleared", "unqueued", "dropped", "resumed"],
  model: () => ({ synced: true, noNegativeFrom: true, stepsOk: true, rehydrateOk: true }),
  targets: [
    {
      name: "real",
      kind: "real",
      drive: async (ops, observe) => {
        const log = emptyLog();
        let messages: ChatMessage[] = [];
        let busy = false;
        let stored: StoredChat | null = null;
        let noNegativeFrom = true;
        const store: ChatStore = {
          load: async () => stored,
          save: async (c: ChatSave) => {
            if (c.messages.from < 0 || c.log.from < 0) noNegativeFrom = false;
            const prevM = stored?.messages ?? [];
            const prevL = stored?.log ?? [];
            stored = {
              messages: [...prevM.slice(0, c.messages.from), ...c.messages.items],
              log: [...prevL.slice(0, c.log.from), ...c.log.items],
              state: c.state,
            };
          },
          clear: async () => {
            stored = null;
          },
        };
        const queuedRefs: ChatMessage[] = [];
        let stepsOk = true;
        let saveCount = 0;
        let savePending = false;
        const slowStore: ChatStore = {
          load: () => store.load(),
          save: async (c: ChatSave) => {
            savePending = true;
            saveCount++;
            await Promise.resolve();
            await store.save(c);
            savePending = false;
          },
          clear: async () => {
            savePending = true;
            await Promise.resolve();
            await store.clear();
            savePending = false;
          },
        };
        const ckptSlow = new Checkpoints(slowStore, {
          log,
          messages: () => messages,
          busy: () => busy,
          model: () => "opus",
          bound: () => null,
          meta: { origin: "https://erga.example" },
        });
        for (const step of ops) {
          switch (step.op) {
            case "queue": {
              const m: ChatMessage = { role: "user", content: [{ type: "text", text: step.text }] };
              queuedRefs.push(m);
              log.items.push({ kind: "user", text: step.text });
              ckptSlow.logged(log.items.length - 1);
              ckptSlow.queue(m);
              if (!ckptSlow.current.running || ckptSlow.current.queued.length !== queuedRefs.length) stepsOk = false;
              observe("reach", "queued");
              break;
            }
            case "started":
              busy = true;
              await ckptSlow.started();
              if (savePending || !ckptSlow.current.running || ckptSlow.current.stable !== log.items.length) stepsOk = false;
              break;
            case "took": {
              const m = queuedRefs.shift();
              if (m) {
                messages = [...messages, m];
                await ckptSlow.took(m);
                if (savePending || ckptSlow.current.queued.length !== queuedRefs.length) stepsOk = false;
              } else {
                const ghost: ChatMessage = { role: "user", content: [{ type: "text", text: "ghost" }] };
                await ckptSlow.took(ghost);
                if (savePending || ckptSlow.current.queued.length !== queuedRefs.length) stepsOk = false;
              }
              break;
            }
            case "answered":
              messages = [...messages, { role: "assistant", content: [{ type: "text", text: "ok" }] }];
              log.items.push({ kind: "assistant", text: "ok" });
              ckptSlow.logged(log.items.length - 1);
              await ckptSlow.answered();
              if (savePending || Object.keys(ckptSlow.current.calls).length !== 0) stepsOk = false;
              break;
            case "beforeTool":
              await ckptSlow.beforeToolCall(step.id);
              if (savePending || !Object.hasOwn(ckptSlow.current.calls, step.id)) stepsOk = false;
              break;
            case "toolEnded": {
              const tm: ToolResultMessage = {
                role: "tool",
                content: [{ type: "tool-result", id: step.id, name: "read", isFailure: step.fail, result: "r", providerExecuted: false }],
              };
              await ckptSlow.toolEnded(step.id, tm, () => {
                messages = [...messages, tm];
              });
              if (savePending || Object.hasOwn(ckptSlow.current.calls, step.id)) stepsOk = false;
              observe("reach", "tool-ended");
              break;
            }
            case "unqueue": {
              const taken = queuedRefs.splice(0, 1);
              await ckptSlow.unqueue(taken);
              if (savePending || ckptSlow.current.running !== queuedRefs.length > 0 || ckptSlow.current.queued.length !== queuedRefs.length)
                stepsOk = false;
              observe("reach", "unqueued");
              break;
            }
            case "ended":
              busy = false;
              await ckptSlow.ended();
              if (savePending || ckptSlow.current.running !== queuedRefs.length > 0) stepsOk = false;
              break;
            case "drop":
              queuedRefs.length = 0;
              await ckptSlow.drop();
              if (
                savePending ||
                ckptSlow.current.running ||
                ckptSlow.current.queued.length !== 0 ||
                Object.keys(ckptSlow.current.calls).length !== 0
              )
                stepsOk = false;
              observe("reach", "dropped");
              break;
            case "resumed": {
              const taken = queuedRefs.splice(0, 1);
              messages = [...messages, ...taken];
              await ckptSlow.resumed(step.running, taken);
              if (savePending || ckptSlow.current.running !== (step.running || queuedRefs.length > 0)) stepsOk = false;
              observe("reach", "resumed");
              break;
            }
            case "clear":
              queuedRefs.length = 0;
              messages = [];
              log.items.length = 0;
              busy = false;
              await ckptSlow.clear();
              if (savePending || stored !== null || ckptSlow.current.running || ckptSlow.current.queued.length !== 0) stepsOk = false;
              observe("reach", "cleared");
              break;
          }
        }
        await ckptSlow.save();
        if (savePending) stepsOk = false;
        // Redundant save with no changes must be a no-op
        const savesBeforeNoop = saveCount;
        await ckptSlow.save();
        if (saveCount !== savesBeforeNoop) stepsOk = false;
        // Verify rehydration, logged() idle coalescing & busy deferral, null store, error resilience, and prototype call IDs
        const snap = stored as StoredChat | null;
        let rehydrateOk = true;
        if (snap) {
          const log2 = { items: [...snap.log], busy: false, undoable: 0 };
          let msgs2 = [...snap.messages];
          let busy2 = true;
          let saves2 = 0;
          let lastSave2: ChatSave | null = null;
          const store2: ChatStore = {
            load: async () => snap,
            save: async (c) => {
              saves2++;
              lastSave2 = c;
              if (c.messages.from < 0 || c.log.from < 0) rehydrateOk = false;
            },
            clear: async () => {},
          };
          const ckpt2 = new Checkpoints(store2, {
            log: log2,
            messages: () => msgs2,
            busy: () => busy2,
            model: () => "opus",
            bound: () => null,
            meta: { origin: "https://erga.example" },
            stored: snap,
          });
          if (ckpt2.current.running !== snap.state.running || ckpt2.current.queued.length !== snap.state.queued.length) rehydrateOk = false;
          // Initial rehydrated save must send incremental messages.from == snap.messages.length (kills `if (s)` -> `if (false)`)
          await ckpt2.save();
          if (snap.messages.length > 0 && lastSave2 && (lastSave2 as ChatSave).messages.from !== snap.messages.length) rehydrateOk = false;
          // While busy, logged() must NOT trigger microtask save, and stable must stay at prior stable value
          const prevStable = ckpt2.current.stable;
          const savesBeforeBusy = saves2;
          log2.items.push({ kind: "assistant", text: "streaming" });
          ckpt2.logged(log2.items.length - 1);
          await new Promise<void>((r) => setImmediate(r));
          if (saves2 !== savesBeforeBusy) rehydrateOk = false;
          await ckpt2.save();
          if (ckpt2.current.stable !== prevStable) rehydrateOk = false;
          // While idle, two logged() calls coalesce into one microtask save; negative index ignored; index 0 included
          busy2 = false;
          await ckpt2.save();
          const savesBeforeIdle = saves2;
          log2.items[0] = { kind: "user", text: "edited-0" };
          ckpt2.logged(-1);
          ckpt2.logged(0);
          ckpt2.logged(0);
          await new Promise<void>((r) => setImmediate(r));
          if (saves2 !== savesBeforeIdle + 1 || (lastSave2 as ChatSave | null)?.log.from !== 0) rehydrateOk = false;
          if (ckpt2.current.stable !== log2.items.length) rehydrateOk = false;
          // Second idle logged() after microtask completes must schedule another save (kills `pending = false` -> `true`)
          log2.items.push({ kind: "assistant", text: "second" });
          ckpt2.logged(log2.items.length - 1);
          await new Promise<void>((r) => setImmediate(r));
          if (saves2 !== savesBeforeIdle + 2) rehydrateOk = false;
          // Truncating messages/log alone (no state change) must trigger save (kills logic-swap in change())
          const savesBeforeTrunc = saves2;
          if (msgs2.length > 0) {
            msgs2 = msgs2.slice(0, msgs2.length - 1);
            await ckpt2.save();
            if (saves2 !== savesBeforeTrunc + 1) rehydrateOk = false;
          }
          const savesBeforeLogTrunc = saves2;
          log2.items.pop();
          await ckpt2.save();
          if (saves2 !== savesBeforeLogTrunc + 1) rehydrateOk = false;
          // took(ghost) while queued is non-empty must NOT splice queued (kills `if (i >= 0)` -> `if (true)`)
          const realQ: ChatMessage = { role: "user", content: [{ type: "text", text: "keep-me" }] };
          const ghostQ: ChatMessage = { role: "user", content: [{ type: "text", text: "not-queued" }] };
          ckpt2.queue(realQ);
          const qLenBefore = ckpt2.current.queued.length;
          await ckpt2.took(ghostQ);
          if (ckpt2.current.queued.length !== qLenBefore) rehydrateOk = false;
          // Object.prototype tool-call ID must be recorded, and repeated beforeToolCall must not clobber an existing entry
          await ckpt2.beforeToolCall("toString");
          if (!Object.hasOwn(ckpt2.current.calls, "toString")) rehydrateOk = false;
          const markerResult: ToolResultMessage = {
            role: "tool",
            content: [{ type: "tool-result", id: "keep-c", name: "read", isFailure: false, result: "r", providerExecuted: false }],
          };
          (ckpt2.current.calls as Record<string, { result?: ToolResultMessage }>)["keep-c"] = { result: markerResult };
          await ckpt2.beforeToolCall("keep-c");
          if (ckpt2.current.calls["keep-c"]?.result !== markerResult) rehydrateOk = false;
        }
        // Null store returns a Promise from save() and resolves clear() cleanly
        const nullCkpt = new Checkpoints(null, {
          log: emptyLog(),
          messages: () => [],
          busy: () => false,
          model: () => null,
          bound: () => null,
          meta: {},
        });
        const nullSaveRet = nullCkpt.save();
        if (typeof nullSaveRet?.then !== "function") rehydrateOk = false;
        await nullSaveRet;
        await nullCkpt.clear();
        if (ops.length === 7) {
          let failOnce = true;
          let recovered = false;
          const flakyStore: ChatStore = {
            load: async () => null,
            save: async () => {
              if (failOnce) {
                failOnce = false;
                throw new Error("disk full");
              }
              recovered = true;
            },
            clear: async () => {
              throw new Error("clear err");
            },
          };
          const flakyCkpt = new Checkpoints(flakyStore, {
            log: emptyLog(),
            messages: () => [],
            busy: () => false,
            model: () => null,
            bound: () => null,
            meta: {},
          });
          await flakyCkpt.started();
          await flakyCkpt.ended();
          await flakyCkpt.clear();
          if (!recovered) rehydrateOk = false;
        }
        const synced =
          snap === null
            ? messages.length === 0 && log.items.length === 0 && !ckptSlow.current.running && ckptSlow.current.queued.length === 0
            : JSON.stringify(snap.messages) === JSON.stringify(messages) &&
              JSON.stringify(snap.log) === JSON.stringify(log.items) &&
              snap.state.running === ckptSlow.current.running &&
              snap.state.queued.length === ckptSlow.current.queued.length &&
              JSON.stringify(snap.state.calls) === JSON.stringify(ckptSlow.current.calls);
        observe("result", { synced, noNegativeFrom, stepsOk, rehydrateOk });
      },
    },
  ],
  check: (_ops, trace, exp): Verdict => {
    const res = trace.find((o) => o.checkpoint === "result")?.value;
    return differs("AGENTS-CKPT-02", "result", res, exp, "Checkpoints incremental store drifted out of sync") ?? pass;
  },
  determinism: true,
});

// ================================================================ 3. SQLite ChatTables & wakeRuns (agents/chat-store.ts)

const WakePlanSchema = Schema.Struct({
  ageKind: Schema.Literals(["fresh", "stale", "giveup"]),
  largePayload: Schema.Boolean,
  truncateAfter: Schema.Boolean,
});

type WakePlan = typeof WakePlanSchema.Type;

defineOracle<WakePlan>({
  id: "agents.chat-store.tables-and-wake",
  owns: ["agents/chat-store.ts"],
  law: {
    id: "AGENTS-STORE-01",
    statement:
      "ChatTables round-trips arbitrarily large (>512 KB) chunked items and incremental truncations losslessly, isolates scopes, moves queued messages on stop(), and wakeRuns skips fresh runs, wakes stale runs (>STALE_MS), and stops abandoned runs (>GIVE_UP_MS).",
    authority: "agents/chat-store.ts (`ChatTables`, `tableStore`, `wakeRuns`)",
  },
  arbitrary: Arbitrary.schema(WakePlanSchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 20,
    constructed: [
      {
        name: "chunked-stale-wake",
        enters: ["chunked", "woke-stale", "truncated"],
        build: () => ({ ageKind: "stale", largePayload: true, truncateAfter: true }),
      },
      { name: "fresh-not-woken", enters: ["kept-fresh"], build: () => ({ ageKind: "fresh", largePayload: false, truncateAfter: false }) },
      {
        name: "giveup-stopped",
        enters: ["stopped-giveup"],
        build: () => ({ ageKind: "giveup", largePayload: false, truncateAfter: false }),
      },
    ],
  },
  states: ["chunked", "woke-stale", "truncated", "kept-fresh", "stopped-giveup"],
  model: (p) => ({
    roundTripOk: true,
    woken: p.ageKind === "stale",
    more: p.ageKind !== "giveup",
    runningAfter: p.ageKind !== "giveup",
    queuedMovedOnGiveUp: p.ageKind === "giveup",
    truncatedOk: true,
  }),
  targets: [
    {
      name: "real",
      kind: "real",
      drive: async (p, observe) => {
        const tables = new ChatTables(objectSql());
        const now = 10_000_000;
        const at = p.ageKind === "fresh" ? now - STALE_MS + 1000 : p.ageKind === "stale" ? now - STALE_MS - 1000 : now - GIVE_UP_MS - 1000;
        const bodyText = p.largePayload ? "x".repeat(600 * 1024) : "short";
        if (p.largePayload) observe("reach", "chunked");

        const queuedMsg: ChatMessage = { role: "user", content: [{ type: "text", text: "queued-q" }] };
        const initialMsg: ChatMessage = { role: "user", content: [{ type: "text", text: bodyText }] };
        let savedRunning = false;
        const store = tableStore(tables, "you:ada", (r) => {
          savedRunning = r;
        });
        await store.save({
          messages: { from: 0, items: [initialMsg, { role: "assistant", content: [{ type: "text", text: "reply" }] }] },
          log: { from: 0, items: [{ kind: "user", text: "hi" }] },
          state: { running: true, queued: [queuedMsg], calls: {}, model: "opus", bound: null, stable: 1, meta: { login: "ada" }, at },
        });

        const loaded = await store.load();
        const roundTripOk =
          savedRunning &&
          loaded !== null &&
          loaded.messages.length === 2 &&
          (loaded.messages[0]!.content as unknown as { text: string }[])[0]!.text === bodyText;

        let truncatedOk = true;
        if (p.truncateAfter) {
          observe("reach", "truncated");
          await store.save({
            messages: { from: 1, items: [] },
            log: { from: 1, items: [] },
            state: { running: true, queued: [queuedMsg], calls: {}, model: "opus", bound: null, stable: 1, meta: { login: "ada" }, at },
          });
          truncatedOk = (await store.load())?.messages.length === 1;
        }

        const wokenScopes: string[] = [];
        const more = await wakeRuns(
          tables,
          async (scope) => {
            wokenScopes.push(scope);
          },
          now
        );
        const after = await store.load();
        const runningAfter = tables.running().length > 0;
        const queuedMovedOnGiveUp =
          after !== null &&
          after.state.queued.length === 0 &&
          after.messages.some((m) => Array.isArray(m.content) && (m.content[0] as { text?: string })?.text === "queued-q");

        if (p.ageKind === "stale") observe("reach", "woke-stale");
        else if (p.ageKind === "fresh") observe("reach", "kept-fresh");
        else observe("reach", "stopped-giveup");

        observe("result", {
          roundTripOk,
          woken: wokenScopes.includes("you:ada"),
          more,
          runningAfter,
          queuedMovedOnGiveUp,
          truncatedOk,
        });
      },
    },
  ],
  check: (_p, trace, exp): Verdict => {
    const res = trace.find((o) => o.checkpoint === "result")?.value;
    return differs("AGENTS-STORE-01", "result", res, exp, "ChatTables / wakeRuns diverged from contract") ?? pass;
  },
  calibrations: [
    {
      name: "giveup-forgets-to-stop-run",
      law: "AGENTS-STORE-01",
      difference: "ChatTables / wakeRuns diverged",
      history: "giveup-stopped",
      corrupt: (trace) => {
        const i = trace.findIndex((o) => o.checkpoint === "result");
        if (i >= 0) trace[i] = { checkpoint: "result", value: { ...(trace[i]!.value as object), runningAfter: true } };
        return trace;
      },
    },
  ],
  determinism: true,
});
