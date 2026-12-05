// Oracles for Document operations and Tree operations.
// Owned module: document/api/operations.ts.

import * as Effect from "effect/Effect";
import { Arbitrary, Schema } from "effect";
import * as Y from "yjs";
import { NoSuchOperation, runOperation, runTreeOp, type Reach } from "../../../document/api/operations.ts";
import { assets as yAssets, files as yFiles } from "../../../document/model/content.ts";
import { TreeError } from "../../../document/model/pages.ts";
import type { Participant, Room } from "../../../document/room/room.ts";
import { Workspace } from "../../../document/room/workspace.ts";
import { StoreError } from "../../../document/store/storage.ts";
import { defineOracle, differs, pass, type OracleTarget } from "../index.ts";

// ============================================================================
// 1. Document operations & Tree ops (`document/api/operations.ts`)
// ============================================================================

const OpsScenarioSchema = Schema.Struct({
  scenario: Schema.Literals([
    "read-text-and-offset-and-selector",
    "read-glob-and-truncation",
    "read-version-and-viewer-refusal",
    "read-image-limits-and-binary-fallback",
    "edit-exact-and-changed-restore-variants",
    "edit-glob-mixed-selector-empty-and-nomatch",
    "write-text-base64-limits-and-kinds",
    "grep-regex-literal-glob-and-100-cap",
    "document-api-textapi-and-missing-module",
    "diff-versions-context-and-path",
    "open-page-and-unknown-and-validation",
    "tree-ops-all-paths-and-nested-index",
  ]),
});
type OpsScenario = typeof OpsScenarioSchema.Type;

function makePng(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const dv = new DataView(b.buffer);
  dv.setUint32(16, width);
  dv.setUint32(20, height);
  b.set([8, 6, 0, 0, 0], 24);
  return b;
}

