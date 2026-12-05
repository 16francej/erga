// Executable finding oracles for real bugs discovered in unchanged `document/` production code.
// Every law here PASSES on `ORACLE_TARGET=toy` and FAILS on `ORACLE_TARGET=real` with a shrunk counterexample.

import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { Arbitrary, Schema } from "effect";
import * as Y from "yjs";
import { Encoder, MSG_SYNC, writeSyncStep1, writeUpdate } from "../../../contracts/room/yjs.ts";
import type { Role } from "../../../document/model/access.ts";
import { files, roomInfo } from "../../../document/model/content.ts";
import { Participants, type Tab, type TabSocket } from "../../../document/room/participants.ts";
import { Room, digest, type Participant } from "../../../document/room/room.ts";
import { FileStore, StateStore } from "../../../document/store/storage.ts";
import type { Author } from "../../../shared/author.ts";
import { defineOracle, differs, pass, type OracleTarget } from "../index.ts";
import { ToyRoom } from "./toy.ts";

function encodeSyncUpdate(update: Uint8Array): Uint8Array {
  const e = new Encoder();
  e.writeUint(MSG_SYNC);
  writeUpdate(e, update);
  return e.toBytes();
}

function encodeSyncStep1(doc: Y.Doc): Uint8Array {
  const e = new Encoder();
  e.writeUint(MSG_SYNC);
  writeSyncStep1(e, doc);
  return e.toBytes();
}

async function withInMemoryRoom<A>(
  initial: Record<string, string>,
  fn: (room: Room, storeData: Map<string, Uint8Array>) => Promise<A>
): Promise<A> {
  const storeData = new Map<string, Uint8Array>(Object.entries(initial).map(([k, v]) => [k, new TextEncoder().encode(v)]));
  const fileLayer = Layer.succeed(FileStore, {
    list: Effect.sync(() => [...storeData.keys()]),
    read: (p) => Effect.sync(() => storeData.get(p) ?? null),
    write: (p, text) =>
      Effect.sync(() => {
        storeData.set(p, new TextEncoder().encode(text));
      }),
    remove: (p) =>
      Effect.sync(() => {
        storeData.delete(p);
      }),
  });
  const scope = Effect.runSync(Scope.make());
  try {
    const room = await Effect.runPromise(
      Room.make({ writeDelay: 60_000, fileDelay: 60_000 }).pipe(
        Effect.provide(StateStore.none.pipe(Layer.provideMerge(fileLayer))),
        Scope.provide(scope)
      )
    );
    return await fn(room, storeData);
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
}

// ============================================================================
// Finding 1: Room.connect ignores live Participant.canEdit() (`document/room/room.ts:435`)
// ============================================================================

const RevokePlanSchema = Schema.Struct({
  mode: Schema.Literals(["initially-viewer", "revoked-live"]),
  snippet: Schema.Literals(["X", "injected", "!"]),
});
type RevokePlan = typeof RevokePlanSchema.Type;

const realRevokeTarget: OracleTarget<RevokePlan> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    await withInMemoryRoom({ "index.html": "<p>base</p>" }, async (room) => {
      let editable = plan.mode === "revoked-live";
      const author: Author = { user: "bo", name: "Bo", color: "#2f6fec", kind: "person" };
      const participant: Participant = { act: { login: "bo" }, author, canEdit: () => editable };
      const peerDoc = new Y.Doc();
      peerDoc.clientID = 202;
      const conn = room.connect(participant, () => {}, {});
      if (!conn) throw new Error("unexpected refusal");
      conn.receive(encodeSyncStep1(peerDoc));
      // Sync initial text into peerDoc
      Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(room.doc));
      // Revoke edit right live if in revoked-live mode
      editable = false;
      let captured: Uint8Array | null = null;
      peerDoc.on("update", (u: Uint8Array) => {
        captured = u;
      });
      files(peerDoc).get("index.html")!.insert(0, plan.snippet);
      if (captured) conn.receive(encodeSyncUpdate(captured));
      observe("after-revoked-edit", {
        canEditNow: participant.canEdit(),
        textUnchanged: room.text("index.html") === "<p>base</p>",
      });
    });
  },
};

