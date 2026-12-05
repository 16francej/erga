// Oracles for Document History & Versions (`document/history/versions.ts`, `document/history/history.ts`).
// Owned modules: document/history/versions.ts, document/history/history.ts.

import * as Effect from "effect/Effect";
import { Arbitrary, Schema } from "effect";
import { History, type Open as HistoryOpen } from "../../../document/history/history.ts";
import {
  cleanDescription,
  fallbackDescription,
  unifiedDiff,
  versionId,
  versionNumber,
  Versions,
} from "../../../document/history/versions.ts";
import type { DocumentDeps, DocumentDirectory, DocumentInfo, FileData } from "../../../document/life/document.ts";
import type { BlobRef } from "../../../document/store/blobs.ts";
import { kvOf, NoSuchDocument } from "../../../document/store/storage.ts";
import { MemoryBlobs, MemoryStorage } from "../../../tests/helpers/memory-store.ts";
import { defineOracle, differs, pass, violation, type OracleTarget } from "../index.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

// ============================================================================
// 1. Versions store & helpers (`document/history/versions.ts`)
// ============================================================================

const VersionsPlanSchema = Schema.Struct({
  text1: Schema.Literals(["<h1>One</h1>", "line1\nline2"]),
  text2: Schema.Literals(["<h1>Two</h1>", "line1\nline2\nline3"]),
  includeProto: Schema.Boolean,
  useBlobs: Schema.Boolean,
  descRaw: Schema.Literals(['"Tightened pricing intro."', "  One two three four five six seven eight nine  ", ""]),
});
type VersionsPlan = typeof VersionsPlanSchema.Type;

