// Dual-target Erga Oracles for System 7 (Storage & Data): file/blob store & journal/state store.
import { Arbitrary, Effect, Schema } from "effect";
import {
  BLOB_HEADER,
  BLOB_SIZE_HEADER,
  blobPointer,
  byteRange,
  isBlobRef,
  isText,
  refOf,
  serveBlob,
  storeBlob,
} from "../../../document/store/blobs.ts";
import {
  fileStoreOf,
  FileStore,
  Journal,
  KEYS,
  kvOf,
  RefIndex,
  stateStoreOf,
  StateStore,
  TIME_STEP,
  TimeIndex,
} from "../../../document/store/storage.ts";
import { MemoryBlobs, MemoryStorage } from "../../../tests/helpers/memory-store.ts";
import { defineOracle, differs, pass } from "../index.ts";
import { makeToyStore, toyFileStep, toyJournalLoad, toyJournalStep, toyJournalWants, toyServeBlob } from "./toy.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

// ============================================================================
// Oracle 1: Document File, Blob & Range Serving Consistency
// ============================================================================

const PATHS = ["index.html", "a/x.txt", "a/b/y.png", "ab/z.txt", "notes.md"] as const;
const DIRS = ["a", "a/b", "ab"] as const;
const PAYLOADS = ["hello", "world-data", "0123456789abcdef", "img-bytes-1234", "x"] as const;

const FileOpSchema = Schema.Union([
  Schema.Struct({ t: Schema.Literal("writeText"), path: Schema.Literals(PATHS), data: Schema.Literals(PAYLOADS) }),
  Schema.Struct({ t: Schema.Literal("writeBytes"), path: Schema.Literals(PATHS), data: Schema.Literals(PAYLOADS) }),
  Schema.Struct({ t: Schema.Literal("copy"), from: Schema.Literals(PATHS), to: Schema.Literals(PATHS) }),
  Schema.Struct({ t: Schema.Literal("remove"), path: Schema.Literals(PATHS) }),
  Schema.Struct({ t: Schema.Literal("mkdir"), dir: Schema.Literals(DIRS) }),
  Schema.Struct({ t: Schema.Literal("rmdir"), dir: Schema.Literals(DIRS) }),
  Schema.Struct({ t: Schema.Literal("reload") }),
]);

const RangeProbeSchema = Schema.Struct({
  content: Schema.Literals(["abcdefghij", "xy", "0123456789"]),
  missing: Schema.Boolean,
  method: Schema.Literals(["GET", "HEAD"]),
  etagMode: Schema.Literals(["none", "match", "weak-match", "list-match", "mismatch"]),
  rangeKind: Schema.Literals(["none", "closed", "open", "suffix", "clamped", "oob", "inverted", "suffix-zero", "malformed", "multi"]),
  a: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 })),
  b: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 12 })),
});

const FileBlobHistorySchema = Schema.Struct({
  useBlobs: Schema.Boolean,
  ops: Schema.Array(FileOpSchema).check(Schema.isMaxLength(12)),
  ranges: Schema.Array(RangeProbeSchema).check(Schema.isMaxLength(5)),
});
type FileBlobHistory = typeof FileBlobHistorySchema.Type;

function makeRangeHeader(p: typeof RangeProbeSchema.Type, size: number): string | null {
  switch (p.rangeKind) {
    case "none":
      return null;
    case "closed": {
      const s = Math.min(p.a, size - 1);
      const e = Math.min(s + (p.b % Math.max(1, size - s)), size - 1);
      return `bytes=${s}-${e}`;
    }
    case "open":
      return `bytes=${Math.min(p.a, size - 1)}-`;
    case "suffix":
      return `bytes=-${(p.a % size) + 1}`;
    case "clamped":
      return `bytes=${Math.min(p.a, size - 1)}-${size + 50}`;
    case "oob":
      return `bytes=${size + p.a}-${size + p.a + 5}`;
    case "inverted": {
      const s = Math.min(Math.max(1, p.a), size - 1);
      return `bytes=${s}-${s - 1}`;
    }
    case "suffix-zero":
      return "bytes=-0";
    case "malformed":
      return "bytes=-";
    case "multi":
      return "bytes=0-0, 1-1";
  }
}

function buildIfNoneMatch(mode: (typeof RangeProbeSchema.Type)["etagMode"], hash: string): { header: string | null; matches: boolean } {
  switch (mode) {
    case "none":
      return { header: null, matches: false };
    case "match":
      return { header: `"${hash}"`, matches: true };
    case "weak-match":
      return { header: `W/"${hash}"`, matches: true };
    case "list-match":
      return { header: `"other", W/"${hash}"`, matches: true };
    case "mismatch":
      return { header: `"${"0".repeat(64)}"`, matches: false };
  }
}

interface FileBlobExpected {
  opSnapshots: {
    list: string[];
    folders: string[];
    files: Record<string, string | null>;
    copyOk?: boolean;
    touches: number;
    blobCount: number;
  }[];
  rangeResults: { status: number; body: string; contentRange: string | null; contentLength: number | null }[];
  textFlags: { htmlValid: boolean; pngValid: boolean; badUtf8: boolean };
}