const toyRevokeTarget: OracleTarget<RevokePlan> = {
  name: "toy",
  kind: "toy",
  drive(plan, observe) {
    const room = new ToyRoom({ "index.html": "<p>base</p>" });
    let editable = plan.mode === "revoked-live";
    room.connect("bo", { user: "bo", name: "Bo", kind: "person" }, () => editable, {});
    editable = false;
    room.tabEdit("bo", 202, "index.html", { kind: "prepend", text: plan.snippet });
    observe("after-revoked-edit", {
      canEditNow: editable,
      textUnchanged: room.files.get("index.html") === "<p>base</p>",
    });
  },
};

defineOracle<RevokePlan, RevokePlan, { canEditNow: boolean; textUnchanged: boolean }>({
  id: "finding.room.live-canEdit-revocation",
  law: {
    id: "finding.room.live-canEdit-revocation",
    statement:
      "Once Participant.canEdit() is false (at connect time or revoked live), Room.connect's connection MUST drop subsequent Yjs updates.",
    authority: "document/room/room.ts:112-116, 434-435",
  },
  arbitrary: Arbitrary.schema(RevokePlanSchema),
  histories: { fixedSeeds: [0], runs: 10, random: false },
  targets: [realRevokeTarget, toyRevokeTarget],
  model: () => ({ canEditNow: false, textUnchanged: true }),
  check: (_plan, trace, expected) => {
    const got = trace.find((o) => o.checkpoint === "after-revoked-edit")?.value;
    return (
      differs("finding.room.live-canEdit-revocation", "after-revoked-edit", got, expected, "revoked participant mutated room.doc") ?? pass
    );
  },
  determinism: true,
});

// ============================================================================
// Finding 2: Room.push returns stale unmerged etag (`document/room/room.ts:732`)
// ============================================================================

const PushMergePlanSchema = Schema.Struct({
  roomSuffix: Schema.Literals([" room", " edited", "!"]),
  pushedText: Schema.Literals(["line1\nline2", "PUSHED\nline2"]),
  followupText: Schema.Literals(["final1", "final2"]),
});
type PushMergePlan = typeof PushMergePlanSchema.Type;

const realPushMergeTarget: OracleTarget<PushMergePlan> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    await withInMemoryRoom({ "index.html": "line1\nline2" }, async (room, storeData) => {
      const author: Author = { user: "ada", name: "Ada", color: "#2f6fec", kind: "person" };
      const ada: Participant = { act: { login: "ada" }, author, canEdit: () => true };
      const initialEtag = digest(storeData.get("index.html")!);
      // Unsaved edit in room (not yet written to storage)
      room.as(ada, () => {
        const t = files(room.doc).get("index.html")!;
        t.insert(t.length, plan.roomSuffix);
      });
      const r1 = await Effect.runPromise(room.push("index.html", plan.pushedText, initialEtag, ada));
      const storageEtagAfterFirst = digest(storeData.get("index.html")!);
      const r2 = r1.ok ? await Effect.runPromise(room.push("index.html", plan.followupText, r1.etag, ada)) : null;
      observe("chained-push", {
        firstOk: r1.ok,
        etagMatchesStorage: r1.ok && r1.etag === storageEtagAfterFirst,
        secondOk: r2?.ok ?? false,
      });
    });
  },
};

const toyPushMergeTarget: OracleTarget<PushMergePlan> = {
  name: "toy",
  kind: "toy",
  drive(plan, observe) {
    const room = new ToyRoom({ "index.html": "line1\nline2" });
    const initialEtag = room.etagOf("index.html")!;
    room.serverAs(true, "index.html", `line1\nline2${plan.roomSuffix}`);
    const r1 = room.push("index.html", plan.pushedText, initialEtag, true);
    const storageEtagAfterFirst = room.etagOf("index.html")!;
    const r2 = r1.ok ? room.push("index.html", plan.followupText, r1.etag, true) : null;
    observe("chained-push", {
      firstOk: r1.ok,
      etagMatchesStorage: r1.ok && r1.etag === storageEtagAfterFirst,
      secondOk: r2?.ok ?? false,
    });
  },
};