const realVersionsTarget: OracleTarget<VersionsPlan> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    const st = new MemoryStorage();
    const blobs = plan.useBlobs ? new MemoryBlobs() : undefined;
    let clock = 1_700_000_000_000;
    const vs = new Versions(kvOf(st), () => (clock += 1000), blobs);

    // Empty store checks: head == 0, latest == null, get(1) == null, describe(99) is a noop.
    const emptyHead = await Effect.runPromise(vs.head);
    const emptyLatest = await Effect.runPromise(vs.latest);
    const missingGet = await Effect.runPromise(vs.get(99));
    await Effect.runPromise(vs.describe(99, "Ghost"));
    const stillMissing = await Effect.runPromise(vs.get(99));

    // v1 with folders (duplicated to check dedup+sort) and optional __proto__ & BlobRef.
    const m1 = new Map<string, Uint8Array | BlobRef>([
      ["index.html", enc(plan.text1)],
      ["old.txt", enc("remove me")],
      ["same.txt", enc("unchanged")],
    ]);
    if (plan.includeProto) m1.set("__proto__", enc("proto-data"));
    let preBlobHash = "";
    if (blobs) {
      const preBytes = enc("pre-existing blob");
      const hashBuf = await crypto.subtle.digest("SHA-256", preBytes);
      preBlobHash = [...new Uint8Array(hashBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
      await blobs.put(preBlobHash, preBytes, preBytes.length);
      m1.set("ref.txt", { hash: preBlobHash, size: preBytes.length, at: clock });
    }

    const c1 = await Effect.runPromise(vs.cut(m1, "index.html", ["ada"], "First version", ["drafts", "drafts", "assets"]));
    // Identical cut returns null.
    const dedup = await Effect.runPromise(vs.cut(m1, "index.html", ["bo"], null, ["assets", "drafts"]));
    // Folder-only change DOES cut a version.
    const cFolder = await Effect.runPromise(vs.cut(m1, "index.html", ["ada"], "Folder change", ["assets"]));
    // Index-only change DOES cut a version.
    const cIndex = await Effect.runPromise(vs.cut(m1, "alt.html", ["ada"], "Index change", ["assets"]));

    // v4: changed text, added binary, added "toString" (Object.prototype key!), removed old.txt, long line (>300 chars).
    const longLine = "L".repeat(310);
    const m2 = new Map<string, Uint8Array>([
      ["index.html", enc(plan.text2 + "\n" + longLine)],
      ["same.txt", enc("unchanged")],
      ["bin.dat", new Uint8Array([0xff, 0x00, 0xfe])],
      ["toString", enc("new file named toString")],
    ]);
    if (plan.includeProto) m2.set("__proto__", enc("proto-data-2"));
    const c2 = await Effect.runPromise(vs.cut(m2, "index.html", ["bo", "ada", "bo"]));
    await Effect.runPromise(vs.describe(c2!.version.n, "Updated page"));

    // v5: binary changed + binary deleted in unifiedDiff / changes.
    const m3 = new Map<string, Uint8Array>([
      ["index.html", enc(plan.text2)],
      ["same.txt", enc("unchanged")],
      ["bin.dat", new Uint8Array([0xff, 0x01, 0xfe, 0xaa])],
      ["dir/sub.txt", enc("in folder")],
    ]);
    const c3 = await Effect.runPromise(vs.cut(m3, "index.html", ["cy"]));

    // Cold Versions instance sharing storage tests KV cache miss & KV read paths.
    const cold = new Versions(kvOf(st), () => (clock += 1000), blobs);
    const coldGet1 = await Effect.runPromise(cold.get(1));
    const coldGet2 = await Effect.runPromise(cold.get(c2!.version.n));
    const coldGetMissing = await Effect.runPromise(cold.get(999));
    const coldListedAll = await Effect.runPromise(cold.list());
    const listedNan = await Effect.runPromise(vs.list({ limit: Number.NaN }));
    const listedClampLo = await Effect.runPromise(vs.list({ limit: 0 }));
    const listedClampHi = await Effect.runPromise(vs.list({ limit: 500 }));
    const listedBefore = await Effect.runPromise(vs.list({ before: 3, limit: 2 }));

    // Simulate JSON-deserialized previous version (plain object with Object.prototype) to test Object.hasOwn in changes().
    const plainPrev = JSON.parse(JSON.stringify(c1!.version));
    const changes12 = await Effect.runPromise(vs.changes(plainPrev, c2!.version));
    const changesNullPrev = await Effect.runPromise(vs.changes(null, c2!.version));
    const changes23 = await Effect.runPromise(vs.changes(c2!.version, c3!.version));
    const changesTrunc = await Effect.runPromise(vs.changes(c1!.version, c2!.version, 50));

    // Blob / entries checks: binary vs text vs missing blob.
    const entries2 = await Effect.runPromise(cold.entries(c2!.version));
    const files2 = await Effect.runPromise(cold.files(c2!.version));
    const missingFile = await Effect.runPromise(cold.file(c1!.version, "no-such-file.txt"));
    const protoFileRead = plan.includeProto ? await Effect.runPromise(cold.file(c1!.version, "__proto__")) : null;
    const toStringOnV1 = await Effect.runPromise(cold.file(c1!.version, "toString"));

    // Entries with a missing blob in store is skipped cleanly; binary returns BlobRef when blobs present.
    let binEntryIsRef = true;
    let missingBlobSkipped = true;
    if (blobs) {
      const binVal = entries2.get("bin.dat");
      binEntryIsRef = !(binVal instanceof Uint8Array) && typeof binVal?.hash === "string" && binVal.size === 3;
      const ghostV = { ...c2!.version, files: { ...c2!.version.files, "ghost.txt": "0".repeat(64) } };
      const ghostEntries = await Effect.runPromise(cold.entries(ghostV));
      missingBlobSkipped = !ghostEntries.has("ghost.txt");
    }

    // unifiedDiff checks: changed/added/removed ranking, identical skipped, folder filter, binary changed/deleted, maxChars cut.
    const rawM1 = new Map<string, Uint8Array>([
      ["index.html", enc(plan.text1)],
      ["old.txt", enc("remove me")],
      ["same.txt", enc("unchanged")],
      ["dir/a.txt", enc("hello")],
    ]);
    const rawM2 = new Map<string, Uint8Array>([
      ["index.html", enc(plan.text2)],
      ["same.txt", enc("unchanged")],
      ["bin.dat", new Uint8Array([0xff, 0x00, 0xfe])],
      ["dir/a.txt", enc("hello world")],
      ["dir/b.txt", enc("new in dir")],
    ]);
    const udiff = unifiedDiff(rawM1, rawM2);
    const udiff23 = unifiedDiff(m2, m3);
    const udiffDir = unifiedDiff(rawM1, rawM2, { path: "./dir/" });
    const udiffFiltered = unifiedDiff(rawM1, rawM2, { path: "index.html", context: 1 });
    const udiffCutSingle = unifiedDiff(rawM1, rawM2, { maxChars: 20 });
    const udiffCutMulti = unifiedDiff(rawM1, rawM2, { maxChars: 160 });
    const udiffSame = unifiedDiff(rawM1, rawM1);

    const fbFirst = fallbackDescription({ added: [], removed: [], changed: [] }, true);
    const fbNone = fallbackDescription({ added: [], removed: [], changed: [] }, false);
    const fbOneAdded = fallbackDescription({ added: ["a.html"], removed: [], changed: [] });
    const fbTwoRemoved = fallbackDescription({ added: [], removed: ["a.html", "b.html"], changed: [] });
    const fbMany = fallbackDescription({ added: ["a", "b", "c"], removed: ["d"], changed: ["e", "f"] });
    const cleaned = cleanDescription(plan.descRaw);
    const cleanedSingle = cleanDescription("  'Single sentence.'  ");
    const badVerNums = [0, -1, 1.5, "0", "abc", null, {}, "v0", "100000000", 100_000_000].every((x) => versionNumber(x) === null);

    observe("out", {
      emptyStoreOk: emptyHead === 0 && emptyLatest === null && missingGet === null && stillMissing === null,
      v1Id: c1?.version.id === versionId(1) && JSON.stringify(c1?.version.folders) === JSON.stringify(["assets", "drafts"]),
      dedupNull: dedup === null,
      folderAndIndexCut:
        cFolder != null && cFolder.version.n === 2 && cIndex != null && cIndex.version.n === 3 && cIndex.version.index === "alt.html",
      v2AuthorsSorted: JSON.stringify(c2?.version.authors) === JSON.stringify(["ada", "bo"]),
      describedAndColdRead:
        coldGet1?.n === 1 && coldGet2?.description === "Updated page" && coldGetMissing === null && coldListedAll.total === 5,
      listBoundsOk:
        listedNan.versions.length === 5 &&
        listedNan.total === 5 &&
        listedClampLo.versions.length === 1 &&
        listedClampHi.versions.length === 5 &&
        listedBefore.versions.map((v) => v.n).join(",") === "2,1",
      protoAndOwnKeyOk:
        (!plan.includeProto || (Object.hasOwn(c1!.version.files, "__proto__") && dec(protoFileRead!) === "proto-data")) &&
        toStringOnV1 === null &&
        missingFile === null,
      changesOk:
        changes12.added.includes("bin.dat") &&
        changes12.added.includes("toString") &&
        changes12.removed.includes("old.txt") &&
        changes12.changed.includes("index.html") &&
        changes12.diff.includes("bin.dat: binary file added") &&
        changes12.diff.includes("toString (new file)") &&
        changes12.diff.includes("old.txt: deleted") &&
        changes12.diff.includes("+" + "L".repeat(299) + "…") &&
        changesNullPrev.diff.includes("toString (new file)") &&
        changes23.diff.includes("bin.dat: binary file changed") &&
        changesTrunc.diff.includes("(and more)"),
      nineDigitAgrees:
        badVerNums &&
        versionNumber(99_999_999) === 99_999_999 &&
        versionNumber("v99999999") === 99_999_999 &&
        versionNumber(" 42 ") === 42 &&
        versionId(42) === "v42",
      unifiedDiffOk:
        udiff.files.join(",") === "dir/a.txt,index.html,bin.dat,dir/b.txt,old.txt" &&
        udiff.diff.includes("Binary file bin.dat added (0 -> 3 bytes)") &&
        udiff.diff.includes("new file dir/b.txt") &&
        udiff.diff.includes("deleted file old.txt") &&
        udiff23.diff.includes("Binary file bin.dat changed (3 -> 4 bytes)") &&
        udiffDir.files.join(",") === "dir/a.txt,dir/b.txt" &&
        udiffFiltered.files.join(",") === "index.html" &&
        udiffCutSingle.diff.includes("diff is cut here") &&
        udiffCutMulti.diff.includes("[The diff stops here") &&
        udiffSame.files.length === 0 &&
        udiffSame.diff === "",
      fallbackValid:
        fbFirst === "First version" &&
        fbNone === "No changes" &&
        fbOneAdded === "Added a.html" &&
        fbTwoRemoved === "Removed a.html and b.html" &&
        fbMany === "Edited e and f, added a and 2 more files",
      cleanedValid:
        (plan.descRaw === "" ? cleaned === null : cleaned != null && cleaned.split(" ").length <= 8 && !cleaned.endsWith(".")) &&
        cleanedSingle === "Single sentence",
      entriesOk:
        entries2.size === m2.size &&
        files2.size === m2.size &&
        binEntryIsRef &&
        missingBlobSkipped &&
        (!blobs || dec((await Effect.runPromise(cold.file(c1!.version, "ref.txt")))!) === "pre-existing blob"),
    });
  },
};

