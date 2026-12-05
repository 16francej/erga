// Executable findings for System 6 (The Agents) on unchanged production code.
// Run with:
//   ORACLE_TARGET=toy  bun test dev/oracles/agents/agents.findings.ts   # PASSES
//   ORACLE_TARGET=real bun test dev/oracles/agents/agents.findings.ts   # FAILS with shrunk counterexamples

import { Arbitrary, Schema } from "effect";
import { allTools, opsOf, runTool } from "../../../agents/tools.ts";
import { IDLE, next as realTurnNext, type Turn, type TurnEffect, type TurnEvent } from "../../../agents/turn.ts";
import { Directory } from "../../../server/directory/index.ts";
import { type Caller, OperationError } from "../../../server/operations/index.ts";
import type { Platform } from "../../../server/platform.ts";
import { VIA } from "../../../shared/attribution.ts";
import { memory } from "../../../tests/helpers/memory-sql.ts";
import { defineOracle, pass, type Verdict, violation } from "../index.ts";
import { TOY_IDLE, toySplitPagePath, toyTurnNext } from "./toy.ts";

// ================================================================ Finding 1: agents/turn.ts:77-78

const TurnEventSchema = Schema.Union([
  Schema.Struct({ e: Schema.Literal("prompt") }),
  Schema.Struct({ e: Schema.Literal("approve"), id: Schema.Literal("c1") }),
  Schema.Struct({ e: Schema.Literal("ran"), id: Schema.Literal("c1") }),
  Schema.Struct({ e: Schema.Literal("ended"), steered: Schema.Boolean, asking: Schema.NullOr(Schema.Literal("c1")) }),
]);

type RawTurnEvent = typeof TurnEventSchema.Type;

function toTurnEvent(ev: RawTurnEvent): TurnEvent {
  if (ev.e === "ended") {
    return ev.asking != null ? { e: "ended", steered: ev.steered, asking: ev.asking } : { e: "ended", steered: ev.steered };
  }
  return ev;
}

interface StepRecord {
  readonly before: Turn;
  readonly event: TurnEvent;
  readonly after: Turn;
  readonly effects: readonly TurnEffect[];
}

function driveTurnStrict(
  stepFn: (t: Turn, ev: TurnEvent) => [Turn, TurnEffect[]],
  initial: Turn,
  events: readonly RawTurnEvent[],
  observe: (checkpoint: string, value: unknown) => void
): void {
  let state = initial;
  for (const raw of events) {
    const ev = toTurnEvent(raw);
    const before = state;
    const [after, effects] = stepFn(before, ev);
    state = after;
    observe("step", { before, event: ev, after, effects });
  }
}

defineOracle({
  id: "agents.finding.turn-approved-cleared-on-ended",
  law: {
    id: "AGENTS-FINDING-TURN-01",
    statement:
      "When a running turn ends (`ended`), any prior call approval (`approved`) must be cleared — it must never survive into a newly steered run or alongside a `deny` effect.",
    authority:
      "agents/turn.ts:10-11,20,77-78 and tests/unit/agents/agent-turn.test.ts:165 ('A Deny, a new question or a new conversation: nothing stays approved.')",
  },
  arbitrary: Arbitrary.schema(Schema.Array(TurnEventSchema).check(Schema.isMaxLength(16))),
  histories: {
    fixedSeeds: [0, 1],
    runs: 120,
    fixed: [
      {
        name: "approved-then-steered-end-with-asking",
        history: [
          { e: "prompt" },
          { e: "ended", steered: false, asking: "c1" },
          { e: "approve", id: "c1" },
          { e: "ended", steered: true, asking: "c1" },
        ],
      },
      {
        name: "approved-then-steered-end-no-asking",
        history: [
          { e: "prompt" },
          { e: "ended", steered: false, asking: "c1" },
          { e: "approve", id: "c1" },
          { e: "ended", steered: true, asking: null },
        ],
      },
    ],
  },
  model: () => null,
  targets: [
    { name: "real", kind: "real", drive: (events, obs) => driveTurnStrict(realTurnNext, IDLE, events, obs) },
    { name: "toy", kind: "toy", drive: (events, obs) => driveTurnStrict(toyTurnNext, TOY_IDLE, events, obs) },
  ],
  check: (_events, trace): Verdict => {
    const steps = trace.filter((o) => o.checkpoint === "step").map((o) => o.value as StepRecord);
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i]!;
      if (s.before.at === "running" && s.event.e === "ended" && s.after.at === "running" && s.after.approved !== undefined) {
        return violation(
          "AGENTS-FINDING-TURN-01",
          `step[${i}]`,
          "prior `approved` call id leaked across `ended(steered: true)` into a new run",
          { actual: s.after, expected: { at: "running" } }
        );
      }
    }
    return pass;
  },
  determinism: true,
});