function modelFileBlob(plan: FileBlobHistory): FileBlobExpected {
  const s = makeToyStore();
  const opSnapshots: FileBlobExpected["opSnapshots"] = [];
  for (const op of plan.ops) {
    let copyOk: boolean | undefined;
    if (op.t === "writeText") toyFileStep(s, { t: "write", path: op.path, data: op.data, asBlob: false });
    else if (op.t === "writeBytes") toyFileStep(s, { t: "write", path: op.path, data: op.data, asBlob: plan.useBlobs });
    else if (op.t === "copy") copyOk = toyFileStep(s, { t: "copy", from: op.from, to: op.to });
    else if (op.t === "remove") toyFileStep(s, { t: "remove", path: op.path });
    else if (op.t === "mkdir") toyFileStep(s, { t: "mkdir", path: op.dir });
    else if (op.t === "rmdir") toyFileStep(s, { t: "rmdir", path: op.dir });
    const files: Record<string, string | null> = {};
    for (const p of PATHS) files[p] = s.files.get(p)?.data ?? null;
    opSnapshots.push({
      list: [...s.files.keys()].sort(),
      folders: [...s.folders].sort(),
      files,
      ...(copyOk !== undefined ? { copyOk } : {}),
      touches: s.touches,
      blobCount: s.blobs.size,
    });
  }
  const rangeResults = plan.ranges.map((p) => {
    const hdr = makeRangeHeader(p, p.content.length);
    const etagMatch = p.etagMode === "match" || p.etagMode === "weak-match" || p.etagMode === "list-match";
    if (p.missing) {
      // blobPointer still carries size from header; range check runs before blobs.get()
      const r = toyServeBlob(p.content, p.method, etagMatch, hdr);
      if (r.status === 304 || r.status === 416) return r;
      return { status: 404, body: "Not found", contentRange: null, contentLength: null };
    }
    return toyServeBlob(p.content, p.method, etagMatch, hdr);
  });
  return { opSnapshots, rangeResults, textFlags: { htmlValid: true, pngValid: false, badUtf8: false } };
}

function fileBlobReaches(plan: FileBlobHistory): Set<string> {
  const r = new Set<string>();
  const s = makeToyStore();
  for (const op of plan.ops) {
    if (op.t === "writeText") {
      if (s.files.get(op.path)?.blob) r.add("text-over-blob");
      toyFileStep(s, { t: "write", path: op.path, data: op.data, asBlob: false });
    } else if (op.t === "writeBytes") {
      if (plan.useBlobs && s.files.has(op.path) && !s.files.get(op.path)!.blob) r.add("blob-over-text");
      toyFileStep(s, { t: "write", path: op.path, data: op.data, asBlob: plan.useBlobs });
    } else if (op.t === "copy") {
      if (!s.files.has(op.from)) r.add("copy-missing");
      toyFileStep(s, { t: "copy", from: op.from, to: op.to });
    } else if (op.t === "remove") {
      toyFileStep(s, { t: "remove", path: op.path });
    } else if (op.t === "mkdir") {
      toyFileStep(s, { t: "mkdir", path: op.dir });
    } else if (op.t === "rmdir") {
      const hadChild = [...s.files.keys()].some((p) => p.startsWith(`${op.dir}/`));
      const hadSibling = [...s.files.keys()].some((p) => p.startsWith(op.dir) && !p.startsWith(`${op.dir}/`));
      if (hadChild && hadSibling) r.add("folder-prefix-isolation");
      toyFileStep(s, { t: "rmdir", path: op.dir });
    } else if (op.t === "reload") {
      if (s.files.size > 0) r.add("reload-durable");
    }
  }
  let saw206 = false;
  let saw416 = false;
  for (const p of plan.ranges) {
    const etagMatch = p.etagMode === "match" || p.etagMode === "weak-match" || p.etagMode === "list-match";
    if (etagMatch) r.add("etag-304");
    const hdr = makeRangeHeader(p, p.content.length);
    const res = toyServeBlob(p.content, p.method, etagMatch, hdr);
    if (res.status === 206 && !p.missing) saw206 = true;
    if (res.status === 416) saw416 = true;
    if (p.missing && res.status !== 304 && res.status !== 416) r.add("blob-404");
  }
  if (saw206 && saw416) r.add("range-206-and-416");
  return r;
}