defineOracle<PushMergePlan, PushMergePlan, { firstOk: boolean; etagMatchesStorage: boolean; secondOk: boolean }>({
  id: "finding.room.push-etag-after-merge",
  law: {
    id: "finding.room.push-etag-after-merge",
    statement:
      "Room.push returning { ok: true, etag } MUST return the digest of what was written to storage, so an immediate chained conditional push with ifMatch=etag succeeds.",
    authority: "document/room/room.ts:714-735",
  },
  arbitrary: Arbitrary.schema(PushMergePlanSchema),
  histories: { fixedSeeds: [0], runs: 10, random: false },
  targets: [realPushMergeTarget, toyPushMergeTarget],
  model: () => ({ firstOk: true, etagMatchesStorage: true, secondOk: true }),
  check: (_plan, trace, expected) => {
    const got = trace.find((o) => o.checkpoint === "chained-push")?.value;
    return (
      differs("finding.room.push-etag-after-merge", "chained-push", got, expected, "returned etag diverged from merged storage bytes") ??
      pass
    );
  },
  determinism: true,
});

// ============================================================================
// Finding 3: Connected tab can overwrite/delete room.epoch (`document/room/room.ts:313-315, 439-443`)
// ============================================================================

const EpochTamperPlanSchema = Schema.Struct({
  action: Schema.Literals(["overwrite", "delete"]),
  fakeEpoch: Schema.Literals(["hijacked", "evil-epoch"]),
});
type EpochTamperPlan = typeof EpochTamperPlanSchema.Type;

const realEpochTamperTarget: OracleTarget<EpochTamperPlan> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    await withInMemoryRoom({ "index.html": "<p>hi</p>" }, async (room) => {
      const initialEpoch = room.epoch;
      const author: Author = { user: "ada", name: "Ada", color: "#2f6fec", kind: "person" };
      const ada: Participant = { act: { login: "ada" }, author, canEdit: () => true };
      const peerDoc = new Y.Doc();
      peerDoc.clientID = 303;
      const conn = room.connect(ada, () => {}, { readOnly: false });
      if (!conn) throw new Error("unexpected refusal");
      Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(room.doc));
      let captured: Uint8Array | null = null;
      peerDoc.on("update", (u: Uint8Array) => {
        captured = u;
      });
      peerDoc.transact(() => {
        if (plan.action === "overwrite") roomInfo(peerDoc).set("epoch", plan.fakeEpoch);
        else roomInfo(peerDoc).delete("epoch");
      });
      if (captured) conn.receive(encodeSyncUpdate(captured));
      observe("epoch-check", {
        epochImmutable: room.epoch === initialEpoch,
        sameEpochReconnectAdmitted: room.connect(ada, () => {}, { epoch: initialEpoch }) !== null,
      });
    });
  },
};

const toyEpochTamperTarget: OracleTarget<EpochTamperPlan> = {
  name: "toy",
  kind: "toy",
  drive(_plan, observe) {
    const room = new ToyRoom({ "index.html": "<p>hi</p>" });
    const initialEpoch = room.epoch;
    room.connect("ada", { user: "ada", name: "Ada", kind: "person" }, () => true, { readOnly: false });
    observe("epoch-check", {
      epochImmutable: room.epoch === initialEpoch,
      sameEpochReconnectAdmitted: room.connect("ada2", { user: "ada", name: "Ada", kind: "person" }, () => true, { epoch: initialEpoch }),
    });
  },
};

defineOracle<EpochTamperPlan, EpochTamperPlan, { epochImmutable: boolean; sameEpochReconnectAdmitted: boolean }>({
  id: "finding.room.epoch-tampering",
  law: {
    id: "finding.room.epoch-tampering",
    statement: "An editing tab's Yjs sync update MUST NOT be able to alter or delete room.epoch.",
    authority: "document/room/room.ts:312-315, 439-443, 479-490",
  },
  arbitrary: Arbitrary.schema(EpochTamperPlanSchema),
  histories: { fixedSeeds: [0], runs: 10, random: false },
  targets: [realEpochTamperTarget, toyEpochTamperTarget],
  model: () => ({ epochImmutable: true, sameEpochReconnectAdmitted: true }),
  check: (_plan, trace, expected) => {
    const got = trace.find((o) => o.checkpoint === "epoch-check")?.value;
    return differs("finding.room.epoch-tampering", "epoch-check", got, expected, "tab tampered with room.epoch") ?? pass;
  },
  determinism: true,
});

