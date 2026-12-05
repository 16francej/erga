// Executable failing oracle laws documenting real Storage & Data bugs on unchanged production code.
// Run:
//   ORACLE_TARGET=toy  bun test dev/oracles/data/data.findings.ts   (PASSES)
//   ORACLE_TARGET=real bun test dev/oracles/data/data.findings.ts   (FAILS with shrunk counterexamples)

import { Arbitrary, Effect, Schema } from "effect";
import { blobPointer, serveBlob, storeBlob } from "../../../document/store/blobs.ts";
import { Journal } from "../../../document/store/storage.ts";
import { addressesOf, redirectOf } from "../../../server/sites/addresses.ts";
import { MemoryBlobs, MemoryStorage } from "../../../tests/helpers/memory-store.ts";
import { defineOracle, differs, pass, violation } from "../index.ts";
import { makeToyStore, toyJournalLoad, toyJournalStep, toyRedirect, toyServeBlob } from "./toy.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

// ============================================================================
// Finding 1: Journal.compact() deletes its own newly written live snapshot
//            after recovering from a crashed prior compaction (DATA LOSS)
// File: document/store/storage.ts:537-547
// ============================================================================

const CrashCompactSchema = Schema.Struct({
  priorUpdates: Schema.Array(Schema.Literals(["u1", "u2", "u3"])).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
  orphanPayload: Schema.Literals(["partial-snap", "old-snap"]),
  newSnapshot: Schema.Literals(["live-snap-v1", "live-snap-v2"]),
});
type CrashCompactHistory = typeof CrashCompactSchema.Type;

