// Executable failing laws documenting real bugs discovered in Erga System 4 (Page & Editor)
// on unchanged production code.
//
// Run:
//   ORACLE_TARGET=toy  bun test dev/oracles/page/page.findings.ts   # PASSES
//   ORACLE_TARGET=real bun test dev/oracles/page/page.findings.ts   # FAILS with shrunk counterexamples

import { Arbitrary, Schema } from "effect";
import { initial as realEditorInitial, RENEW_MS, step as realEditorStep } from "../../../client/shell/editor-state.ts";
import { rebase, rebaseOnce } from "../../../document/model/merge.ts";
import { checkNewName, isPage, pageAddress, resolvePage, TreeError } from "../../../document/model/pages.ts";
import { defineOracle, type Observation, pass, violation } from "../index.ts";
import { applyCm, isBalancedHtml } from "./probes.ts";
import {
  toyCheckNewName,
  toyEditorInitial,
  toyEditorStep,
  toyIsPage,
  toyPageAddress,
  toyRebase,
  toyRebaseOnce,
  toyResolvePage,
} from "./toy.ts";

const obsOf = (trace: readonly Observation[], cp: string) => trace.find((o) => o.checkpoint === cp)?.value;

// ---------------------------------------------------------------------------
// Finding 1: client/shell/editor-state.ts:108-114 — signed-out is not absorbing against late in-flight `key`
// ---------------------------------------------------------------------------

const LateKeySchema = Schema.Struct({
  keyId: Schema.Literals(["k1", "k2"]),
  editing: Schema.Boolean,
  ttl: Schema.Literals([RENEW_MS + 1_000, 3_600_000]),
});

defineOracle({
  id: "finding.editor-signed-out-absorbing",
  law: {
    id: "editor-signed-out-absorbing",
    statement: "Once signed-out sets key.status to 'out', a late in-flight key response must not resurrect status or edit mode.",
    authority: "client/shell/editor-state.ts:22,108-128",
  },
  arbitrary: Arbitrary.schema(LateKeySchema),
  histories: {
    fixedSeeds: [0],
    runs: 20,
    random: false,
    fixed: [{ name: "late-key-after-signed-out", history: { keyId: "k1", editing: true, ttl: 3_600_000 } }],
  },
  model: () => ({ status: "out" as const }),
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (h, observe) => {
        let s = realEditorInitial(h.editing, false, null);
        s = realEditorStep(s, { type: "tick" }, 1_000).state;
        s = realEditorStep(s, { type: "signed-out" }, 1_001).state;
        const r = realEditorStep(s, { type: "key", held: { key: h.keyId, expires: 1_002 + h.ttl } }, 1_002);
        observe("after", { status: r.state.key.status, effects: r.effects, told: r.state.told });
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive: (h, observe) => {
        let s = toyEditorInitial(h.editing, false, null);
        s = toyEditorStep(s, { type: "tick" }, 1_000).state;
        s = toyEditorStep(s, { type: "signed-out" }, 1_001).state;
        const r = toyEditorStep(s, { type: "key", held: { key: h.keyId, expires: 1_002 + h.ttl } }, 1_002);
        observe("after", { status: r.state.key.status, effects: r.effects, told: r.state.told });
      },
    },
  ],
  check: (_h, trace) => {
    const after = obsOf(trace, "after") as { status: string; effects: Record<string, unknown>; told: { mode: string } };
    if (after.status !== "out") {
      return violation("editor-signed-out-absorbing", "after", "late key resurrected state out of signed-out", {
        actual: after,
        expected: { status: "out" },
      });
    }
    return pass;
  },
  determinism: false,
});

// ---------------------------------------------------------------------------
// Finding 2: client/shell/editor-state.ts:108-111 — already-expired key fires note="started" without starting editor
// ---------------------------------------------------------------------------

const ExpiredKeySchema = Schema.Struct({
  keyId: Schema.Literals(["k-old", "k-skew"]),
  skewMs: Schema.Literals([0, 1, 60_000]),
});