defineOracle<FileBlobHistory, FileBlobHistory, FileBlobExpected>({
  id: "data.file-blob-store",
  law: {
    id: "DATA.FILE_BLOB_CONSISTENCY",
    statement:
      "FileStore text/blob read-write-copy-remove-folder operations, RefIndex reloads, blob deduplication, and HTTP Range/ETag blob serving preserve exact byte consistency and prefix isolation.",
    authority: "document/store/storage.ts & document/store/blobs.ts",
  },
  arbitrary: Arbitrary.schema(FileBlobHistorySchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "text-blob-transitions-and-reload",
        enters: ["blob-over-text", "text-over-blob", "copy-missing", "reload-durable"],
        build: (base) => ({
          ...base,
          useBlobs: true,
          ops: [
            { t: "copy", from: "notes.md", to: "index.html" },
            { t: "writeText", path: "index.html", data: "hello" },
            { t: "writeBytes", path: "index.html", data: "img-bytes-1234" },
            { t: "copy", from: "index.html", to: "a/b/y.png" },
            { t: "writeText", path: "index.html", data: "world-data" },
            { t: "reload" },
            { t: "remove", path: "a/b/y.png" },
            { t: "remove", path: "a/b/y.png" },
          ],
        }),
      },
      {
        name: "folder-prefix-isolation",
        enters: ["folder-prefix-isolation"],
        build: (base) => ({
          ...base,
          useBlobs: true,
          ops: [
            { t: "mkdir", dir: "a/b" },
            { t: "mkdir", dir: "ab" },
            { t: "writeText", path: "a/x.txt", data: "hello" },
            { t: "writeBytes", path: "a/b/y.png", data: "img-bytes-1234" },
            { t: "writeText", path: "ab/z.txt", data: "world-data" },
            { t: "rmdir", dir: "a" },
            { t: "reload" },
          ],
        }),
      },
      {
        name: "blob-range-etag-and-404",
        enters: ["range-206-and-416", "etag-304", "blob-404"],
        build: (base) => ({
          ...base,
          useBlobs: true,
          ranges: [
            { content: "0123456789", missing: false, method: "GET", etagMode: "none", rangeKind: "closed", a: 2, b: 3 },
            { content: "0123456789", missing: false, method: "HEAD", etagMode: "none", rangeKind: "suffix", a: 3, b: 0 },
            { content: "0123456789", missing: false, method: "GET", etagMode: "none", rangeKind: "open", a: 7, b: 0 },
            { content: "0123456789", missing: false, method: "GET", etagMode: "none", rangeKind: "clamped", a: 8, b: 0 },
            { content: "0123456789", missing: false, method: "GET", etagMode: "none", rangeKind: "oob", a: 0, b: 0 },
            { content: "0123456789", missing: false, method: "GET", etagMode: "none", rangeKind: "inverted", a: 5, b: 0 },
            { content: "0123456789", missing: false, method: "GET", etagMode: "none", rangeKind: "suffix-zero", a: 0, b: 0 },
            { content: "0123456789", missing: false, method: "GET", etagMode: "list-match", rangeKind: "none", a: 0, b: 0 },
            { content: "0123456789", missing: false, method: "GET", etagMode: "mismatch", rangeKind: "malformed", a: 0, b: 0 },
            { content: "0123456789", missing: true, method: "GET", etagMode: "none", rangeKind: "none", a: 0, b: 0 },
          ],
        }),
      },
    ],
  },
  states: [
    "text-over-blob",
    "blob-over-text",
    "folder-prefix-isolation",
    "copy-missing",
    "range-206-and-416",
    "etag-304",
    "blob-404",
    "reload-durable",
  ],
  reached: (plan) => fileBlobReaches(plan),
  model: (plan) => modelFileBlob(plan),
  targets: [
    {
      name: "real",
      kind: "real",
      async drive(plan, observe) {
        const storage = new MemoryStorage();
        const blobs = plan.useBlobs ? new MemoryBlobs() : undefined;
        let touches = 0;
        const makeFs = () => fileStoreOf(storage, { touch: async () => void touches++ }, blobs ? { blobs } : {});
        let fs = makeFs();

        for (let i = 0; i < plan.ops.length; i++) {
          const op = plan.ops[i]!;
          let copyOk: boolean | undefined;
          if (op.t === "writeText") {
            await Effect.runPromise(fs.write(op.path, op.data));
          } else if (op.t === "writeBytes") {
            await Effect.runPromise(fs.writeBytes!(op.path, enc.encode(op.data)));
            if (blobs) {
              const ref = await Effect.runPromise(fs.ref!(op.path));
              if (!ref || !isBlobRef(ref) || ref.size !== enc.encode(op.data).length) {
                throw new Error(`expected valid BlobRef after writeBytes on ${op.path}`);
              }
            }
          } else if (op.t === "copy") {
            copyOk = await Effect.runPromise(fs.copy!(op.from, op.to));
          } else if (op.t === "remove") {
            await Effect.runPromise(fs.remove!(op.path));
          } else if (op.t === "mkdir") {
            await Effect.runPromise(fs.mkdir!(op.dir));
          } else if (op.t === "rmdir") {
            await Effect.runPromise(fs.rmdir!(op.dir));
          } else if (op.t === "reload") {
            fs = makeFs();
          }

          const list = (await Effect.runPromise(fs.list)).sort();
          const folders = (await Effect.runPromise(fs.folders!)).sort();
          const stats = await Effect.runPromise(fs.stats!);
          const files: Record<string, string | null> = {};
          for (const p of PATHS) {
            const bytes = await Effect.runPromise(fs.read(p));
            files[p] = bytes ? dec.decode(bytes) : null;
            if (blobs) {
              const ref = await Effect.runPromise(fs.ref!(p));
              if (ref && stats.get(p)?.hash !== ref.hash) {
                throw new Error(`stats hash mismatch for blob ${p}`);
              }
            }
          }
          observe(`op:${i}`, {
            list,
            folders,
            files,
            ...(copyOk !== undefined ? { copyOk } : {}),
            touches,
            blobCount: blobs ? blobs.data.size : 0,
          });
        }

        // Also verify non-pointer responses return null from serveBlob and putBlob works directly.
        const nonPtr = await Effect.runPromise(serveBlob(new Response("plain"), new Request("https://erga.test/x"), new MemoryBlobs()));
        if (nonPtr !== null) throw new Error("expected serveBlob to return null for non-pointer response");

        for (let i = 0; i < plan.ranges.length; i++) {
          const p = plan.ranges[i]!;
          const serveStore = new MemoryBlobs();
          const bytes = enc.encode(p.content);
          const ref = p.missing
            ? await Effect.runPromise(refOf(bytes, 1_000))
            : await Effect.runPromise(storeBlob(serveStore, bytes, 1_000));
          // Verify storeBlob deduplication skips redundant put() on second call
          if (!p.missing) {
            let extraPuts = 0;
            const countingBlobs = {
              head: (h: string) => serveStore.head(h),
              get: (h: string, r?: { start: number; end: number }) => serveStore.get(h, r),
              bytes: (h: string) => serveStore.bytes(h),
              put: async (h: string, d: Uint8Array | ReadableStream<Uint8Array>, sz: number) => {
                extraPuts++;
                return serveStore.put(h, d, sz);
              },
            };
            const ref2 = await Effect.runPromise(storeBlob(countingBlobs, bytes, 2_000));
            if (ref2.hash !== ref.hash || extraPuts !== 0) {
              throw new Error("storeBlob failed to skip redundant put for existing blob");
            }
          }
          const ptr = blobPointer(ref, "application/octet-stream", { "X-Keep": "yes" });
          if (ptr.headers.get(BLOB_HEADER) !== ref.hash || ptr.headers.get(BLOB_SIZE_HEADER) !== String(bytes.length)) {
            throw new Error("blobPointer missing headers");
          }
          const reqHeaders = new Headers();
          const inm = buildIfNoneMatch(p.etagMode, ref.hash);
          if (inm.header) reqHeaders.set("If-None-Match", inm.header);
          const rangeHdr = makeRangeHeader(p, bytes.length);
          if (rangeHdr) reqHeaders.set("Range", rangeHdr);
          const req = new Request("https://erga.test/blob", { method: p.method, headers: reqHeaders });
          // Exercise both missing-key in MemoryBlobs and blobs=null path
          const res = await Effect.runPromise(serveBlob(ptr, req, p.missing && i % 2 === 1 ? null : serveStore));
          if (!res) throw new Error("serveBlob unexpectedly returned null");
          if (res.status !== 404 && res.headers.get("X-Keep") !== "yes") {
            throw new Error("serveBlob dropped custom header");
          }
          if (res.headers.has(BLOB_HEADER) || res.headers.has(BLOB_SIZE_HEADER)) {
            throw new Error("serveBlob leaked internal blob headers");
          }
          if (res.status === 200) {
            const st = res.headers.get("Server-Timing") ?? "";
            if (!st.includes(`bytes 0-${Math.max(0, bytes.length - 1)}/${bytes.length}`)) {
              throw new Error(`unexpected 200 Server-Timing: ${st}`);
            }
          }
          const body = await res.text();
          const cl = res.headers.get("Content-Length");
          observe(`range:${i}`, {
            status: res.status,
            body,
            contentRange: res.headers.get("Content-Range"),
            contentLength: cl !== null ? Number(cl) : null,
          });
        }

        // Verify byteRange + isText edge invariants + storage edge invariants
        const badUtf8 = new Uint8Array([0xff, 0xfe]);
        observe("textFlags", {
          htmlValid: isText("index.html", enc.encode("<p>ok</p>")),
          pngValid: isText("pic.png", enc.encode("not-text")),
          badUtf8: isText("index.html", badUtf8),
        });
        if (byteRange("items=0-5", 10) !== null) throw new Error("byteRange accepted non-bytes unit");

        // On constructed blob-range run, verify TEXT_MAX exact boundary + mkdir/remove/stats edge invariants
        if (plan.ranges.length >= 10) {
          if (!isText("max.html", new Uint8Array(2_000_000)) || isText("over.html", new Uint8Array(2_000_001))) {
            throw new Error("isText TEXT_MAX boundary failed");
          }
          const edgeStorage = new MemoryStorage();
          const edgeBlobs = new MemoryBlobs();
          const edgeTimes = new TimeIndex(edgeStorage);
          const edgeFs = fileStoreOf(edgeStorage, { touch: async () => {} }, { blobs: edgeBlobs, times: edgeTimes });
          await Effect.runPromise(edgeFs.mkdir!("dir/sub"));
          if ((await edgeStorage.get(KEYS.dir + "dir/sub")) !== true) throw new Error("mkdir must store true marker");
          await edgeStorage.put(KEYS.at + "t.txt", 123_456);
          await edgeStorage.put(KEYS.file + "t.txt", enc.encode("hi"));
          await edgeStorage.put(KEYS.ref + "corrupt.bin", { bad: true });
          const edgeStats = await Effect.runPromise(edgeFs.stats!);
          if (edgeStats.has("corrupt.bin")) throw new Error("stats must ignore invalid BlobRef");
          if (edgeStats.get("t.txt")?.at !== 123_456) throw new Error("stats must preserve TimeIndex timestamp");
          await Effect.runPromise(edgeFs.remove!("t.txt"));
          if ((await edgeStorage.get(KEYS.at + "t.txt")) !== undefined) throw new Error("remove must delete KEYS.at entry");
        }
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive(plan, observe) {
        const exp = modelFileBlob(plan);
        for (let i = 0; i < exp.opSnapshots.length; i++) observe(`op:${i}`, exp.opSnapshots[i]);
        for (let i = 0; i < exp.rangeResults.length; i++) observe(`range:${i}`, exp.rangeResults[i]);
        observe("textFlags", exp.textFlags);
      },
    },
  ],
  check(_plan, trace, expected) {
    const byKey = new Map(trace.map((o) => [o.checkpoint, o.value]));
    for (let i = 0; i < expected.opSnapshots.length; i++) {
      const v = differs("DATA.FILE_BLOB_CONSISTENCY", `op:${i}`, byKey.get(`op:${i}`), expected.opSnapshots[i]);
      if (v) return v;
    }
    for (let i = 0; i < expected.rangeResults.length; i++) {
      const v = differs("DATA.FILE_BLOB_CONSISTENCY", `range:${i}`, byKey.get(`range:${i}`), expected.rangeResults[i]);
      if (v) return v;
    }
    return differs("DATA.FILE_BLOB_CONSISTENCY", "textFlags", byKey.get("textFlags"), expected.textFlags) ?? pass;
  },
  differential: { against: ["real", "toy"] },
  calibrations: [
    {
      name: "rejects-corrupted-read-bytes",
      law: "DATA.FILE_BLOB_CONSISTENCY",
      history: "text-blob-transitions-and-reload",
      corrupt(trace) {
        return trace.map((o) =>
          o.checkpoint === "op:4" && typeof o.value === "object" && o.value !== null
            ? {
                ...o,
                value: {
                  ...(o.value as { files: Record<string, string | null> }),
                  files: { ...(o.value as { files: Record<string, string | null> }).files, "index.html": "CORRUPTED" },
                },
              }
            : o
        );
      },
    },
    {
      name: "rejects-corrupted-range-status",
      law: "DATA.FILE_BLOB_CONSISTENCY",
      history: "blob-range-etag-and-404",
      corrupt(trace) {
        return trace.map((o) =>
          o.checkpoint === "range:0" && typeof o.value === "object" && o.value !== null
            ? { ...o, value: { ...(o.value as Record<string, unknown>), status: 200 } }
            : o
        );
      },
    },
  ],
  determinism: true,
});

