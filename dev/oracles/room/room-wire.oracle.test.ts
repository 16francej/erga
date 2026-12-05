// Oracles for Room wire codecs, Awareness protocol, minimal change alignment, and DocumentView / docFile serving.
// Owned modules: contracts/room/{yjs,socket}.ts, document/room/minimal.ts, document/api/view.ts.

import * as Effect from "effect/Effect";
import { Arbitrary, Schema } from "effect";
import * as Y from "yjs";
import { decodeStart, encodeStart } from "../../../contracts/room/socket.ts";
import {
  Awareness,
  Decoder,
  Encoder,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  mapAwarenessUpdate,
  readSyncMessage,
  readVector,
  removeAwarenessStates,
  writeSyncStep1,
  writeVector,
} from "../../../contracts/room/yjs.ts";
import { docFile, DocumentView, MIME, mimeOf, typeOf } from "../../../document/api/view.ts";
import { files } from "../../../document/model/content.ts";
import { aligned, type Change } from "../../../document/room/minimal.ts";
import { MemoryStorage } from "../../../tests/helpers/memory-store.ts";
import { defineOracle, differs, pass, violation, type OracleTarget } from "../index.ts";

// ============================================================================
// 1. Minimal change alignment (`document/room/minimal.ts`)
// ============================================================================

const BASE_HTMLS = [
  "<p>Hello &amp; world</p>",
  '<div class="a"><span>one</span> <b>two</b></div>',
  '<section><h1 id="t">Title &lt;1&gt;</h1><p>Alpha beta &nbsp; gamma</p></section>',
  "plain text without tags",
] as const;

const AlignPlanSchema = Schema.Struct({
  baseIdx: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: BASE_HTMLS.length - 1 })),
  from1: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 })),
  len1: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 15 })),
  ins1: Schema.Literals(["", "X", "<span>X</span>", '<div class="a">', "Hello", "&amp;", "world", "<em>new</em>"]),
  hasSecond: Schema.Boolean,
  gap: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8 })),
  len2: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10 })),
  ins2: Schema.Literals(["", "Y", "</b>", "&lt;", "two"]),
});
type AlignPlan = typeof AlignPlanSchema.Type;

function applyChangeList(text: string, changes: readonly Change[]): string {
  let out = "";
  let pos = 0;
  for (const c of changes) {
    out += text.slice(pos, c.from) + c.insert;
    pos = c.to;
  }
  return out + text.slice(pos);
}

function insideTagOrEntity(text: string, p: number): boolean {
  if (p <= 0 || p >= text.length) return false;
  const lt = text.lastIndexOf("<", p - 1);
  if (lt >= 0 && lt > text.lastIndexOf(">", p - 1) && /[a-zA-Z/!?]/.test(text[lt + 1] ?? "")) {
    return text.indexOf(">", p) >= 0;
  }
  const amp = /&[#a-zA-Z0-9]*$/.exec(text.slice(Math.max(0, p - 12), p));
  const rest = /^[#a-zA-Z0-9]*;?/.exec(text.slice(p))![0];
  return Boolean(amp && rest);
}

const realAlignTarget: OracleTarget<AlignPlan> = {
  name: "real",
  kind: "real",
  drive(plan, observe) {
    const text = BASE_HTMLS[plan.baseIdx]!;
    const f1 = Math.min(plan.from1, text.length);
    const t1 = Math.min(f1 + plan.len1, text.length);
    const changes: Change[] = [{ from: f1, to: t1, insert: plan.ins1 }];
    if (plan.hasSecond && t1 < text.length) {
      const f2 = Math.min(t1 + plan.gap, text.length);
      const t2 = Math.min(f2 + plan.len2, text.length);
      changes.push({ from: f2, to: t2, insert: plan.ins2 });
    }
    const result = aligned(text, changes);
    const exactResult = applyChangeList(text, result) === applyChangeList(text, changes);
    const nonEmpty = result.every((c) => c.from < c.to || c.insert.length > 0);
    const orderedDisjoint = result.every((c, i) => c.from <= c.to && (i === 0 || result[i - 1]!.to <= c.from));
    const boundariesClean = result.every((c) => !insideTagOrEntity(text, c.from) && !insideTagOrEntity(text, c.to));
    observe("out", { exactResult, nonEmpty, orderedDisjoint, boundariesClean });
  },
};

defineOracle<AlignPlan, AlignPlan, { exactResult: boolean; nonEmpty: boolean; orderedDisjoint: boolean; boundariesClean: boolean }>({
  id: "room.minimal-alignment",
  owns: ["document/room/minimal.ts"],
  law: {
    id: "room.minimal-alignment",
    statement:
      "aligned(text, changes) produces ordered non-overlapping non-empty changes that yield the exact same resulting text while never starting or ending inside an HTML tag or entity.",
    authority: "document/room/minimal.ts",
  },
  arbitrary: Arbitrary.schema(AlignPlanSchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 60,
    fixed: [
      {
        name: "inside-tag-and-entity-merge",
        history: { baseIdx: 0, from1: 1, len1: 2, ins1: "X", hasSecond: true, gap: 6, len2: 2, ins2: "Y" },
      },
      {
        name: "noop-identity",
        history: { baseIdx: 1, from1: 0, len1: 15, ins1: '<div class="a">', hasSecond: false, gap: 0, len2: 0, ins2: "" },
      },
    ],
  },
  targets: [realAlignTarget],
  model: () => ({ exactResult: true, nonEmpty: true, orderedDisjoint: true, boundariesClean: true }),
  check: (_p, trace, expected) =>
    differs("room.minimal-alignment", "out", trace.find((o) => o.checkpoint === "out")?.value, expected) ?? pass,
  calibrations: [
    {
      name: "catches-split-tag-boundary",
      law: "room.minimal-alignment",
      history: "inside-tag-and-entity-merge",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "out" ? { ...o, value: { ...(o.value as object), boundariesClean: false } } : o)),
    },
  ],
  determinism: true,
});

