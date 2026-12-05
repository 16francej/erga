// Executable findings oracle for System 2: The Bridge.
//
// Each law encodes a real defect observed on unchanged production code
// (`bridge/core/updater.ts`, `bridge/drivers/turn.ts`):
//   - `ORACLE_TARGET=toy bun test dev/oracles/bridge/bridge.findings.ts` PASSES.
//   - `ORACLE_TARGET=real bun test dev/oracles/bridge/bridge.findings.ts` FAILS with shrunk counterexamples.

import { Arbitrary, Schema } from "effect";
import { pinnedUrl, type UpdateEffect, type UpdateEvent, type UpdateState, updateStep } from "../../../bridge/core/updater.ts";
import { ACP_IDLE, type AcpTurn, type AcpTurnEffect, type AcpTurnEvent, acpTurnStep } from "../../../bridge/drivers/turn.ts";
import { BRIDGE_BUNDLE, BRIDGE_LATEST } from "../../../shared/bridge-install.ts";
import { defineOracle, pass, violation } from "../index.ts";
import { TOY_ACP_IDLE, type ToyAcpTurn, toyAcpTurnStep, toyPinnedUrl, toyUpdateStep } from "./toy.ts";

type UpdaterFn = (s: UpdateState, ev: UpdateEvent) => { state: UpdateState; effects: UpdateEffect[] };

// ================================================================ Finding 1: pending_restart dropped by stale/empty manifest or up_to_date

const DisturbEventSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("manifest_same_current") }),
  Schema.Struct({ kind: Schema.Literal("manifest_empty_version") }),
  Schema.Struct({ kind: Schema.Literal("manifest_empty_sha") }),
  Schema.Struct({ kind: Schema.Literal("manifest_same_next") }),
  Schema.Struct({ kind: Schema.Literal("up_to_date") }),
  Schema.Struct({ kind: Schema.Literal("check") }),
]);

const PendingRestartHistorySchema = Schema.Struct({
  disturbances: Schema.Array(DisturbEventSchema).check(Schema.isBetweenLength(1, 4)),
});

type PendingRestartHistory = typeof PendingRestartHistorySchema.Type;

function drivePendingRestart(stepFn: UpdaterFn, h: PendingRestartHistory, observe: (cp: string, val: unknown) => void): void {
  let state: UpdateState = { at: "idle", version: "v1" };
  state = stepFn(state, { on: "manifest", manifest: { version: "v2", sha256: "aaa111" } }).state;
  state = stepFn(state, { on: "swapped", nextVersion: "v2", bundlePath: "/bridge/versions/v2/bridge.js", busy: true }).state;

  const transitions: Array<{ kind: string; afterAt: UpdateState["at"] }> = [];
  for (const d of h.disturbances) {
    let ev: UpdateEvent;
    switch (d.kind) {
      case "manifest_same_current":
        ev = { on: "manifest", manifest: { version: "v1", sha256: "old000" } };
        break;
      case "manifest_empty_version":
        ev = { on: "manifest", manifest: { version: "", sha256: "aaa111" } };
        break;
      case "manifest_empty_sha":
        ev = { on: "manifest", manifest: { version: "v2", sha256: "" } };
        break;
      case "manifest_same_next":
        ev = { on: "manifest", manifest: { version: "v2", sha256: "aaa111" } };
        break;
      case "up_to_date":
        ev = { on: "up_to_date" };
        break;
      case "check":
        ev = { on: "check" };
        break;
    }
    const r = stepFn(state, ev);
    state = r.state;
    transitions.push({ kind: d.kind, afterAt: state.at });
  }

  const finalRes = stepFn(state, { on: "turn_idle" });
  observe("trace", {
    transitions,
    afterTurnIdleAt: finalRes.state.at,
    restarted: finalRes.effects.some((e) => e.do === "restart" && e.nextVersion === "v2"),
  });
}

