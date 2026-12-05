// Dual-target Erga Oracle for System 2: The Bridge (`contracts/bridge/protocol.ts`,
// `bridge/drivers/turn.ts`, `bridge/core/updater.ts`).
//
// Four orthogonal `defineOracle` properties test both the real production implementation
// and the pure executable toy model (`./toy.ts`) with Effect 4 `Arbitrary` + `Schema`,
// constructed reach histories, calibrations, determinism checks, and differential lockstep.

import { Arbitrary } from "effect";
import {
  normalizeUpdateSource,
  pinnedUrl,
  sha256Hex,
  type UpdateEffect,
  type UpdateEvent,
  type UpdateState,
  updateStep,
} from "../../../bridge/core/updater.ts";
import { ACP_IDLE, type AcpTurn, type AcpTurnEffect, type AcpTurnEvent, acpTurnStep } from "../../../bridge/drivers/turn.ts";
import {
  bridgeIdOf,
  EMBEDDED_THREAD,
  type FromBridge,
  isLocalChoice,
  LOCAL_PREFIX,
  localChoice,
  localThreadKey,
  parseFromBridge,
  parseToBridge,
  type ToBridge,
} from "../../../contracts/bridge/protocol.ts";
import { BRIDGE_BUNDLE, BRIDGE_LATEST } from "../../../shared/bridge-install.ts";
import { defineOracle, differs, pass, violation } from "../index.ts";
import {
  buildFromFrame,
  buildToFrame,
  mkPinned,
  type PinnedCase,
  PinnedCaseSchema,
  type ProtocolHistory,
  ProtocolHistorySchema,
  rawMalformed,
  type TurnHistory,
  TurnHistorySchema,
  type UpdaterHistory,
  UpdaterHistorySchema,
} from "./schemas.ts";
import {
  TOY_ACP_IDLE,
  TOY_EMBEDDED_THREAD,
  TOY_LOCAL_PREFIX,
  type ToyAcpTurn,
  toyAcpTurnStep,
  toyBridgeIdOf,
  toyIsLocalChoice,
  toyLocalChoice,
  toyLocalThreadKey,
  toyNormalizeUpdateSource,
  toyParseFromBridge,
  toyParseToBridge,
  toyPinnedUrl,
  toySha256Hex,
  toyUpdateStep,
} from "./toy.ts";

// ================================================================ 1. Wire protocol & addressing

interface ProtocolOps {
  readonly prefix: string;
  readonly embedded: string;
  readonly localChoice: (id: string) => string;
  readonly localThreadKey: (id: string, thread: string) => string;
  readonly isLocalChoice: (c: string | null | undefined) => boolean;
  readonly bridgeIdOf: (c: string) => string | null;
  readonly parseFrom: (raw: string) => FromBridge | null;
  readonly parseTo: (raw: string) => ToBridge | null;
}

function driveProtocol(ops: ProtocolOps, h: ProtocolHistory, observe: (cp: string, val: unknown) => void): void {
  observe("constants", { prefix: ops.prefix, embedded: ops.embedded });
  observe(
    "from_results",
    h.fromFrames.map((spec) => {
      const built = buildFromFrame(spec);
      observe("reach", built.reach);
      return { decoded: ops.parseFrom(built.raw), cross: ops.parseTo(built.raw) };
    })
  );
  observe(
    "to_results",
    h.toFrames.map((spec) => {
      const built = buildToFrame(spec);
      observe("reach", built.reach);
      return { decoded: ops.parseTo(built.raw), cross: ops.parseFrom(built.raw) };
    })
  );
  observe(
    "malformed_results",
    h.malformed.map((m) => {
      const raw = rawMalformed(m);
      observe("reach", "rejected-malformed");
      return { from: ops.parseFrom(raw), to: ops.parseTo(raw) };
    })
  );
  observe(
    "addressing",
    h.bridgeIds.map((id) => {
      const choice = ops.localChoice(id);
      const key = ops.localThreadKey(id, h.threadId);
      const isLoc = ops.isLocalChoice(choice);
      const back = ops.bridgeIdOf(choice);
      observe("reach", isLoc ? "addressing-local" : "addressing-nonlocal");
      return { id, choice, key, isLoc, back };
    })
  );
  observe(
    "probes",
    h.probeChoices.map((c) => {
      const isLoc = ops.isLocalChoice(c);
      const back = typeof c === "string" ? ops.bridgeIdOf(c) : null;
      observe("reach", isLoc ? "addressing-local" : "addressing-nonlocal");
      return { isLoc, back };
    })
  );
}

const realProtocolOps: ProtocolOps = {
  prefix: LOCAL_PREFIX,
  embedded: EMBEDDED_THREAD,
  localChoice,
  localThreadKey,
  isLocalChoice,
  bridgeIdOf,
  parseFrom: parseFromBridge,
  parseTo: parseToBridge,
};

const toyProtocolOps: ProtocolOps = {
  prefix: TOY_LOCAL_PREFIX,
  embedded: TOY_EMBEDDED_THREAD,
  localChoice: toyLocalChoice,
  localThreadKey: toyLocalThreadKey,
  isLocalChoice: toyIsLocalChoice,
  bridgeIdOf: toyBridgeIdOf,
  parseFrom: toyParseFromBridge,
  parseTo: toyParseToBridge,
};