function makeReach(opts?: { canEdit?: boolean; apiMode?: "none" | "ok" | "missing"; pending?: boolean; statsFail?: boolean }) {
  const doc = new Y.Doc();
  const canEdit = opts?.canEdit ?? true;
  const apiMeta = opts?.apiMode && opts.apiMode !== "none" ? `<meta name="erga-api" content="api.js">` : "";
  const html = `<!doctype html><html><head>${apiMeta}</head><body><h1>Title</h1><p id="p1">Alpha beta</p><style>.box { color: red; }</style></body></html>`;
  doc.transact(() => {
    yFiles(doc).set("index.html", new Y.Text(html));
    yFiles(doc).set("sub/notes.html", new Y.Text("<p>Alpha note</p>\n<p>Line 2</p>"));
    yFiles(doc).set("style.css", new Y.Text(".box { color: red; }\n"));
    if (opts?.apiMode === "ok") yFiles(doc).set("api.js", new Y.Text("/* api */"));
    yAssets(doc).set("img.png", "h1");
    yAssets(doc).set("huge.png", "h2");
    yAssets(doc).set("tall.png", "h3");
    yAssets(doc).set("data.bin", "h4");
    yAssets(doc).set("missing-asset.bin", "h5");
  });
  const p: Participant = {
    act: { login: "ada" },
    author: { user: "ada", name: "Ada", color: "#12a594", kind: "person" },
    canEdit: () => canEdit,
  };
  const room = {
    doc,
    as: (_part: Participant, fn: () => void) => doc.transact(fn),
    refusal: (part: Participant) => (part.canEdit() ? null : { why: "view", message: "read only" }),
  } as unknown as Room;
  const ws = new Workspace(room, p);
  const editedCalls: { path: string; at: number }[] = [];
  const tinyPng = makePng(1, 1);
  const tallPng = makePng(4000, 4000);
  let lastTurnId: string | null = "v1";
  let stateShouldFail = false;
  const v1Files = new Map<string, Uint8Array>([
    ["index.html", new TextEncoder().encode("<p>Old version</p>")],
    ["sub/notes.html", new TextEncoder().encode("<p>Old note</p>")],
    ["img.png", tinyPng],
    ["bad.bin", new Uint8Array([0xff, 0xfe, 0xfd])],
  ]);

  const reach: Reach = {
    user: { id: "ada", name: "Ada" },
    ws,
    canEdit: () => canEdit,
    view: async () => ({ errors: [] }),
    live: async () => ({ value: undefined }),
    open: async (path) => ({ path, tabs: 1, message: `Opened ${path}.` }),
    readAsset: async (path) => {
      if (path === "img.png") return tinyPng;
      if (path === "huge.png") return new Uint8Array(3_750_001);
      if (path === "tall.png") return tallPng;
      if (path === "data.bin") return new Uint8Array([1, 2, 3]);
      return null;
    },
    edited: (path, at) => editedCalls.push({ path, at }),
    versions: {
      state: async () => {
        if (stateShouldFail) throw new Error("state down");
        return {
          current: {
            id: "v3",
            n: 3,
            at: new Date(Date.now() + 6000).toISOString(),
            authors: [],
            description: "Restored index.html from version 1",
            files: 2,
          },
          pending: opts?.pending ?? true,
          versions: [
            {
              id: "v3",
              n: 3,
              at: new Date(Date.now() + 6000).toISOString(),
              authors: [],
              description: "Restored index.html from version 1",
              files: 2,
            },
            {
              id: "v2",
              n: 2,
              at: new Date(Date.now() + 5000).toISOString(),
              authors: ["bo", "cy"],
              description: "Restored version 1",
              files: 2,
            },
            { id: "v1", n: 1, at: new Date(1000).toISOString(), authors: ["ada"], description: "Initial", files: 2 },
          ],
          total: 3,
          hasMore: false,
        };
      },
      version: async (ref) =>
        ref === "v1"
          ? {
              id: "v1",
              n: 1,
              at: new Date(1000).toISOString(),
              authors: ["ada"],
              description: "Initial",
              files: ["index.html"],
              index: "index.html",
            }
          : null,
      files: async (ref) => (ref === "v1" ? v1Files : null),
      current: async () =>
        new Map([
          ["index.html", new TextEncoder().encode(yFiles(doc).get("index.html")!.toString())],
          ["sub/notes.html", new TextEncoder().encode(yFiles(doc).get("sub/notes.html")!.toString())],
        ]),
    },
    lastTurn: async () => lastTurnId,
    files: {
      stats: async () => {
        if (opts?.statsFail) throw new Error("no stats");
        return new Map([["data.bin", { size: 3, at: 1000, kind: "file", type: "application/octet-stream" }]]);
      },
      writeBytes: async (path, bytes) => ({
        kind: path.endsWith(".txt") ? "text" : "file",
        replaced: path === "data.bin" && bytes.length > 0,
      }),
    },
    sandbox: async (_code, call) => {
      if (call.op === "describe") {
        return {
          name: "custom",
          description: "Custom API",
          edits: [
            {
              name: "set_p",
              description: "Set p1",
              input: { type: "object", required: ["text"], properties: { text: { type: "string" } } },
            },
          ],
        };
      }
      const inp = call.input as { text: string };
      if (inp.text === "REFUSE") return { refused: "refused by api" };
      return [{ op: "replace", el: "#p1", html: `<p id="p1">${inp.text}</p>` }];
    },
    during: async (_call, fn) => fn(),
  };
  return {
    doc,
    reach,
    editedCalls,
    setLastTurn: (v: string | null) => (lastTurnId = v),
    setStateFail: (v: boolean) => (stateShouldFail = v),
  };
}

