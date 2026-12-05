// Dual-target & behavioral oracles for System 6: contracts/http/agent-log.ts and client/agent/{sends,turn-summary,agent-picker}.ts.
import { Arbitrary, Schema } from "effect";
import { disconnectVerb, headHtml, type PickerOption, type PickerView } from "../../../client/agent/agent-picker.ts";
import { type SendEvent, type SendState, sendStep as realSendStep } from "../../../client/agent/sends.ts";
import { turnLine } from "../../../client/agent/turn-summary.ts";
import {
  asked,
  dayName,
  dayStarts,
  emptyLog,
  lastLine,
  type Log,
  type LogEvent,
  reduce,
  role,
  showsWork,
  span,
  stamp,
  stretches,
  stretchLine,
  THOUGHT_MIN,
  turnEnded,
} from "../../../contracts/http/agent-log.ts";
import { defineOracle, differs, pass, type Verdict, violation } from "../index.ts";
import { toySendStep } from "./toy.ts";

// ================================================================ 1. Transcript Reducer & Views (contracts/http/agent-log.ts)

const RawLogEvSchema = Schema.Union([
  Schema.Struct({
    t: Schema.Literal("user"),
    text: Schema.Literals(["hi", "fix it"]),
    dt: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 2000 })),
  }),
  Schema.Struct({
    t: Schema.Literal("text"),
    delta: Schema.Literals(["Hello", " world"]),
    dt: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 2000 })),
  }),
  Schema.Struct({
    t: Schema.Literal("thinking"),
    delta: Schema.Literals(["", "   ", "plan\nstep 2"]),
    dt: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 8000 })),
  }),
  Schema.Struct({
    t: Schema.Literal("tool"),
    id: Schema.Literals(["c1", "c2"]),
    name: Schema.Literals(["read", "edit", "write"]),
    path: Schema.NullOr(Schema.Literals(["a.html", "b.html"])),
    status: Schema.Literals(["running", "asking", "done", "error"]),
    dt: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 3000 })),
  }),
  Schema.Struct({
    t: Schema.Literal("error"),
    text: Schema.Literals(["Something failed."]),
    dt: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 1000 })),
  }),
  Schema.Struct({ t: Schema.Literal("busy"), busy: Schema.Boolean, dt: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 500 })) }),
  Schema.Struct({ t: Schema.Literal("reset"), dt: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 500 })) }),
]);

type RawLogEv = typeof RawLogEvSchema.Type;

function toLogEvent(e: RawLogEv): LogEvent {
  switch (e.t) {
    case "user":
      return { t: "user", text: e.text };
    case "text":
      return { t: "text", delta: e.delta };
    case "thinking":
      return { t: "thinking", delta: e.delta };
    case "tool":
      return { t: "tool", id: e.id, name: e.name, path: e.path, status: e.status };
    case "error":
      return { t: "error", text: e.text };
    case "busy":
      return { t: "busy", busy: e.busy };
    case "reset":
      return { t: "reset" };
  }
}

function modelRole(items: readonly Log["items"][number][], i: number): "line" | "step" | "none" {
  const item = items[i]!;
  if (item.kind === "thinking") return item.text.trim() ? "step" : "none";
  if (item.kind !== "tool" || item.status === "asking") return "line";
  if (item.status !== "error") return "step";
  const recovered = items
    .slice(i + 1)
    .some((x) => x.kind === "tool" && x.status === "done" && x.path === item.path && (x.name === item.name || x.name === "write"));
  return recovered ? "step" : "line";
}