// ============================================================================
// Oracle 2: Journal Durability, Compaction Thresholds & StateStore Layer
// ============================================================================

const UPDATES = ["u1", "u2-data", "u3-longer-payload", "u4"] as const;
const UNWRITTEN_SETS = [[], ["a.html"], ["b.css", "a.html"], ["c.js"]] as const;

const JournalOpSchema = Schema.Union([
  Schema.Struct({
    t: Schema.Literal("commit"),
    update: Schema.NullOr(Schema.Literals(UPDATES)),
    unwritten: Schema.Literals([0, 1, 2, 3]),
  }),
  Schema.Struct({ t: Schema.Literal("wants"), when: Schema.Literals(["log", "cut", "always"]) }),
  Schema.Struct({ t: Schema.Literal("compact"), state: Schema.Literals(["snap-a", "snap-bbbbbbbb", "snap-c"]) }),
  Schema.Struct({ t: Schema.Literal("reload") }),
  Schema.Struct({ t: Schema.Literal("injectStale") }),
]);

const JournalHistorySchema = Schema.Struct({
  logEntries: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 4 })),
  logBytes: Schema.Int.check(Schema.isBetween({ minimum: 6, maximum: 20 })),
  cutEntries: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })),
  cutBytes: Schema.Int.check(Schema.isBetween({ minimum: 3, maximum: 12 })),
  reconcile: Schema.Boolean,
  ops: Schema.Array(JournalOpSchema).check(Schema.isMaxLength(10)),
});
type JournalHistory = typeof JournalHistorySchema.Type;