defineOracle<VersionsPlan, VersionsPlan, Record<string, boolean>>({
  id: "room.history-versions",
  owns: ["document/history/versions.ts"],
  law: {
    id: "room.history-versions",
    statement:
      "Versions deduplicates identical cuts, cuts on folder/index changes, preserves '__proto__' and Object.prototype keys like 'toString' without leaking, clamps limits, reads cold KV/BlobStore entries, computes text/binary diffs with truncation and path filters, and cleans descriptions.",
    authority: "document/history/versions.ts",
  },
  arbitrary: Arbitrary.schema(VersionsPlanSchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 20,
    fixed: [
      {
        name: "kv-proto-9digit-nan",
        history: {
          text1: "<h1>One</h1>",
          text2: "<h1>Two</h1>",
          includeProto: true,
          useBlobs: false,
          descRaw: '"Tightened pricing intro."',
        },
      },
      {
        name: "blobs-mode",
        history: {
          text1: "line1\nline2",
          text2: "line1\nline2\nline3",
          includeProto: false,
          useBlobs: true,
          descRaw: "  One two three four five six seven eight nine  ",
        },
      },
    ],
  },
  targets: [realVersionsTarget],
  model: () => ({
    emptyStoreOk: true,
    v1Id: true,
    dedupNull: true,
    folderAndIndexCut: true,
    v2AuthorsSorted: true,
    describedAndColdRead: true,
    listBoundsOk: true,
    protoAndOwnKeyOk: true,
    changesOk: true,
    nineDigitAgrees: true,
    unifiedDiffOk: true,
    fallbackValid: true,
    cleanedValid: true,
    entriesOk: true,
  }),
  check: (_p, trace, expected) => {
    const got = trace.find((o) => o.checkpoint === "out")?.value;
    if (!got) return violation("room.history-versions", "out", "missing observation");
    return differs("room.history-versions", "out", got, expected) ?? pass;
  },
  calibrations: [
    {
      name: "catches-9digit-versionNumber-mismatch",
      law: "room.history-versions",
      history: "kv-proto-9digit-nan",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "out" ? { ...o, value: { ...(o.value as object), nineDigitAgrees: false } } : o)),
    },
  ],
  determinism: true,
});

