// The bridge's copy of a document while it is not mounted (bridge/core/yjs-sync.ts adoptDisk, daemon.ts
// unmountDocument): what changed in the folder meanwhile is merged at the next mount, what can't be merged is kept
// beside its file, and only an unmount removes the folder: to the trash, after a last sync, and never a folder in use.

import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import { saveToken } from "../bridge/core/auth.ts";
import { ErgaDaemon } from "../bridge/core/daemon.ts";
import { assets, files, roomInfo } from "../document/model/content.ts";
import { encodeStart } from "../shared/room-socket.ts";
import { Decoder, Encoder, readSyncMessage, writeSyncStep1, writeUpdate } from "../shared/yjs-protocol.ts";

const digest = (bytes: Uint8Array) => createHash("sha1").update(bytes).digest("hex").slice(0, 16);

async function until(fn: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (; Date.now() < deadline && !fn(); ) await new Promise((r) => setTimeout(r, 15));
  if (!fn()) throw new Error("Timed out waiting for condition");
}

/** An Erga server with one document (doc1, /ada/trip): its start state, its room, and its files that aren't text. */
function ergaWith(texts: Record<string, string>, blobs: Record<string, Uint8Array>) {
  const doc = new Y.Doc();
  const stored = new Map(Object.entries(blobs));
  doc.transact(() => {
    roomInfo(doc).set("epoch", "ep-1");
    for (const [path, text] of Object.entries(texts)) {
      const t = new Y.Text();
      t.insert(0, text);
      files(doc).set(path, t);
    }
    for (const [path, bytes] of stored) assets(doc).set(path, digest(bytes));
  });
  const sockets = new Set<Bun.ServerWebSocket<unknown>>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, srv) {
      const path = decodeURIComponent(new URL(req.url).pathname);
      if (path == "/d/doc1/api/doc") return Response.json({ docName: { id: "doc1", owner: "ada", slug: "trip", title: "Trip" } });
      if (path == "/d/doc1/api/start")
        return new Response(new Uint8Array(encodeStart({ type: "hello", epoch: "ep-1" }, Y.encodeStateAsUpdate(doc))));
      if (path == "/d/doc1/api/room" && srv.upgrade(req)) return undefined;
      if (req.method == "PUT" && path.startsWith("/d/doc1/api/files/")) {
        const bytes = new Uint8Array(await req.arrayBuffer());
        stored.set(path.slice("/d/doc1/api/files/".length), bytes);
        assets(doc).set(path.slice("/d/doc1/api/files/".length), digest(bytes));
        return Response.json({ ok: true });
      }
      const blob = path.startsWith("/d/doc1/doc/") ? stored.get(path.slice("/d/doc1/doc/".length)) : undefined;
      return blob ? new Response(new Uint8Array(blob)) : new Response("not found", { status: 404 });
    },
    websocket: {
      open(ws) {
        sockets.add(ws);
        const e = new Encoder();
        e.writeUint(0);
        writeSyncStep1(e, doc);
        ws.send(e.toBytes());
      },
      message(ws, data) {
        if (typeof data == "string") return;
        const d = new Decoder(new Uint8Array(data));
        if (d.readUint() != 0) return;
        const reply = new Encoder();
        reply.writeUint(0);
        readSyncMessage(d, reply, doc, ws);
        if (reply.length > 1) ws.send(reply.toBytes());
      },
      close(ws) {
        sockets.delete(ws);
      },
    },
  });
  doc.on("update", (u: Uint8Array, origin: unknown) => {
    const e = new Encoder();
    e.writeUint(0);
    writeUpdate(e, u);
    for (const s of sockets) if (s !== origin) s.send(e.toBytes());
  });
  const origin = `http://127.0.0.1:${server.port}`;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "erga-offline-")));
  const home = join(root, "home");
  const prevHome = process.env.ERGA_HOME;
  const prevToken = process.env.ERGA_TOKEN;
  process.env.ERGA_HOME = home;
  delete process.env.ERGA_TOKEN;
  saveToken({ origin, clientName: "Erga Bridge", clientId: "c1", accessToken: "tok", expiresAt: Date.now() + 60_000 });
  return {
    doc,
    stored,
    origin,
    home,
    text: (path: string) => files(doc).get(path)?.toString(),
    close() {
      if (prevHome === undefined) delete process.env.ERGA_HOME;
      else process.env.ERGA_HOME = prevHome;
      if (prevToken !== undefined) process.env.ERGA_TOKEN = prevToken;
      server.stop(true);
      doc.destroy();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("what changed in the folder while the bridge was down is merged at the next mount, and what can't be merged is kept beside its file", async () => {
  const erga = ergaWith(
    { "index.html": "<h1>Hello world</h1>\n<p>Keep me</p>", "notes.md": "one\n", "old.html": "<p>old</p>" },
    { "logo.png": new Uint8Array([1, 2, 3]), "map.png": new Uint8Array([7, 7]) }
  );
  const { origin, home } = erga;
  const first = new ErgaDaemon({ home, defaultOrigin: origin });
  let last: ErgaDaemon | null = null;
  try {
    await first.start();
    const opened = await first.openDocument({ origin, document: "/d/doc1" });
    if (!opened.ok) throw new Error("not mounted");
    const dir = opened.dir;
    const at = (path: string) => join(dir, path);
    expect([opened.merged, opened.kept, readFileSync(at("index.html"), "utf8")]).toEqual([[], [], "<h1>Hello world</h1>\n<p>Keep me</p>"]);

    // The bridge stops (a stop, a crash, an update): no unmount, so the folder stays as it is.
    await first.stop();
    expect(readdirSync(dir).sort()).toEqual(["index.html", "logo.png", "map.png", "notes.md", "old.html"]);

    // Meanwhile, in the folder: an edit, a new file, a deleted file, an edit of a file that the document drops, and
    // two changed pictures. In the document: another edit of the same page, a dropped file, one changed picture.
    writeFileSync(at("index.html"), "<h1>Hello Erga</h1>\n<p>Keep me</p>");
    writeFileSync(at("new.md"), "made offline\n");
    rmSync(at("notes.md"));
    writeFileSync(at("old.html"), "<p>old, with my edit</p>");
    writeFileSync(at("logo.png"), new Uint8Array([4, 5, 6]));
    writeFileSync(at("map.png"), new Uint8Array([8, 8, 8]));
    erga.doc.transact(() => {
      const t = files(erga.doc).get("index.html")!;
      t.insert(t.length, "\n<p>From browser</p>");
      files(erga.doc).delete("old.html");
      assets(erga.doc).set("logo.png", digest(new Uint8Array([9, 9])));
    });
    erga.stored.set("logo.png", new Uint8Array([9, 9]));

    // The bridge starts again, and mounts the document again by itself.
    last = new ErgaDaemon({ home, defaultOrigin: origin });
    await last.start();
    const mount = last.status().mounts[0];
    const merged = "<h1>Hello Erga</h1>\n<p>Keep me</p>\n<p>From browser</p>";
    await until(() => erga.text("index.html") == merged && erga.text("new.md") == "made offline\n");
    // Merged: the page that both changed, the new file, and the picture that only the folder changed.
    expect(mount.merged.sort()).toEqual(["index.html", "map.png", "new.md"]);
    expect(readFileSync(at("index.html"), "utf8")).toBe(merged);
    expect([...erga.stored.get("map.png")!]).toEqual([8, 8, 8]);
    // A mount deletes nothing in the document: the file that was deleted in the folder is back.
    expect([erga.text("notes.md"), readFileSync(at("notes.md"), "utf8")]).toEqual(["one\n", "one\n"]);
    // Kept, each beside its file, and said: the picture that both changed, and the edit of a file that the document dropped.
    expect(mount.kept.map((p) => p.replace(/\d{8}-\d{6}$/, "<now>")).sort()).toEqual(["logo.png.offline-<now>", "old.html.offline-<now>"]);
    const [keptLogo, keptOld] = [...mount.kept].sort();
    expect([[...readFileSync(at(keptLogo))], [...readFileSync(at("logo.png"))]]).toEqual([
      [4, 5, 6],
      [9, 9],
    ]);
    expect([readFileSync(at(keptOld), "utf8"), existsSync(at("old.html")), erga.text("old.html")]).toEqual([
      "<p>old, with my edit</p>",
      false,
      undefined,
    ]);
    // A kept file never syncs.
    expect([...files(erga.doc).keys(), ...assets(erga.doc).keys()].filter((p) => p.includes(".offline-"))).toEqual([]);

    // An unmount moves to the trash what Erga holds, after a last sync. What Erga does not hold stays in the folder, and is named.
    writeFileSync(at("notes.md"), "one\ntwo\n");
    const gone = await last.unmountDocument("doc1");
    if (!gone.ok || !gone.trash) throw new Error("no trash");
    expect(erga.text("notes.md")).toBe("one\ntwo\n");
    expect([gone.kept, gone.why]).toEqual([
      [keptLogo, keptOld],
      "Erga does not hold these files as they are here: they stay in the folder.",
    ]);
    expect(readdirSync(dir).sort()).toEqual([keptLogo, keptOld]);
    expect(gone.trash.startsWith(join(home, "trash"))).toBe(true);
    expect(readdirSync(gone.trash).sort()).toEqual(["index.html", "logo.png", "map.png", "new.md", "notes.md"]);
    expect(readFileSync(join(gone.trash, "notes.md"), "utf8")).toBe("one\ntwo\n");
  } finally {
    await first.stop();
    await last?.stop();
    erga.close();
  }
});

test("an unmount leaves a folder that a process works in, and a folder whose files Erga can't confirm", async () => {
  const erga = ergaWith({ "index.html": "<h1>Hi</h1>" }, {});
  const { origin, home } = erga;
  const daemon = new ErgaDaemon({ home, defaultOrigin: origin });
  let worker: Bun.Subprocess | null = null;
  try {
    await daemon.start();
    const opened = await daemon.openDocument({ origin, document: "/d/doc1" });
    if (!opened.ok) throw new Error("not mounted");
    // A process that works in the folder (a shell, an agent that the bridge did not start).
    worker = Bun.spawn(["sleep", "30"], { cwd: opened.dir });
    const busy = await daemon.unmountDocument("doc1");
    expect(busy).toEqual({
      ok: true,
      dir: opened.dir,
      kept: [],
      why: `A process works in the folder (pid ${worker.pid}): the folder stays.`,
    });
    expect([readdirSync(opened.dir), existsSync(join(home, "trash")), daemon.status().mounts]).toEqual([["index.html"], false, []]);
    worker.kill();
    await worker.exited;

    // Mounted again, and Erga gives no answer at the unmount: the folder stays, with all of it.
    await daemon.openDocument({ origin, document: "/d/doc1" });
    writeFileSync(join(opened.dir, "index.html"), "<h1>Hi again</h1>");
    const realFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith("/api/start") ? Promise.reject(new Error("offline")) : realFetch(input, init)) as typeof fetch;
    try {
      const unsure = await daemon.unmountDocument("doc1");
      expect(unsure).toEqual({
        ok: true,
        dir: opened.dir,
        kept: [],
        why: "Erga did not confirm that it holds the folder's files: the folder stays.",
      });
    } finally {
      globalThis.fetch = realFetch;
    }
    expect([readFileSync(join(opened.dir, "index.html"), "utf8"), existsSync(join(home, "trash"))]).toEqual(["<h1>Hi again</h1>", false]);
  } finally {
    worker?.kill();
    await daemon.stop();
    erga.close();
  }
});