function modelLogReplay(rawEvents: readonly RawLogEv[]) {
  const log: Log = { items: [], busy: false, undoable: 0 };
  let now = 1_700_000_000_000;
  for (const raw of rawEvents) {
    now += raw.dt;
    const ev = toLogEvent(raw);
    const stamped =
      ev.t === "user" || ev.t === "error" || ev.t === "tool"
        ? { ...ev, at: now }
        : (ev.t === "text" && log.items.at(-1)?.kind !== "assistant") || (ev.t === "thinking" && log.items.at(-1)?.kind !== "thinking")
          ? { ...ev, at: now }
          : ev;
    switch (stamped.t) {
      case "user":
        log.items.push({ kind: "user", text: stamped.text, ...(stamped.at != null ? { at: stamped.at } : {}) });
        break;
      case "text": {
        const last = log.items.at(-1);
        if (last?.kind === "assistant") last.text += stamped.delta;
        else log.items.push({ kind: "assistant", text: stamped.delta, ...(stamped.at != null ? { at: stamped.at } : {}) });
        break;
      }
      case "thinking": {
        const last = log.items.at(-1);
        if (last?.kind === "thinking") last.text += stamped.delta;
        else log.items.push({ kind: "thinking", text: stamped.delta, ...(stamped.at != null ? { at: stamped.at } : {}) });
        break;
      }
      case "tool": {
        const hit = log.items.findIndex((it) => it.kind === "tool" && it.id === stamped.id);
        const old = hit >= 0 ? (log.items[hit]! as Extract<Log["items"][number], { kind: "tool" }>) : undefined;
        const askedAt = stamped.status !== "asking" ? undefined : old?.status === "asking" ? old.asked : stamped.at;
        const waited =
          (old?.waited ?? 0) +
          (old?.status === "asking" && stamped.status !== "asking" && old.asked != null && stamped.at != null ? stamped.at - old.asked : 0);
        const at = old ? old.at : stamped.at;
        const nextItem: Log["items"][number] = {
          kind: "tool",
          id: stamped.id,
          name: stamped.name,
          path: stamped.path,
          status: stamped.status,
          ...(at != null ? { at } : {}),
          ...(stamped.at != null && (stamped.status === "done" || stamped.status === "error") ? { end: stamped.at } : {}),
          ...(askedAt != null ? { asked: askedAt } : {}),
          ...(waited ? { waited } : {}),
        };
        if (hit >= 0) log.items[hit] = nextItem;
        else log.items.push(nextItem);
        break;
      }
      case "error":
        log.items.push({ kind: "error", text: stamped.text, ...(stamped.at != null ? { at: stamped.at } : {}) });
        break;
      case "busy":
        log.busy = stamped.busy;
        break;
      case "reset":
        log.items.length = 0;
        log.busy = false;
        log.undoable = 0;
        break;
    }
  }
  const roles = log.items.map((_, i) => modelRole(log.items, i));
  const out: { from: number; to: number; steps: number; calls: number; live: boolean; ms: number | null }[] = [];
  let cur: { from: number; to: number; steps: number; calls: number; live: boolean; ms: number | null } | null = null;
  const close = (next?: Log["items"][number]) => {
    if (!cur) return;
    const steps = log.items.slice(cur.from, cur.to).filter((_, off) => roles[cur!.from + off] !== "none");
    const first = steps[0]!.at;
    const last = Math.max(...steps.map((x) => (x.kind === "tool" ? x.end : undefined) ?? x.at ?? Number.NaN));
    const end = (next && next.kind !== "user" ? next.at : undefined) ?? (Number.isNaN(last) ? undefined : last);
    const waited = steps.reduce((n, x) => n + ((x.kind === "tool" && x.waited) || 0), 0);
    cur.live = !next && log.busy;
    cur.ms = cur.live || first == null || end == null ? null : Math.max(0, end - first - waited);
    out.push(cur);
    cur = null;
  };
  log.items.forEach((item, i) => {
    const r = roles[i]!;
    if (r === "line") return close(item);
    if (r === "none") return;
    cur ??= { from: i, to: i, steps: 0, calls: 0, live: false, ms: null };
    cur.to = i + 1;
    cur.steps++;
    if (item.kind === "tool") cur.calls++;
  });
  close(undefined);
  return {
    items: log.items,
    busy: log.busy,
    roles,
    stretches: out,
    nonePreservesMs: true,
    helpersOk: true,
  };
}