defineOracle({
  id: "finding-updater-pending-restart-preserved",
  law: {
    id: "bridge.updater.pending_restart_preserved",
    statement:
      "Once a verified bundle is swapped on disk during a busy turn (pending_restart), stale/empty/same-version manifest offers or up_to_date events must never discard pending_restart; turn_idle must still emit restart.",
    authority: "bridge/core/updater.ts:53-59,64-65",
  },
  arbitrary: Arbitrary.schema(PendingRestartHistorySchema),
  histories: { fixedSeeds: [0, 1], runs: 40, random: false },
  targets: [
    { name: "real", kind: "real", drive: (h, obs) => drivePendingRestart(updateStep, h, obs) },
    { name: "toy", kind: "toy", drive: (h, obs) => drivePendingRestart(toyUpdateStep, h, obs) },
  ],
  model: () => null,
  check: (_h, trace) => {
    const res = trace.find((o) => o.checkpoint === "trace")?.value as {
      transitions: Array<{ kind: string; afterAt: UpdateState["at"] }>;
      afterTurnIdleAt: UpdateState["at"];
      restarted: boolean;
    };
    const dropped = res.transitions.find((t) => t.afterAt !== "pending_restart");
    if (dropped) {
      return violation(
        "bridge.updater.pending_restart_preserved",
        `after:${dropped.kind}`,
        "pending_restart was dropped before turn_idle",
        {
          actual: dropped.afterAt,
          expected: "pending_restart",
        }
      );
    }
    if (!res.restarted || res.afterTurnIdleAt !== "ready") {
      return violation("bridge.updater.pending_restart_preserved", "turn_idle", "turn_idle failed to restart swapped v2 bundle", {
        actual: { afterTurnIdleAt: res.afterTurnIdleAt, restarted: res.restarted },
        expected: { afterTurnIdleAt: "ready", restarted: true },
      });
    }
    return pass;
  },
  determinism: true,
});

// ================================================================ Finding 2: concurrent download_and_swap while downloading

const DownloadRaceSchema = Schema.Struct({
  offers: Schema.Array(Schema.Literals(["v2", "v3"])).check(Schema.isBetweenLength(2, 4)),
});

type DownloadRace = typeof DownloadRaceSchema.Type;

function driveDownloadRace(stepFn: UpdaterFn, h: DownloadRace, observe: (cp: string, val: unknown) => void): void {
  let state: UpdateState = { at: "idle", version: "v1" };
  let downloadEffects = 0;
  for (const ver of h.offers) {
    const r = stepFn(state, { on: "manifest", manifest: { version: ver, sha256: "abc123" } });
    state = r.state;
    for (const fx of r.effects) {
      if (fx.do === "download_and_swap") downloadEffects++;
    }
  }
  observe("downloads", { downloadEffects, finalAt: state.at });
}

defineOracle({
  id: "finding-updater-no-concurrent-download",
  law: {
    id: "bridge.updater.single_download",
    statement:
      "While already downloading a bundle, duplicate or overlapping manifest offers (e.g. from multiple connected bridge clients) must not emit concurrent download_and_swap effects.",
    authority: "bridge/core/updater.ts:53-63,173",
  },
  arbitrary: Arbitrary.schema(DownloadRaceSchema),
  histories: { fixedSeeds: [0, 1], runs: 40, random: false },
  targets: [
    { name: "real", kind: "real", drive: (h, obs) => driveDownloadRace(updateStep, h, obs) },
    { name: "toy", kind: "toy", drive: (h, obs) => driveDownloadRace(toyUpdateStep, h, obs) },
  ],
  model: () => null,
  check: (_h, trace) => {
    const r = trace.find((o) => o.checkpoint === "downloads")?.value as { downloadEffects: number; finalAt: UpdateState["at"] };
    if (r.downloadEffects > 1) {
      return violation(
        "bridge.updater.single_download",
        "concurrent-download",
        "emitted concurrent download_and_swap while already downloading",
        {
          actual: r.downloadEffects,
          expected: 1,
        }
      );
    }
    return pass;
  },
  determinism: true,
});

// ================================================================ Finding 3: ready state is not terminal

const PostReadyEventSchema = Schema.Literals(["check", "manifest_new", "manifest_same", "up_to_date"]);

const PostReadyHistorySchema = Schema.Struct({
  afterReady: Schema.Array(PostReadyEventSchema).check(Schema.isBetweenLength(1, 3)),
});

type PostReadyHistory = typeof PostReadyHistorySchema.Type;