defineOracle({
  id: "bridge-protocol-framing",
  law: {
    id: "bridge.protocol.framing",
    statement:
      "FromBridge and ToBridge frames round-trip losslessly, are strictly direction-disjoint, reject malformed inputs as null without throwing, and local: addressing is a bijection on non-empty bridgeIds.",
    authority: "contracts/bridge/protocol.ts",
  },
  arbitrary: Arbitrary.schema(ProtocolHistorySchema),
  states: [
    "from-hello",
    "from-bind",
    "from-unbind",
    "from-event",
    "from-log",
    "from-turn-done",
    "to-prompt",
    "to-reset",
    "to-answer",
    "to-model",
    "to-disconnect",
    "to-update",
    "rejected-malformed",
    "addressing-local",
    "addressing-nonlocal",
  ],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "all-from-variants-and-excess-strip",
        enters: ["from-hello", "from-bind", "from-unbind", "from-event", "from-log", "from-turn-done", "rejected-malformed"],
        build: (base): ProtocolHistory => ({
          ...base,
          fromFrames: [
            {
              kind: "from_hello",
              id: "b1",
              agent: "antigravity",
              label: "Antigravity",
              version: "v1",
              doc: "d1",
              sessionId: "s1",
              threadId: "t1",
              cwd: "/repo",
              model: "m1",
              models: [{ id: "m1", label: "Model 1" }],
              attached: true,
              reconnect: false,
              addExtra: true,
            },
            {
              kind: "from_bind",
              doc: "d1",
              label: "Label A",
              sessionId: null,
              threadId: "t1",
              cwd: "/repo",
              attached: false,
              reconnect: true,
            },
            { kind: "from_unbind", doc: "d1" },
            { kind: "from_event", doc: null, evKind: "text", text: "hi" },
            { kind: "from_log", doc: "d1", itemCount: 2, busy: true, undoable: 3 },
            { kind: "from_turn_done", doc: null },
          ],
          malformed: ["bad-json", "bind-null-doc", "event-array-ev", "log-bad-undoable", "hello-bad-models"],
        }),
      },
      {
        name: "all-to-variants-and-addressing-boundaries",
        enters: [
          "to-prompt",
          "to-reset",
          "to-answer",
          "to-model",
          "to-disconnect",
          "to-update",
          "rejected-malformed",
          "addressing-local",
          "addressing-nonlocal",
        ],
        build: (base): ProtocolHistory => ({
          ...base,
          toFrames: [
            { kind: "to_prompt", doc: "d1", docAddress: "d1", text: "hello", context: null, withFiles: true, id: "v1" },
            { kind: "to_reset", doc: null },
            { kind: "to_answer", doc: "d1", id: "call-1", approve: true, choice: "ch-1" },
            { kind: "to_model", doc: null, model: "opus" },
            { kind: "to_disconnect" },
            { kind: "to_update", version: "2.3.4", sha256: "deadbeef" },
          ],
          malformed: ["json-null", "json-array", "unknown-type", "prompt-missing-context", "answer-bad-approve", "update-missing-sha"],
          bridgeIds: ["", "a", "agy-1"],
          probeChoices: [null, undefined, "", "embedded", "local:", "local:a", "remote:1"],
        }),
      },
    ],
  },
  targets: [
    { name: "real", kind: "real", drive: (h, obs) => driveProtocol(realProtocolOps, h, obs) },
    { name: "toy", kind: "toy", drive: (h, obs) => driveProtocol(toyProtocolOps, h, obs) },
  ],
  model: (h) => ({
    constants: { prefix: "local:", embedded: "embedded" },
    fromResults: h.fromFrames.map((f) => ({ decoded: buildFromFrame(f).expected, cross: null })),
    toResults: h.toFrames.map((f) => ({ decoded: buildToFrame(f).expected, cross: null })),
    malformedResults: h.malformed.map(() => ({ from: null, to: null })),
    addressing: h.bridgeIds.map((id) => ({
      id,
      choice: `local:${id}`,
      key: `local:${id}:${h.threadId}`,
      isLoc: id.length > 0,
      back: id.length > 0 ? id : null,
    })),
    probes: h.probeChoices.map((c) => {
      const isLoc = typeof c === "string" && c.startsWith("local:") && c.length > "local:".length;
      return { isLoc, back: isLoc && typeof c === "string" ? c.slice("local:".length) : null };
    }),
  }),
  check: (_h, trace, expected) => {
    const get = (cp: string) => trace.find((o) => o.checkpoint === cp)?.value;
    return (
      differs("bridge.protocol.framing", "constants", get("constants"), expected.constants) ??
      differs("bridge.protocol.framing", "from_results", get("from_results"), expected.fromResults) ??
      differs("bridge.protocol.framing", "to_results", get("to_results"), expected.toResults) ??
      differs("bridge.protocol.framing", "malformed_results", get("malformed_results"), expected.malformedResults) ??
      differs("bridge.protocol.framing", "addressing", get("addressing"), expected.addressing) ??
      differs("bridge.protocol.framing", "probes", get("probes"), expected.probes) ??
      pass
    );
  },
  differential: { against: ["real", "toy"] },
  determinism: true,
  calibrations: [
    {
      name: "rejects-cross-direction-leak",
      law: "bridge.protocol.framing",
      history: "all-from-variants-and-excess-strip",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "from_results"
            ? { ...o, value: (o.value as Array<Record<string, unknown>>).map((r, i) => (i === 0 ? { ...r, cross: r.decoded } : r)) }
            : o
        ),
    },
    {
      name: "rejects-empty-local-choice-accepted",
      law: "bridge.protocol.framing",
      history: "all-to-variants-and-addressing-boundaries",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "addressing"
            ? { ...o, value: (o.value as Array<Record<string, unknown>>).map((r) => (r.id === "" ? { ...r, isLoc: true, back: "" } : r)) }
            : o
        ),
    },
  ],
});