// ============================================================================
// 2. Wire codecs & Awareness protocol (`contracts/room/{yjs,socket}.ts`)
// ============================================================================

const WirePlanSchema = Schema.Struct({
  nums: Schema.Array(Schema.Literals([0, 1, 127, 128, 300, 16384, 2 ** 32 - 1])).check(Schema.isMinLength(1), Schema.isMaxLength(5)),
  str: Schema.Literals(["", "hello", "é—あ", JSON.stringify({ a: 1, b: "ok" })]),
  payload: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }))).check(
    Schema.isMinLength(0),
    Schema.isMaxLength(8)
  ),
  syncText: Schema.Literals(["", "alpha", "hello world"]),
  updateFreshFirst: Schema.Boolean,
  removeAfter: Schema.Boolean,
});
type WirePlan = typeof WirePlanSchema.Type;

const realWireTarget: OracleTarget<WirePlan> = {
  name: "real",
  kind: "real",
  drive(plan, observe) {
    // 1. Varint/string/bytes/vector round-trip + peekUint + truncation rejection
    const e = new Encoder();
    for (const n of plan.nums) e.writeUint(n);
    e.writeString(plan.str);
    const bytes = new Uint8Array(plan.payload);
    e.writeBytes(bytes);
    const vec = new Map<number, number>(plan.nums.map((n, i) => [i + 1, n]));
    writeVector(e, vec);
    const d = new Decoder(e.toBytes());
    const peeked = d.peekUint();
    const gotNums = plan.nums.map(() => d.readUint());
    const gotStr = d.readString();
    const gotBytes = [...d.readBytes()];
    const gotVec = readVector(d);
    let truncatedThrew = false;
    try {
      new Decoder(new Uint8Array([5, 1, 2])).readBytes();
    } catch {
      truncatedThrew = true;
    }

    // 2. encodeStart / decodeStart round-trip
    const hello = { type: "hello", str: plan.str, nums: plan.nums };
    const decodedStart = decodeStart<typeof hello>(encodeStart(hello, bytes));

    // 3. Yjs sync step1/step2/update round-trip
    const d1 = new Y.Doc();
    const d2 = new Y.Doc();
    d1.getText("t").insert(0, plan.syncText);
    const step1 = new Encoder();
    writeSyncStep1(step1, d2);
    const step2 = new Encoder();
    readSyncMessage(new Decoder(step1.toBytes()), step2, d1, "s1");
    readSyncMessage(new Decoder(step2.toBytes()), new Encoder(), d2, "s2");
    const syncMatches = d2.getText("t").toString() === plan.syncText;

    // 4. Awareness: fresh clock=0 accepted; change vs update; older clock ignored; remote null for local client increments clock; invalid rejected.
    const awDoc1 = new Y.Doc();
    const awDoc2 = new Y.Doc();
    const aw1 = new Awareness(awDoc1);
    const aw2 = new Awareness(awDoc2);
    let changeEvents = 0;
    let updateEvents = 0;
    aw2.on("change", () => changeEvents++);
    aw2.on("update", () => updateEvents++);
    if (plan.updateFreshFirst) aw1.setLocalStateField("user", { name: plan.str, tags: [1, 2] });
    const wire1 = encodeAwarenessUpdate(aw1, [aw1.clientID]);
    const mapped = mapAwarenessUpdate(wire1, (_cid, st) => (st ? { ...st, tagged: true } : st));
    applyAwarenessUpdate(aw2, mapped, "net");
    const updBeforeDup = updateEvents;
    applyAwarenessUpdate(aw2, mapped, "net");
    const dupIgnored = updateEvents === updBeforeDup;
    aw1.setLocalState(aw1.getLocalState());
    const chgBeforeSame = changeEvents;
    const updBeforeSame = updateEvents;
    applyAwarenessUpdate(
      aw2,
      mapAwarenessUpdate(encodeAwarenessUpdate(aw1, [aw1.clientID]), (_c, st) => (st ? { ...st, tagged: true } : st)),
      "net"
    );
    const sameStateOnlyUpdated = changeEvents === chgBeforeSame && updateEvents === updBeforeSame + 1;
    const localClockBefore = aw2.meta.get(aw2.clientID)!.clock;
    const killSelf = new Encoder();
    killSelf.writeUint(1);
    killSelf.writeUint(aw2.clientID);
    killSelf.writeUint(localClockBefore + 1);
    killSelf.writeString("null");
    applyAwarenessUpdate(aw2, killSelf.toBytes(), "net");
    const localSurvivedNull = aw2.getLocalState() !== null && aw2.meta.get(aw2.clientID)!.clock === localClockBefore + 2;
    let invalidRejected = false;
    try {
      const badAw = new Encoder();
      badAw.writeUint(1);
      badAw.writeUint(1);
      badAw.writeUint(1);
      badAw.writeString("123");
      mapAwarenessUpdate(badAw.toBytes(), (_c, s) => s);
    } catch {
      try {
        const badSync = new Encoder();
        badSync.writeUint(99);
        readSyncMessage(new Decoder(badSync.toBytes()), new Encoder(), d2, "bad");
      } catch {
        invalidRejected = true;
      }
    }
    const peerSawInitial =
      aw2.getStates().has(aw1.clientID) &&
      aw2.getStates().get(aw1.clientID)?.tagged === true &&
      dupIgnored &&
      sameStateOnlyUpdated &&
      localSurvivedNull &&
      invalidRejected;
    let removedCleanly = true;
    if (plan.removeAfter) {
      removeAwarenessStates(aw1, [aw1.clientID], "left");
      applyAwarenessUpdate(aw2, encodeAwarenessUpdate(aw1, [aw1.clientID]), "net");
      removedCleanly = !aw2.getStates().has(aw1.clientID);
    }
    aw1.destroy();
    aw2.destroy();

    observe("out", {
      peekMatchesFirst: peeked === plan.nums[0],
      numsRoundTrip: gotNums.every((n, i) => n === plan.nums[i]),
      strRoundTrip: gotStr === plan.str,
      bytesRoundTrip: gotBytes.length === plan.payload.length && gotBytes.every((b, i) => b === plan.payload[i]),
      vecRoundTrip: gotVec.size === vec.size && [...vec].every(([k, v]) => gotVec.get(k) === v),
      truncatedThrew,
      startRoundTrip: JSON.stringify(decodedStart.hello) === JSON.stringify(hello) && decodedStart.state.length === bytes.length,
      syncMatches,
      peerSawInitial,
      removedCleanly,
    });
  },
};