function drivePostReady(stepFn: UpdaterFn, h: PostReadyHistory, observe: (cp: string, val: unknown) => void): void {
  let state: UpdateState = { at: "idle", version: "v1" };
  state = stepFn(state, { on: "manifest", manifest: { version: "v2", sha256: "aaa111" } }).state;
  state = stepFn(state, { on: "swapped", nextVersion: "v2", bundlePath: "/b/v2", busy: false }).state;

  const after: Array<{ ev: string; at: UpdateState["at"]; effectCount: number }> = [];
  for (const kind of h.afterReady) {
    const ev: UpdateEvent =
      kind === "check"
        ? { on: "check" }
        : kind === "manifest_new"
          ? { on: "manifest", manifest: { version: "v3", sha256: "bbb222" } }
          : kind === "manifest_same"
            ? { on: "manifest", manifest: { version: "v1", sha256: "old000" } }
            : { on: "up_to_date" };
    const r = stepFn(state, ev);
    state = r.state;
    after.push({ ev: kind, at: state.at, effectCount: r.effects.length });
  }
  observe("postReady", after);
}

defineOracle({
  id: "finding-updater-ready-is-terminal",
  law: {
    id: "bridge.updater.ready_terminal",
    statement:
      "Once updateStep enters ready and emits restart, subsequent check/manifest/up_to_date events must leave the machine in ready with zero effects.",
    authority: "bridge/core/updater.ts:50-65",
  },
  arbitrary: Arbitrary.schema(PostReadyHistorySchema),
  histories: { fixedSeeds: [0, 1], runs: 40, random: false },
  targets: [
    { name: "real", kind: "real", drive: (h, obs) => drivePostReady(updateStep, h, obs) },
    { name: "toy", kind: "toy", drive: (h, obs) => drivePostReady(toyUpdateStep, h, obs) },
  ],
  model: () => null,
  check: (_h, trace) => {
    const after = trace.find((o) => o.checkpoint === "postReady")?.value as Array<{
      ev: string;
      at: UpdateState["at"];
      effectCount: number;
    }>;
    const escaped = after.find((s) => s.at !== "ready" || s.effectCount !== 0);
    if (escaped) {
      return violation(
        "bridge.updater.ready_terminal",
        `after:${escaped.ev}`,
        "escaped terminal ready state or emitted effects after restart",
        {
          actual: escaped,
          expected: { ev: escaped.ev, at: "ready", effectCount: 0 },
        }
      );
    }
    return pass;
  },
  determinism: true,
});

// ================================================================ Finding 4: pinnedUrl allows non-HTTP(S) schemes on localhost

const SchemeProbeSchema = Schema.Struct({
  scheme: Schema.Literals(["https", "http", "ftp", "ws"]),
  host: Schema.Literals(["erga.example.com", "localhost", "127.0.0.1", "[::1]"]),
  path: Schema.Literals([BRIDGE_LATEST, BRIDGE_BUNDLE]),
});

type SchemeProbe = typeof SchemeProbeSchema.Type;

function driveSchemeProbe(fn: (origin: string, path: string) => string, p: SchemeProbe, observe: (cp: string, val: unknown) => void): void {
  const origin = `${p.scheme}://${p.host}`;
  try {
    const url = fn(origin, p.path);
    observe("outcome", { allowed: true, url });
  } catch {
    observe("outcome", { allowed: false, url: null });
  }
}

defineOracle({
  id: "finding-updater-pinned-url-scheme-gate",
  law: {
    id: "bridge.updater.scheme_gate",
    statement:
      "pinnedUrl must only accept https: (any host) or http: (localhost/127.0.0.1/[::1]); non-HTTP schemes like ftp: or ws: must be refused even on localhost.",
    authority: "bridge/core/updater.ts:120-125",
  },
  arbitrary: Arbitrary.schema(SchemeProbeSchema),
  histories: { fixedSeeds: [0, 1], runs: 40, random: false },
  targets: [
    { name: "real", kind: "real", drive: (p, obs) => driveSchemeProbe(pinnedUrl, p, obs) },
    { name: "toy", kind: "toy", drive: (p, obs) => driveSchemeProbe(toyPinnedUrl, p, obs) },
  ],
  model: (p) => {
    const isLocal = p.host === "localhost" || p.host === "127.0.0.1" || p.host === "[::1]";
    return p.scheme === "https" || (p.scheme === "http" && isLocal);
  },
  check: (p, trace, shouldAllow) => {
    const out = trace.find((o) => o.checkpoint === "outcome")?.value as { allowed: boolean; url: string | null };
    if (out.allowed !== shouldAllow) {
      return violation(
        "bridge.updater.scheme_gate",
        `${p.scheme}://${p.host}`,
        shouldAllow ? "rejected valid HTTPS/localhost HTTP origin" : "accepted forbidden non-HTTP(S) scheme on localhost",
        { actual: out, expected: { allowed: shouldAllow } }
      );
    }
    return pass;
  },
  determinism: true,
});

