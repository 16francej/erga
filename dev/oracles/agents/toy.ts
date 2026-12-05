// Pure executable toy model for System 6 (The Agents):
// 1. Turn lifecycle machine (`agents/turn.ts` specification)
// 2. Client panel send gate (`client/agent/send-gate.ts` specification)
// 3. Tool permission gating, kind dispatch, page-path splitting & result envelope (`agents/tools.ts` specification)
//
// Zero IO and zero production runtime imports (`import type` only).

import type { ToolOutput } from "../../../agents/run.ts";
import type { Turn, TurnEffect, TurnEvent } from "../../../agents/turn.ts";
import type { SendFacts, SendPath } from "../../../client/agent/send-gate.ts";

// ---------------------------------------------------------------- 1. Turn lifecycle specification

export const TOY_IDLE: Turn = { at: "idle" };
const TOY_RUNNING: Turn = { at: "running" };

/** Pure turn spec: `approved` holds only for the run started by `approve(id)`, and any `ended` clears it. */
export function toyTurnNext(t: Turn, ev: TurnEvent): [Turn, TurnEffect[]] {
  switch (t.at) {
    case "idle":
      if (ev.e === "prompt") return [TOY_RUNNING, ["steer", "start"]];
      if (ev.e === "reset") return [TOY_IDLE, ["clear"]];
      if (ev.e === "resume") return [{ at: "resuming", reset: false }, []];
      return [t, []];
    case "running":
      if (ev.e === "prompt") return [t, ["steer"]];
      if (ev.e === "reset") return [{ at: "stopping" }, ["unqueue", "interrupt"]];
      if (ev.e === "ran") return ev.id === t.approved ? [TOY_RUNNING, []] : [t, []];
      if (ev.e === "ended" && ev.asking != null)
        return ev.steered ? [TOY_RUNNING, ["deny", "start"]] : [{ at: "asking", id: ev.asking }, []];
      if (ev.e === "ended") return ev.steered ? [TOY_RUNNING, ["start"]] : [TOY_IDLE, []];
      return [t, []];
    case "stopping":
      return ev.e === "ended" ? [TOY_IDLE, ["clear"]] : [t, []];
    case "asking":
      if (ev.e === "approve" && ev.id === t.id) return [{ at: "running", approved: t.id }, ["start"]];
      if (ev.e === "deny" && ev.id === t.id) return [TOY_RUNNING, ["deny", "start"]];
      if (ev.e === "prompt") return [TOY_RUNNING, ["deny", "steer", "start"]];
      if (ev.e === "reset") return [TOY_IDLE, ["clear"]];
      return [t, []];
    case "resuming":
      if (ev.e === "prompt") return [t, t.reset ? [] : ["steer"]];
      if (ev.e === "reset") return [{ at: "resuming", reset: true }, t.reset ? [] : ["unqueue"]];
      if (ev.e === "resumed") return t.reset ? [TOY_IDLE, ["clear"]] : ev.going || ev.steered ? [TOY_RUNNING, ["start"]] : [TOY_IDLE, []];
      return [t, []];
  }
}

// ---------------------------------------------------------------- 2. Client send gate specification

/** Precedence: off > disconnected > editor-bypass > reading > empty-box. Never a silent refusal. */
export function toyCanSend(path: SendPath, f: SendFacts): string | null {
  if (f.off) return f.off;
  if (f.disconnected) return f.disconnected;
  if (path === "editor") return null;
  if (f.reading) return "Reading the attached files…";
  if (!f.text.trim() && !f.files) return "Type a message to send it.";
  return null;
}

// ---------------------------------------------------------------- 3. Tool gating, dispatch & result specification

export interface ToyActor {
  readonly login: string;
  readonly isAdmin: boolean;
  readonly hasAdminPower: boolean;
  readonly onlyDoc: string | null;
  readonly nullCaller?: boolean;
}

export interface ToyOpSpec {
  readonly name: string;
  readonly kind: string;
  readonly admin?: boolean;
  readonly wide?: boolean;
  readonly off?: boolean;
  readonly loose?: boolean;
  readonly required: readonly string[];
  readonly known: readonly string[];
  readonly asks?: (args: Record<string, unknown>) => string | null;
}

export interface ToyKindView {
  readonly name: string;
  readonly ops: readonly string[];
  readonly admin: boolean;
  readonly wide: boolean;
  readonly documentRequired: boolean;
}

export function toyOffered(op: ToyOpSpec, actor: ToyActor): boolean {
  if (actor.nullCaller) return !op.admin;
  if (op.wide && actor.onlyDoc != null) return false;
  if (op.admin && !(actor.isAdmin && actor.hasAdminPower)) return false;
  return !op.off;
}