defineOracle<
  WirePlan,
  WirePlan,
  {
    peekMatchesFirst: boolean;
    numsRoundTrip: boolean;
    strRoundTrip: boolean;
    bytesRoundTrip: boolean;
    vecRoundTrip: boolean;
    truncatedThrew: boolean;
    startRoundTrip: boolean;
    syncMatches: boolean;
    peerSawInitial: boolean;
    removedCleanly: boolean;
  }
>({
  id: "room.wire-codecs-and-awareness",
  owns: ["contracts/room/yjs.ts", "contracts/room/socket.ts"],
  law: {
    id: "room.wire-codecs-and-awareness",
    statement:
      "Encoder/Decoder, state vectors, encodeStart/decodeStart, readSyncMessage, mapAwarenessUpdate, and Awareness (including fresh clock=0 initial sync and client removal) round-trip faithfully and reject truncated/invalid frames.",
    authority: "contracts/room/yjs.ts, contracts/room/socket.ts",
  },
  arbitrary: Arbitrary.schema(WirePlanSchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 40,
    fixed: [
      {
        name: "fresh-clock-zero-awareness-sync",
        history: {
          nums: [0, 128, 2 ** 32 - 1],
          str: "é—あ",
          payload: [1, 2, 3],
          syncText: "alpha",
          updateFreshFirst: false,
          removeAfter: true,
        },
      },
    ],
  },
  targets: [realWireTarget],
  model: () => ({
    peekMatchesFirst: true,
    numsRoundTrip: true,
    strRoundTrip: true,
    bytesRoundTrip: true,
    vecRoundTrip: true,
    truncatedThrew: true,
    startRoundTrip: true,
    syncMatches: true,
    peerSawInitial: true,
    removedCleanly: true,
  }),
  check: (_p, trace, expected) => {
    const got = trace.find((o) => o.checkpoint === "out")?.value;
    if (!got) return violation("room.wire-codecs-and-awareness", "out", "missing observation");
    return differs("room.wire-codecs-and-awareness", "out", got, expected) ?? pass;
  },
  calibrations: [
    {
      name: "catches-dropped-clock-zero-awareness",
      law: "room.wire-codecs-and-awareness",
      history: "fresh-clock-zero-awareness-sync",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "out" ? { ...o, value: { ...(o.value as object), peerSawInitial: false } } : o)),
    },
  ],
  determinism: true,
});