defineOracle<CrashCompactHistory, CrashCompactHistory, { recovered: string }>({
  id: "data.finding.journal-crash-compact",
  law: {
    id: "FINDING.JOURNAL_CRASH_SAFE_COMPACT",
    statement:
      "After a compaction crashes between writing room/s/<gen+1> and updating room/head, reloading and compacting again must keep the new snapshot readable on subsequent reloads (no data loss).",
    authority: "document/store/storage.ts:411-415 & 537-547",
  },
  arbitrary: Arbitrary.schema(CrashCompactSchema),
  histories: {
    fixedSeeds: [0],
    runs: 15,
    random: false,
  },
  model: (plan) => ({ recovered: plan.newSnapshot }),
  targets: [
    {
      name: "real",
      kind: "real",
      async drive(plan, observe) {
        const storage = new MemoryStorage();
        const j1 = new Journal(storage);
        for (const u of plan.priorUpdates) {
          await j1.commit({ update: enc.encode(u), files: {}, remove: [], unwritten: [] });
        }
        // Simulate crash during compaction #1: snapshot gen=1 part 0/1 written before room/head updated.
        await storage.put("room/s/000000000001/0000-0001", enc.encode(plan.orphanPayload));

        // Restart #1: load() skips orphan snapshot (puts it in this.stale), then compact() runs.
        const j2 = new Journal(storage);
        await j2.load();
        await j2.compact(enc.encode(plan.newSnapshot));

        // Restart #2: newly compacted snapshot MUST load intact!
        const j3 = new Journal(storage);
        try {
          const loaded = await j3.load();
          observe("reload", { ok: true, updates: loaded ? loaded.updates.map((u) => dec.decode(u)) : null });
        } catch (err) {
          observe("reload", { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive(plan, observe) {
        const s = makeToyStore();
        for (const u of plan.priorUpdates) toyJournalStep(s, "commit", u, []);
        toyJournalStep(s, "crash", null);
        toyJournalLoad(s);
        toyJournalStep(s, "compact", plan.newSnapshot);
        const loaded = toyJournalLoad(s);
        observe("reload", { ok: true, updates: loaded ? loaded.updates : null });
      },
    },
  ],
  check(_plan, trace, expected) {
    const obs = trace.find((o) => o.checkpoint === "reload")?.value as
      | { ok: boolean; updates?: string[] | null; error?: string }
      | undefined;
    if (!obs || !obs.ok) {
      return violation("FINDING.JOURNAL_CRASH_SAFE_COMPACT", "reload", "reloading after crash-recovery compaction threw/failed", {
        actual: obs,
        expected: { ok: true, updates: [expected.recovered] },
      });
    }
    return differs("FINDING.JOURNAL_CRASH_SAFE_COMPACT", "reload", obs.updates, [expected.recovered]) ?? pass;
  },
  determinism: true,
});

// ============================================================================
// Finding 2: Suffix byte range on a 0-byte blob returns 206 with "bytes 0--1/0"
// File: document/store/blobs.ts:110-112 & 160-165
// ============================================================================

const EmptySuffixSchema = Schema.Struct({
  suffixLen: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
  method: Schema.Literals(["GET", "HEAD"]),
});
type EmptySuffixHistory = typeof EmptySuffixSchema.Type;

defineOracle<EmptySuffixHistory, EmptySuffixHistory, { status: number; contentRange: string | null }>({
  id: "data.finding.empty-blob-suffix-range",
  law: {
    id: "FINDING.EMPTY_BLOB_SUFFIX_416",
    statement:
      "A suffix-byte-range request (Range: bytes=-N, N > 0) against a 0-byte blob must be unsatisfiable (HTTP 416 with Content-Range: bytes */0), never 206 with bytes 0--1/0.",
    authority: "document/store/blobs.ts:106-118 & RFC 9110 §14.1.2",
  },
  arbitrary: Arbitrary.schema(EmptySuffixSchema),
  histories: {
    fixedSeeds: [0],
    runs: 15,
    random: false,
  },
  model: () => ({ status: 416, contentRange: "bytes */0" }),
  targets: [
    {
      name: "real",
      kind: "real",
      async drive(plan, observe) {
        const blobs = new MemoryBlobs();
        const ref = await Effect.runPromise(storeBlob(blobs, new Uint8Array(0), 1_000));
        const ptr = blobPointer(ref, "application/octet-stream");
        const req = new Request("https://erga.test/empty", {
          method: plan.method,
          headers: { Range: `bytes=-${plan.suffixLen}` },
        });
        const res = await Effect.runPromise(serveBlob(ptr, req, blobs));
        observe("response", { status: res?.status ?? null, contentRange: res?.headers.get("Content-Range") ?? null });
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive(plan, observe) {
        const res = toyServeBlob("", plan.method, false, `bytes=-${plan.suffixLen}`);
        observe("response", { status: res.status, contentRange: res.contentRange });
      },
    },
  ],
  check(_plan, trace, expected) {
    const obs = trace.find((o) => o.checkpoint === "response")?.value;
    return differs("FINDING.EMPTY_BLOB_SUFFIX_416", "response", obs, expected) ?? pass;
  },
  determinism: true,
});

// ============================================================================
// Finding 3: Site _redirects splat expands JS replacement tokens ($&, $$, $', $`)
// File: server/sites/addresses.ts:44
// ============================================================================

const RedirectSplatSchema = Schema.Struct({
  prefix: Schema.Literals(["a", "item", "price"]),
  token: Schema.Literals(["$&", "$$", "$'", "$`"]),
  suffix: Schema.Literals(["", "-end", "/tail"]),
});
type RedirectSplatHistory = typeof RedirectSplatSchema.Type;

defineOracle<RedirectSplatHistory, RedirectSplatHistory, { to: string; status: number }>({
  id: "data.finding.redirect-splat-dollar",
  law: {
    id: "FINDING.REDIRECT_SPLAT_LITERAL",
    statement:
      "A _redirects :splat substitution must copy the matched path suffix literally without interpreting JavaScript String.prototype.replace $-patterns ($&, $$, $', $`).",
    authority: "server/sites/addresses.ts:39-49",
  },
  arbitrary: Arbitrary.schema(RedirectSplatSchema),
  histories: {
    fixedSeeds: [0],
    runs: 15,
    random: false,
  },
  model: (plan) => ({ to: `/new/${plan.prefix}-${plan.token}${plan.suffix}`, status: 301 }),
  targets: [
    {
      name: "real",
      kind: "real",
      drive(plan, observe) {
        const site = addressesOf("/old/* /new/:splat 301");
        const got = redirectOf(site, `/old/${plan.prefix}-${plan.token}${plan.suffix}`, "");
        observe("redirect", got);
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive(plan, observe) {
        const got = toyRedirect(
          [{ from: "/old/*", to: "/new/:splat", status: 301 }],
          `/old/${plan.prefix}-${plan.token}${plan.suffix}`,
          ""
        );
        observe("redirect", got);
      },
    },
  ],
  check(_plan, trace, expected) {
    const obs = trace.find((o) => o.checkpoint === "redirect")?.value;
    return differs("FINDING.REDIRECT_SPLAT_LITERAL", "redirect", obs, expected) ?? pass;
  },
  determinism: true,
});