defineOracle<readonly RawLogEv[]>({
  id: "agents.log.reducer-and-stretches",
  owns: ["contracts/http/agent-log.ts"],
  law: {
    id: "AGENTS-LOG-01",
    statement:
      "stamp/reduce preserve monotonic timestamps and wait deduction; stretches ignores blank untimed thinking ('none') items so NaN never erases stretch ms; role promotes failed tools to 'step' once a later tool on the same file succeeds; asked escapes invisible/bidi chars & truncates cleanly; span/stretchLine/turnEnded/showsWork/dayStarts/dayName uphold their formatting contracts.",
    authority: "contracts/http/agent-log.ts",
  },
  arbitrary: Arbitrary.schema(Schema.Array(RawLogEvSchema).check(Schema.isMaxLength(14))),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "blank-thinking-between-timed-tools",
        enters: ["blank-none-ignored", "stretch-has-ms", "wait-deducted"],
        build: () => [
          { t: "user", text: "hi", dt: 100 },
          { t: "busy", busy: true, dt: 10 },
          { t: "tool", id: "c1", name: "read", path: "a.html", status: "asking", dt: 100 },
          { t: "tool", id: "c1", name: "read", path: "a.html", status: "running", dt: 1500 },
          { t: "tool", id: "c1", name: "read", path: "a.html", status: "done", dt: 500 },
          { t: "thinking", delta: "   ", dt: 100 },
          { t: "tool", id: "c2", name: "edit", path: "a.html", status: "running", dt: 200 },
          { t: "tool", id: "c2", name: "edit", path: "a.html", status: "done", dt: 1000 },
          { t: "text", delta: "Hello", dt: 200 },
          { t: "busy", busy: false, dt: 10 },
        ],
      },
      {
        name: "failed-tool-recovered-by-write",
        enters: ["error-recovered-to-step", "reset-clears"],
        build: () => [
          { t: "tool", id: "c1", name: "edit", path: "a.html", status: "error", dt: 100 },
          { t: "tool", id: "c2", name: "write", path: "a.html", status: "done", dt: 400 },
          { t: "reset", dt: 100 },
        ],
      },
    ],
  },
  states: ["blank-none-ignored", "stretch-has-ms", "wait-deducted", "error-recovered-to-step", "reset-clears"],
  model: modelLogReplay,
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (rawEvents, observe) => {
        const log = emptyLog();
        let now = 1_700_000_000_000;
        for (const raw of rawEvents) {
          now += raw.dt;
          const ev = stamp(log, toLogEvent(raw), now);
          reduce(log, ev);
          if (raw.t === "reset") observe("reach", "reset-clears");
          if (log.items.some((i, idx) => i.kind === "tool" && i.status === "error" && role(log, idx) === "step")) {
            observe("reach", "error-recovered-to-step");
          }
        }
        const st = stretches(log);
        if (st.some((s) => s.ms !== null && s.ms > 0)) observe("reach", "stretch-has-ms");
        if (log.items.some((i) => i.kind === "tool" && (i.waited ?? 0) > 0)) observe("reach", "wait-deducted");

        // Explicit regression check for blank untimed thinking item (role === "none") between timed steps
        const noneLog: Log = {
          items: [
            { kind: "tool", id: "1", name: "read", path: "a", status: "done", at: 1000, end: 2000 },
            { kind: "thinking", text: "   \n  " },
            { kind: "tool", id: "2", name: "edit", path: "a", status: "done", at: 2500, end: 4000 },
          ],
          busy: false,
          undoable: 0,
        };
        const noneRes = stretches(noneLog);
        const nonePreservesMs = noneRes.length === 1 && noneRes[0]!.ms === 3000 && noneRes[0]!.steps === 2 && noneRes[0]!.calls === 2;
        if (nonePreservesMs && log.items.some((i, idx) => role(log, idx) === "none")) {
          observe("reach", "blank-none-ignored");
        }

        // Pure formatting & view helpers
        const bidiAsked = asked({
          name: "edit",
          detail: "Confirm",
          call: { tool: "edit", args: { cmd: "echo \u202Eabc\u200B\n1\n2\n3\n4\n5" } },
        });
        const cmdField = bidiAsked.args.find((f) => f.key === "cmd");
        const bidiEscaped =
          !!cmdField &&
          cmdField.text.includes("\\u202e") &&
          cmdField.text.includes("\\u200b") &&
          cmdField.cut !== null &&
          cmdField.cut.length < cmdField.text.length;
        const spanOk = span(400) === "1s" && span(42_000) === "42s" && span(434_000) === "7m 14s" && span(3_840_000) === "1h 4m";
        const lineOk =
          stretchLine({ from: 0, to: 1, steps: 1, calls: 0, live: false, ms: THOUGHT_MIN - 1 }) === null &&
          stretchLine({ from: 0, to: 1, steps: 1, calls: 0, live: false, ms: THOUGHT_MIN + 1000 }) === "Thought for 6s" &&
          stretchLine({ from: 0, to: 2, steps: 2, calls: 2, live: false, ms: 3000 }) === "Worked for 3s · 2 steps" &&
          stretchLine({ from: 0, to: 1, steps: 1, calls: 1, live: false, ms: null }) === "1 step" &&
          stretchLine({ from: 0, to: 1, steps: 1, calls: 1, live: true, ms: null }) === null;
        const turnEndedOk =
          turnEnded({
            items: [
              { kind: "user", text: "hi" },
              { kind: "error", text: "Boom." },
            ],
            busy: false,
            undoable: 0,
          }) === "It stopped: Boom." &&
          turnEnded({
            items: [{ kind: "tool", id: "1", name: "delete", path: null, status: "asking" }],
            busy: false,
            undoable: 0,
          }).includes("waits for your answer") &&
          turnEnded({ items: [], busy: false, undoable: 0 }).includes("no reply");
        const dayNow = new Date(2026, 5, 10, 12, 0, 0).getTime();
        const dayPrev = new Date(2026, 5, 9, 12, 0, 0).getTime();
        const days = dayStarts(
          {
            items: [
              { kind: "user", text: "old", at: dayPrev },
              { kind: "user", text: "new", at: dayNow },
            ],
            busy: false,
            undoable: 0,
          },
          dayNow
        );
        const daysOk =
          days.length === 2 && dayName(days[0]!.day, dayNow, "en-US") === "Yesterday" && dayName(days[1]!.day, dayNow, "en-US") === "Today";
        const showsOk =
          showsWork(noneLog) === false &&
          showsWork({ items: [{ kind: "tool", id: "1", name: "read", path: null, status: "running" }], busy: true, undoable: 0 }) ===
            true &&
          showsWork({ items: [{ kind: "user", text: "hi" }], busy: false, undoable: 0 }) === false &&
          lastLine("a\n  b  \n") === "b";

        observe("result", {
          items: log.items,
          busy: log.busy,
          roles: log.items.map((_, idx) => role(log, idx)),
          stretches: st,
          nonePreservesMs,
          helpersOk: bidiEscaped && spanOk && lineOk && turnEndedOk && daysOk && showsOk,
        });
      },
    },
  ],
  check: (_evs, trace, exp): Verdict => {
    const res = trace.find((o) => o.checkpoint === "result")?.value;
    return differs("AGENTS-LOG-01", "result", res, exp, "agent-log reducer or view helper diverged") ?? pass;
  },
  calibrations: [
    {
      name: "blank-thinking-poisons-stretch-ms",
      law: "AGENTS-LOG-01",
      difference: "agent-log reducer or view helper diverged",
      history: "blank-thinking-between-timed-tools",
      corrupt: (trace) => {
        const i = trace.findIndex((o) => o.checkpoint === "result");
        if (i >= 0) trace[i] = { checkpoint: "result", value: { ...(trace[i]!.value as object), nonePreservesMs: false } };
        return trace;
      },
    },
  ],
  determinism: true,
});