export function toyToolsFor(
  actor: ToyActor,
  open: boolean,
  kinds: readonly { readonly name: string; readonly ops: readonly string[] }[],
  ops: readonly ToyOpSpec[]
): ToyKindView[] {
  const byName = new Map(ops.filter((op) => toyOffered(op, actor)).map((op) => [op.name, op]));
  return kinds.flatMap((kind) => {
    const members = kind.ops.flatMap((n) => (byName.has(n) ? [byName.get(n)!] : []));
    if (!members.length) return [];
    return [
      {
        name: kind.name,
        ops: members.map((m) => m.name),
        admin: members.every((m) => Boolean(m.admin)),
        wide: members.every((m) => Boolean(m.wide)),
        documentRequired: !open && members.every((m) => m.known.includes("document")),
      },
    ];
  });
}

export type SplitPathResult =
  | { readonly ok: true; readonly args: Record<string, unknown> }
  | { readonly ok: false; readonly status: 400; readonly message: string };

/** Splits a document reference carrying a file path (`/owner/slug/file` or `/_home/file`), rejecting bad `%` escapes as 400. */
export function toySplitPagePath(args: Record<string, unknown>, known: readonly string[]): SplitPathResult {
  const ref = args.document;
  if (typeof ref !== "string" || args.path !== undefined || !known.includes("path")) return { ok: true, args };
  let at = ref.trim();
  try {
    at = new URL(at).pathname;
  } catch {
    /* relative address */
  }
  const parts = at.split("/").filter(Boolean);
  const cut = parts[0] === "_home" ? 1 : 2;
  if (parts.length <= cut) return { ok: true, args };
  const decoded: string[] = [];
  for (const seg of parts.slice(cut)) {
    try {
      decoded.push(decodeURIComponent(seg));
    } catch {
      return { ok: false, status: 400, message: `Invalid percent-encoding in document path "${ref}".` };
    }
  }
  return { ok: true, args: { ...args, document: `/${parts.slice(0, cut).join("/")}`, path: decoded.join("/") } };
}

export type ToyDispatchResult =
  | { readonly ok: true; readonly op: string; readonly args: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly status: 400 | 403;
      readonly code: "unknown-op" | "forbidden" | "bad-args" | "bad-path" | "schema-error";
      readonly missing?: readonly string[];
      readonly unknown?: readonly string[];
    };

/** Pure dispatch contract: op resolution -> auth before arg validation -> path split + arg check -> schema check. */
export function toyDispatch(
  target: { readonly isKind: true; readonly members: readonly ToyOpSpec[] } | { readonly isKind: false; readonly op: ToyOpSpec },
  rawArgs: Record<string, unknown>,
  actor: ToyActor,
  opts: { readonly checks?: boolean; readonly open?: boolean; readonly schemaInvalid?: boolean } = {}
): ToyDispatchResult {
  let op: ToyOpSpec;
  let args = rawArgs;
  if (target.isKind) {
    const { op: picked, ...rest } = rawArgs;
    const wanted = picked ?? target.members[0]?.name;
    const found = target.members.find((m) => m.name === wanted);
    if (!found) return { ok: false, status: 400, code: "unknown-op" };
    op = found;
    args = rest;
  } else {
    op = target.op;
  }

  if (!toyOffered(op, actor)) return { ok: false, status: 403, code: "forbidden" };

  if (target.isKind || opts.checks) {
    const split = toySplitPagePath(args, op.known);
    if (!split.ok) return { ok: false, status: 400, code: "bad-path" };
    args = split.args;
    const req = opts.open ? op.required.filter((k) => k !== "document") : op.required;
    const missing = req.filter((k) => args[k] === undefined);
    const unknown = Object.keys(args).filter((k) => !op.known.includes(k));
    if (missing.length || unknown.length) return { ok: false, status: 400, code: "bad-args", missing, unknown };
    if (!op.loose && opts.schemaInvalid) return { ok: false, status: 400, code: "schema-error" };
  }

  return { ok: true, op: op.name, args };
}

export function toyAsks(members: readonly ToyOpSpec[], isKind: boolean, params: Record<string, unknown>): string | null {
  if (!isKind) return members[0]?.asks?.(params) ?? null;
  const { op: picked, ...rest } = params;
  const found = members.find((m) => m.name === (picked ?? members[0]?.name));
  return found?.asks?.(rest) ?? null;
}

export function toyToolResult(out: unknown): ToolOutput {
  if (Array.isArray(out) && out.every((c) => c !== null && typeof c === "object" && "type" in c)) {
    return { content: out as ToolOutput["content"], details: {} };
  }
  return { content: [{ type: "text", text: typeof out === "string" ? out : JSON.stringify(out, null, 2) }], details: {} };
}
