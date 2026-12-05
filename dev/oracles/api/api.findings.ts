// Executable finding oracles for REAL bugs discovered in System 5 (server/api.ts, agents/tools.ts)
// on unchanged production code.
//
// Expected behavior on unchanged production code:
//   ORACLE_TARGET=toy  bun test dev/oracles/api/api.findings.ts  -> PASSES 100%
//   ORACLE_TARGET=real bun test dev/oracles/api/api.findings.ts  -> FAILS with shrunk counterexamples

import { Arbitrary, Schema } from "effect";
import { mint, ROOT, server, signIn } from "../../../tests/helpers/app.ts";
import { defineOracle, differs, type OracleTarget, pass, violation } from "../index.ts";
import { TOY_ORIGIN, ToyApi } from "./toy.ts";

async function disposeServer(s: ReturnType<typeof server>): Promise<void> {
  for (const h of s.hosts.values()) await h.delete().catch(() => {});
}

// ============================================================================
// Finding 1: Document-scoped token default `op` mismatch (`server/api.ts:63`, `agents/tools.ts:186,197`)
// ============================================================================

const DocTokenDefaultOpSchema = Schema.Struct({
  transport: Schema.Literals(["rest", "mcp"]),
  title: Schema.Literals(["Note", "Draft", "Scratchpad"]),
});
type DocTokenDefaultOp = typeof DocTokenDefaultOpSchema.Type;

const realDocTokDefault: OracleTarget<DocTokenDefaultOp> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    const s = server();
    try {
      const ada = await signIn(s, "ada");
      await s.dir.users.signedIn("ada", "Ada", { create: true });
      const created = await s.fetch("/api/tools/create_document", {
        method: "POST",
        headers: { Cookie: ada.cookie, Origin: ROOT, "Content-Type": "application/json" },
        body: JSON.stringify({ scratch: true, title: plan.title }),
      });
      const docId = ((await created.json()) as { result: { id: string } }).result.id;
      const tok = (await mint(s, ada.cookie, { label: "doc-tok", scope: "document", doc: docId })).token;

      const listRes = await s.fetch("/api/tools", { headers: { Authorization: `Bearer ${tok}` } });
      const listJson = (await listRes.json()) as { tools: { name: string; parameters?: { properties?: { op?: { enum?: string[] } } } }[] };
      const advertisedFirstOp = listJson.tools.find((t) => t.name === "documents")?.parameters?.properties?.op?.enum?.[0] ?? null;

      if (plan.transport === "rest") {
        const callRes = await s.fetch("/api/tools/documents", {
          method: "POST",
          headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
          body: JSON.stringify({ document: docId }),
        });
        const body = (await callRes.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        observe("default-op", { advertisedFirstOp, status: callRes.status, ok: callRes.ok && body.ok === true, error: body.error ?? null });
      } else {
        const callRes = await s.fetch("/mcp", {
          method: "POST",
          headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "documents", arguments: { document: docId } },
          }),
        });
        const body = (await callRes.json()) as { result?: { isError?: boolean; content?: { text?: string }[] } };
        observe("default-op", {
          advertisedFirstOp,
          status: body.result?.isError ? 403 : 200,
          ok: !body.result?.isError,
          error: body.result?.isError ? (body.result.content?.[0]?.text ?? null) : null,
        });
      }
    } finally {
      await disposeServer(s);
    }
  },
};

const toyDocTokDefault: OracleTarget<DocTokenDefaultOp> = {
  name: "toy",
  kind: "toy",
  drive(plan, observe) {
    const toy = new ToyApi();
    toy.addUser("ada", false);
    toy.addDoc("doc00001", "ada", "scratch", true);
    const g = toy.mintGrant({ kind: "browser", login: "ada" }, "document", "doc00001").grant!;
    const p = { kind: "token", grantId: g.id } as const;
    const listed = toy.httpApi({ principal: p, method: "GET", path: "/api/tools" }).body as { tools: { name: string; ops: string[] }[] };
    const advertisedFirstOp = listed.tools.find((t) => t.name === "documents")?.ops[0] ?? null;

    if (plan.transport === "rest") {
      const r = toy.httpApi({
        principal: p,
        method: "POST",
        path: "/api/tools/documents",
        rawBody: JSON.stringify({ document: "doc00001" }),
      });
      observe("default-op", { advertisedFirstOp, status: r.status, ok: r.ok, error: null });
    } else {
      const r = toy.httpApi({
        principal: p,
        method: "POST",
        path: "/mcp",
        rawBody: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "documents", arguments: { document: "doc00001" } },
        }),
      });
      const isErr = Boolean((r.body as { result?: { isError?: boolean } })?.result?.isError);
      observe("default-op", { advertisedFirstOp, status: isErr ? 403 : 200, ok: !isErr, error: null });
    }
  },
};