const realOpsTarget: OracleTarget<OpsScenario> = {
  name: "real",
  kind: "real",
  async drive(c, observe) {
    const txt = (res: { type: string; text?: string }[]) => {
      if (res[0]?.type !== "text") throw new Error(`expected text content, got ${res[0]?.type}`);
      return (res[0] as { text: string }).text;
    };
    switch (c.scenario) {
      case "read-text-and-offset-and-selector": {
        const { reach } = makeReach();
        const r1 = txt(await runOperation(reach, "read", { path: "sub/notes.html", offset: 1, limit: 1 }));
        const r2 = txt(await runOperation(reach, "read", { path: "index.html", selector: "#p1" }));
        const r3 = txt(await runOperation(reach, "read", { path: "style.css", css_rule: ".box" }));
        const badSel = await runOperation(reach, "read", { path: "index.html", selector: "#nope" }).catch((e) => String(e));
        const eofErr = await runOperation(reach, "read", { path: "sub/notes.html", offset: 99 }).catch((e) => String(e));
        observe("out", {
          ok:
            r1.includes("Alpha note") &&
            r2.includes('element "#p1"') &&
            r3.includes('CSS rule ".box"') &&
            String(badSel).includes("#nope") &&
            String(eofErr).includes("beyond the end"),
        });
        return;
      }
      case "read-glob-and-truncation": {
        const { doc, reach } = makeReach();
        doc.transact(() => {
          yFiles(doc).set("big1.txt", new Y.Text("x".repeat(30_000)));
          yFiles(doc).set("big2.txt", new Y.Text("y".repeat(30_000)));
        });
        const r = txt(await runOperation(reach, "read", { path: "./*.html" }));
        const trunc = txt(await runOperation(reach, "read", { path: "big*.txt" }));
        const none = await runOperation(reach, "read", { path: "*.doesnotexist" }).catch((e) => String(e));
        observe("out", {
          ok:
            r.includes("==> index.html <==") &&
            !r.includes("more:") &&
            trunc.includes("[1 more: big2.txt.") &&
            String(none).includes("No text file matches"),
        });
        return;
      }
      case "read-version-and-viewer-refusal": {
        const { reach } = makeReach({ canEdit: true });
        const v1 = txt(await runOperation(reach, "read", { path: "index.html", version: "v1" }));
        const imgV1 = await runOperation(reach, "read", { path: "img.png", version: "v1" });
        const binV1 = txt(await runOperation(reach, "read", { path: "bad.bin", version: "v1" }));
        const badVer = await runOperation(reach, "read", { path: "index.html", version: "v999" }).catch((e) => String(e));
        const noFile = await runOperation(reach, "read", { path: "nope.html", version: "v1" }).catch((e) => String(e));
        const viewer = makeReach({ canEdit: false }).reach;
        const viewerErr = await runOperation(viewer, "read", { path: "index.html", version: "v1" }).catch((e) => String(e));
        observe("out", {
          ok:
            v1.includes("Old version") &&
            imgV1[0]?.type === "image" &&
            binV1.includes("that isn't text") &&
            String(badVer).includes('no version "v999"') &&
            String(noFile).includes("has no file nope.html") &&
            String(noFile).includes("index.html, sub/notes.html") &&
            String(viewerErr).includes("Only people who can edit"),
        });
        return;
      }
      case "read-image-limits-and-binary-fallback": {
        const { reach } = makeReach({ statsFail: true });
        const img = await runOperation(reach, "read", { path: "img.png" });
        const huge = await runOperation(reach, "read", { path: "huge.png" }).catch((e) => String(e));
        const tall = await runOperation(reach, "read", { path: "tall.png" }).catch((e) => String(e));
        const binFallback = txt(await runOperation(reach, "read", { path: "data.bin" }));
        const missingAsset = await runOperation(reach, "read", { path: "missing-asset.bin" }).catch((e) => String(e));
        const { reach: r2 } = makeReach({ statsFail: false });
        const binTyped = txt(await runOperation(r2, "read", { path: "data.bin" }));
        observe("out", {
          ok:
            img[0]?.type === "image" &&
            img[0].mimeType === "image/png" &&
            String(huge).includes("too big to see") &&
            String(tall).includes("view_page") &&
            binFallback.includes("a file that isn't text") &&
            String(missingAsset).includes("doesn't exist") &&
            binTyped.includes("application/octet-stream"),
        });
        return;
      }
      case "edit-exact-and-changed-restore-variants": {
        const { doc, reach, editedCalls, setStateFail } = makeReach({ pending: true });
        await runOperation(reach, "read", { path: "index.html" });
        const ok1 = txt(
          await runOperation(reach, "edit", { path: "index.html", edits: [{ oldText: "Alpha beta", newText: "Gamma delta" }] })
        );
        doc.transact(() => {
          const t = yFiles(doc).get("index.html")!;
          t.delete(0, t.length);
          t.insert(0, "<p>Restored elsewhere</p>");
        });
        const changedErr = await runOperation(reach, "edit", {
          path: "index.html",
          edits: [{ oldText: "Gamma delta", newText: "Z" }],
        }).catch((e) => String(e));
        setStateFail(true);
        const fallbackErr = await runOperation(reach, "edit", {
          path: "index.html",
          edits: [{ oldText: "Gamma delta", newText: "Z" }],
        }).catch((e) => String(e));
        const { doc: d2, reach: r2 } = makeReach({ pending: false });
        await runOperation(r2, "read", { path: "index.html" });
        d2.transact(() => {
          const t = yFiles(d2).get("index.html")!;
          t.delete(0, t.length);
          t.insert(0, "<p>Other</p>");
        });
        const noPendErr = await runOperation(r2, "edit", { path: "index.html", edits: [{ oldText: "Alpha beta", newText: "Z" }] }).catch(
          (e) => String(e)
        );
        observe("out", {
          ok:
            ok1.includes("Edited index.html") &&
            editedCalls.length === 1 &&
            String(changedErr).includes("by bo, cy") &&
            String(changedErr).includes("by (unknown)") &&
            String(changedErr).includes("; ") &&
            String(changedErr).includes("(with edits since, not yet a version)") &&
            String(fallbackErr).includes("changed since") &&
            !String(fallbackErr).includes("The current version is") &&
            !String(noPendErr).includes("with edits since"),
        });
        return;
      }
      case "edit-glob-mixed-selector-empty-and-nomatch": {
        const { doc, reach } = makeReach();
        const beforeIndex = yFiles(doc).get("index.html")!.toString();
        const beforeNotes = yFiles(doc).get("sub/notes.html")!.toString();
        const mixedErr = await runOperation(reach, "edit", {
          path: "**/*.html",
          edits: [
            { oldText: "Alpha", newText: "MUTATED" },
            { oldText: "note", selector: "p", newText: "X" },
          ],
        }).catch((e) => String(e));
        const untouched =
          yFiles(doc).get("index.html")!.toString() === beforeIndex && yFiles(doc).get("sub/notes.html")!.toString() === beforeNotes;
        const emptyErr = await runOperation(reach, "edit", { path: "**/*.html", edits: [] }).catch((e) => String(e));
        const noMatchErr = await runOperation(reach, "edit", { path: "**/*.html", edits: [{ oldText: "NO_SUCH", newText: "X" }] }).catch(
          (e) => String(e)
        );
        doc.transact(() => {
          yFiles(doc).get("sub/notes.html")!.insert(0, "Alpha ");
        });
        const globOk = txt(await runOperation(reach, "edit", { path: "**/*.html", edits: [{ oldText: "Alpha", newText: "Beta" }] }));
        const replacedAll = !yFiles(doc).get("sub/notes.html")!.toString().includes("Alpha");
        observe("out", {
          ok:
            untouched &&
            String(mixedErr).includes("no selector or cssRule") &&
            String(emptyErr).includes("no edits given") &&
            String(noMatchErr).includes("nothing was changed") &&
            globOk.includes("index.html") &&
            globOk.includes("sub/notes.html") &&
            replacedAll,
        });
        return;
      }
      case "write-text-base64-limits-and-kinds": {
        const { reach } = makeReach();
        const bothErr = await runOperation(reach, "write", { path: "a.txt", content: "x", content_base64: btoa("x") }).catch((e) =>
          String(e)
        );
        const neitherErr = await runOperation(reach, "write", { path: "a.txt" }).catch((e) => String(e));
        const badB64 = await runOperation(reach, "write", { path: "a.bin", content_base64: "%%%" }).catch((e) => String(e));
        const okText = txt(await runOperation(reach, "write", { path: "new.txt", content: "hi" }));
        const okBytesAsText = txt(await runOperation(reach, "write", { path: "fresh.txt", content_base64: btoa("abc") }));
        const okBin = txt(await runOperation(reach, "write", { path: "data.bin", content_base64: btoa("abc") }));
        observe("out", {
          ok:
            String(bothErr).includes("one of them") &&
            String(neitherErr).includes("one of them") &&
            String(badB64).includes("isn't base64") &&
            okText.includes("Created new.txt") &&
            okBytesAsText.includes("Wrote fresh.txt") &&
            okBytesAsText.includes("as text") &&
            okBin.includes("Replaced data.bin") &&
            okBin.includes("a file kept whole"),
        });
        return;
      }
      case "grep-regex-literal-glob-and-100-cap": {
        const { doc, reach } = makeReach();
        doc.transact(() => {
          const many = Array.from({ length: 110 }, (_, i) => `HIT_${i}_` + "z".repeat(310)).join("\n");
          yFiles(doc).set("many.txt", new Y.Text(many));
        });
        const g1 = txt(await runOperation(reach, "grep", { pattern: "alpha", ignoreCase: true, glob: "./*.html" }));
        const g2 = txt(await runOperation(reach, "grep", { pattern: ".box", literal: true }));
        const g3 = txt(await runOperation(reach, "grep", { pattern: "ZZZ_NOT_FOUND" }));
        const gCap = txt(await runOperation(reach, "grep", { pattern: "HIT_", glob: "many.txt" }));
        const badRe = await runOperation(reach, "grep", { pattern: "[unclosed" }).catch((e) => String(e));
        observe("out", {
          ok:
            g1.includes("index.html:1:") &&
            g2.includes("style.css:1:") &&
            g3 === "No matches." &&
            gCap.includes("[First 100 matches.]") &&
            gCap.includes("…") &&
            String(badRe).includes("bad pattern"),
        });
        return;
      }
      case "document-api-textapi-and-missing-module": {
        const { reach } = makeReach({ apiMode: "ok" });
        const apis = JSON.parse(txt(await runOperation(reach, "document_api", {}))) as { apis: { api: string }[] };
        const badInput = await runOperation(reach, "call_edit", { edit: "set_p", input: {} }).catch((e) => String(e));
        const refused = await runOperation(reach, "call_edit", { edit: "set_p", input: { text: "REFUSE" } }).catch((e) => String(e));
        const okOwn = txt(await runOperation(reach, "call_edit", { edit: "set_p", input: { text: "Done" } }));
        const unknownEdit = await runOperation(reach, "call_edit", { edit: "nope", input: {} }).catch((e) => String(e));
        const nonHtml = await runOperation(reach, "document_api", { path: "style.css" }).catch((e) => String(e));
        const { reach: rMiss } = makeReach({ apiMode: "missing" });
        const missMod = await runOperation(rMiss, "document_api", {}).catch((e) => String(e));
        const { reach: rText } = makeReach({ apiMode: "none" });
        const textApis = JSON.parse(txt(await runOperation(rText, "document_api", {}))) as { apis: { api: string }[] };
        const textOk = txt(
          await runOperation(rText, "call_edit", { edit: "replace_text", input: { selector: "#p1", find: "Alpha", text: "Omega" } })
        );
        observe("out", {
          ok:
            apis.apis.length === 2 &&
            apis.apis[0]!.api === "custom" &&
            String(badInput).includes("text is required") &&
            String(refused).includes("refused by api") &&
            okOwn.includes("Made custom's set_p") &&
            String(unknownEdit).includes('no edit named "nope"') &&
            String(nonHtml).includes("isn't a page") &&
            String(missMod).includes("no such file") &&
            textApis.apis.length === 1 &&
            textOk.includes("Edited index.html"),
        });
        return;
      }
      case "diff-versions-context-and-path": {
        const { reach, setLastTurn } = makeReach();
        const d1 = txt(await runOperation(reach, "diff_versions", { context: 100 }));
        const dPath = txt(await runOperation(reach, "diff_versions", { from: "v1", to: "current", path: "./index.html", context: -5 }));
        const dSame = txt(await runOperation(reach, "diff_versions", { from: "now", to: "current" }));
        const dPathNone = txt(await runOperation(reach, "diff_versions", { from: "now", to: "current", path: "./index.html" }));
        setLastTurn(null);
        const noTurn = await runOperation(reach, "diff_versions", {}).catch((e) => String(e));
        const badVer = await runOperation(reach, "diff_versions", { from: "v999" }).catch((e) => String(e));
        const viewer = makeReach({ canEdit: false }).reach;
        const viewerErr = await runOperation(viewer, "diff_versions", {}).catch((e) => String(e));
        observe("out", {
          ok:
            d1.includes("where your last turn ended") &&
            d1.includes("4 file(s) differ") &&
            dPath.includes("in index.html: 1 file(s) differ") &&
            dSame.startsWith("No changes from current") &&
            dPathNone.startsWith("No changes in index.html from current") &&
            String(noTurn).includes("no last turn") &&
            String(badVer).includes('no version "v999"') &&
            String(viewerErr).includes("Only people who can edit"),
        });
        return;
      }
      case "open-page-and-unknown-and-validation": {
        const { reach } = makeReach({ canEdit: false });
        const opened = txt(await runOperation(reach, "open_page", { path: "sub/notes.html" }));
        const unknown = await runOperation(reach, "does_not_exist", {}).catch((e) => e);
        const viewRefused = await runOperation(reach, "write", { path: "a.txt", content: "x" }).catch((e) => String(e));
        const badArgs = await runOperation(reach, "read", { path: 123 }).catch((e) => String(e));
        observe("out", {
          ok:
            opened === "Opened sub/notes.html." &&
            unknown instanceof NoSuchOperation &&
            String(viewRefused).includes("can only view") &&
            String(badArgs).includes("Validation failed"),
        });
        return;
      }
      case "tree-ops-all-paths-and-nested-index": {
        const filesMap = new Map<string, string>([
          ["site/index.html", "<h1>Home</h1>"],
          ["about.html", "<h1>About</h1>"],
        ]);
        const folderSet = new Set<string>(["site", "empty"]);
        let failStore = false;
        const exists = (p: string): "file" | "folder" | null => {
          if (filesMap.has(p)) return "file";
          if (folderSet.has(p) || [...filesMap.keys()].some((k) => k.startsWith(p + "/"))) return "folder";
          return null;
        };
        const fakeRoom = {
          exists,
          create: (p: string, body: string) =>
            failStore ? Effect.fail(new StoreError({ message: "disk full" })) : Effect.sync(() => void filesMap.set(p, body)),
          mkdir: (p: string) => Effect.sync(() => void folderSet.add(p)),
          move: (from: string, to: string) =>
            Effect.sync(() => {
              if (filesMap.has(from)) {
                filesMap.set(to, filesMap.get(from)!);
                filesMap.delete(from);
              } else {
                folderSet.delete(from);
                folderSet.add(to);
                for (const [k, v] of [...filesMap.entries()]) {
                  if (k.startsWith(from + "/")) {
                    filesMap.delete(k);
                    filesMap.set(to + k.slice(from.length), v);
                  }
                }
              }
            }),
          remove: (p: string) =>
            Effect.sync(() => {
              filesMap.delete(p);
              folderSet.delete(p);
              for (const k of [...filesMap.keys()]) if (k.startsWith(p + "/")) filesMap.delete(k);
            }),
        } as unknown as Room;
        const by = {
          act: { login: "ada" },
          author: { user: "ada", name: "Ada", color: "#000", kind: "person" },
          canEdit: () => true,
        } as Participant;
        const runT = (raw: unknown, extra?: { only?: string; unwait?: (p: string) => Promise<boolean> }) =>
          Effect.runPromise(Effect.result(runTreeOp(fakeRoom, raw, { by, index: "site/index.html", ...extra })));

        const badJson = await runT([]);
        const onlyErr = await runT({ op: "new_page", path: "x" }, { only: "index.html" });
        const newPage = await runT({ op: "new_page", path: "blog/post" });
        const newPageHtml = await runT({ op: "new_page", path: "blog/two.html" });
        const badExt = await runT({ op: "new_page", path: "bad.txt" });
        const dupPage = await runT({ op: "new_page", path: "blog/post.html" });
        const dupFolder = await runT({ op: "new_folder", path: "empty" });
        const underFile = await runT({ op: "new_folder", path: "about.html/sub" });
        const newFolder = await runT({ op: "new_folder", path: "docs" });
        const moveMissing = await runT({ op: "move", from: "ghost.html", to: "x.html" });
        const moveSelf = await runT({ op: "move", from: "about.html", to: "about" });
        const moveIntoSelf = await runT({ op: "move", from: "docs", to: "docs/sub" });
        const moveIndex = await runT({ op: "move", from: "site/index.html", to: "other.html" });
        const moveIndexFolder = await runT({ op: "move", from: "site", to: "archive" });
        const delIndexFolder = await runT({ op: "delete", path: "site" });
        const delIndex = await runT({ op: "delete", path: "site/index.html" });
        const delUnwait = await runT({ op: "delete", path: "pending.png" }, { unwait: async (p) => p === "pending.png" });
        const delMissing = await runT({ op: "delete", path: "ghost.html" });
        const moveOk = await runT({ op: "move", from: "about.html", to: "docs/team" });
        const moveFolder = await runT({ op: "move", from: "empty", to: "empty2" });
        const delOk = await runT({ op: "delete", path: "empty2" });
        const unknownOp = await runT({ op: "explode" });
        failStore = true;
        const storeFail = await runT({ op: "new_page", path: "fail.html" });

        observe("out", {
          ok:
            badJson._tag === "Failure" &&
            onlyErr._tag === "Failure" &&
            onlyErr.failure.status === 403 &&
            newPage._tag === "Success" &&
            newPage.success.op === "new_page" &&
            newPage.success.path === "blog/post.html" &&
            newPageHtml._tag === "Success" &&
            badExt._tag === "Failure" &&
            dupPage._tag === "Failure" &&
            dupPage.failure.status === 409 &&
            dupFolder._tag === "Failure" &&
            dupFolder.failure.message.includes("a folder") &&
            underFile._tag === "Failure" &&
            underFile.failure.status === 409 &&
            newFolder._tag === "Success" &&
            moveMissing._tag === "Failure" &&
            moveMissing.failure.status === 404 &&
            moveSelf._tag === "Success" &&
            moveSelf.success.op === "move" &&
            moveSelf.success.to === "about.html" &&
            moveIntoSelf._tag === "Failure" &&
            moveIndex._tag === "Failure" &&
            moveIndexFolder._tag === "Failure" &&
            delIndexFolder._tag === "Failure" &&
            delIndex._tag === "Failure" &&
            filesMap.has("site/index.html") &&
            delUnwait._tag === "Success" &&
            delMissing._tag === "Failure" &&
            delMissing.failure.status === 404 &&
            moveOk._tag === "Success" &&
            moveOk.success.op === "move" &&
            moveOk.success.to === "docs/team.html" &&
            moveFolder._tag === "Success" &&
            delOk._tag === "Success" &&
            unknownOp._tag === "Failure" &&
            unknownOp.failure instanceof TreeError &&
            storeFail._tag === "Failure" &&
            storeFail.failure.status === 500,
        });
        return;
      }
    }
  },
};