// ============================================================================
// 2. History orchestration, cuts, timers, descriptions & restore (`document/history/history.ts`)
// ============================================================================

const RestorePlanSchema = Schema.Struct({
  mode: Schema.Literals([
    "folder-replaced-by-file",
    "file-replaced-by-folder",
    "single-file-restore",
    "single-file-refused-and-gone",
    "lifecycle-uncut-describe-and-missing-doc",
  ]),
});
type RestorePlan = typeof RestorePlanSchema.Type;

function makeHistoryHarness(opts: {
  fileMap: Map<string, Uint8Array>;
  folderSet: Set<string>;
  info: () => DocumentInfo | null;
  setInfo: (next: DocumentInfo | null) => void;
  opened: () => HistoryOpen | null;
  working?: () => boolean;
  refuseWrite?: boolean;
  goneOnWrite?: boolean;
  failUpdateInfo?: boolean;
}) {
  const storage = new MemoryStorage();
  const told: unknown[] = [];
  const counted: { login: string | null; counts: Record<string, number> }[] = [];
  const bgJobs: Promise<unknown>[] = [];
  const logs: string[] = [];
  let activities = 0;
  let updateInfoCalls = 0;

  const row = {
    id: "doc1",
    owner: "ada",
    title: "Doc",
    slug: "doc",
    titleSet: false,
    slugSet: false,
    created: 1,
    modified: null,
    expires: null,
  };
  const directory: DocumentDirectory = {
    get: async () => row,
    rename: async () => ({ doc: row }),
    add: async () => ({ doc: row }),
    edited: async () => ({ doc: row, renamed: false }),
    setPages: async () => {},
    setExpires: async () => {},
    keep: async () => {},
    remove: async () => {},
    decide: async () => "owner",
    permissions: async () => [{ login: "ada", role: "owner" }],
    activity: {
      add: async (login, counts) => {
        counted.push({ login, counts });
      },
    },
    config: { get: async () => null },
  };
  const deps: DocumentDeps = {
    storage,
    directory,
    tabs: { count: () => 0, closeAll: () => {} },
    sandbox: async () => null,
    descriptionKey: async () => "",
    sites: { forget: async () => {} },
    timing: { idleMs: 60_000, maxMs: 300_000 },
    background: (p) => {
      bgJobs.push(Promise.resolve(p));
    },
    log: (m) => logs.push(m),
  };

  const history = new History({
    deps,
    opened: opts.opened,
    room: async () => opts.opened(),
    info: async () => opts.info(),
    updateInfo: async (fn) => {
      updateInfoCalls++;
      if (opts.failUpdateInfo) throw new Error("storage-down");
      const next = fn(opts.info());
      opts.setInfo(next);
      return next;
    },
    activity: () => {
      activities++;
    },
    write: (put: Record<string, FileData>, remove: string[]) => {
      if (opts.goneOnWrite) return Effect.fail(new NoSuchDocument({ message: "gone" }));
      return Effect.sync(() => {
        const refused: { path: string; why: string }[] = [];
        const curOpened = opts.opened();
        for (const [p, data] of Object.entries(put)) {
          if (opts.refuseWrite) {
            refused.push({ path: p, why: "locked" });
            continue;
          }
          if (curOpened?.isFolder(p)) {
            refused.push({ path: p, why: "folder collision" });
            continue;
          }
          const parts = p.split("/");
          const parentFile = parts
            .slice(0, -1)
            .map((_, idx) => parts.slice(0, idx + 1).join("/"))
            .find((d) => opts.fileMap.has(d));
          if (parentFile) {
            refused.push({ path: p, why: `parent ${parentFile} is a file` });
            continue;
          }
          opts.fileMap.set(p, typeof data === "string" ? enc(data) : (data as Uint8Array));
        }
        for (const p of remove) opts.fileMap.delete(p);
        return { refused };
      });
    },
    working: opts.working ?? (() => false),
    tell: (m) => told.push(m),
  });

  return {
    history,
    storage,
    told,
    counted,
    logs,
    drainBg: async () => {
      while (bgJobs.length) await Promise.all(bgJobs.splice(0));
    },
    getActivities: () => activities,
    getUpdateInfoCalls: () => updateInfoCalls,
  };
}