interface JournalExpected {
  results: unknown[];
  stateStoreCheck: {
    lazyFiles: boolean;
    loaded: boolean;
    noneCompact: boolean;
    kvMatch: boolean;
    timeThrottle: [boolean, boolean, boolean];
  };
}

function modelJournal(plan: JournalHistory): JournalExpected {
  const s = makeToyStore();
  const lim = { logEntries: plan.logEntries, logBytes: plan.logBytes, cutEntries: plan.cutEntries, cutBytes: plan.cutBytes };
  const results: unknown[] = [];
  for (const op of plan.ops) {
    if (op.t === "commit") {
      toyJournalStep(s, "commit", op.update, UNWRITTEN_SETS[op.unwritten]!);
      results.push({ entries: s.log.length, logBytes: s.log.reduce((n, u) => n + u.length, 0), snapshotBytes: s.snap?.length ?? 0 });
    } else if (op.t === "wants") {
      results.push({ wants: toyJournalWants(s, op.when, lim) });
    } else if (op.t === "compact") {
      toyJournalStep(s, "compact", op.state);
      results.push({ entries: 0, logBytes: 0, snapshotBytes: op.state.length });
    } else if (op.t === "reload") {
      results.push({ loaded: toyJournalLoad(s) });
    } else if (op.t === "injectStale") {
      // Injects an unparseable key and an old log entry <= head.through; load() skips both and marks them stale.
      results.push({ loaded: toyJournalLoad(s) });
    }
  }
  return {
    results,
    stateStoreCheck: {
      lazyFiles: !plan.reconcile,
      loaded: true,
      noneCompact: false,
      kvMatch: true,
      timeThrottle: [true, false, true],
    },
  };
}

