// The front end's one API: an operation, run over POST /api/tools/<name> (server/api.ts) as the person signed in. The
// operations are server/operations/'s, the same ones every agent has as tools; their argument and answer types come
// from contracts/tools/ (type-only import, so zero bytes of Effect enter the browser bundles). And who a tab is in
// local development (`asUser`), for every request of the front end.

import type { ToolArgs, ToolName, ToolResult } from "../../contracts/tools/index";

/**
 * `path` as whoever this tab is. In local development the page's ?user= says who is signed in (only the dev server
 * honours it): every request the page makes carries it too. This is the one place that reads it.
 */
export function asUser(path: string): string {
  const user = new URLSearchParams(location.search).get("user")?.trim();
  return user ? `${path}${path.includes("?") ? "&" : "?"}user=${encodeURIComponent(user)}` : path;
}

/** For list_documents, where a page needs the person's whole list: it gives 20 if not told how many. */
export const WHOLE_LIST = { limit: 1000 };

/** The front end's typed tool runner (matches `runTool`). */
export type ToolRunner = <K extends ToolName>(
  name: K,
  ...args: Record<string, never> extends ToolArgs<K> ? [args?: ToolArgs<K>] : [args: ToolArgs<K>]
) => Promise<ToolResult<K>>;

/** Runs operation `name` with `args`: its result; the server's error (with its HTTP `status`), or a line about the network, as an Error. */
export async function runTool<K extends ToolName>(
  name: K,
  ...rest: Record<string, never> extends ToolArgs<K> ? [args?: ToolArgs<K>] : [args: ToolArgs<K>]
): Promise<ToolResult<K>> {
  const args = rest[0] ?? {};
  const r = await fetch(asUser("/api/tools/" + encodeURIComponent(name)), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(args),
  }).catch(() => null);
  const body = r ? await r.json().catch(() => ({})) : {};
  if (!r || !r.ok || body.ok === false)
    throw Object.assign(new Error(body.error || "Couldn't reach the server: try again."), { status: r?.status ?? 0 });
  return body.result as ToolResult<K>;
}