// ============================================================================
// 3. DocumentView & docFile serving (`document/api/view.ts`)
// ============================================================================

const ViewPlanSchema = Schema.Struct({
  rel: Schema.Literals(["index.html", "style.css", "pic.png", "notes.txt", "data.bin"]),
  bodyText: Schema.Literals(["<h1>Hello</h1>", "0123456789", "abc"]),
  rangeKind: Schema.Literals(["none", "valid", "unsatisfiable", "invalid"]),
  inmMatch: Schema.Literals(["none", "exact", "weak", "mismatch"]),
});
type ViewPlan = typeof ViewPlanSchema.Type;

const realViewTarget: OracleTarget<ViewPlan> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    const bytes = new TextEncoder().encode(plan.bodyText);
    const full = docFile(plan.rel, bytes);
    const etag = full.headers.ETag!;
    const inm =
      plan.inmMatch === "exact" ? etag : plan.inmMatch === "weak" ? `W/${etag}` : plan.inmMatch === "mismatch" ? '"deadbeef"' : null;
    const range =
      plan.rangeKind === "valid"
        ? "bytes=0-1"
        : plan.rangeKind === "unsatisfiable"
          ? `bytes=${bytes.length + 5}-`
          : plan.rangeKind === "invalid"
            ? "items=0-1"
            : null;
    const res = docFile(plan.rel, bytes, inm, range, "stored");

    const ext = /\.[^./]+$/.exec(plan.rel.toLowerCase())?.[0] ?? "";
    const expectedType = MIME[ext] ?? (plan.rel.endsWith(".txt") ? "text/plain; charset=utf-8" : "application/octet-stream");
    const expectedStatus =
      plan.inmMatch === "exact" || plan.inmMatch === "weak"
        ? 304
        : plan.rangeKind === "valid"
          ? 206
          : plan.rangeKind === "unsatisfiable"
            ? 416
            : 200;

    const st = new MemoryStorage();
    const ydoc = new Y.Doc();
    const t = new Y.Text();
    t.insert(0, "<!doctype html><head><title>T1</title></head><body>hi</body>");
    files(ydoc).set("index.html", t);
    let open = false;
    const view = new DocumentView({
      storage: st,
      isOpen: () => open,
      closing: async () => {},
      doc: () => Effect.succeed(ydoc),
      info: async () => ({ index: "index.html" }),
      tell: () => {},
      log: () => {},
    });
    const a1 = await Effect.runPromise(view.answer({ index: "index.html" }, "viewer", null, ""));
    const ver1 = a1.ver!;
    const stamped = await view.stamp(
      new Request("https://example.com/doc/index.html", { headers: { "x-erga-ver": ver1 } }),
      new Response("ok", { status: 200 })
    );
    const unstampedPost = await view.stamp(
      new Request("https://example.com/doc/index.html", { method: "POST", headers: { "x-erga-ver": ver1 } }),
      new Response("ok", { status: 200 })
    );
    const unstamped404 = await view.stamp(
      new Request("https://example.com/doc/index.html", { headers: { "x-erga-ver": ver1 } }),
      new Response("no", { status: 404 })
    );
    const missingPageAns = await Effect.runPromise(view.answer({ index: "index.html" }, "viewer", null, "nope"));
    open = true;
    t.insert(t.length, "!");
    view.changed(["index.html"]);
    const a2 = await Effect.runPromise(view.answer({ index: "index.html" }, "viewer", null, ""));
    view.forget();
    const greet = await view.currentGreet();
    const headersOk =
      res.headers["Cache-Control"] === "no-cache" &&
      res.headers["Accept-Ranges"] === "bytes" &&
      res.headers.ETag === etag &&
      Boolean(res.headers["Server-Timing"]?.includes("stored")) &&
      (expectedStatus === 206
        ? res.headers["Content-Range"] === `bytes 0-${Math.min(1, bytes.length - 1)}/${bytes.length}`
        : expectedStatus === 416
          ? res.headers["Content-Range"] === `bytes */${bytes.length}`
          : true);

    observe("out", {
      mimeMatches: mimeOf(plan.rel) === MIME[ext] && typeOf(plan.rel) === expectedType,
      statusMatches: res.status === expectedStatus && headersOk,
      bodyLenMatches:
        expectedStatus === 304
          ? res.body === null
          : expectedStatus === 206
            ? res.body?.length === Math.min(2, bytes.length)
            : expectedStatus === 416
              ? res.body?.length === 0
              : res.body?.length === bytes.length,
      stampedVerMatches:
        stamped.headers.get("x-erga-ver") === ver1 &&
        unstampedPost.headers.get("x-erga-ver") === null &&
        unstamped404.headers.get("x-erga-ver") === null,
      viewChangedVersion: a2.ver !== ver1 && greet?.ver === a2.ver && a1.head?.title === "T1" && missingPageAns.file === null,
    });
  },
};