defineOracle<OpsScenario, OpsScenario, { ok: boolean }>({
  id: "workspace.operations",
  owns: ["document/api/operations.ts"],
  law: {
    id: "workspace.operations",
    statement:
      "runOperation and runTreeOp enforce permissions, schema validation, path normalization, glob safety, limits, version access, page APIs, and index-page/ancestor-folder protection across all operations.",
    authority: "document/api/operations.ts",
  },
  arbitrary: Arbitrary.schema(OpsScenarioSchema),
  histories: {
    fixedSeeds: [0],
    runs: 25,
    fixed: [
      { name: "read-text-and-offset-and-selector", history: { scenario: "read-text-and-offset-and-selector" } },
      { name: "read-glob-and-truncation", history: { scenario: "read-glob-and-truncation" } },
      { name: "read-version-and-viewer-refusal", history: { scenario: "read-version-and-viewer-refusal" } },
      { name: "read-image-limits-and-binary-fallback", history: { scenario: "read-image-limits-and-binary-fallback" } },
      { name: "edit-exact-and-changed-restore-variants", history: { scenario: "edit-exact-and-changed-restore-variants" } },
      { name: "edit-glob-mixed-selector-empty-and-nomatch", history: { scenario: "edit-glob-mixed-selector-empty-and-nomatch" } },
      { name: "write-text-base64-limits-and-kinds", history: { scenario: "write-text-base64-limits-and-kinds" } },
      { name: "grep-regex-literal-glob-and-100-cap", history: { scenario: "grep-regex-literal-glob-and-100-cap" } },
      { name: "document-api-textapi-and-missing-module", history: { scenario: "document-api-textapi-and-missing-module" } },
      { name: "diff-versions-context-and-path", history: { scenario: "diff-versions-context-and-path" } },
      { name: "open-page-and-unknown-and-validation", history: { scenario: "open-page-and-unknown-and-validation" } },
      { name: "tree-ops-all-paths-and-nested-index", history: { scenario: "tree-ops-all-paths-and-nested-index" } },
    ],
  },
  targets: [realOpsTarget],
  model: () => ({ ok: true }),
  check: (_p, trace, expected) =>
    differs("workspace.operations", "out", trace.find((o) => o.checkpoint === "out")?.value, expected) ?? pass,
});