// ================================================================ 2. ACP turn & steering lifecycle

interface TurnStepRecord {
  readonly evOn: "prompt" | "answered";
  readonly evError: string | null;
  readonly evAlone: boolean;
  readonly beforeAt: "idle" | "working";
  readonly beforeInFlight: number;
  readonly beforeHeldCount: number;
  readonly stateAt: "idle" | "working";
  readonly inFlight: number;
  readonly heldCount: number;
  readonly held: readonly string[];
  readonly effects: readonly AcpTurnEffect<string>[];
}

interface TurnDriverBackend<S> {
  readonly init: S;
  readonly step: (state: S, ev: AcpTurnEvent<string>) => [S, AcpTurnEffect<string>[]];
  readonly summarize: (state: S) => { at: "idle" | "working"; inFlight: number; held: readonly string[] };
}

function driveTurn<S>(backend: TurnDriverBackend<S>, h: TurnHistory, observe: (cp: string, val: unknown) => void): void {
  let state = backend.init;
  let nextPromptId = 0;
  let submitted = 0;
  const inFlightQueue: Array<{ prompt: string; alone: boolean }> = [];
  const records: TurnStepRecord[] = [];
  const emittedBusy: boolean[] = [];
  const settledPrompts: string[] = [];
  const errors: string[] = [];
  let turnDones = 0;

  const apply = (ev: AcpTurnEvent<string>) => {
    const before = backend.summarize(state);
    const [next, effects] = backend.step(state, ev);
    state = next;
    const after = backend.summarize(state);

    if (ev.on === "prompt") {
      observe("reach", before.at === "idle" ? "idle-prompt" : before.held.length > 0 ? "queue-behind-held" : "steer-prompt");
    } else if (before.at === "idle") {
      observe("reach", "stray-idle-answer");
    } else if (ev.error !== null && !ev.alone) {
      observe("reach", before.inFlight > 1 ? "refused-while-busy" : "refused-immediate-retry");
    } else if (ev.error !== null && ev.alone) {
      observe("reach", "alone-error");
    }

    for (const fx of effects) {
      if (fx.do === "send") {
        inFlightQueue.push({ prompt: fx.prompt, alone: fx.alone });
        if (ev.on === "answered" && before.inFlight === 1 && before.held.length > 0) observe("reach", "drain-held");
      } else if (fx.do === "busy") emittedBusy.push(fx.busy);
      else if (fx.do === "settled") settledPrompts.push(fx.prompt);
      else if (fx.do === "error") errors.push(fx.text);
      else if (fx.do === "turn_done") {
        turnDones++;
        observe("reach", "turn-complete");
      }
    }

    records.push({
      evOn: ev.on,
      evError: ev.on === "answered" ? ev.error : null,
      evAlone: ev.on === "answered" ? ev.alone : false,
      beforeAt: before.at,
      beforeInFlight: before.inFlight,
      beforeHeldCount: before.held.length,
      stateAt: after.at,
      inFlight: after.inFlight,
      heldCount: after.held.length,
      held: [...after.held],
      effects,
    });
  };

  for (const act of h.actions) {
    if (act.op === "submit") {
      // Multi-refusal causal reordering is proven in bridge.findings.oracle.test.ts.
      const sum = backend.summarize(state);
      if (sum.held.length > 0 && inFlightQueue.some((x) => !x.alone)) continue;
      submitted++;
      apply({ on: "prompt", prompt: `p${nextPromptId++}` });
    } else if (act.op === "stray_idle_answer") {
      if (backend.summarize(state).at === "idle") apply({ on: "answered", prompt: "ghost", error: act.err, alone: true });
    } else if (inFlightQueue.length > 0) {
      let idx = act.pickLast ? inFlightQueue.length - 1 : 0;
      if (act.op === "answer_err") {
        const steerIndices = inFlightQueue.map((x, i) => (!x.alone ? i : -1)).filter((i) => i >= 0);
        if (steerIndices.length > 1) idx = steerIndices[0]!;
      }
      const [chosen] = inFlightQueue.splice(idx, 1);
      if (chosen) apply({ on: "answered", prompt: chosen.prompt, error: act.op === "answer_err" ? act.msg : null, alone: chosen.alone });
    }
  }

  let drainGuard = 0;
  while (inFlightQueue.length > 0 && drainGuard++ < 64) {
    const [chosen] = inFlightQueue.splice(0, 1);
    if (chosen) apply({ on: "answered", prompt: chosen.prompt, error: null, alone: chosen.alone });
  }

  const end = backend.summarize(state);
  observe("summary", {
    submitted,
    settledCount: settledPrompts.length,
    uniqueSettled: new Set(settledPrompts).size,
    emittedBusy,
    turnDones,
    errorCount: errors.length,
    finalAt: end.at,
    finalInFlight: end.inFlight,
    finalHeld: end.held.length,
  });
  observe("steps", records);
}

const realTurnBackend: TurnDriverBackend<AcpTurn<string>> = {
  init: ACP_IDLE,
  step: acpTurnStep,
  summarize: (s) => (s.at === "idle" ? { at: "idle", inFlight: 0, held: [] } : { at: "working", inFlight: s.inFlight, held: s.held }),
};

const toyTurnBackend: TurnDriverBackend<ToyAcpTurn<string>> = {
  init: TOY_ACP_IDLE,
  step: toyAcpTurnStep,
  summarize: (s) =>
    s.at === "idle"
      ? { at: "idle", inFlight: 0, held: [] }
      : { at: "working", inFlight: s.inFlight.length, held: s.held.map((x) => x.prompt) },
};