defineOracle({
  id: "finding.editor-expired-key-no-false-started",
  law: {
    id: "editor-expired-key-no-false-started",
    statement:
      "Receiving an already-expired key (expires <= now) after a refusal must not emit note='started' while the editor stays in view mode.",
    authority: "client/shell/editor-state.ts:87-111",
  },
  arbitrary: Arbitrary.schema(ExpiredKeySchema),
  histories: {
    fixedSeeds: [0],
    runs: 20,
    random: false,
    fixed: [{ name: "expired-key-after-refused", history: { keyId: "k-old", skewMs: 1 } }],
  },
  model: () => ({}),
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (h, observe) => {
        let s = realEditorInitial(true, false, null);
        s = realEditorStep(s, { type: "tick" }, 1_000).state;
        s = realEditorStep(s, { type: "refused" }, 1_001).state;
        const r = realEditorStep(s, { type: "key", held: { key: h.keyId, expires: 1_002 - h.skewMs } }, 1_002);
        observe("after", { note: r.effects.note ?? null, told: r.state.told.mode, ask: r.effects.ask ?? false });
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive: (h, observe) => {
        let s = toyEditorInitial(true, false, null);
        s = toyEditorStep(s, { type: "tick" }, 1_000).state;
        s = toyEditorStep(s, { type: "refused" }, 1_001).state;
        const r = toyEditorStep(s, { type: "key", held: { key: h.keyId, expires: 1_002 - h.skewMs } }, 1_002);
        observe("after", { note: r.effects.note ?? null, told: r.state.told.mode, ask: r.effects.ask ?? false });
      },
    },
  ],
  check: (_h, trace) => {
    const after = obsOf(trace, "after") as { note: string | null; told: string };
    if (after.note === "started" && after.told === "view") {
      return violation(
        "editor-expired-key-no-false-started",
        "after",
        "emitted note='started' for an unusable expired key while still in view mode",
        {
          actual: after,
          expected: { note: null, told: "view" },
        }
      );
    }
    return pass;
  },
  determinism: false,
});

// ---------------------------------------------------------------------------
// Finding 3: document/model/pages.ts:131-141 — checkNewName allows nested paths under reserved /api and /doc
// ---------------------------------------------------------------------------

const NestedReservedSchema = Schema.Struct({
  top: Schema.Literals(["api", "API", "doc", "DOC"]),
  child: Schema.Literals(["index.html", "post.html", "sub"]),
  type: Schema.Literals(["page", "folder"]),
});

defineOracle({
  id: "finding.pages-reserved-top-prefix",
  law: {
    id: "pages-reserved-top-prefix",
    statement: "No page or folder may live under reserved top-level /api or /doc addresses (e.g. api/index.html collides with /api).",
    authority: "document/model/pages.ts:100-141",
  },
  arbitrary: Arbitrary.schema(NestedReservedSchema),
  histories: {
    fixedSeeds: [0],
    runs: 20,
    random: false,
    fixed: [{ name: "api-index-collision", history: { top: "api" as const, child: "index.html" as const, type: "page" as const } }],
  },
  model: () => ({ accepted: false }),
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (h, observe) => {
        const path = `${h.top}/${h.child}`;
        let accepted = true;
        try {
          checkNewName(path, h.type);
        } catch (e) {
          if (!(e instanceof TreeError)) throw e;
          accepted = false;
        }
        observe("check", { path, type: h.type, accepted });
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive: (h, observe) => {
        const path = `${h.top}/${h.child}`;
        observe("check", { path, type: h.type, accepted: toyCheckNewName(path, h.type) });
      },
    },
  ],
  check: (_h, trace) => {
    const res = obsOf(trace, "check") as { path: string; type: string; accepted: boolean };
    if (res.accepted) {
      return violation("pages-reserved-top-prefix", "check", `checkNewName accepted reserved top-level prefix path ${res.path}`, {
        actual: res.accepted,
        expected: false,
      });
    }
    return pass;
  },
  determinism: false,
});

// ---------------------------------------------------------------------------
// Finding 4: document/model/pages.ts:62,224-228,278-289 — uppercase .HTML breaks pageAddress <-> resolvePage roundtrip
// ---------------------------------------------------------------------------

const UpperHtmlSchema = Schema.Struct({
  file: Schema.Literals(["about.HTML", "INDEX.HTML", "blog/INDEX.HTML", "blog/post.HTML"]),
});

