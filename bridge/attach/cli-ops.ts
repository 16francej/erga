// CLI helpers for attaching a running terminal session (`resolveConnectAttach`)
// and running attach-specific subcommands (`disconnect`, `wait`, `reply`).
// Kept outside bridge/core/cli.ts so cli.ts stays small and merge-friendly.

import { readFileSync } from "node:fs";
import { daemonRpc, parseDocumentRef } from "../core/daemon-io.ts";
import {
  attachConnectionId,
  decideConnectCaller,
  probeHcTerminal,
  resolveTranscriptPath,
  type AttachTarget,
  type ConnectFlags,
} from "./detect.ts";

export type CliAttachResolution =
  | { readonly kind: "spawn" }
  | { readonly kind: "attach"; readonly target: AttachTarget }
  | { readonly kind: "refuse"; readonly error: string };

/** Resolves whether `erga-bridge connect` (or `open --connect`) attaches this session, spawns ACP, or refuses. */
export async function resolveConnectAttach(
  flags: Record<string, string | boolean>,
  env: Readonly<Record<string, string | undefined>> = process.env,
  cwd: string = process.cwd()
): Promise<CliAttachResolution> {
  const cf: ConnectFlags = {
    new: Boolean(flags.new),
    agent: typeof flags.agent == "string" ? flags.agent : undefined,
    acp: typeof flags.acp == "string" ? flags.acp : undefined,
    resume: typeof flags.resume == "string" ? flags.resume : undefined,
    label: typeof flags.label == "string" ? flags.label : undefined,
    cwd: typeof flags.cwd == "string" ? flags.cwd : undefined,
  };
  const hcId = !cf.new && !cf.acp && !cf.resume ? env.HC_TERMINAL_ID?.trim() : undefined;
  const hcInfo = hcId ? await probeHcTerminal(hcId, { hcSocket: env.HC_TERMINAL_SOCKET?.trim() }) : null;
  const decision = decideConnectCaller({ env, cwd, flags: cf, hcInfo });
  if (decision.kind == "spawn") return { kind: "spawn" };
  if (decision.kind == "refuse") return { kind: "refuse", error: decision.error };
  const transcriptPath = resolveTranscriptPath(decision.target);
  return {
    kind: "attach",
    target: { ...decision.target, ...(transcriptPath ? { transcriptPath } : {}) },
  };
}

/** Resolves the connection id for `disconnect` / `wait` / `reply` when omitted by the caller. */
function inferredConnectionId(env: Readonly<Record<string, string | undefined>> = process.env, cwd = process.cwd()): string | undefined {
  const decision = decideConnectCaller({ env, cwd, flags: {} });
  if (decision.kind != "attach") return undefined;
  return attachConnectionId(decision.target);
}

/** Runs `erga-bridge disconnect`, `erga-bridge wait`, or `erga-bridge reply` against the running daemon. */
export async function runAttachCommand(
  cmd: "disconnect" | "wait" | "reply",
  pos: readonly string[],
  flags: Record<string, string | boolean>,
  server: string
): Promise<void> {
  if (cmd == "disconnect") {
    const arg = pos[0];
    const idFlag = typeof flags.id == "string" ? flags.id : undefined;
    const isDoc = Boolean(arg && (/^https?:\/\//i.test(arg) || arg.includes("/")));
    const body = idFlag
      ? { id: idFlag }
      : isDoc
        ? { origin: parseDocumentRef(arg!, server).origin, doc: parseDocumentRef(arg!, server).ref }
        : arg
          ? { id: arg }
          : { id: inferredConnectionId() };
    const res = await daemonRpc<{ ok?: boolean; id?: string; detached?: boolean; error?: string }>("/disconnect", body, 10_000);
    if (!res) throw new Error("Local Erga bridge daemon is not running.");
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
    return;
  }

  if (cmd == "wait") {
    const id = (typeof flags.id == "string" ? flags.id : pos[0]) || inferredConnectionId();
    const timeoutMs = typeof flags.timeout == "string" && Number(flags.timeout) > 0 ? Number(flags.timeout) * 1_000 : 0;
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0;
    while (true) {
      const chunkMs = deadline > 0 ? Math.min(300_000, Math.max(1_000, deadline - Date.now())) : 300_000;
      const res = await daemonRpc<{ ok?: boolean; kind?: string; text?: string; rawText?: string; id?: string; error?: string }>(
        "/wait",
        { ...(id ? { id } : {}), timeoutMs: chunkMs },
        chunkMs + 10_000
      );
      if (!res) throw new Error("Local Erga bridge daemon is not running.");
      if (!res.ok) {
        console.log(JSON.stringify(res, null, 2));
        process.exit(1);
      }
      if (res.kind == "timeout") {
        if (deadline > 0 && Date.now() >= deadline) {
          console.log(JSON.stringify(res, null, 2));
          return;
        }
        continue;
      }
      console.log(JSON.stringify(res, null, 2));
      return;
    }
  }

  // `erga-bridge reply [--id <conn-id>] <text>` (or `-` to read text from stdin).
  const idFlag = typeof flags.id == "string" ? flags.id : undefined;
  let text = pos.join(" ").trim();
  let id = idFlag;
  if (!id && pos.length >= 2 && pos[0].startsWith("attach-")) {
    id = pos[0];
    text = pos.slice(1).join(" ").trim();
  }
  if (text == "-") text = readFileSync(0, "utf8").trim();
  if (!text) throw new Error('Provide reply text: `erga-bridge reply "<message>"` (or `-` for stdin).');
  const resolvedId = id || inferredConnectionId();
  const res = await daemonRpc<{ ok?: boolean; id?: string; error?: string }>(
    "/reply",
    { ...(resolvedId ? { id: resolvedId } : {}), text },
    10_000
  );
  if (!res) throw new Error("Local Erga bridge daemon is not running.");
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exit(1);
}