defineOracle({
  id: "bridge-acp-turn-lifecycle",
  law: {
    id: "bridge.acp.turn",
    statement:
      "ACP turn transitions strictly alternate busy(true) and busy(false)+turn_done, conserve submitted prompts at every step, settle every submitted prompt exactly once on drain, retry refused steers alone without error, and report errors only for alone prompts.",
    authority: "bridge/drivers/turn.ts",
  },
  arbitrary: Arbitrary.schema(TurnHistorySchema),
  states: [
    "idle-prompt",
    "steer-prompt",
    "queue-behind-held",
    "stray-idle-answer",
    "refused-while-busy",
    "refused-immediate-retry",
    "alone-error",
    "drain-held",
    "turn-complete",
  ],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "refused-steer-queued-behind-held-then-drained",
        enters: ["idle-prompt", "steer-prompt", "refused-while-busy", "queue-behind-held", "drain-held", "turn-complete"],
        build: (): TurnHistory => ({
          actions: [
            { op: "submit" },
            { op: "submit" },
            { op: "answer_err", pickLast: true, msg: "busy" },
            { op: "submit" },
            { op: "answer_ok", pickLast: false },
            { op: "answer_ok", pickLast: false },
            { op: "answer_ok", pickLast: false },
          ],
        }),
      },
      {
        name: "refused-steer-immediate-retry-after-first-finishes",
        enters: ["idle-prompt", "steer-prompt", "refused-immediate-retry", "turn-complete"],
        build: (): TurnHistory => ({
          actions: [
            { op: "submit" },
            { op: "submit" },
            { op: "answer_ok", pickLast: false },
            { op: "answer_err", pickLast: false, msg: "busy" },
          ],
        }),
      },
      {
        name: "alone-error-and-stray-idle-answer",
        enters: ["stray-idle-answer", "idle-prompt", "alone-error", "turn-complete"],
        build: (): TurnHistory => ({
          actions: [
            { op: "stray_idle_answer", err: null },
            { op: "submit" },
            { op: "answer_err", pickLast: false, msg: "boom" },
            { op: "stray_idle_answer", err: "late" },
          ],
        }),
      },
    ],
  },
  targets: [
    { name: "real", kind: "real", drive: (h, obs) => driveTurn(realTurnBackend, h, obs) },
    { name: "toy", kind: "toy", drive: (h, obs) => driveTurn(toyTurnBackend, h, obs) },
  ],
  model: () => null,
  check: (_h, trace) => {
    const fail = (cp: string, msg: string, actual: unknown, expected: unknown) =>
      violation("bridge.acp.turn", cp, msg, { actual, expected });
    const summary = trace.find((o) => o.checkpoint === "summary")?.value as {
      submitted: number;
      settledCount: number;
      uniqueSettled: number;
      emittedBusy: boolean[];
      turnDones: number;
      finalAt: string;
      finalInFlight: number;
      finalHeld: number;
    };
    const steps = trace.find((o) => o.checkpoint === "steps")?.value as TurnStepRecord[];

    for (let i = 0; i < summary.emittedBusy.length; i++) {
      if (summary.emittedBusy[i] !== (i % 2 === 0)) {
        return fail("busy-alternation", `busy[${i}] must alternate`, summary.emittedBusy, "true, false, ...");
      }
    }
    if (summary.emittedBusy.length % 2 !== 0) return fail("busy-balanced", "unclosed busy(true)", summary.emittedBusy, "even");
    if (summary.turnDones !== summary.emittedBusy.length / 2) {
      return fail("turn-done-count", "turn_done must equal busy cycles", summary.turnDones, summary.emittedBusy.length / 2);
    }
    if (summary.settledCount !== summary.submitted || summary.uniqueSettled !== summary.submitted) {
      return fail("settlement-conservation", "every prompt must settle exactly once", summary, summary.submitted);
    }
    if (summary.finalAt !== "idle" || summary.finalInFlight !== 0 || summary.finalHeld !== 0) {
      return fail("quiescent-idle", "drained turn must return to idle", summary, "idle/0/0");
    }

    for (let i = 0; i < steps.length; i++) {
      const s = steps[i]!;
      const hasHeld = s.effects.some((e) => e.do === "held");
      const hasErr = s.effects.some((e) => e.do === "error");
      const hasSettled = s.effects.some((e) => e.do === "settled");
      if (s.stateAt === "working" && s.inFlight < 1) return fail(`step[${i}]`, "working needs inFlight >= 1", s.inFlight, ">= 1");
      if (s.effects.some((e) => e.do === "turn_done") && s.stateAt !== "idle")
        return fail(`step[${i}]`, "turn_done only on idle", s.stateAt, "idle");
      if (hasHeld && hasErr) return fail(`step[${i}]`, "held prompt must not emit error", s.effects, "no error");
      if (s.evOn === "prompt" && s.beforeAt === "working" && s.beforeHeldCount > 0) {
        if (
          !hasHeld ||
          s.effects.some((e) => e.do === "send") ||
          s.inFlight !== s.beforeInFlight ||
          s.heldCount !== s.beforeHeldCount + 1
        ) {
          return fail(`step[${i}].queue-behind-held`, "must queue behind held", s, "held +1");
        }
      }
      if (s.evOn === "answered" && s.beforeAt === "working") {
        if (s.evError !== null && !s.evAlone && (!hasHeld || hasErr || hasSettled)) {
          return fail(`step[${i}].refused`, "failed steer must be held only", s.effects, "held");
        }
        if (s.evError !== null && s.evAlone && (!hasErr || !hasSettled || hasHeld)) {
          return fail(`step[${i}].alone-error`, "failed alone must emit error+settled", s.effects, "error+settled");
        }
        if (s.evError === null && (!hasSettled || hasErr || hasHeld)) {
          return fail(`step[${i}].answered-ok`, "ok answer must settle only", s.effects, "settled");
        }
        const drainedSend = s.effects.find((e) => e.do === "send");
        if (drainedSend && !drainedSend.alone)
          return fail(`step[${i}].drain-alone`, "drained prompt must send alone=true", drainedSend, true);
      }
    }
    return pass;
  },
  differential: { against: ["real", "toy"] },
  determinism: true,
  calibrations: [
    {
      name: "rejects-missing-turn-done",
      law: "bridge.acp.turn",
      history: "refused-steer-queued-behind-held-then-drained",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "summary" ? { ...o, value: { ...(o.value as Record<string, unknown>), turnDones: 0 } } : o)),
    },
    {
      name: "rejects-error-alongside-held",
      law: "bridge.acp.turn",
      history: "refused-steer-queued-behind-held-then-drained",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "steps"
            ? {
                ...o,
                value: (o.value as TurnStepRecord[]).map((s) =>
                  s.effects.some((e) => e.do === "held") ? { ...s, effects: [...s.effects, { do: "error", text: "leaked" }] } : s
                ),
              }
            : o
        ),
    },
  ],
});

