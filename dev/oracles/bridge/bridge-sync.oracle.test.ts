// Erga Oracle for YjsDiskSync (`bridge/core/yjs-sync.ts`):
//   - managedDocDir / managedBaseDir path traversal confinement (F8b)
//   - bidirectional text/binary sync, '%' filenames (F9), failed binary upload not in merged (F10),
//     TEXT_MAX growth deleting stale Y.Text (F11), offline adoptDisk merge/keepAside, bulk delete guard
//   - 4409 epoch reset + transient 503 retry recovery (F12) & deterministic scheduleFrom stop-during-token race (F7b)

import { Arbitrary, Schema } from "effect";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { managedBaseDir, managedDocDir, YjsDiskSync } from "../../../bridge/core/yjs-sync.ts";
import { defineOracle, differs, pass, scheduleFrom } from "../index.ts";
import { flushTurns, VirtualYjsRoom, withControlledTimers, withFetchStub, withTempDir, withVirtualWebSocket } from "./helpers.ts";

// ================================================================ 1. Managed directory path confinement (F8b)

const ManagedDirCaseSchema = Schema.Struct({
  origin: Schema.Literals(["https://erga.example.com", "http://localhost:4400"]),
  owner: Schema.Literals(["ada", "..", ".", "../evil", "team/sub", ""]),
  slug: Schema.Literals(["notes", "..", ".", "../escape", "doc/1", ""]),
});

type ManagedDirCase = typeof ManagedDirCaseSchema.Type;

defineOracle({
  id: "bridge-sync-managed-dir-confinement",
  owns: ["bridge/core/yjs-sync.ts"],
  law: {
    id: "bridge.sync.managed_dir_confinement",
    statement:
      "managedDocDir and managedBaseDir must confine resolved paths strictly inside <home>/docs/<host>/ and <home>/state/synced/<host>/ regardless of '..', '.', empty, or slash-containing owner/slug segments.",
    authority: "bridge/core/yjs-sync.ts",
  },
  arbitrary: Arbitrary.schema(ManagedDirCaseSchema),
  states: ["dotdot-neutralized", "normal-confined"],
  histories: {
    fixedSeeds: [0, 1],
    runs: 30,
    fixed: [
      {
        name: "dotdot-owner-and-slug",
        history: { origin: "https://erga.example.com", owner: "..", slug: ".." },
        enters: ["dotdot-neutralized"],
      },
      {
        name: "normal-owner-and-slug",
        history: { origin: "https://erga.example.com", owner: "ada", slug: "notes" },
        enters: ["normal-confined"],
      },
    ],
  },
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (c: ManagedDirCase, observe) => {
        const home = "/tmp/erga-home";
        const host = new URL(c.origin).host.replace(/[^a-zA-Z0-9._-]+/g, "_");
        const docDir = resolve(managedDocDir(home, c.origin, c.owner, c.slug));
        const baseDir = resolve(managedBaseDir(home, c.origin, c.owner, c.slug));
        const docsHostRoot = `${resolve(join(home, "docs", host))}/`;
        const baseHostRoot = `${resolve(join(home, "state", "synced", host))}/`;
        const docInside = docDir.startsWith(docsHostRoot);
        const baseInside = baseDir.startsWith(baseHostRoot);
        const depth = docDir.slice(docsHostRoot.length).split("/").filter(Boolean).length;
        observe("reach", c.owner === ".." || c.slug === ".." ? "dotdot-neutralized" : "normal-confined");
        observe("result", { docInside, baseInside, depth });
      },
    },
  ],
  model: () => ({ docInside: true, baseInside: true, depth: 2 }),
  check: (_c, trace, expected) => {
    const obs = trace.find((o) => o.checkpoint === "result")?.value;
    return differs("bridge.sync.managed_dir_confinement", "result", obs, expected) ?? pass;
  },
  determinism: true,
  calibrations: [
    {
      name: "rejects-doc-dir-escape",
      law: "bridge.sync.managed_dir_confinement",
      history: "dotdot-owner-and-slug",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "result" ? { ...o, value: { docInside: false, baseInside: true, depth: 2 } } : o)),
    },
  ],
});

// ================================================================ 2. Percent filenames, binary upload failure, TEXT_MAX & bulk-delete guard

const SyncScenarioSchema = Schema.Literals(["percent-filenames", "failed-binary-adopt", "text-max-growth", "bulk-delete-refused"]);
type SyncScenario = typeof SyncScenarioSchema.Type;