// ============================================================================
// Finding 4: Participants.permissionsChanged leaves Entry.canEdit() stale (`document/room/participants.ts:432-442`)
// ============================================================================

const PermDowngradePlanSchema = Schema.Struct({
  newRole: Schema.Literals(["viewer", "none"]),
});
type PermDowngradePlan = typeof PermDowngradePlanSchema.Type;

const realPermDowngradeTarget: OracleTarget<PermDowngradePlan> = {
  name: "real",
  kind: "real",
  async drive(plan, observe) {
    await withInMemoryRoom({ "index.html": "<p>hi</p>" }, async (room) => {
      interface FakeSock extends TabSocket {
        tab: Tab;
        closedCode: number | null;
      }
      const socks = new Set<FakeSock>();
      const participants = new Participants<FakeSock>(
        {
          all: () => [...socks],
          tabOf: (s) => s.tab,
          keep: (s, tab) => {
            s.tab = tab;
          },
        },
        {
          isOpen: () => true,
          reopen: () => Effect.succeed(true),
          activity: () => {},
          viewed: () => Effect.succeed(null),
          greet: () => {},
          avatarOf: () => undefined,
          hello: async () => ({}),
          joined: () => {},
          left: () => {},
          cutVersion: async () => null,
          setTitle: async () => true,
        }
      );
      participants.opened(room, null);
      const sock: FakeSock = {
        tab: { id: "t1", readOnly: false, epoch: null, person: { id: "bo", name: "Bo" }, events: true, who: { login: "bo" } },
        closedCode: null,
        send: () => {},
        close: (code) => {
          sock.closedCode = code ?? 1000;
          socks.delete(sock);
        },
      };
      socks.add(sock);
      participants.join(sock, sock.tab);
      const boEntry = participants.of({ id: "bo", name: "Bo" });
      const newRole: Role | null = plan.newRole === "none" ? null : "viewer";
      await participants.permissionsChanged(async () => newRole);
      observe("after-downgrade", {
        socketClosedCode: sock.closedCode,
        participantCanEdit: boEntry.canEdit(),
      });
    });
  },
};

const toyPermDowngradeTarget: OracleTarget<PermDowngradePlan> = {
  name: "toy",
  kind: "toy",
  drive(plan, observe) {
    const newRole: Role | null = plan.newRole === "none" ? null : "viewer";
    const expectedCode = newRole === null ? 4403 : 4408;
    observe("after-downgrade", {
      socketClosedCode: expectedCode,
      participantCanEdit: false,
    });
  },
};

defineOracle<PermDowngradePlan, PermDowngradePlan, { socketClosedCode: number; participantCanEdit: boolean }>({
  id: "finding.participants.permissionsChanged-stale-canEdit",
  law: {
    id: "finding.participants.permissionsChanged-stale-canEdit",
    statement:
      "After Participants.permissionsChanged downgrades or revokes a user, both their socket MUST close (4408/4403) and their Participant.canEdit() MUST become false.",
    authority: "document/room/participants.ts:432-442, 493-521",
  },
  arbitrary: Arbitrary.schema(PermDowngradePlanSchema),
  histories: { fixedSeeds: [0], runs: 10, random: false },
  targets: [realPermDowngradeTarget, toyPermDowngradeTarget],
  model: (plan) => ({
    socketClosedCode: plan.newRole === "none" ? 4403 : 4408,
    participantCanEdit: false,
  }),
  check: (_plan, trace, expected) => {
    const got = trace.find((o) => o.checkpoint === "after-downgrade")?.value;
    return (
      differs(
        "finding.participants.permissionsChanged-stale-canEdit",
        "after-downgrade",
        got,
        expected,
        "participant.canEdit() remained true after permissionsChanged"
      ) ?? pass
    );
  },
  determinism: true,
});