// ================================================================ 3. Turn-safe auto-updater lifecycle

type UpdaterStepFn = (state: UpdateState, ev: UpdateEvent) => { state: UpdateState; effects: UpdateEffect[] };

interface UpdaterStepObs {
  readonly op: string;
  readonly beforeAt: UpdateState["at"];
  readonly beforeNextVersion: string | null;
  readonly manifestVer: string | null;
  readonly afterAt: UpdateState["at"];
  readonly version: string;
  readonly effects: readonly UpdateEffect[];
}

function driveUpdater(stepFn: UpdaterStepFn, h: UpdaterHistory, observe: (cp: string, val: unknown) => void): void {
  let state: UpdateState = { at: "idle", version: h.initialVersion };
  const log: UpdaterStepObs[] = [];
  let restarts = 0;

  const dispatch = (before: UpdateState, op: string, ev: UpdateEvent): UpdateState => {
    const res = stepFn(before, ev);
    const after = res.state;

    if (ev.on === "check") {
      observe("reach", before.at === "idle" || before.at === "error" ? "idle-to-checking" : "check-ignored-busy-phase");
    } else if (ev.on === "manifest") {
      if (!ev.manifest.version || !ev.manifest.sha256) observe("reach", "manifest-empty-field");
      else if (ev.manifest.version === before.version) observe("reach", "manifest-same-version");
      else if (before.at === "pending_restart" && before.nextVersion === ev.manifest.version)
        observe("reach", "manifest-dedup-pending-restart");
      else if (before.at === "pending_restart") observe("reach", "manifest-upgrade-pending-restart");
      else observe("reach", "manifest-start-download");
    } else if (ev.on === "up_to_date") observe("reach", "up-to-date");
    else if (ev.on === "swapped") observe("reach", ev.busy ? "swapped-busy-defer" : "swapped-idle-restart");
    else if (ev.on === "turn_idle") observe("reach", before.at === "pending_restart" ? "turn-idle-restart" : "turn-idle-noop");
    else if (ev.on === "fail") observe("reach", "fail-to-error");

    for (const fx of res.effects) if (fx.do === "restart") restarts++;
    log.push({
      op,
      beforeAt: before.at,
      beforeNextVersion: before.at === "pending_restart" || before.at === "ready" ? before.nextVersion : null,
      manifestVer: ev.on === "manifest" ? ev.manifest.version : null,
      afterAt: after.at,
      version: after.version,
      effects: res.effects,
    });
    return after;
  };

  for (const item of h.ops) {
    // Concurrent download / post-ready / pending_restart-drop defects are proven in bridge.findings.oracle.test.ts.
    if (state.at === "ready") break;
    switch (item.op) {
      case "check":
        state = dispatch(state, "check", { on: "check" });
        break;
      case "manifest_same":
        if (state.at === "downloading" || state.at === "pending_restart") continue;
        state = dispatch(state, "manifest_same", { on: "manifest", manifest: { version: h.initialVersion, sha256: "abc" } });
        break;
      case "manifest_empty_ver":
        if (state.at === "downloading" || state.at === "pending_restart") continue;
        state = dispatch(state, "manifest_empty_ver", { on: "manifest", manifest: { version: "", sha256: "abc" } });
        break;
      case "manifest_empty_sha":
        if (state.at === "downloading" || state.at === "pending_restart") continue;
        state = dispatch(state, "manifest_empty_sha", { on: "manifest", manifest: { version: "v2", sha256: "" } });
        break;
      case "manifest_new":
        if (state.at === "downloading") continue;
        state = dispatch(state, `manifest_new:${item.ver}`, { on: "manifest", manifest: { version: item.ver, sha256: item.sha } });
        break;
      case "up_to_date":
        if (state.at === "pending_restart") continue;
        state = dispatch(state, "up_to_date", { on: "up_to_date" });
        break;
      case "swapped":
        if (state.at !== "downloading") continue;
        state = dispatch(state, `swapped:${String(item.busy)}`, {
          on: "swapped",
          nextVersion: state.target.version,
          bundlePath: `/bridge/versions/${state.target.version}/bridge.js`,
          ...(item.busy !== undefined ? { busy: item.busy } : {}),
        });
        break;
      case "turn_idle":
        state = dispatch(state, "turn_idle", { on: "turn_idle" });
        break;
      case "fail":
        if (state.at !== "checking" && state.at !== "downloading") continue;
        state = dispatch(state, "fail", { on: "fail", message: item.msg });
        break;
    }
  }

  observe("steps", log);
  observe("summary", { finalAt: state.at, version: state.version, restarts });
}