// ================================================================ Finding 5: acpTurnStep violates causal submission-order FIFO on multiple refused steers

const FifoStepSchema = Schema.Union([
  Schema.Struct({ op: Schema.Literal("submit") }),
  Schema.Struct({ op: Schema.Literal("refuse_steer"), steerSlot: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })) }),
  Schema.Struct({ op: Schema.Literal("complete"), slot: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 })) }),
]);

const FifoHistorySchema = Schema.Struct({
  initialBatch: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
  steps: Schema.Array(FifoStepSchema).check(Schema.isBetweenLength(2, 6)),
});

type FifoHistory = typeof FifoHistorySchema.Type;

function driveFifo<S>(
  init: S,
  step: (s: S, ev: AcpTurnEvent<number>) => [S, AcpTurnEffect<number>[]],
  h: FifoHistory,
  observe: (cp: string, val: unknown) => void
): void {
  let state = init;
  let nextSeq = 0;
  const inFlight: Array<{ prompt: number; alone: boolean }> = [];
  const everHeld = new Set<number>();
  const retriedOrder: number[] = [];

  const run = (ev: AcpTurnEvent<number>) => {
    const [next, effects] = step(state, ev);
    state = next;
    for (const fx of effects) {
      if (fx.do === "held") {
        everHeld.add(ev.prompt);
      } else if (fx.do === "send") {
        inFlight.push({ prompt: fx.prompt, alone: fx.alone });
        if (fx.alone && everHeld.has(fx.prompt)) retriedOrder.push(fx.prompt);
      }
    }
  };

  for (let i = 0; i < h.initialBatch; i++) run({ on: "prompt", prompt: nextSeq++ });

  for (const act of h.steps) {
    if (act.op === "submit") {
      run({ on: "prompt", prompt: nextSeq++ });
    } else if (act.op === "refuse_steer") {
      const steerIndices = inFlight.map((x, i) => (!x.alone ? i : -1)).filter((i) => i >= 0);
      if (steerIndices.length > 0) {
        const idx = steerIndices[act.steerSlot % steerIndices.length]!;
        const [chosen] = inFlight.splice(idx, 1);
        if (chosen) run({ on: "answered", prompt: chosen.prompt, error: "busy", alone: false });
      }
    } else if (inFlight.length > 0) {
      const idx = act.slot % inFlight.length;
      const [chosen] = inFlight.splice(idx, 1);
      if (chosen) run({ on: "answered", prompt: chosen.prompt, error: null, alone: chosen.alone });
    }
  }

  let guard = 0;
  while (inFlight.length > 0 && guard++ < 64) {
    const [chosen] = inFlight.splice(0, 1);
    if (chosen) run({ on: "answered", prompt: chosen.prompt, error: null, alone: chosen.alone });
  }

  observe("retriedOrder", retriedOrder);
}

defineOracle({
  id: "finding-acp-turn-causal-fifo",
  law: {
    id: "bridge.acp.turn_causal_fifo",
    statement:
      "Prompts held during an active ACP turn (either refused while steering or queued behind a held prompt) must be re-sent alone in strict submission order.",
    authority: "bridge/drivers/turn.ts:46-58",
  },
  arbitrary: Arbitrary.schema(FifoHistorySchema),
  histories: { fixedSeeds: [0, 1], runs: 40, random: false },
  targets: [
    { name: "real", kind: "real", drive: (h, obs) => driveFifo<AcpTurn<number>>(ACP_IDLE, acpTurnStep, h, obs) },
    { name: "toy", kind: "toy", drive: (h, obs) => driveFifo<ToyAcpTurn<number>>(TOY_ACP_IDLE, toyAcpTurnStep, h, obs) },
  ],
  model: () => null,
  check: (_h, trace) => {
    const order = trace.find((o) => o.checkpoint === "retriedOrder")?.value as number[];
    for (let i = 1; i < order.length; i++) {
      if (order[i]! < order[i - 1]!) {
        return violation(
          "bridge.acp.turn_causal_fifo",
          `retriedOrder[${i}]`,
          `later-submitted prompt #${order[i - 1]} ran before earlier-submitted prompt #${order[i]}`,
          { actual: order, expected: [...order].sort((a, b) => a - b) }
        );
      }
    }
    return pass;
  },
  determinism: true,
});
