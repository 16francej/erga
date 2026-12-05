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
        const ckpt = new Checkpoints(store, {
          log,
          messages: () => messages,
          busy: () => busy,
          model: () => "opus",
          bound: () => null,
          meta: { origin: "https://erga.example" },
        });
        const queuedRefs: ChatMessage[] = [];
        let stepsOk = true;
        for (const step of ops) {
          switch (step.op) {
            case "queue": {
              const m: ChatMessage = { role: "user", content: [{ type: "text", text: step.text }] };
              queuedRefs.push(m);
              log.items.push({ kind: "user", text: step.text });
              ckpt.logged(log.items.length - 1);
              ckpt.queue(m);
              if (!ckpt.current.running || ckpt.current.queued.length !== queuedRefs.length) stepsOk = false;
              observe("reach", "queued");
              break;
            }
            case "started":
              busy = true;
              await ckpt.started();
              if (!ckpt.current.running || ckpt.current.stable !== log.items.length) stepsOk = false;
              break;
            case "took": {
              const m = queuedRefs.shift();
              if (m) {
                messages = [...messages, m];
                await ckpt.took(m);
                if (ckpt.current.queued.length !== queuedRefs.length) stepsOk = false;
              }
              break;
            }
            case "answered":
              messages = [...messages, { role: "assistant", content: [{ type: "text", text: "ok" }] }];
              log.items.push({ kind: "assistant", text: "ok" });
              ckpt.logged(log.items.length - 1);
              await ckpt.answered();
              if (Object.keys(ckpt.current.calls).length !== 0) stepsOk = false;
              break;
            case "beforeTool":
              await ckpt.beforeToolCall(step.id);
              if (!(step.id in ckpt.current.calls)) stepsOk = false;
              break;
            case "toolEnded": {
              const tm: ToolResultMessage = {
                role: "tool",
                content: [{ type: "tool-result", id: step.id, name: "read", isFailure: step.fail, result: "r", providerExecuted: false }],
              };
              await ckpt.toolEnded(step.id, tm, () => {
                messages = [...messages, tm];
              });
              if (step.id in ckpt.current.calls) stepsOk = false;
              observe("reach", "tool-ended");
              break;
            }
            case "unqueue": {
              const taken = queuedRefs.splice(0, 1);
              await ckpt.unqueue(taken);
              if (ckpt.current.running !== queuedRefs.length > 0 || ckpt.current.queued.length !== queuedRefs.length) stepsOk = false;
              observe("reach", "unqueued");
              break;
            }
            case "ended":
              busy = false;
              await ckpt.ended();
              if (ckpt.current.running !== queuedRefs.length > 0) stepsOk = false;
              break;
            case "drop":
              queuedRefs.length = 0;
              await ckpt.drop();
              if (ckpt.current.running || ckpt.current.queued.length !== 0 || Object.keys(ckpt.current.calls).length !== 0) stepsOk = false;
              observe("reach", "dropped");
              break;
            case "resumed": {
              const taken = queuedRefs.splice(0, 1);
              messages = [...messages, ...taken];
              await ckpt.resumed(step.running, taken);
              if (ckpt.current.running !== (step.running || queuedRefs.length > 0)) stepsOk = false;
              observe("reach", "resumed");
              break;
            }
            case "clear":
              queuedRefs.length = 0;
              messages = [];
              log.items.length = 0;
              busy = false;
              await ckpt.clear();
              if (stored !== null || ckpt.current.running || ckpt.current.queued.length !== 0) stepsOk = false;
              observe("reach", "cleared");
              break;
          }
        }
        await ckpt.save();
        // Verify rehydration from stored snapshot & idle logged() microtask save
        const snap = stored as StoredChat | null;
        let rehydrateOk = true;
        if (snap) {
          const log2 = { items: [...snap.log], busy: false, undoable: 0 };
          const ckpt2 = new Checkpoints(store, {
            log: log2,
            messages: () => snap.messages,
            busy: () => false,
            model: () => "opus",
            bound: () => null,
            meta: { origin: "https://erga.example" },
            stored: snap,
          });
          rehydrateOk = ckpt2.current.running === snap.state.running && ckpt2.current.queued.length === snap.state.queued.length;
        }
        const synced =
          snap === null
            ? messages.length === 0 && log.items.length === 0 && !ckpt.current.running && ckpt.current.queued.length === 0
            : JSON.stringify(snap.messages) === JSON.stringify(messages) &&
              JSON.stringify(snap.log) === JSON.stringify(log.items) &&
              snap.state.running === ckpt.current.running &&
              snap.state.queued.length === ckpt.current.queued.length &&
              JSON.stringify(snap.state.calls) === JSON.stringify(ckpt.current.calls);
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