defineOracle({
  id: "bridge-sync-files-and-boundaries",
  owns: ["bridge/core/yjs-sync.ts"],
  law: {
    id: "bridge.sync.files_and_boundaries",
    statement:
      "YjsDiskSync mirrors '%' filenames ('100%.md', 'foo%20bar.md') losslessly, excludes failed binary uploads from sync.merged while preserving the local file, deletes stale Y.Text when a text file exceeds TEXT_MAX (512 KB), and refuses deleting more than half of the document's files in one pass.",
    authority: "bridge/core/yjs-sync.ts",
  },
  states: ["percent-filenames", "failed-binary-adopt", "text-max-growth", "bulk-delete-refused"],
  histories: {
    fixed: [
      { name: "percent-filenames", history: "percent-filenames" as SyncScenario, enters: ["percent-filenames"] },
      { name: "failed-binary-adopt", history: "failed-binary-adopt" as SyncScenario, enters: ["failed-binary-adopt"] },
      { name: "text-max-growth", history: "text-max-growth" as SyncScenario, enters: ["text-max-growth"] },
      { name: "bulk-delete-refused", history: "bulk-delete-refused" as SyncScenario, enters: ["bulk-delete-refused"] },
    ],
  },
  targets: [
    {
      name: "real",
      kind: "real",
      drive: async (scenario: SyncScenario, observe) => {
        observe("reach", scenario);
        await withTempDir(`erga-sync-${scenario}-`, async (home) => {
          const origin = "https://erga.example.com";
          const dir = join(home, "docs");
          const base = join(home, "base");

          if (scenario === "percent-filenames") {
            const room = new VirtualYjsRoom("doc-1");
            room.setText("100%.md", "v1");
            room.setText("foo%20bar.md", "v1");
            await withFetchStub(
              (input, init) => room.handleFetch(input, init),
              async () => {
                await withVirtualWebSocket(
                  { onConnect: (ws) => room.onWsConnect(ws), onSend: (ws, data) => room.onWsSend(ws, data) },
                  async () => {
                    const sync = new YjsDiskSync({ origin, docId: "doc-1", dir, base, token: async () => "tok" });
                    try {
                      await sync.start();
                      await sync.flush();
                      room.setText("100%.md", "REMOTE-100");
                      room.setText("foo%20bar.md", "REMOTE-20");
                      await flushTurns(2);
                      await sync.flush();
                      observe("result", {
                        disk100: existsSync(join(dir, "100%.md")) ? readFileSync(join(dir, "100%.md"), "utf8") : null,
                        diskPct20: existsSync(join(dir, "foo%20bar.md")) ? readFileSync(join(dir, "foo%20bar.md"), "utf8") : null,
                      });
                    } finally {
                      await sync.stop();
                    }
                  }
                );
              }
            );
            return;
          }

          if (scenario === "failed-binary-adopt") {
            mkdirSync(dir, { recursive: true });
            mkdirSync(base, { recursive: true });
            writeFileSync(join(base, "assets.json"), "{}");
            writeFileSync(join(dir, "offline.bin"), new Uint8Array([0, 255, 1, 2]));
            const room = new VirtualYjsRoom("doc-1");
            room.setText("index.html", "hi");
            room.uploadStatus = 500;
            await withFetchStub(
              (input, init) => room.handleFetch(input, init),
              async () => {
                await withVirtualWebSocket(
                  { onConnect: (ws) => room.onWsConnect(ws), onSend: (ws, data) => room.onWsSend(ws, data) },
                  async () => {
                    const sync = new YjsDiskSync({ origin, docId: "doc-1", dir, base, token: async () => "tok" });
                    try {
                      await sync.start();
                      await flushTurns(4);
                      observe("result", {
                        uploadedToServer: room.binaryFiles.has("offline.bin"),
                        reportedInMerged: sync.merged.includes("offline.bin"),
                        keptOnDisk: existsSync(join(dir, "offline.bin")),
                      });
                    } finally {
                      await sync.stop();
                    }
                  }
                );
              }
            );
            return;
          }

          if (scenario === "text-max-growth") {
            const room = new VirtualYjsRoom("doc-1");
            room.setText("big.txt", "small");
            await withFetchStub(
              (input, init) => room.handleFetch(input, init),
              async () => {
                await withVirtualWebSocket(
                  { onConnect: (ws) => room.onWsConnect(ws), onSend: (ws, data) => room.onWsSend(ws, data) },
                  async () => {
                    const sync = new YjsDiskSync({ origin, docId: "doc-1", dir, base, token: async () => "tok" });
                    try {
                      await sync.start();
                      await flushTurns(4);
                      writeFileSync(join(dir, "big.txt"), "x".repeat(513 * 1024));
                      await sync.flush();
                      await flushTurns(4);
                      observe("result", {
                        hasBinaryAsset: room.binaryFiles.has("big.txt"),
                        hasStaleYText: "big.txt" in room.snapshotTexts(),
                      });
                    } finally {
                      await sync.stop();
                    }
                  }
                );
              }
            );
            return;
          }

          // bulk-delete-refused: deleting 2 of 3 files (>50%) is refused and notifies onProblem.
          const room = new VirtualYjsRoom("doc-1");
          room.setText("a.md", "A");
          room.setText("b.md", "B");
          room.setText("c.md", "C");
          const problems: boolean[] = [];
          await withFetchStub(
            (input, init) => room.handleFetch(input, init),
            async () => {
              await withVirtualWebSocket(
                { onConnect: (ws) => room.onWsConnect(ws), onSend: (ws, data) => room.onWsSend(ws, data) },
                async () => {
                  const sync = new YjsDiskSync({
                    origin,
                    docId: "doc-1",
                    dir,
                    base,
                    token: async () => "tok",
                    onProblem: (p) => problems.push(p.lost),
                  });
                  try {
                    await sync.start();
                    await flushTurns(4);
                    rmSync(join(dir, "a.md"));
                    rmSync(join(dir, "b.md"));
                    await sync.flush();
                    await flushTurns(4);
                    observe("result", {
                      remoteCount: Object.keys(room.snapshotTexts()).length,
                      reportedProblem: problems.length === 1 && problems[0] === false,
                    });
                  } finally {
                    await sync.stop();
                  }
                }
              );
            }
          );
        });
      },
    },
  ],
  model: (scenario) => {
    if (scenario === "percent-filenames") return { disk100: "REMOTE-100", diskPct20: "REMOTE-20" };
    if (scenario === "failed-binary-adopt") return { uploadedToServer: false, reportedInMerged: false, keptOnDisk: true };
    if (scenario === "text-max-growth") return { hasBinaryAsset: true, hasStaleYText: false };
    return { remoteCount: 3, reportedProblem: true };
  },
  check: (_s, trace, expected) => {
    const obs = trace.find((o) => o.checkpoint === "result")?.value;
    return differs("bridge.sync.files_and_boundaries", "result", obs, expected) ?? pass;
  },
  determinism: false,
  calibrations: [
    {
      name: "rejects-stale-ytext-split-brain",
      law: "bridge.sync.files_and_boundaries",
      history: "text-max-growth",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "result" ? { ...o, value: { hasBinaryAsset: true, hasStaleYText: true } } : o)),
    },
  ],
});