defineOracle({
  id: "finding.doc-token-default-op-mismatch",
  law: {
    id: "doc-token-default-op",
    statement:
      "When GET /api/tools advertises `documents` with first op `save_document` for a document-scoped token, calling `documents` with `op` omitted must dispatch to `save_document` (the first advertised op), not unoffered `list_documents`.",
    authority:
      "server/operations/documents.ts:74 (guideFor); server/api.ts:63 (runNamed uses allTools() instead of toolsFor(ctx)); agents/tools.ts:186",
  },
  arbitrary: Arbitrary.schema(DocTokenDefaultOpSchema),
  histories: { fixedSeeds: [0], runs: 10, random: false },
  model: () => ({ advertisedFirstOp: "save_document", status: 200, ok: true }),
  targets: [toyDocTokDefault, realDocTokDefault],
  check: (_plan, trace, expected) => {
    const obs = trace[0]?.value as { advertisedFirstOp: string | null; status: number; ok: boolean; error: string | null } | undefined;
    if (!obs) return violation("doc-token-default-op", "default-op", "missing observation");
    return (
      differs("doc-token-default-op", "advertisedFirstOp", obs.advertisedFirstOp, expected.advertisedFirstOp) ??
      differs(
        "doc-token-default-op",
        "dispatch",
        { status: obs.status, ok: obs.ok },
        { status: expected.status, ok: expected.ok },
        `omitted op failed with ${obs.status} (${obs.error ?? "no error"}) instead of running first advertised op "${obs.advertisedFirstOp}"`
      ) ??
      pass
    );
  },
  determinism: false,
});

// ============================================================================
// Finding 2: Malformed percent-encoding in `POST /api/tools/<name>` crashes HTTP 500 (`server/api.ts:161`)
// ============================================================================

const BadPctSchema = Schema.Struct({
  prefix: Schema.Literals(["", "who", "a"]),
  badEscape: Schema.Literals(["%", "%0", "%ZZ", "%E0%A4%A"]),
});
type BadPct = typeof BadPctSchema.Type;