defineOracle({
  id: "bridge-updater-lifecycle",
  law: {
    id: "bridge.updater.lifecycle",
    statement:
      "updateStep preserves running version, never restarts while busy (deferring via pending_restart until turn_idle), deduplicates checks in active phases and same-target manifests in pending_restart, ignores turn_idle outside pending_restart, and recovers from error via check.",
    authority: "bridge/core/updater.ts",
  },
  arbitrary: Arbitrary.schema(UpdaterHistorySchema),
  states: [
    "idle-to-checking",
    "check-ignored-busy-phase",
    "manifest-same-version",
    "manifest-empty-field",
    "manifest-start-download",
    "manifest-dedup-pending-restart",
    "manifest-upgrade-pending-restart",
    "up-to-date",
    "swapped-idle-restart",
    "swapped-busy-defer",
    "turn-idle-restart",
    "turn-idle-noop",
    "fail-to-error",
  ],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "busy-swap-deferred-dedup-upgrade-and-turn-idle",
        enters: [
          "idle-to-checking",
          "check-ignored-busy-phase",
          "manifest-start-download",
          "swapped-busy-defer",
          "manifest-dedup-pending-restart",
          "manifest-upgrade-pending-restart",
          "turn-idle-restart",
        ],
        build: (): UpdaterHistory => ({
          initialVersion: "v1",
          ops: [
            { op: "check" },
            { op: "check" },
            { op: "manifest_new", ver: "v2", sha: "aaa111" },
            { op: "check" },
            { op: "swapped", busy: true },
            { op: "check" },
            { op: "manifest_new", ver: "v2", sha: "aaa111" },
            { op: "manifest_new", ver: "v3", sha: "bbb222" },
            { op: "swapped", busy: true },
            { op: "turn_idle" },
          ],
        }),
      },
      {
        name: "same-empty-up-to-date-fail-recover-and-idle-swap",
        enters: [
          "idle-to-checking",
          "manifest-same-version",
          "manifest-empty-field",
          "up-to-date",
          "fail-to-error",
          "turn-idle-noop",
          "swapped-idle-restart",
        ],
        build: (): UpdaterHistory => ({
          initialVersion: "v1",
          ops: [
            { op: "turn_idle" },
            { op: "check" },
            { op: "manifest_same" },
            { op: "check" },
            { op: "manifest_empty_ver" },
            { op: "check" },
            { op: "manifest_empty_sha" },
            { op: "check" },
            { op: "up_to_date" },
            { op: "check" },
            { op: "fail", msg: "network" },
            { op: "turn_idle" },
            { op: "check" },
            { op: "manifest_new", ver: "v2", sha: "aaa111" },
            { op: "swapped", busy: false },
          ],
        }),
      },
    ],
  },
  targets: [
    { name: "real", kind: "real", drive: (h, obs) => driveUpdater(updateStep, h, obs) },
    { name: "toy", kind: "toy", drive: (h, obs) => driveUpdater(toyUpdateStep, h, obs) },
  ],
  model: () => null,
  check: (h, trace) => {
    const fail = (cp: string, msg: string, actual: unknown, expected: unknown) =>
      violation("bridge.updater.lifecycle", cp, msg, { actual, expected });
    const steps = trace.find((o) => o.checkpoint === "steps")?.value as UpdaterStepObs[];
    const summary = trace.find((o) => o.checkpoint === "summary")?.value as { restarts: number };

    if (summary.restarts > 1) return fail("single-restart", "at most one restart may fire", summary.restarts, "<= 1");
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i]!;
      if (s.version !== h.initialVersion) return fail(`step[${i}].version`, "version must not mutate", s.version, h.initialVersion);
      if (s.op === "swapped:true" && (s.afterAt !== "pending_restart" || s.effects.length !== 0)) {
        return fail(`step[${i}].busy-swap`, "busy swap must defer to pending_restart", s, "pending_restart/[]");
      }
      if ((s.op === "swapped:false" || s.op === "swapped:undefined") && (s.afterAt !== "ready" || s.effects[0]?.do !== "restart")) {
        return fail(`step[${i}].idle-swap`, "idle swap must emit restart", s, "ready/restart");
      }
      if (s.op === "turn_idle") {
        if (s.beforeAt === "pending_restart" && (s.afterAt !== "ready" || s.effects[0]?.do !== "restart")) {
          return fail(`step[${i}].turn-idle`, "turn_idle in pending_restart must restart", s, "ready/restart");
        }
        if (s.beforeAt !== "pending_restart" && (s.afterAt !== s.beforeAt || s.effects.length !== 0)) {
          return fail(`step[${i}].turn-idle-noop`, "turn_idle outside pending_restart must be noop", s, s.beforeAt);
        }
      }
      if (s.op === "check") {
        const busyPhase = s.beforeAt === "checking" || s.beforeAt === "downloading" || s.beforeAt === "pending_restart";
        if (busyPhase && (s.afterAt !== s.beforeAt || s.effects.length !== 0)) {
          return fail(`step[${i}].check-dedup`, "check during active phase must be noop", s, s.beforeAt);
        }
        if (!busyPhase && (s.afterAt !== "checking" || s.effects[0]?.do !== "fetch_manifest")) {
          return fail(`step[${i}].check-start`, "check from idle/error must fetch_manifest", s, "checking/fetch_manifest");
        }
      }
      if (
        (s.op === "manifest_same" || s.op === "manifest_empty_ver" || s.op === "manifest_empty_sha" || s.op === "up_to_date") &&
        (s.afterAt !== "idle" || s.effects.length !== 0)
      ) {
        return fail(`step[${i}].no-update`, "same/empty manifest or up_to_date must return idle", s, "idle/[]");
      }
      if (s.op.startsWith("manifest_new:")) {
        if (s.beforeAt === "pending_restart" && s.beforeNextVersion === s.manifestVer) {
          if (s.afterAt !== "pending_restart" || s.effects.length !== 0) {
            return fail(`step[${i}].manifest-dedup`, "duplicate pending_restart target must be noop", s, "pending_restart/[]");
          }
        } else if (s.afterAt !== "downloading" || s.effects[0]?.do !== "download_and_swap") {
          return fail(`step[${i}].manifest-download`, "new manifest must download_and_swap", s, "downloading/download_and_swap");
        }
      }
      if (s.op === "fail" && (s.afterAt !== "error" || s.effects.length !== 0)) {
        return fail(`step[${i}].fail`, "fail must enter error with no effects", s, "error/[]");
      }
    }
    return pass;
  },
  differential: { against: ["real", "toy"] },
  determinism: true,
  calibrations: [
    {
      name: "rejects-restart-while-busy",
      law: "bridge.updater.lifecycle",
      history: "busy-swap-deferred-dedup-upgrade-and-turn-idle",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "steps"
            ? {
                ...o,
                value: (o.value as UpdaterStepObs[]).map((s) =>
                  s.op === "swapped:true" ? { ...s, afterAt: "ready", effects: [{ do: "restart", nextVersion: "v2" }] } : s
                ),
              }
            : o
        ),
    },
    {
      name: "rejects-missed-restart-on-turn-idle",
      law: "bridge.updater.lifecycle",
      history: "busy-swap-deferred-dedup-upgrade-and-turn-idle",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "steps"
            ? {
                ...o,
                value: (o.value as UpdaterStepObs[]).map((s) =>
                  s.op === "turn_idle" ? { ...s, afterAt: "pending_restart", effects: [] } : s
                ),
              }
            : o
        ),
    },
  ],
});