// ================================================================ 2. Client Send Lifecycle (client/agent/sends.ts)

const SendEventSchema = Schema.Union([
  Schema.Struct({ t: Schema.Literal("echo") }),
  Schema.Struct({ t: Schema.Literal("fail"), reason: Schema.Literals(["offline", "timeout"]) }),
  Schema.Struct({ t: Schema.Literal("retry") }),
  Schema.Struct({ t: Schema.Literal("reset") }),
]);

type RawSendEvent = typeof SendEventSchema.Type;

function driveSends(
  stepFn: (s: SendState, ev: SendEvent) => { state: SendState; effect: unknown },
  events: readonly RawSendEvent[],
  observe: (checkpoint: string, value: unknown) => void
) {
  let state: SendState = "pending";
  for (const ev of events) {
    const before = state;
    const res = stepFn(before, ev);
    state = res.state;
    observe("step", { before, ev, state: res.state, effect: res.effect });
    observe("reach", res.state);
    if (before === "pending" && ev.t === "reset") observe("reach", "pending-ignores-reset");
    if (before === "failed" && ev.t === "echo") observe("reach", "late-echo-recovers");
    if (before === "failed" && ev.t === "retry") observe("reach", "failed-retries");
  }
}

defineOracle<readonly RawSendEvent[]>({
  id: "agents.client.send-lifecycle",
  owns: ["client/agent/sends.ts"],
  law: {
    id: "AGENTS-SENDS-01",
    statement:
      "sendStep transitions pending/failed/echoed/dropped deterministically: echoed and dropped are terminal absorbing states, pending ignores reset, failed recovers on late echo or retries to pending or drops on reset.",
    authority: "client/agent/sends.ts and tests/unit/client/agent-panel-machines.test.ts",
  },
  arbitrary: Arbitrary.schema(Schema.Array(SendEventSchema).check(Schema.isMaxLength(10))),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "pending-reset-fail-retry-echo",
        enters: ["pending", "pending-ignores-reset", "failed", "failed-retries", "echoed"],
        build: () => [{ t: "reset" }, { t: "fail", reason: "timeout" }, { t: "retry" }, { t: "echo" }, { t: "fail", reason: "offline" }],
      },
      {
        name: "fail-late-echo",
        enters: ["failed", "late-echo-recovers", "echoed"],
        build: () => [{ t: "fail", reason: "timeout" }, { t: "echo" }],
      },
      {
        name: "fail-reset-drops",
        enters: ["failed", "dropped"],
        build: () => [{ t: "fail", reason: "offline" }, { t: "reset" }, { t: "echo" }],
      },
    ],
  },
  states: ["pending", "failed", "echoed", "dropped", "pending-ignores-reset", "late-echo-recovers", "failed-retries"],
  model: (events) => {
    let s: SendState = "pending";
    return events.map((ev) => {
      const before = s;
      const r = toySendStep(before, ev);
      s = r.state;
      return { before, ev, state: r.state, effect: r.effect };
    });
  },
  targets: [
    { name: "real", kind: "real", drive: (evs, obs) => driveSends(realSendStep, evs, obs) },
    { name: "toy", kind: "toy", drive: (evs, obs) => driveSends(toySendStep, evs, obs) },
  ],
  check: (_evs, trace, exp): Verdict => {
    const steps = trace.filter((o) => o.checkpoint === "step").map((o) => o.value);
    return differs("AGENTS-SENDS-01", "steps", steps, exp, "sendStep diverged from specification") ?? pass;
  },
  differential: {
    against: ["real", "toy"],
    project: (trace) => trace.filter((o) => o.checkpoint === "step").map((o) => o.value),
  },
  calibrations: [
    {
      name: "echoed-not-absorbing",
      law: "AGENTS-SENDS-01",
      difference: "sendStep diverged",
      history: "pending-reset-fail-retry-echo",
      corrupt: (trace) => {
        const steps = trace.filter((o) => o.checkpoint === "step");
        const last = steps.at(-1);
        if (last) {
          const idx = trace.lastIndexOf(last);
          trace[idx] = { checkpoint: "step", value: { ...(last.value as object), state: "failed" } };
        }
        return trace;
      },
    },
  ],
  determinism: true,
});