function journalReaches(plan: JournalHistory): Set<string> {
  const r = new Set<string>();
  const s = makeToyStore();
  const lim = { logEntries: plan.logEntries, logBytes: plan.logBytes, cutEntries: plan.cutEntries, cutBytes: plan.cutBytes };
  let committed = false;
  let compacted = false;
  if (!plan.reconcile) r.add("state-store-lazy");
  r.add("state-store-none");
  for (const op of plan.ops) {
    if (op.t === "commit") {
      if (op.update !== null) committed = true;
      toyJournalStep(s, "commit", op.update, UNWRITTEN_SETS[op.unwritten]!);
    } else if (op.t === "wants") {
      const w = toyJournalWants(s, op.when, lim);
      if (op.when === "log" && w) r.add("wants-log");
      if (op.when === "cut" && w) r.add("wants-cut");
    } else if (op.t === "compact") {
      toyJournalStep(s, "compact", op.state);
      compacted = true;
    } else if (op.t === "reload") {
      const loaded = toyJournalLoad(s);
      if (loaded === null) r.add("empty-load");
      if (loaded !== null && committed) r.add("commit-and-reload");
      if (loaded !== null && compacted) r.add("compact-and-reload");
    } else if (op.t === "injectStale") {
      r.add("stale-cleanup");
    }
  }
  return r;
}

