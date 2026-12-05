// Pure executable toy model for Erga System 4 (Page & Editor):
// client/shell/editor-state.ts, document/model/pages.ts, and document/model/merge.ts.
// ZERO production runtime imports (`import type` only) and ZERO IO.

import type { EditorEvent, EditorState, Effects, Held, Word } from "../../../client/shell/editor-state.ts";
import type { TreeEntry } from "../../../document/model/pages.ts";

// --- 1. Editor state machine (client/shell/editor-state.ts) ---

export const TOY_RENEW_MS = 5 * 60_000;
export const TOY_RETRY_MS = 5_000;

const editorRuns = (s: EditorState) => s.editing && !s.full;
const keyUsable = (h: Held | null, now: number) => h !== null && h.expires > now;
export const toyEditorInitial = (editing: boolean, full: boolean, held: Held | null): EditorState => ({
  editing,
  full,
  key: { status: "idle", held, noted: false },
  told: { mode: "view" },
});

export function toyEditorStep(state: EditorState, event: EditorEvent, now: number): { state: EditorState; effects: Effects } {
  let s = state;
  let key = state.key;
  const effects: Effects = {};
  if (event.type === "editing") s = { ...s, editing: event.on };
  else if (event.type === "full") s = { ...s, full: event.on };
  else if (event.type === "signed-out") key = { ...key, status: "out" };
  else if (event.type === "key" && key.status !== "out") {
    const fresh = keyUsable(event.held, now);
    if (key.noted && fresh) effects.note = "started";
    key = { status: "idle", held: event.held, noted: fresh ? false : key.noted };
  } else if (event.type === "refused" && key.status !== "out") {
    const failedNow = editorRuns(s) && !keyUsable(key.held, now);
    if (failedNow) effects.note = "failed";
    key = { status: "failed", held: key.held, noted: key.noted || failedNow };
    effects.retry = TOY_RETRY_MS;
  } else if (event.type === "unreachable" && key.status !== "out") {
    key = { ...key, status: "offline" };
    effects.retry = TOY_RETRY_MS;
  } else if ((event.type === "retry" || event.type === "online") && (key.status === "failed" || key.status === "offline")) {
    key = { ...key, status: "idle" };
  }
  if ((editorRuns(s) || event.type === "tick") && key.status === "idle" && !(key.held && key.held.expires - now > TOY_RENEW_MS)) {
    key = { ...key, status: "asking" };
    effects.ask = true;
  }
  s = { ...s, key };
  const h = s.key.held;
  const w: Word | null = keyUsable(h, now)
    ? { mode: editorRuns(s) ? "edit" : "standby", key: h!.key }
    : !editorRuns(s)
      ? { mode: "view" }
      : s.key.status === "offline"
        ? { mode: "edit", key: h?.key ?? "" }
        : null;
  if (w && (w.mode !== s.told.mode || (w.mode !== "view" && s.told.mode !== "view" && w.key !== s.told.key))) {
    effects.say = w;
    s = { ...s, told: w };
  }
  return { state: s, effects };
}

// --- 2. Document pages & tree (document/model/pages.ts) ---

const PAGE_EXT = /\.html$/i;
const RESERVED_TOP = new Set(["api", "doc"]);
const IGNORED = (seg: string) => seg.startsWith(".") || seg === "node_modules";