const realBadPct: OracleTarget<BadPct> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    const s = server();
    try {
      const ada = await signIn(s, "ada");
      await s.dir.users.signedIn("ada", "Ada", { create: true });
      const tok = (await mint(s, ada.cookie, { label: "t", scope: "documents" })).token;
      const r = await s.fetch(`/api/tools/${plan.prefix}${plan.badEscape}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
        body: "{}",
      });
      const text = await r.text();
      observe("pct", { status: r.status, isClientError: r.status >= 400 && r.status < 500, hasBody: text.length > 0 });
    } finally {
      await disposeServer(s);
    }
  },
};

const toyBadPct: OracleTarget<BadPct> = {
  name: "toy",
  kind: "toy",
  drive(plan, observe) {
    const toy = new ToyApi();
    toy.addUser("ada", false);
    const g = toy.mintGrant({ kind: "browser", login: "ada" }, "documents").grant!;
    const r = toy.httpApi({
      principal: { kind: "token", grantId: g.id },
      method: "POST",
      path: `/api/tools/${plan.prefix}${plan.badEscape}`,
      rawBody: "{}",
    });
    observe("pct", { status: r.status, isClientError: r.status >= 400 && r.status < 500, hasBody: true });
  },
};

defineOracle({
  id: "finding.malformed-tool-name-percent-500",
  law: {
    id: "malformed-percent-client-error",
    statement: "Malformed percent-encoding in POST /api/tools/<name> must return a 4xx JSON error, never an uncaught URIError HTTP 500.",
    authority: "server/api.ts:60, 161 (unwrapped decodeURIComponent(name))",
  },
  arbitrary: Arbitrary.schema(BadPctSchema),
  histories: { fixedSeeds: [0], runs: 10, random: false },
  model: () => ({ isClientError: true, hasBody: true }),
  targets: [toyBadPct, realBadPct],
  check: (_plan, trace, expected) => {
    const obs = trace[0]?.value as { status: number; isClientError: boolean; hasBody: boolean } | undefined;
    if (!obs) return violation("malformed-percent-client-error", "pct", "missing observation");
    if (!obs.isClientError || !obs.hasBody) {
      return violation(
        "malformed-percent-client-error",
        "pct",
        `returned HTTP ${obs.status} (hasBody=${obs.hasBody}) instead of 4xx JSON error`,
        {
          actual: obs,
          expected,
        }
      );
    }
    return pass;
  },
  determinism: false,
});

// ============================================================================
// Finding 3: Empty POST body without `Content-Length: 0` fails with 400 (`server/api.ts:66, 158`)
// ============================================================================

const EmptyPostSchema = Schema.Struct({
  tool: Schema.Literals(["whoami", "skill"]),
});
type EmptyPost = typeof EmptyPostSchema.Type;

const realEmptyPost: OracleTarget<EmptyPost> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    const s = server();
    try {
      const ada = await signIn(s, "ada");
      await s.dir.users.signedIn("ada", "Ada", { create: true });
      const tok = (await mint(s, ada.cookie, { label: "t", scope: "documents" })).token;
      const withCL = await s.fetch(`/api/tools/${plan.tool}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tok}`, "Content-Length": "0" },
      });
      const withoutCL = await s.fetch(`/api/tools/${plan.tool}`, { method: "POST", headers: { Authorization: `Bearer ${tok}` } });
      observe("empty-post", { withCL: withCL.status, withoutCL: withoutCL.status });
    } finally {
      await disposeServer(s);
    }
  },
};

const toyEmptyPost: OracleTarget<EmptyPost> = {
  name: "toy",
  kind: "toy",
  drive(plan, observe) {
    const toy = new ToyApi();
    toy.addUser("ada", false);
    const g = toy.mintGrant({ kind: "browser", login: "ada" }, "documents").grant!;
    const p = { kind: "token", grantId: g.id } as const;
    const withCL = toy.httpApi({ principal: p, method: "POST", path: `/api/tools/${plan.tool}`, rawBody: "" }).status;
    const withoutCL = toy.httpApi({ principal: p, method: "POST", path: `/api/tools/${plan.tool}`, rawBody: "" }).status;
    observe("empty-post", { withCL, withoutCL });
  },
};

defineOracle({
  id: "finding.empty-post-body-without-content-length",
  law: {
    id: "empty-body-transport-invariance",
    statement:
      "An empty POST /api/tools/<name> body for a zero-arg tool must succeed (200) whether or not Content-Length: 0 is explicitly sent.",
    authority: "server/api.ts:66, 158 (checks request.headers.get('content-length') != '0' instead of empty text)",
  },
  arbitrary: Arbitrary.schema(EmptyPostSchema),
  histories: { fixedSeeds: [0], runs: 8, random: false },
  model: () => ({ withCL: 200, withoutCL: 200 }),
  targets: [toyEmptyPost, realEmptyPost],
  check: (_plan, trace, expected) => {
    const obs = trace[0]?.value as { withCL: number; withoutCL: number } | undefined;
    return (
      differs("empty-body-transport-invariance", "empty-post", obs, expected, "empty POST body without Content-Length: 0 was rejected") ??
      pass
    );
  },
  determinism: false,
});

// ============================================================================
// Finding 4: Non-admin calling admin kind (`settings`/`people`) with unknown `op` gets 400 leaking op names instead of 403 (`agents/tools.ts:287-291`)
// ============================================================================

const NonAdminKindOpSchema = Schema.Struct({
  caller: Schema.Literals(["bobBrowser", "adaDocsTok"]),
  kind: Schema.Literals(["settings", "people"]),
  op: Schema.Literals(["x", "probe", "unknown_op"]),
});
type NonAdminKindOp = typeof NonAdminKindOpSchema.Type;

const realNonAdminKind: OracleTarget<NonAdminKindOp> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    const s = server();
    try {
      const [ada, bob] = await Promise.all([signIn(s, "ada"), signIn(s, "bob")]);
      await s.dir.users.signedIn("ada", "Ada", { create: true });
      await s.dir.users.signedIn("bob", "Bob", { create: true });
      await s.dir.users.setUserRole({ login: "tester", admin: true }, "ada", "admin");
      const adaDocs = (await mint(s, ada.cookie, { label: "docs", scope: "documents" })).token;
      const headers: Record<string, string> =
        plan.caller === "bobBrowser"
          ? { Cookie: bob.cookie, Origin: ROOT, "Content-Type": "application/json" }
          : { Authorization: `Bearer ${adaDocs}`, "Content-Type": "application/json" };
      const r = await s.fetch(`/api/tools/${plan.kind}`, { method: "POST", headers, body: JSON.stringify({ op: plan.op }) });
      const body = (await r.json().catch(() => ({}))) as { error?: string };
      observe("authz-first", { status: r.status, error: body.error ?? "" });
    } finally {
      await disposeServer(s);
    }
  },
};

const toyNonAdminKind: OracleTarget<NonAdminKindOp> = {
  name: "toy",
  kind: "toy",
  drive(plan, observe) {
    const toy = new ToyApi();
    toy.addUser("ada", true);
    toy.addUser("bob", false);
    const g = toy.mintGrant({ kind: "browser", login: "ada" }, "documents").grant!;
    const p = plan.caller === "bobBrowser" ? ({ kind: "browser", login: "bob" } as const) : ({ kind: "token", grantId: g.id } as const);
    const r = toy.httpApi({
      principal: p,
      method: "POST",
      path: `/api/tools/${plan.kind}`,
      origin: TOY_ORIGIN,
      rawBody: JSON.stringify({ op: plan.op }),
    });
    observe("authz-first", { status: r.status, error: "" });
  },
};

defineOracle({
  id: "finding.non-admin-kind-unknown-op-leaks-400",
  law: {
    id: "authz-before-op-pick",
    statement:
      "Calling an admin-only tool kind (settings, people) without admin power must fail with 403 authorization refusal before op lookup (never 400 listing admin ops).",
    authority: "agents/tools.ts:212, 287-291 (tool.pick runs before checking offered/admin)",
  },
  arbitrary: Arbitrary.schema(NonAdminKindOpSchema),
  histories: { fixedSeeds: [0], runs: 10, random: false },
  model: () => 403,
  targets: [toyNonAdminKind, realNonAdminKind],
  check: (_plan, trace, expected) => {
    const obs = trace[0]?.value as { status: number; error: string } | undefined;
    if (!obs) return violation("authz-before-op-pick", "authz-first", "missing observation");
    return (
      differs(
        "authz-before-op-pick",
        "status",
        obs.status,
        expected,
        `returned ${obs.status} (${obs.error}) instead of 403 authorization refusal`
      ) ?? pass
    );
  },
  determinism: false,
});

// ============================================================================
// Finding 5: MCP JSON-RPC 2.0 empty batch `[]` (returns 202) & object/array `id` echoed (`server/api.ts:296-315`)
// ============================================================================

const McpEdgeSchema = Schema.Struct({
  edge: Schema.Literals(["empty_batch", "object_id", "array_id"]),
});
type McpEdge = typeof McpEdgeSchema.Type;

function mcpEdgeBody(edge: McpEdge["edge"]): string {
  if (edge === "empty_batch") return "[]";
  if (edge === "object_id") return JSON.stringify({ jsonrpc: "2.0", id: { bad: 1 }, method: "ping" });
  return JSON.stringify({ jsonrpc: "2.0", id: [1], method: "ping" });
}

const realMcpEdge: OracleTarget<McpEdge> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    const s = server();
    try {
      const ada = await signIn(s, "ada");
      await s.dir.users.signedIn("ada", "Ada", { create: true });
      const tok = (await mint(s, ada.cookie, { label: "m", scope: "documents" })).token;
      const r = await s.fetch("/mcp", {
        method: "POST",
        headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
        body: mcpEdgeBody(plan.edge),
      });
      const j = r.status === 200 ? ((await r.json().catch(() => null)) as { id?: unknown; error?: { code?: number } } | null) : null;
      observe("mcp-edge", { status: r.status, code: j?.error?.code ?? null, id: j ? j.id : null });
    } finally {
      await disposeServer(s);
    }
  },
};

const toyMcpEdge: OracleTarget<McpEdge> = {
  name: "toy",
  kind: "toy",
  drive(plan, observe) {
    const toy = new ToyApi();
    toy.addUser("ada", false);
    const g = toy.mintGrant({ kind: "browser", login: "ada" }, "documents").grant!;
    const r = toy.httpApi({ principal: { kind: "token", grantId: g.id }, method: "POST", path: "/mcp", rawBody: mcpEdgeBody(plan.edge) });
    const j = r.body as { id?: unknown; error?: { code?: number } } | undefined;
    observe("mcp-edge", { status: r.status, code: j?.error?.code ?? null, id: j ? j.id : null });
  },
};

defineOracle({
  id: "finding.mcp-jsonrpc-empty-batch-and-object-id",
  law: {
    id: "mcp-jsonrpc-strict",
    statement:
      "MCP JSON-RPC 2.0 must reject empty batch [] with -32600 (not 202) and normalize non-scalar id in -32600 error responses to null.",
    authority: "JSON-RPC 2.0 §5 & §6; server/api.ts:296-315",
  },
  arbitrary: Arbitrary.schema(McpEdgeSchema),
  histories: { fixedSeeds: [0], runs: 8, random: false },
  model: () => ({ status: 200, code: -32600, id: null }),
  targets: [toyMcpEdge, realMcpEdge],
  check: (_plan, trace, expected) => {
    const obs = trace[0]?.value as { status: number; code: number | null; id: unknown } | undefined;
    return differs("mcp-jsonrpc-strict", "mcp-edge", obs, expected, "JSON-RPC 2.0 empty batch or invalid id violated spec") ?? pass;
  },
  determinism: false,
});