// ================================================================ 4. Pinned update origin & SHA-256

interface PinnedOps {
  readonly normalize: (raw: string) => string;
  readonly pinnedUrl: (origin: string, path: string) => string;
  readonly sha256: (bytes: Uint8Array) => string;
}

function drivePinned(ops: PinnedOps, c: PinnedCase, observe: (cp: string, val: unknown) => void): void {
  const rawOrigin = `${c.scheme}://${c.host}${c.port}${c.basePath}${c.query}`;
  const normalized = ops.normalize(rawOrigin);
  if (c.basePath.endsWith("/") && c.basePath.length > 0) observe("reach", "trailing-slashes-stripped");

  const isLocal = c.host === "localhost" || c.host === "127.0.0.1" || c.host === "[::1]";
  let outcome: { ok: true; url: string } | { ok: false; err: string };
  try {
    const url = ops.pinnedUrl(rawOrigin, c.targetPath);
    outcome = { ok: true, url };
    if (c.scheme === "http") {
      observe(
        "reach",
        c.host === "localhost" ? "http-localhost-allowed" : c.host === "127.0.0.1" ? "http-127-allowed" : "http-ipv6-allowed"
      );
    } else if (c.targetPath === BRIDGE_LATEST) {
      observe("reach", normalized.length > new URL(normalized).origin.length ? "https-release-path-latest" : "https-origin-latest");
    } else if (c.targetPath === BRIDGE_BUNDLE) {
      observe("reach", normalized.length > new URL(normalized).origin.length ? "https-release-path-bundle" : "https-origin-bundle");
    } else {
      observe("reach", "https-custom-path");
    }
  } catch (e) {
    outcome = { ok: false, err: e instanceof Error ? e.message : String(e) };
    if (c.scheme === "http" && !isLocal) observe("reach", "http-remote-refused");
  }

  const digest = ops.sha256(new TextEncoder().encode(c.payload));
  observe("reach", "sha256-digest");
  observe("result", { normalized, outcome, digest });
}