export const toyIsPage = (path: string) => PAGE_EXT.test(path);
export const toyCleanPath = (raw: string): string | null => {
  const parts = raw.split(/[\\/]/).filter((s) => s && s !== ".");
  return parts.includes("..") ? null : parts.join("/");
};
export const toyCleanTreePath = (raw: unknown): string | null => {
  const cleaned = typeof raw === "string" ? toyCleanPath(raw) : null;
  const parts = cleaned ? cleaned.split("/") : [];
  const bad = (s: string) => IGNORED(s) || s.length > 120 || /[\x00-\x1f\x7f<>:"|?*#%]/.test(s) || /^ |[ .]$/.test(s);
  return cleaned && parts.length <= 20 && !parts.some(bad) ? cleaned : null;
};
export const toyCheckNewName = (path: string, type: "page" | "folder" | "file"): boolean => {
  const [top = "", ...rest] = path.split("/");
  if (rest.length) return !RESERVED_TOP.has(top.toLowerCase());
  const stem = type === "page" ? top.replace(PAGE_EXT, "") : top;
  return (type === "file" && top.includes(".")) || !RESERVED_TOP.has(stem.toLowerCase());
};
export const toyPageAddress = (file: string): string => {
  const stem = file.replace(PAGE_EXT, "");
  return stem.toLowerCase() === "index" ? "" : stem.toLowerCase().endsWith("/index") ? stem.slice(0, -6) : stem;
};
function decodeAddr(address: string): string | null {
  try {
    const parts = decodeURIComponent(address).split("/").filter(Boolean);
    return parts.some((p) => p === ".." || p === "." || IGNORED(p)) ? null : parts.join("/");
  } catch {
    return null;
  }
}
export function toyPageCandidates(address: string, index = "index.html"): string[] {
  const rest = decodeAddr(address);
  if (rest === null) return [];
  if (!rest) return index === "index.html" ? ["index.html"] : [index, "index.html"];
  return toyIsPage(rest) ? [`${rest}.html`, `${rest}/index.html`, rest] : [`${rest}.html`, `${rest}/index.html`];
}
export function toyResolvePage(has: (p: string) => boolean, address: string, index = "index.html") {
  const rest = decodeAddr(address);
  if (rest === null) return null;
  const byRule = (r: string) =>
    (!r ? [index, "index.html", "INDEX.HTML"] : [`${r}.html`, `${r}/index.html`, `${r}.HTML`, `${r}/INDEX.HTML`]).find(has) ?? null;
  let file = byRule(rest) ?? (toyIsPage(rest) && has(rest) ? rest : null);
  if (!file && (rest === "index" || rest.endsWith("/index")))
    file = [`${rest.slice(0, -5)}index.html`, `${rest.slice(0, -5)}INDEX.HTML`].find(has) ?? null;
  if (!file) return null;
  const own = toyPageAddress(file);
  return { file, canonical: byRule(own) === file ? own : rest };
}

export function toyTreeEntries(files: Iterable<string>, folders: Iterable<string> = []): TreeEntry[] {
  const dirs = new Set<string>();
  const addParents = (p: string) =>
    p
      .split("/")
      .slice(0, -1)
      .forEach((_, i, a) => dirs.add(a.slice(0, i + 1).join("/")));
  const out: TreeEntry[] = [...files].map((path) => (addParents(path), { path, type: toyIsPage(path) ? "page" : "file" }));
  for (const d of folders) dirs.add(d), addParents(d);
  for (const d of dirs) out.push({ path: d, type: "folder" });
  return out.sort((a, b) => {
    const [pa, pb] = [a.path.split("/"), b.path.split("/")];
    for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
      if (pa[i] === pb[i]) continue;
      const fa = i < pa.length - 1 || a.type === "folder";
      const fb = i < pb.length - 1 || b.type === "folder";
      if (fa !== fb) return fa ? -1 : 1;
      return pa[i]!.localeCompare(pb[i]!, "en", { numeric: true, sensitivity: "base" }) || (pa[i]! < pb[i]! ? -1 : 1);
    }
    return pa.length - pb.length;
  });
}

// --- 3. HTML-aware diff & 3-way merge (document/model/merge.ts) ---

export type ToyHunk = { readonly from: number; readonly to: number; readonly insert: string };