defineOracle<JournalHistory, JournalHistory, JournalExpected>({
  id: "data.journal-state-store",
  law: {
    id: "DATA.JOURNAL_DURABILITY",
    statement:
      "Journal commit/reload/compaction preserves exact ordered update history and unwritten sets, respects log/cut thresholds, skips stale/malformed keys, and integrates cleanly with StateStore and TimeIndex.",
    authority: "document/store/storage.ts",
  },
  arbitrary: Arbitrary.schema(JournalHistorySchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    constructed: [
      {
        name: "empty-commit-wants-compact-reload",
        enters: ["empty-load", "commit-and-reload", "wants-log", "wants-cut", "compact-and-reload", "state-store-lazy", "state-store-none"],
        build: () => ({
          logEntries: 2,
          logBytes: 10,
          cutEntries: 1,
          cutBytes: 4,
          reconcile: false,
          ops: [
            { t: "reload" },
            { t: "wants", when: "log" },
            { t: "wants", when: "cut" },
            { t: "wants", when: "always" },
            { t: "commit", update: "u1", unwritten: 2 },
            { t: "wants", when: "cut" },
            { t: "reload" },
            { t: "commit", update: "u3-longer-payload", unwritten: 0 },
            { t: "wants", when: "log" },
            { t: "compact", state: "snap-bbbbbbbb" },
            { t: "reload" },
          ],
        }),
      },
      {
        name: "stale-keys-skipped-and-cleaned",
        enters: ["stale-cleanup"],
        build: () => ({
          logEntries: 3,
          logBytes: 15,
          cutEntries: 2,
          cutBytes: 8,
          reconcile: true,
          ops: [
            { t: "commit", update: "u1", unwritten: 1 },
            { t: "compact", state: "snap-a" },
            { t: "injectStale" },
            { t: "commit", update: "u2-data", unwritten: 0 },
            { t: "reload" },
          ],
        }),
      },
    ],
  },
  states: [
    "empty-load",
    "commit-and-reload",
    "wants-log",
    "wants-cut",
    "compact-and-reload",
    "stale-cleanup",
    "state-store-lazy",
    "state-store-none",
  ],
  reached: (plan) => journalReaches(plan),
  model: (plan) => modelJournal(plan),
  targets: [
    {
      name: "real",
      kind: "real",
      async drive(plan, observe) {
        const storage = new MemoryStorage();
        const lim = { logEntries: plan.logEntries, logBytes: plan.logBytes, cutEntries: plan.cutEntries, cutBytes: plan.cutBytes };
        let j = new Journal(storage, lim);

        for (let i = 0; i < plan.ops.length; i++) {
          const op = plan.ops[i]!;
          if (op.t === "commit") {
            await j.commit({
              update: op.update !== null ? enc.encode(op.update) : null,
              files: {},
              remove: [],
              unwritten: [...UNWRITTEN_SETS[op.unwritten]!],
            });
            observe(`step:${i}`, j.size);
          } else if (op.t === "wants") {
            observe(`step:${i}`, { wants: j.wants(op.when) });
          } else if (op.t === "compact") {
            await j.compact(enc.encode(op.state));
            observe(`step:${i}`, j.size);
          } else if (op.t === "reload") {
            j = new Journal(storage, lim);
            const loaded = await j.load();
            observe(`step:${i}`, {
              loaded: loaded ? { updates: loaded.updates.map((u) => dec.decode(u)), unwritten: [...loaded.unwritten].sort() } : null,
            });
          } else if (op.t === "injectStale") {
            // Only inject malformed/partial/already-compacted keys when journal is non-empty so empty-load semantics remain intact.
            const hasRoom = (await storage.list({ prefix: KEYS.room })).size > 0;
            if (hasRoom) {
              const head = (await storage.get<{ gen: number; parts: number; through: number }>("room/head")) ?? {
                gen: 0,
                parts: 0,
                through: 0,
              };
              await storage.put("room/u/bad-key", enc.encode("junk"));
              await storage.put("room/u/000000000099/0000-0002", enc.encode("partial"));
              if (head.gen > 0) {
                await storage.put(`room/s/${String(head.gen).padStart(12, "0")}/0000-0002`, enc.encode("wrong-count"));
                await storage.put(`room/s/${String(head.gen - 1).padStart(12, "0")}/0000-0001`, enc.encode("old-gen"));
              }
              if (head.through > 0) {
                await storage.put(`room/u/${String(head.through).padStart(12, "0")}/0000-0001`, enc.encode("already-in-snap"));
              }
            }
            j = new Journal(storage, lim);
            const loaded = await j.load();
            observe(`step:${i}`, {
              loaded: loaded ? { updates: loaded.updates.map((u) => dec.decode(u)), unwritten: [...loaded.unwritten].sort() } : null,
            });
          }
        }

        // Exercise stateStoreOf, StateStore.none, kvOf, TimeIndex, multi-part concat, missing snapshot & exact wants boundaries.
        const stStorage = new MemoryStorage();
        const stBlobs = new MemoryBlobs();
        const refs = new RefIndex(stStorage);
        const times = new TimeIndex(stStorage);
        let editedCalls = 0;
        const st = stateStoreOf(stStorage, {
          reconcile: plan.reconcile,
          edited: async () => void editedCalls++,
          blobs: stBlobs,
          refs,
          times,
        });
        // Seed a blob ref at index.html and dead.bin so commit exercises dropping refs on text overwrite & removal.
        const seedRef = await Effect.runPromise(storeBlob(stBlobs, enc.encode("old-blob"), 1_000));
        await stStorage.put(KEYS.ref + "index.html", seedRef);
        await stStorage.put(KEYS.ref + "dead.bin", seedRef);
        await stStorage.put(KEYS.at + "dead.bin", 500_000);
        await Effect.runPromise(
          st.commit({ update: enc.encode("s1"), write: [["index.html", "<h1>hi</h1>"]], remove: ["dead.bin"], unwritten: ["index.html"] })
        );
        if ((await stStorage.get(KEYS.ref + "index.html")) !== undefined) throw new Error("stateStoreOf must drop overwritten blob ref");
        if ((await stStorage.get(KEYS.ref + "dead.bin")) !== undefined) throw new Error("stateStoreOf must drop removed blob ref");
        if ((await stStorage.get(KEYS.at + "dead.bin")) !== undefined) throw new Error("stateStoreOf must drop removed KEYS.at");
        if ((await stStorage.get(KEYS.at + "index.html")) === undefined) throw new Error("stateStoreOf must write KEYS.at on first write");
        // Clear unwritten back to [] and verify KEYS.unwritten is deleted from storage
        await Effect.runPromise(st.commit({ update: enc.encode("s2"), write: [], remove: ["index.html"], unwritten: [] }));
        if ((await stStorage.get(KEYS.unwritten)) !== undefined) throw new Error("Journal must delete KEYS.unwritten when emptied");
        if ((await stStorage.get(KEYS.at + "index.html")) !== undefined) throw new Error("stateStoreOf must delete KEYS.at on remove");
        // Check compact returns strict boolean false when journal.wants("log") is false
        if ((await Effect.runPromise(st.compact(() => enc.encode("nope"), "log"))) !== false) {
          throw new Error("stateStoreOf.compact must return false when wants=false");
        }
        const compacted = await Effect.runPromise(st.compact(() => enc.encode("snap"), "always"));
        const stLoaded = await Effect.runPromise(st.load);
        if (!compacted || !stLoaded || stLoaded.reconcile !== plan.reconcile || editedCalls !== 2) {
          throw new Error("stateStoreOf invariant failed");
        }

        // StateStore.none layer (verify write + remove + lazyFiles + compact)
        const noneStorage = new MemoryStorage();
        const fsService = fileStoreOf(noneStorage, { touch: async () => {} });
        await Effect.runPromise(fsService.write("b.txt", "gone"));
        const noneRes = await Effect.runPromise(
          Effect.gen(function* () {
            const ss = yield* StateStore;
            const l = yield* ss.load;
            yield* ss.commit({ update: null, write: [["a.txt", "ok"]], remove: ["b.txt"], unwritten: [] });
            const c = yield* ss.compact(() => enc.encode("x"), "always");
            return { l, c, lazy: ss.lazyFiles };
          }).pipe(Effect.provide(StateStore.none), Effect.provideService(FileStore, fsService))
        );
        if (noneRes.l !== null || noneRes.lazy !== false) throw new Error("StateStore.none load/lazyFiles invariant failed");
        if ((await Effect.runPromise(fsService.read("b.txt"))) !== null) throw new Error("StateStore.none failed to remove b.txt");

        // kvOf single & batch get
        const kv = kvOf(noneStorage);
        await kv.put({ "k/1": "v1", "k/2": "v2" });
        const kvOne = await kv.get<string>("k/1");
        const kvMany = await kv.get<string>(["k/1", "k/2"]);
        const kvMatch = kvOne === "v1" && kvMany.get("k/2") === "v2";

        // TimeIndex step throttling + drop return boolean
        const ti = new TimeIndex(new MemoryStorage());
        const t1 = await ti.written("p.html", TIME_STEP * 2);
        const t2 = await ti.written("p.html", TIME_STEP * 2 + 100);
        const t3 = await ti.written("p.html", TIME_STEP * 3);
        if (!(await ti.drop("p.html")) || (await ti.drop("p.html"))) throw new Error("TimeIndex.drop return value failed");

        // Multi-part snapshot concat, missing snapshot part error, ordered multi-entry reload, and exact wants boundaries
        if (plan.ops.length >= 10) {
          const mp = new MemoryStorage();
          await mp.put("room/head", { gen: 1, parts: 2, through: 1, bytes: 6 });
          await mp.put("room/s/000000000001/0000-0002", enc.encode("abc"));
          await mp.put("room/s/000000000001/0001-0002", enc.encode("def"));
          await mp.put("room/u/000000000003/0000-0001", enc.encode("third"));
          await mp.put("room/u/000000000002/0000-0001", enc.encode("second"));
          const mpLoaded = await new Journal(mp).load();
          if (!mpLoaded || mpLoaded.updates.map((u) => dec.decode(u)).join(",") !== "abcdef,second,third") {
            throw new Error("multi-part snapshot concat or log ordering failed");
          }
          await mp.delete("room/s/000000000001/0001-0002");
          let threwMissing = false;
          try {
            await new Journal(mp).load();
          } catch {
            threwMissing = true;
          }
          if (!threwMissing) throw new Error("expected missing snapshot part to throw");

          // Exact boundary checks for Journal.wants (`!n`, `n >= logEntries`, `bytes >= logBytes`, `bytes >= cutBytes`)
          const bStore = new MemoryStorage();
          const bJ = new Journal(bStore, { logEntries: 2, logBytes: 5, cutEntries: 3, cutBytes: 4 });
          const zeroLimJ = new Journal(new MemoryStorage(), { logEntries: 1, logBytes: 0, cutEntries: 1, cutBytes: 0 });
          if (zeroLimJ.wants("log") || zeroLimJ.wants("cut")) throw new Error("empty journal must never want log/cut compaction");
          await bJ.commit({ update: enc.encode("1234"), files: {}, remove: [], unwritten: [] });
          if (bJ.wants("log") || !bJ.wants("cut")) throw new Error("exact cutBytes boundary failed");
          await bJ.commit({ update: enc.encode("5"), files: {}, remove: [], unwritten: [] });
          if (!bJ.wants("log")) throw new Error("exact logEntries/logBytes boundary failed");
          const bJ2 = new Journal(new MemoryStorage(), { logEntries: 2, logBytes: 100, cutEntries: 5, cutBytes: 100 });
          await bJ2.commit({ update: enc.encode("a"), files: {}, remove: [], unwritten: [] });
          await bJ2.commit({ update: enc.encode("b"), files: {}, remove: [], unwritten: [] });
          if (!bJ2.wants("log")) throw new Error("exact n === logEntries boundary failed");
          const bJ3 = new Journal(new MemoryStorage(), { logEntries: 10, logBytes: 5, cutEntries: 10, cutBytes: 100 });
          await bJ3.commit({ update: enc.encode("12345"), files: {}, remove: [], unwritten: [] });
          if (!bJ3.wants("log")) throw new Error("exact bytes === logBytes boundary failed");

          // Exact OBJECT_MAX boundary in stateStoreOf: === OBJECT_MAX stays inline, > OBJECT_MAX spills to blob store
          const bigStorage = new MemoryStorage();
          const bigBlobs = new MemoryBlobs();
          const bigSt = stateStoreOf(bigStorage, { blobs: bigBlobs });
          await Effect.runPromise(
            bigSt.commit({
              update: null,
              write: [
                ["at-max.txt", "a".repeat(2_000_000)],
                ["over-max.txt", "b".repeat(2_000_001)],
              ],
              remove: [],
              unwritten: [],
            })
          );
          if (
            (await bigStorage.get(KEYS.file + "at-max.txt")) === undefined ||
            (await bigStorage.get(KEYS.ref + "at-max.txt")) !== undefined
          ) {
            throw new Error("OBJECT_MAX text must stay inline in KEYS.file");
          }
          if ((await bigStorage.get(KEYS.ref + "over-max.txt")) === undefined || bigBlobs.data.size !== 1) {
            throw new Error("text > OBJECT_MAX must spill to blob store");
          }
        }

        observe("stateStoreCheck", {
          lazyFiles: st.lazyFiles,
          loaded: stLoaded.updates.length === 1 && dec.decode(stLoaded.updates[0]!) === "snap",
          noneCompact: noneRes.c,
          kvMatch,
          timeThrottle: [t1, t2, t3],
        });
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive(plan, observe) {
        const exp = modelJournal(plan);
        for (let i = 0; i < exp.results.length; i++) observe(`step:${i}`, exp.results[i]);
        observe("stateStoreCheck", exp.stateStoreCheck);
      },
    },
  ],
  check(_plan, trace, expected) {
    const byKey = new Map(trace.map((o) => [o.checkpoint, o.value]));
    for (let i = 0; i < expected.results.length; i++) {
      const v = differs("DATA.JOURNAL_DURABILITY", `step:${i}`, byKey.get(`step:${i}`), expected.results[i]);
      if (v) return v;
    }
    return differs("DATA.JOURNAL_DURABILITY", "stateStoreCheck", byKey.get("stateStoreCheck"), expected.stateStoreCheck) ?? pass;
  },
  differential: { against: ["real", "toy"] },
  calibrations: [
    {
      name: "rejects-corrupted-journal-replay",
      law: "DATA.JOURNAL_DURABILITY",
      history: "empty-commit-wants-compact-reload",
      corrupt(trace) {
        return trace.map((o) => (o.checkpoint === "step:6" ? { ...o, value: { loaded: { updates: ["WRONG"], unwritten: [] } } } : o));
      },
    },
    {
      name: "rejects-corrupted-wants-decision",
      law: "DATA.JOURNAL_DURABILITY",
      history: "empty-commit-wants-compact-reload",
      corrupt(trace) {
        return trace.map((o) => (o.checkpoint === "step:5" ? { ...o, value: { wants: false } } : o));
      },
    },
  ],
  determinism: true,
});