defineOracle({
  id: "finding.pages-uppercase-html-roundtrip",
  law: {
    id: "pages-uppercase-html-roundtrip",
    statement: "Any file accepted by isPage(file) (including .HTML) must round-trip through pageAddress(file) -> resolvePage.",
    authority: "document/model/pages.ts:62-64,224-294",
  },
  arbitrary: Arbitrary.schema(UpperHtmlSchema),
  histories: {
    fixedSeeds: [0],
    runs: 20,
    random: false,
    fixed: [
      { name: "about-upper-html", history: { file: "about.HTML" } },
      { name: "root-upper-index-html", history: { file: "INDEX.HTML" } },
    ],
  },
  model: () => ({}),
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (h, observe) => {
        const page = isPage(h.file);
        const addr = pageAddress(h.file);
        const found = resolvePage((p) => p === h.file, addr);
        observe("roundtrip", { file: h.file, isPage: page, addr, resolvedFile: found?.file ?? null });
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive: (h, observe) => {
        const page = toyIsPage(h.file);
        const addr = toyPageAddress(h.file);
        const found = toyResolvePage((p) => p === h.file, addr);
        observe("roundtrip", { file: h.file, isPage: page, addr, resolvedFile: found?.file ?? null });
      },
    },
  ],
  check: (_h, trace) => {
    const rt = obsOf(trace, "roundtrip") as { file: string; isPage: boolean; addr: string; resolvedFile: string | null };
    if (rt.isPage && rt.file.toLowerCase() === "index.html" && rt.addr !== "") {
      return violation("pages-uppercase-html-roundtrip", "roundtrip", `pageAddress(${rt.file}) did not map root index to ""`, {
        actual: rt.addr,
        expected: "",
      });
    }
    if (rt.isPage && rt.resolvedFile !== rt.file) {
      return violation(
        "pages-uppercase-html-roundtrip",
        "roundtrip",
        `resolvePage(pageAddress(${rt.file})) failed to resolve back to ${rt.file}`,
        {
          actual: rt.resolvedFile,
          expected: rt.file,
        }
      );
    }
    return pass;
  },
  determinism: false,
});

// ---------------------------------------------------------------------------
// Finding 5: document/model/merge.ts:338-342 — rebase corrupts HTML tags on concurrent attr edit / delete + sibling insert
// ---------------------------------------------------------------------------

const RebaseHtmlBugSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("attr-edit-vs-remove"),
    tag: Schema.Literals(["p", "li", "div", "section"]),
    oldVal: Schema.Literals(["a", "old"]),
    newVal: Schema.Literals(["b", "new"]),
    body: Schema.Literals(["x", "hello"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("delete-vs-retag-and-insert"),
    oldTag: Schema.Literals(["h2", "p"]),
    newTag: Schema.Literals(["div", "section"]),
    body: Schema.Literals(["item", "note"]),
  }),
]);

type RebaseHtmlBug = typeof RebaseHtmlBugSchema.Type;

function resolveHtmlBug(h: RebaseHtmlBug): { base: string; cur: string; inc: string } {
  if (h.kind === "attr-edit-vs-remove") {
    return {
      base: `<${h.tag} class="${h.oldVal}">${h.body}</${h.tag}>`,
      cur: `<${h.tag} class="${h.newVal}">${h.body}</${h.tag}>`,
      inc: `<${h.tag}>${h.body}</${h.tag}>`,
    };
  }
  return {
    base: `<${h.oldTag} id="a">${h.body}</${h.oldTag}>\n<${h.oldTag}>${h.body}</${h.oldTag}>`,
    cur: `<${h.oldTag}>${h.body}</${h.oldTag}>`,
    inc: `<${h.newTag} id="a">${h.body}</${h.newTag}>\n<p>done.</p>\n<${h.oldTag}>${h.body}</${h.oldTag}>`,
  };
}

defineOracle({
  id: "finding.merge-rebase-html-tag-integrity",
  law: {
    id: "merge-rebase-html-tag-integrity",
    statement: "Concurrent valid HTML edits merged via rebase must always leave HTML tags syntactically valid and balanced.",
    authority: "document/model/merge.ts:152-168,338-342",
  },
  arbitrary: Arbitrary.schema(RebaseHtmlBugSchema),
  resolve: resolveHtmlBug,
  histories: {
    fixedSeeds: [0],
    runs: 25,
    random: false,
    fixed: [
      { name: "attr-edit-vs-remove-minimal", history: { kind: "attr-edit-vs-remove", tag: "p", oldVal: "a", newVal: "b", body: "x" } },
      { name: "delete-vs-retag-and-insert", history: { kind: "delete-vs-retag-and-insert", oldTag: "h2", newTag: "div", body: "item" } },
    ],
  },
  model: () => ({ balanced: true }),
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (p, observe) => {
        const merged = applyCm(p.cur, rebase(p.base, p.cur, p.inc));
        observe("merged", { merged, balanced: isBalancedHtml(merged) });
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive: (p, observe) => {
        const merged = toyRebase(p.base, p.cur, p.inc);
        observe("merged", { merged, balanced: isBalancedHtml(merged) });
      },
    },
  ],
  check: (_p, trace) => {
    const m = obsOf(trace, "merged") as { merged: string; balanced: boolean };
    if (!m.balanced) {
      return violation("merge-rebase-html-tag-integrity", "merged", "rebase corrupted HTML tag syntax/balance", {
        actual: m.merged,
        expected: "balanced valid HTML",
      });
    }
    return pass;
  },
  determinism: false,
});