const realHistoryRestoreTarget: OracleTarget<RestorePlan> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    const fileMap = new Map<string, Uint8Array>([["index.html", enc("<h1>Home</h1>")]]);
    const folderSet = new Set<string>();
    let info: DocumentInfo | null = { id: "doc1", owner: "ada", index: "index.html", created: 1 };
    let isOpened = true;
    let isWorking = false;
    let settledCount = 0;

    const openedObj: HistoryOpen = {
      current: async () => new Map(fileMap),
      entries: async () => new Map(fileMap),
      folders: () => [...folderSet].sort(),
      isFolder: (p) => folderSet.has(p) || [...fileMap.keys()].some((k) => k.startsWith(`${p}/`)),
      removeFolder: (p) =>
        Effect.sync(() => {
          folderSet.delete(p);
          for (const d of [...folderSet]) if (d.startsWith(`${p}/`)) folderSet.delete(d);
          for (const k of [...fileMap.keys()]) if (k.startsWith(`${p}/`)) fileMap.delete(k);
        }),
      makeFolder: (p) => Effect.sync(() => void folderSet.add(p)),
      settle: () =>
        Effect.sync(() => {
          settledCount++;
        }),
    };

    if (plan.mode === "lifecycle-uncut-describe-and-missing-doc") {
      const h = makeHistoryHarness({
        fileMap,
        folderSet,
        info: () => info,
        setInfo: (next) => (info = next),
        opened: () => (isOpened ? openedObj : null),
        working: () => isWorking,
      });

      // Missing doc when closed/null.
      isOpened = false;
      const noCut = await h.history.cutSoon("closed");
      const noState = await Effect.runPromise(h.history.versionsState());
      const noVer = await Effect.runPromise(h.history.version(1));
      const noFile = await Effect.runPromise(h.history.versionFile(1, "index.html"));
      const noCur = await Effect.runPromise(h.history.currentFiles());
      const noRestore = await Effect.runPromise(h.history.restore(1, { login: "ada" }));

      // Open doc: ready() auto-cuts v1 ("First version").
      isOpened = true;
      isWorking = true;
      const workingTrue = h.history.working();
      isWorking = false;
      const rdy = await h.history.ready();
      const v1 = await Effect.runPromise(h.history.version("v1"));
      const badVer = await Effect.runPromise(h.history.version("bad"));
      const badFile = await Effect.runPromise(h.history.versionFile("bad", "index.html"));
      const missingVFile = await Effect.runPromise(h.history.versionFile(99, "index.html"));

      // Edit burst: marks dirty & info.uncut=true, counts valid logins deduplicating ", via ...".
      fileMap.set("index.html", enc("<h1>Edited</h1>"));
      h.history.noteEdit("ada");
      h.history.noteEdit("ada, via their agent");
      h.history.noteEdit("bo, via a shared agent (x)");
      h.history.noteEdit("INVALID_USER!");
      await Promise.resolve();
      const dirtyBeforeCut = h.history.dirty;
      const uncutBeforeCut = info?.uncut === true;
      const statePending = await Effect.runPromise(h.history.versionsState());

      // Cut v2: settles, clears uncut, tells versions, counts edits for ada & bo only, runs background fallback describe!
      const v2 = await h.history.cutSoon("idle");
      await h.drainBg();
      const v2AfterBg = await Effect.runPromise(h.history.version(2));
      const uncutAfterCut = info?.uncut === undefined;
      const dirtyAfterCut = h.history.dirty;
      const pagedState = await Effect.runPromise(h.history.versionsState({ before: "v2", limit: 1 }));

      // No-op cut returns null and does not emit extra version.
      const noopCut = await h.history.cutSoon("noop");

      // noteEdit then reset clears dirty without cutting; forget clears cache & state.
      h.history.noteEdit("ada");
      h.history.reset();
      const dirtyAfterReset = h.history.dirty;
      h.history.forget();
      const v2AfterForget = await Effect.runPromise(h.history.version(2));

      // Missing info returns null from ready() & cutSoon().
      info = null;
      const nullInfoCut = await h.history.cutSoon("no-info");
      const nullInfoReady = await h.history.ready();

      const ok =
        noCut === null &&
        noState === null &&
        noVer === null &&
        noFile === null &&
        noCur === null &&
        !noRestore.ok &&
        noRestore.status === 404 &&
        workingTrue &&
        !h.history.working() &&
        rdy != null &&
        v1?.description === "First version" &&
        v1?.files.join(",") === "index.html" &&
        v1?.index === "index.html" &&
        badVer === null &&
        badFile === null &&
        missingVFile === null &&
        dirtyBeforeCut &&
        uncutBeforeCut &&
        statePending?.pending === true &&
        v2?.n === 2 &&
        settledCount >= 2 &&
        v2AfterBg?.description === "Edited index.html" &&
        uncutAfterCut &&
        !dirtyAfterCut &&
        pagedState?.versions.length === 1 &&
        pagedState.versions[0]!.n === 1 &&
        noopCut === null &&
        !dirtyAfterReset &&
        v2AfterForget?.n === 2 &&
        h.getActivities() >= 5 &&
        h.counted
          .map((c) => c.login)
          .sort()
          .join(",") === "ada,bo" &&
        h.counted.every((c) => c.counts.edit === 1) &&
        h.told.filter((m) => (m as { type?: string }).type === "versions").length >= 3 &&
        nullInfoCut === null &&
        nullInfoReady === null;

      observe("out", { ok });
      return;
    }

    if (plan.mode === "single-file-refused-and-gone") {
      fileMap.set("extra.html", enc("<p>v1</p>"));
      const h = makeHistoryHarness({
        fileMap,
        folderSet,
        info: () => info,
        setInfo: (next) => (info = next),
        opened: () => openedObj,
        refuseWrite: true,
        failUpdateInfo: true,
      });
      await h.history.cutSoon("first");
      fileMap.set("extra.html", enc("<p>v2</p>"));
      h.history.noteEdit("ada");
      await h.history.cutSoon("second");
      const refusedRes = await Effect.runPromise(h.history.restore(1, { login: "ada" }, "./extra.html"));
      const hGone = makeHistoryHarness({
        fileMap,
        folderSet,
        info: () => info,
        setInfo: (next) => (info = next),
        opened: () => openedObj,
        goneOnWrite: true,
      });
      await hGone.history.cutSoon("first");
      const goneRes = await Effect.runPromise(hGone.history.restore(1, { login: "ada" }, "/extra.html"));
      const goneFull = await Effect.runPromise(hGone.history.restore(1, { login: "ada" }));

      const ok =
        !refusedRes.ok &&
        refusedRes.status === 409 &&
        refusedRes.error.includes("locked") &&
        !goneRes.ok &&
        goneRes.status === 409 &&
        goneRes.error.includes("no such document") &&
        goneFull.ok &&
        hGone.logs.some((l) => l.includes("no such document")) &&
        h.logs.some((l) => l.includes("couldn't note the edits"));
      observe("out", { ok });
      return;
    }

    if (plan.mode === "folder-replaced-by-file") {
      fileMap.set("notes", enc("plain notes file"));
      folderSet.add("empty-v1");
    } else if (plan.mode === "file-replaced-by-folder") {
      folderSet.add("notes");
      folderSet.add("empty-dir");
      fileMap.set("notes/a.html", enc("<p>inside</p>"));
    } else {
      fileMap.set("extra.html", enc("<p>v1</p>"));
    }

    const h = makeHistoryHarness({
      fileMap,
      folderSet,
      info: () => info,
      setInfo: (next) => (info = next),
      opened: () => openedObj,
    });

    await h.history.cutSoon("first");

    if (plan.mode === "folder-replaced-by-file") {
      fileMap.delete("notes");
      folderSet.delete("empty-v1");
      folderSet.add("notes");
      folderSet.add("stale-empty");
      fileMap.set("notes/sub.html", enc("<p>sub</p>"));
      fileMap.set("drop.html", enc("<p>drop</p>"));
    } else if (plan.mode === "file-replaced-by-folder") {
      folderSet.delete("notes");
      folderSet.delete("empty-dir");
      fileMap.delete("notes/a.html");
      fileMap.set("notes", enc("now a file"));
      fileMap.set("empty-dir", enc("blocking empty dir"));
    } else {
      fileMap.set("extra.html", enc("<p>v2</p>"));
    }
    h.history.noteEdit("ada");
    await h.history.cutSoon("second");

    const missingVer = await Effect.runPromise(h.history.restore(99, { login: "ada" }));
    const missingPath = await Effect.runPromise(h.history.restore(1, { login: "ada" }, "nonexistent.html"));
    const v1Meta = await Effect.runPromise(h.history.version(1));
    const v1Index = await Effect.runPromise(h.history.versionFile(1, "index.html"));
    const curFiles = await Effect.runPromise(h.history.currentFiles());
    const res = await Effect.runPromise(
      h.history.restore(1, { login: "bo", via: "their agent" }, plan.mode === "single-file-restore" ? "/extra.html" : undefined)
    );
    const vState = await Effect.runPromise(h.history.versionsState());

    const ok =
      !missingVer.ok &&
      missingVer.status === 404 &&
      !missingPath.ok &&
      missingPath.status === 404 &&
      v1Meta?.n === 1 &&
      v1Index != null &&
      dec(v1Index) === "<h1>Home</h1>" &&
      curFiles?.index === "index.html" &&
      curFiles.files.has("index.html") &&
      vState != null &&
      vState.total >= 3 &&
      !vState.pending &&
      res.ok &&
      res.from === "v1" &&
      res.current.authors.join(",") === "bo, via their agent" &&
      (plan.mode === "folder-replaced-by-file"
        ? !openedObj.isFolder("notes") &&
          !openedObj.isFolder("stale-empty") &&
          openedObj.isFolder("empty-v1") &&
          !fileMap.has("drop.html") &&
          res.files.join(",") === "index.html,notes" &&
          res.current.description === "Restored version 1" &&
          dec(fileMap.get("notes") ?? new Uint8Array()) === "plain notes file"
        : plan.mode === "file-replaced-by-folder"
          ? openedObj.isFolder("notes") &&
            openedObj.isFolder("empty-dir") &&
            !fileMap.has("notes") &&
            !fileMap.has("empty-dir") &&
            res.files.join(",") === "index.html,notes/a.html" &&
            res.current.description === "Restored version 1" &&
            dec(fileMap.get("notes/a.html") ?? new Uint8Array()) === "<p>inside</p>"
          : res.files.join(",") === "extra.html" &&
            res.current.description === "Restored extra.html from version 1" &&
            dec(fileMap.get("extra.html") ?? new Uint8Array()) === "<p>v1</p>");

    observe("out", { ok });
  },
};