export function toyChangesBetween(a: string, b: string): readonly ToyHunk[] {
  if (a === b) return [];
  let [s, e] = [0, 0];
  for (const max = Math.min(a.length, b.length); s < max && a.charCodeAt(s) === b.charCodeAt(s); s++);
  for (const max = Math.min(a.length, b.length) - s; e < max && a.charCodeAt(a.length - 1 - e) === b.charCodeAt(b.length - 1 - e); e++);
  return [{ from: s, to: a.length - e, insert: b.slice(s, b.length - e) }];
}
export const toyApply = (doc: string, hunks: readonly ToyHunk[]): string =>
  hunks.reduce((a, h) => ({ out: a.out + doc.slice(a.pos, h.from) + h.insert, pos: h.to }), { out: "", pos: 0 }).out +
  doc.slice(hunks.at(-1)?.to ?? 0);
function mergeSpan(base: string, cur: string, inc: string, dedup = false): string {
  if (cur === base) return inc;
  if (inc === base || (dedup && cur === inc)) return cur;
  const re = /^<([a-z][a-z0-9]*)([^<>]*)>([\s\S]*)<\/\1>$/i;
  const [mb, mc, mi] = [re.exec(base), re.exec(cur), re.exec(inc)];
  if (mb && mc && mi) {
    const tag = mc[1] === mb[1] ? mi[1]! : mc[1]!;
    return `<${tag}${mc[2] === mb[2] ? mi[2]! : mc[2]!}>${mergeSpan(mb[3]!, mc[3]!, mi[3]!, dedup)}</${tag}>`;
  }
  const [[hc], [hi]] = [toyChangesBetween(base, cur), toyChangesBetween(base, inc)];
  if (dedup && hc!.from === hi!.from && hc!.to === hi!.to && hc!.insert && hi!.insert) {
    let p = 0;
    while (p < hc!.insert.length && p < hi!.insert.length && hc!.insert[p] === hi!.insert[p]) p++;
    if (p > 0) return base.slice(0, hc!.from) + hc!.insert + hi!.insert.slice(p) + base.slice(hc!.to);
  }
  if (hc!.to <= hi!.from) return base.slice(0, hc!.from) + hc!.insert + base.slice(hc!.to, hi!.from) + hi!.insert + base.slice(hi!.to);
  if (hi!.to <= hc!.from) return base.slice(0, hi!.from) + hi!.insert + base.slice(hi!.to, hc!.from) + hc!.insert + base.slice(hc!.to);
  return cur;
}
function mergeDoc(base: string, cur: string, inc: string, dedup: boolean): string {
  if (cur === base) return inc;
  if (inc === base || (dedup && cur === inc)) return cur;
  const [b, c, i] = [base.split("\n"), cur.split("\n"), inc.split("\n")];
  let [pre, suf] = [0, 0];
  const minLen = Math.min(b.length, c.length, i.length);
  while (pre < minLen && b[pre] === c[pre] && b[pre] === i[pre]) pre++;
  while (suf < minLen - pre && b.at(-1 - suf) === c.at(-1 - suf) && b.at(-1 - suf) === i.at(-1 - suf)) suf++;
  const [bM, cM, iM] = [b.slice(pre, b.length - suf), c.slice(pre, c.length - suf), i.slice(pre, i.length - suf)];
  const eq = (x: string[], y: string[]) => x.length === y.length && x.every((v, k) => v === y[k]);
  let mid = [...cM.filter((l) => !bM.includes(l) || iM.includes(l)), ...iM.filter((l) => !bM.includes(l) && !cM.includes(l))];
  if (eq(cM, bM)) mid = iM;
  else if (eq(iM, bM) || (dedup && eq(cM, iM))) mid = cM;
  else if (bM.length && !cM.length) mid = iM.filter((l) => !bM.includes(l));
  else if (bM.length && !iM.length) mid = cM.filter((l) => !bM.includes(l));
  else if (bM.length === cM.length && bM.length === iM.length) mid = bM.map((l, k) => mergeSpan(l, cM[k]!, iM[k]!, dedup));
  return [...b.slice(0, pre), ...mid, ...b.slice(b.length - suf)].join("\n");
}
export const toyRebase = (base: string, cur: string, inc: string): string => mergeDoc(base, cur, inc, false);
export const toyRebaseOnce = (base: string, cur: string, inc: string): string => mergeDoc(base, cur, inc, true);