// ---------------------------------------------------------------------------
// Finding 6: document/model/merge.ts:356-381 — rebaseOnce deletes unchanged blocks & duplicates shared suffixes
// ---------------------------------------------------------------------------

const RebaseOnceBugSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("unchanged-block-loss"),
    a: Schema.Literals(["a", "first"]),
    b: Schema.Literals(["b", "keep"]),
    c: Schema.Literals(["c", "cur"]),
    d: Schema.Literals(["d", "inc"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("shared-suffix-dup"),
    title: Schema.Literals(["Plan", "Notes"]),
    shared: Schema.Literals([", twice", " draft"]),
    curTail: Schema.Literals([" local", " unsent"]),
    incTail: Schema.Literals([" remote", " lost"]),
  }),
]);

type RebaseOnceBug = typeof RebaseOnceBugSchema.Type;

function resolveOnceBug(h: RebaseOnceBug): {
  kind: RebaseOnceBug["kind"];
  base: string;
  cur: string;
  inc: string;
  mustKeep: string;
  mustNotDup?: string;
} {
  if (h.kind === "unchanged-block-loss") {
    return {
      kind: h.kind,
      base: `<p>${h.a}</p>\n<p>${h.b}</p>`,
      cur: `<p>${h.b}</p>\n<p>${h.c}</p>`,
      inc: `<p>${h.a}</p>\n<p>${h.b}</p>\n<p>${h.d}</p>`,
      mustKeep: `<p>${h.b}</p>`,
    };
  }
  return {
    kind: h.kind,
    base: `<h1>${h.title}</h1>`,
    cur: `<h1>${h.title}${h.shared}${h.curTail}</h1>`,
    inc: `<h1>${h.title}${h.shared}${h.incTail}</h1>`,
    mustKeep: h.shared,
    mustNotDup: h.shared,
  };
}

defineOracle({
  id: "finding.merge-rebaseOnce-ancestor-and-dedup",
  law: {
    id: "merge-rebaseOnce-ancestor-and-dedup",
    statement:
      "rebaseOnce must never delete a block present unchanged in base, current, and incoming, and must not duplicate a shared suffix when both replicas kept typing after it.",
    authority: "document/model/merge.ts:345-381",
  },
  arbitrary: Arbitrary.schema(RebaseOnceBugSchema),
  resolve: resolveOnceBug,
  histories: {
    fixedSeeds: [0],
    runs: 25,
    random: false,
    fixed: [
      { name: "unchanged-block-deleted", history: { kind: "unchanged-block-loss", a: "a", b: "b", c: "c", d: "d" } },
      {
        name: "shared-suffix-duplicated",
        history: { kind: "shared-suffix-dup", title: "Plan", shared: ", twice", curTail: " local", incTail: " remote" },
      },
    ],
  },
  model: () => ({}),
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (p, observe) => {
        const merged = applyCm(p.cur, rebaseOnce(p.base, p.cur, p.inc));
        observe("merged", merged);
      },
    },
    {
      name: "toy",
      kind: "toy",
      drive: (p, observe) => {
        observe("merged", toyRebaseOnce(p.base, p.cur, p.inc));
      },
    },
  ],
  check: (p, trace) => {
    const merged = obsOf(trace, "merged") as string;
    if (!merged.includes(p.mustKeep)) {
      return violation("merge-rebaseOnce-ancestor-and-dedup", "merged", `rebaseOnce dropped unchanged block ${p.mustKeep}`, {
        actual: merged,
        expected: `contains ${p.mustKeep}`,
      });
    }
    if (p.mustNotDup && merged.indexOf(p.mustNotDup) !== merged.lastIndexOf(p.mustNotDup)) {
      return violation(
        "merge-rebaseOnce-ancestor-and-dedup",
        "merged",
        `rebaseOnce duplicated shared edit ${JSON.stringify(p.mustNotDup)}`,
        {
          actual: merged,
          expected: `single occurrence of ${JSON.stringify(p.mustNotDup)}`,
        }
      );
    }
    return pass;
  },
  determinism: false,
});