defineOracle<RestorePlan, RestorePlan, { ok: boolean }>({
  id: "room.history-restore",
  owns: ["document/history/history.ts"],
  law: {
    id: "room.history-restore",
    statement:
      "History orchestrates uncut flags, edit attribution counts, background fallback descriptions, pagination, reset/forget, missing-doc 404s, refused/gone 409s, and full or single-file restores across file/folder collisions and empty folders.",
    authority: "document/history/history.ts",
  },
  arbitrary: Arbitrary.schema(RestorePlanSchema),
  histories: {
    fixedSeeds: [0],
    runs: 8,
    fixed: [
      { name: "folder-replaced-by-file", history: { mode: "folder-replaced-by-file" } },
      { name: "file-replaced-by-folder", history: { mode: "file-replaced-by-folder" } },
      { name: "single-file-restore", history: { mode: "single-file-restore" } },
      { name: "single-file-refused-and-gone", history: { mode: "single-file-refused-and-gone" } },
      { name: "lifecycle-uncut-describe-and-missing-doc", history: { mode: "lifecycle-uncut-describe-and-missing-doc" } },
    ],
  },
  targets: [realHistoryRestoreTarget],
  model: () => ({ ok: true }),
  check: (_p, trace, expected) =>
    differs("room.history-restore", "out", trace.find((o) => o.checkpoint === "out")?.value, expected) ?? pass,
  calibrations: [
    {
      name: "catches-folder-file-collision-failure",
      law: "room.history-restore",
      history: "folder-replaced-by-file",
      corrupt: (trace) => trace.map((o) => (o.checkpoint === "out" ? { ...o, value: { ok: false } } : o)),
    },
  ],
  determinism: true,
});