defineOracle<
  ViewPlan,
  ViewPlan,
  { mimeMatches: boolean; statusMatches: boolean; bodyLenMatches: boolean; stampedVerMatches: boolean; viewChangedVersion: boolean }
>({
  id: "room.view-and-docfile",
  owns: ["document/api/view.ts"],
  law: {
    id: "room.view-and-docfile",
    statement:
      "docFile serves 200/206/304/416 with exact MIME/ETag/Content-Range; DocumentView computes deterministic content-hash versions, stamps x-erga-ver, extracts page heads, and invalidates on changed().",
    authority: "document/api/view.ts",
  },
  arbitrary: Arbitrary.schema(ViewPlanSchema),
  histories: {
    fixedSeeds: [0, 1],
    runs: 30,
    fixed: [
      {
        name: "partial-206-and-view-invalidation",
        history: { rel: "index.html", bodyText: "0123456789", rangeKind: "valid", inmMatch: "none" },
      },
      { name: "weak-etag-304", history: { rel: "data.bin", bodyText: "abc", rangeKind: "valid", inmMatch: "weak" } },
      { name: "unsatisfiable-416", history: { rel: "style.css", bodyText: "abc", rangeKind: "unsatisfiable", inmMatch: "mismatch" } },
    ],
  },
  targets: [realViewTarget],
  model: () => ({
    mimeMatches: true,
    statusMatches: true,
    bodyLenMatches: true,
    stampedVerMatches: true,
    viewChangedVersion: true,
  }),
  check: (_p, trace, expected) => {
    const got = trace.find((o) => o.checkpoint === "out")?.value;
    if (!got) return violation("room.view-and-docfile", "out", "missing observation");
    return differs("room.view-and-docfile", "out", got, expected) ?? pass;
  },
  calibrations: [
    {
      name: "catches-wrong-http-status",
      law: "room.view-and-docfile",
      history: "weak-etag-304",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "out" ? { ...o, value: { ...(o.value as object), statusMatches: false } } : o)),
    },
  ],
  determinism: true,
});