// ================================================================ Finding 2: agents/tools.ts:267

const PercentPathSchema = Schema.Struct({
  owner: Schema.Literals(["ada"]),
  slug: Schema.Literals(["plan"]),
  segment: Schema.Literals(["100%.html", "%", "%E0%A4%A", "a%20b.html", "report%ZZ.txt"]),
});

interface PathErrorObs {
  readonly ok: boolean;
  readonly errorKind: "none" | "OperationError" | "URIError" | "other";
  readonly status: number | null;
}

defineOracle({
  id: "agents.finding.tools-malformed-percent-path",
  law: {
    id: "AGENTS-FINDING-TOOLS-01",
    statement:
      "Splitting a document address with a file path (`withPagePath`) must handle literal `%` or malformed percent-encoding cleanly (preserving the path or returning a 400 OperationError), never crashing with an uncaught URIError.",
    authority: "agents/tools.ts:255-268 (`withPagePath`) and server/operations/operation.ts (typed OperationError contract)",
  },
  arbitrary: Arbitrary.schema(PercentPathSchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    fixed: [
      {
        name: "literal-percent-filename",
        history: { owner: "ada", slug: "plan", segment: "100%.html" },
      },
    ],
  },
  model: () => null,
  targets: [
    {
      name: "real",
      kind: "real",
      drive: async (input, observe) => {
        const dir = new Directory(memory(), { admins: ["root"] });
        await dir.users.add({ login: "root", admin: true }, "ada");
        await dir.add({ id: "aaaaaaaa", owner: "ada", slug: "plan", title: "Plan", created: 1 });
        const platform = {
          directory: dir,
          docs: {
            fetch: async () => Response.json({ ok: true, content: [{ type: "text", text: "ok" }] }),
          },
        } as unknown as Platform;
        const caller: Caller = { dir, who: { login: "ada", via: VIA.agent }, name: "ada", platform };
        const readKind = allTools().find((t) => t.name === "read" && opsOf(t).length > 1)!;
        const ref = `/${input.owner}/${input.slug}/${input.segment}`;
        try {
          await runTool(readKind, { op: "read", document: ref }, caller);
          observe("result", { ok: true, errorKind: "none", status: 200 } satisfies PathErrorObs);
        } catch (e) {
          if (e instanceof OperationError) {
            observe("result", { ok: false, errorKind: "OperationError", status: e.status } satisfies PathErrorObs);
          } else if (e instanceof URIError) {
            observe("result", { ok: false, errorKind: "URIError", status: null } satisfies PathErrorObs);
          } else {
            observe("result", { ok: false, errorKind: "other", status: null } satisfies PathErrorObs);
          }
        }
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive: (input, observe) => {
        const ref = `/${input.owner}/${input.slug}/${input.segment}`;
        const split = toySplitPagePath({ document: ref }, ["document", "path"]);
        if (split.ok) {
          observe("result", { ok: true, errorKind: "none", status: 200 } satisfies PathErrorObs);
        } else {
          observe("result", { ok: false, errorKind: "OperationError", status: split.status } satisfies PathErrorObs);
        }
      },
    },
  ],
  check: (_input, trace): Verdict => {
    const res = trace.find((o) => o.checkpoint === "result")?.value as PathErrorObs;
    if (res.errorKind === "URIError" || res.errorKind === "other") {
      return violation("AGENTS-FINDING-TOOLS-01", "result", `uncaught ${res.errorKind} thrown instead of typed OperationError (400)`, {
        actual: res,
        expected: { ok: false, errorKind: "OperationError", status: 400 },
      });
    }
    return pass;
  },
  determinism: true,
});