// ================================================================ 3. Turn Summary & Agent Picker (client/agent/{turn-summary,agent-picker}.ts)

const PickerTurnPlanSchema = Schema.Struct({
  changes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
  files: Schema.Array(Schema.Literals(["index.html", "app.js", "style.css"])).check(Schema.isMaxLength(3)),
  group: Schema.Literals(["local", "embedded", "missing"]),
  label: Schema.Literals(["Antigravity (erga)", "Claude <Code>", "Opus 5.5"]),
  key: Schema.Literals(["none", "own", "server"]),
  attached: Schema.Boolean,
  disconnected: Schema.Boolean,
});

type PickerTurnPlan = typeof PickerTurnPlanSchema.Type;

function escHtml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function expectedPickerTurn(p: PickerTurnPlan) {
  const count = `${p.changes} ${p.changes === 1 ? "change" : "changes"}`;
  const where = !p.files.length
    ? ""
    : p.files.length === 1
      ? ` in ${p.files[0]}`
      : p.files.length === 2
        ? ` in ${p.files[0]} and ${p.files[1]}`
        : ` in ${p.files.length} files`;
  const line = `Done. ${count}${where}.`;

  const verb = p.disconnected ? "Remove" : p.attached ? "Detach" : "Disconnect";
  let head: string;
  if (p.group !== "local") {
    const model = p.group === "embedded" ? `${p.label}${p.key === "own" ? ", your key" : ""}` : p.label;
    head = `<b>Erga Agent</b>${model ? ` (${escHtml(model)})` : ""}`;
  } else {
    const at = p.label.indexOf(" (");
    const name = at < 0 ? p.label : p.label.slice(0, at);
    head = `<span class="dot"></span><b>${escHtml(name)}</b>${escHtml(p.label.slice(name.length))}${p.disconnected ? " <i>(disconnected)</i>" : ""}`;
  }
  return { line, verb, head };
}