// ================================================================ 3. 4409 epoch 503 recovery (F12) & stop-during-token race (F7b)

const RaceHistorySchema = Schema.Struct({
  kind: Schema.Literal("stop-during-token"),
  choices: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2 }))).check(Schema.isBetweenLength(2, 4)),
});

type RaceHistory = { readonly kind: "epoch-503-recovery" | "stop-during-token"; readonly choices: readonly number[] };

defineOracle<RaceHistory>({
  id: "bridge-sync-epoch-and-stop-races",
  owns: ["bridge/core/yjs-sync.ts"],
  law: {
    id: "bridge.sync.epoch_and_stop_races",
    statement:
      "A transient HTTP 503 during 4409 reAdoptEpoch must transition to reconnecting and recover local edits once the server returns; calling stop() while token() is pending must never leak a live room WebSocket.",
    authority: "bridge/core/yjs-sync.ts",
  },
  arbitrary: Arbitrary.schema(RaceHistorySchema) as Arbitrary.Arbitrary<RaceHistory>,
  states: ["epoch-503-recovery", "stop-during-token"],
  histories: {
    fixedSeeds: [0],
    runs: 1,
    fixed: [
      { name: "epoch-503-recovery", history: { kind: "epoch-503-recovery", choices: [0, 1] }, enters: ["epoch-503-recovery"] },
      { name: "stop-before-token-resolves", history: { kind: "stop-during-token", choices: [1, 0] }, enters: ["stop-during-token"] },
      { name: "token-before-stop-resolves", history: { kind: "stop-during-token", choices: [0, 1] }, enters: ["stop-during-token"] },
    ],
  },
  targets: [
    {
      name: "real",
      kind: "real",
      drive: async (h: RaceHistory, observe) => {
        observe("reach", h.kind);
        await withTempDir(`erga-race-${h.kind}-`, async (home) => {
          const origin = "https://erga.example.com";
          const dir = join(home, "docs");
          const base = join(home, "base");

          if (h.kind === "epoch-503-recovery") {
            const room = new VirtualYjsRoom("doc-1", "ep-1");
            room.setText("index.html", "v1\n");
            const statuses: string[] = [];
            let onSaw503!: () => void;
            const saw503 = new Promise<void>((r) => {
              onSaw503 = r;
            });
            let onSaw200Retry!: () => void;
            const saw200Retry = new Promise<void>((r) => {
              onSaw200Retry = r;
            });
            let saw503Done = false;
            await withControlledTimers(async (timers) => {
              await withFetchStub(
                (input, init) => {
                  const res = room.handleFetch(input, init);
                  if (res.status === 503) {
                    saw503Done = true;
                    onSaw503();
                  } else if (saw503Done && res.status === 200) {
                    onSaw200Retry();
                  }
                  return res;
                },
                async () => {
                  await withVirtualWebSocket(
                    { onConnect: (ws) => room.onWsConnect(ws), onSend: (ws, data) => room.onWsSend(ws, data) },
                    async () => {
                      const sync = new YjsDiskSync({
                        origin,
                        docId: "doc-1",
                        dir,
                        base,
                        token: async () => "tok",
                        onStatus: (s) => statuses.push(s),
                      });
                      try {
                        await sync.start();
                        await sync.flush();
                        room.startStatus = 503;
                        room.resetEpoch("ep-2", { "index.html": "v2\n" });
                        await saw503;
                        await sync.flush();
                        const sawReconnecting = statuses.at(-1) === "reconnecting";
                        const scheduledRetry = timers.count() > 0;
                        room.startStatus = 200;
                        writeFileSync(join(dir, "index.html"), "v1\nlocal after 503");
                        await sync.flush();
                        timers.fireAll();
                        await saw200Retry;
                        await sync.flush();
                        await flushTurns(4);
                        observe("result", {
                          sawReconnecting,
                          scheduledRetry,
                          recoveredSocket: room.sockets.size > 0,
                          recoveredText: room.snapshotTexts()["index.html"] ?? null,
                        });
                      } finally {
                        await sync.stop();
                      }
                    }
                  );
                }
              );
            });
            return;
          }

          // stop-during-token interleaved deterministically with scheduleFrom
          const sched = scheduleFrom(h.choices);
          const room = new VirtualYjsRoom("doc-1", "ep-1");
          room.setText("index.html", "v1");
          let tokenCalls = 0;
          let onTokenRequested!: () => void;
          const tokenRequested = new Promise<void>((r) => {
            onTokenRequested = r;
          });
          await withFetchStub(
            (input, init) => room.handleFetch(input, init),
            async () => {
              await withVirtualWebSocket(
                { onConnect: (ws) => room.onWsConnect(ws), onSend: (ws, data) => room.onWsSend(ws, data) },
                async (hub) => {
                  const sync = new YjsDiskSync({
                    origin,
                    docId: "doc-1",
                    dir,
                    base,
                    token: () => {
                      tokenCalls++;
                      if (tokenCalls === 3) {
                        onTokenRequested();
                        return sched.schedule("tok", "token resolve", "token");
                      }
                      return Promise.resolve("tok");
                    },
                  });
                  const starting = sync.start().catch(() => {});
                  await tokenRequested;
                  const stopping = sched.schedule(undefined, "stop call", "stop").then(() => sync.stop());
                  await sched.waitIdle();
                  await Promise.allSettled([starting, stopping]);
                  await flushTurns(4);
                  const rel = sched.released();
                  const openAfterStop = hub.sockets.filter((s) => s.readyState === s.OPEN).length;
                  const openedWhenStopFirst = rel[0] === "stop call" ? hub.sockets.length : 0;
                  observe("result", { openAfterStop, openedWhenStopFirst });
                }
              );
            }
          );
        });
      },
    },
  ],
  model: (h) =>
    h.kind === "epoch-503-recovery"
      ? { sawReconnecting: true, scheduledRetry: true, recoveredSocket: true, recoveredText: "v2\nlocal after 503" }
      : { openAfterStop: 0, openedWhenStopFirst: 0 },
  check: (_h, trace, expected) => {
    const obs = trace.find((o) => o.checkpoint === "result")?.value;
    return differs("bridge.sync.epoch_and_stop_races", "result", obs, expected) ?? pass;
  },
  determinism: false,
  calibrations: [
    {
      name: "rejects-dead-sync-after-503",
      law: "bridge.sync.epoch_and_stop_races",
      history: "epoch-503-recovery",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "result"
            ? { ...o, value: { sawReconnecting: false, scheduledRetry: false, recoveredSocket: false, recoveredText: "v2" } }
            : o
        ),
    },
  ],
});