defineOracle({
  id: "bridge-updater-pinned-url",
  law: {
    id: "bridge.updater.pinned_url",
    statement:
      "normalizeUpdateSource strips trailing slashes/query/fragment; pinnedUrl permits https: anywhere and http: only on localhost/127.0.0.1/[::1], resolving release assets under path bases or /bridge/<file> under bare origins; sha256Hex returns lowercase 64-char hex.",
    authority: "bridge/core/updater.ts",
  },
  arbitrary: Arbitrary.schema(PinnedCaseSchema),
  states: [
    "https-origin-latest",
    "https-origin-bundle",
    "https-release-path-latest",
    "https-release-path-bundle",
    "https-custom-path",
    "http-localhost-allowed",
    "http-127-allowed",
    "http-ipv6-allowed",
    "http-remote-refused",
    "trailing-slashes-stripped",
    "sha256-digest",
  ],
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "https-origin-latest",
        enters: ["https-origin-latest", "trailing-slashes-stripped", "sha256-digest"],
        build: (): PinnedCase =>
          mkPinned({ basePath: "/", query: "?ref=main#top", targetPath: BRIDGE_LATEST, payload: "bridge-bundle-v1" }),
      },
      {
        name: "https-origin-bundle",
        enters: ["https-origin-bundle", "sha256-digest"],
        build: (): PinnedCase => mkPinned({ port: ":8443" }),
      },
      {
        name: "https-release-path-latest",
        enters: ["https-release-path-latest", "trailing-slashes-stripped", "sha256-digest"],
        build: (): PinnedCase =>
          mkPinned({ host: "github.example.com", basePath: "/rel///", targetPath: BRIDGE_LATEST, payload: "hello\nworld" }),
      },
      {
        name: "https-release-path-bundle",
        enters: ["https-release-path-bundle", "sha256-digest"],
        build: (): PinnedCase =>
          mkPinned({ host: "github.example.com", basePath: "/org/repo/releases/download/bridge-latest", payload: "bridge-bundle-v1" }),
      },
      {
        name: "https-custom-path",
        enters: ["https-custom-path", "sha256-digest"],
        build: (): PinnedCase =>
          mkPinned({ basePath: "/org/repo/releases/download/bridge-latest", targetPath: "/custom/asset.txt", payload: "bridge-bundle-v1" }),
      },
      {
        name: "http-localhost-allowed",
        enters: ["http-localhost-allowed", "sha256-digest"],
        build: (): PinnedCase => mkPinned({ scheme: "http", host: "localhost", port: ":4400" }),
      },
      {
        name: "http-127-allowed",
        enters: ["http-127-allowed", "sha256-digest"],
        build: (): PinnedCase => mkPinned({ scheme: "http", host: "127.0.0.1", port: ":4400", targetPath: BRIDGE_LATEST }),
      },
      {
        name: "http-ipv6-allowed",
        enters: ["http-ipv6-allowed", "sha256-digest"],
        build: (): PinnedCase => mkPinned({ scheme: "http", host: "[::1]", port: ":4400" }),
      },
      {
        name: "http-remote-refused",
        enters: ["http-remote-refused", "sha256-digest"],
        build: (): PinnedCase => mkPinned({ scheme: "http" }),
      },
    ],
  },
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (c, obs) => drivePinned({ normalize: normalizeUpdateSource, pinnedUrl, sha256: sha256Hex }, c, obs),
    },
    {
      name: "toy",
      kind: "toy",
      drive: (c, obs) => drivePinned({ normalize: toyNormalizeUpdateSource, pinnedUrl: toyPinnedUrl, sha256: toySha256Hex }, c, obs),
    },
  ],
  model: (c) => {
    const raw = `${c.scheme}://${c.host}${c.port}${c.basePath}${c.query}`;
    const u = new URL(raw);
    const trimmedPath = u.pathname.replace(/\/+$/, "");
    const normalized = trimmedPath && trimmedPath !== "/" ? `${u.origin}${trimmedPath}` : u.origin;
    const isLocal = c.host === "localhost" || c.host === "127.0.0.1" || c.host === "[::1]";
    const allowed = c.scheme === "https" || isLocal;
    const asset = c.targetPath === BRIDGE_LATEST ? "latest.json" : c.targetPath === BRIDGE_BUNDLE ? "bridge.js" : null;
    const expectedUrl = asset
      ? trimmedPath && trimmedPath !== "/"
        ? `${normalized}/${asset}`
        : `${u.origin}/bridge/${asset}`
      : `${u.origin}${c.targetPath}`;
    return { normalized, allowed, expectedUrl, expectedDigest: toySha256Hex(new TextEncoder().encode(c.payload)) };
  },
  check: (_c, trace, expected) => {
    const res = trace.find((o) => o.checkpoint === "result")?.value as {
      normalized: string;
      outcome: { ok: true; url: string } | { ok: false; err: string };
      digest: string;
    };
    const normDiff = differs("bridge.updater.pinned_url", "normalized", res.normalized, expected.normalized);
    if (normDiff) return normDiff;
    if (expected.allowed) {
      if (!res.outcome.ok) {
        return violation("bridge.updater.pinned_url", "allowed-origin", "expected allowed origin to resolve", {
          actual: res.outcome,
          expected: { ok: true, url: expected.expectedUrl },
        });
      }
      const urlDiff = differs("bridge.updater.pinned_url", "url", res.outcome.url, expected.expectedUrl);
      if (urlDiff) return urlDiff;
    } else if (res.outcome.ok) {
      return violation("bridge.updater.pinned_url", "refused-http-remote", "non-HTTPS remote origin must be refused", {
        actual: res.outcome,
        expected: { ok: false },
      });
    }
    if (!/^[0-9a-f]{64}$/.test(res.digest) || res.digest !== expected.expectedDigest) {
      return violation("bridge.updater.pinned_url", "sha256", "digest must match 64-char lowercase SHA-256", {
        actual: res.digest,
        expected: expected.expectedDigest,
      });
    }
    return pass;
  },
  differential: { against: ["real", "toy"] },
  determinism: true,
  calibrations: [
    {
      name: "rejects-allowed-http-remote",
      law: "bridge.updater.pinned_url",
      history: "http-remote-refused",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "result"
            ? {
                ...o,
                value: { ...(o.value as Record<string, unknown>), outcome: { ok: true, url: "http://erga.example.com/bridge/bridge.js" } },
              }
            : o
        ),
    },
    {
      name: "rejects-unstripped-trailing-slash",
      law: "bridge.updater.pinned_url",
      history: "https-release-path-latest",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "result"
            ? { ...o, value: { ...(o.value as Record<string, unknown>), normalized: "https://github.example.com/rel/" } }
            : o
        ),
    },
  ],
});