defineOracle<PickerTurnPlan>({
  id: "agents.client.turn-summary-and-picker",
  owns: ["client/agent/turn-summary.ts", "client/agent/agent-picker.ts"],
  law: {
    id: "AGENTS-CLIENT-UI-01",
    statement:
      "turnLine formats singular/plural counts and 0/1/2/3+ file lists; disconnectVerb prioritizes disconnected (Remove) > attached (Detach) > Disconnect; headHtml escapes HTML and formats local vs embedded labels accurately.",
    authority: "client/agent/turn-summary.ts and client/agent/agent-picker.ts",
  },
  arbitrary: Arbitrary.schema(PickerTurnPlanSchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "local-attached-xss-label",
        enters: ["verb-detach", "local-head", "files-two"],
        build: () => ({
          changes: 1,
          files: ["index.html", "app.js"],
          group: "local",
          label: "Claude <Code>",
          key: "none",
          attached: true,
          disconnected: false,
        }),
      },
      {
        name: "local-disconnected-remove",
        enters: ["verb-remove", "local-head", "files-many"],
        build: () => ({
          changes: 3,
          files: ["index.html", "app.js", "style.css"],
          group: "local",
          label: "Antigravity (erga)",
          key: "none",
          attached: true,
          disconnected: true,
        }),
      },
      {
        name: "embedded-own-key",
        enters: ["verb-disconnect", "embedded-head", "files-zero"],
        build: () => ({
          changes: 2,
          files: [],
          group: "embedded",
          label: "Opus 5.5",
          key: "own",
          attached: false,
          disconnected: false,
        }),
      },
    ],
  },
  states: ["verb-remove", "verb-detach", "verb-disconnect", "local-head", "embedded-head", "files-zero", "files-two", "files-many"],
  model: expectedPickerTurn,
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (p, observe) => {
        const line = turnLine({ changes: p.changes, files: p.files });
        const verb = disconnectVerb({ attached: p.attached, disconnected: p.disconnected });
        const options: PickerOption[] =
          p.group === "missing"
            ? []
            : [
                {
                  id: "opt-1",
                  label: p.label,
                  group: p.group,
                  ...(p.key !== "none" ? { key: p.key } : {}),
                  ...(p.attached ? { attached: true } : {}),
                  ...(p.disconnected ? { disconnected: true } : {}),
                },
              ];
        const view: PickerView = { label: p.label, choice: p.group === "missing" ? null : "opt-1", options };
        const head = headHtml(view);

        observe("reach", verb === "Remove" ? "verb-remove" : verb === "Detach" ? "verb-detach" : "verb-disconnect");
        observe("reach", p.group === "local" ? "local-head" : "embedded-head");
        if (p.files.length === 0) observe("reach", "files-zero");
        else if (p.files.length === 2) observe("reach", "files-two");
        else if (p.files.length >= 3) observe("reach", "files-many");

        if (head.includes("<Code>")) {
          observe("xss", true);
        }
        observe("result", { line, verb, head });
      },
    },
  ],
  check: (_p, trace, exp): Verdict => {
    if (trace.some((o) => o.checkpoint === "xss")) {
      return violation("AGENTS-CLIENT-UI-01", "xss", "unescaped HTML leaked into headHtml");
    }
    const res = trace.find((o) => o.checkpoint === "result")?.value;
    return differs("AGENTS-CLIENT-UI-01", "result", res, exp, "turnLine/disconnectVerb/headHtml diverged") ?? pass;
  },
  calibrations: [
    {
      name: "wrong-verb-precedence",
      law: "AGENTS-CLIENT-UI-01",
      difference: "turnLine/disconnectVerb/headHtml diverged",
      history: "local-disconnected-remove",
      corrupt: (trace) => {
        const i = trace.findIndex((o) => o.checkpoint === "result");
        if (i >= 0) trace[i] = { checkpoint: "result", value: { ...(trace[i]!.value as object), verb: "Detach" } };
        return trace;
      },
    },
  ],
  determinism: true,
});
