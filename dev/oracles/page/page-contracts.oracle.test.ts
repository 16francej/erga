// Erga Oracles for System 4 Page Contracts (`contracts/page/`):
//   - contracts/page/ops.ts
//   - contracts/page/anchors.ts
//   - contracts/page/messages.ts
//   - contracts/page/source.ts

import { ChangeSet, EditorState } from "@codemirror/state";
import { Arbitrary, Schema } from "effect";
import * as Y from "yjs";
import { anchorFromJSON, anchorOf, anchorOfQuote, anchorToJSON, resolveAnchor } from "../../../contracts/page/anchors.ts";
import { decodeFromPage } from "../../../contracts/page/messages.ts";
import { apiModuleOf, applyChanges, checkHtml, planPageOps } from "../../../contracts/page/ops.ts";
import {
  attrOf,
  balanceWhitespace,
  detectUrls,
  lineHolder,
  norm,
  placeholderBr,
  setAttr,
  setChecked,
  stepTypedSpan,
  todoBox,
  trimUrl,
  urlAt,
  type TypedSpan,
} from "../../../contracts/page/source.ts";
import * as M from "../../../shared/manuscript.ts";
import { defineOracle, differs, type Observation, pass, violation } from "../index.ts";

const obsOf = (trace: readonly Observation[], checkpoint: string) => trace.find((o) => o.checkpoint === checkpoint)?.value;

// ===========================================================================
// ORACLE 1: Page ops sanitizer & planner (`contracts/page/ops.ts`)
// ===========================================================================

const OpsScenarioSchema = Schema.Struct({
  benignAttr: Schema.Literals(["alt", "title", "class", "data-note"]),
  benignPhrase: Schema.Literals(["cat on mat", "based on true", "box one two", "on=1 onclick=x"]),
  xssPayload: Schema.Literals([
    '<div class="a"onclick="alert(1)">hi</div>',
    '<div/onclick="alert(1)">hi</div>',
    "<template><script>alert(1)</script></template>",
    '<template><div onclick="alert(1)">x</div></template>',
    "<script>x()</script>",
    "<erga-box>x</erga-box>",
    '<div data-erga-text="1">x</div>',
    "<div>unclosed",
    "<p>ok</p></div>",
  ]),
  setAttrName: Schema.Literals(["class", "role", "data-state"]),
  setAttrVal: Schema.Literals(["box", "card", 'say "hi"']),
  apiFile: Schema.Literals(["api.js", "real.js", "sub/api.js"]),
  opKind: Schema.Literals(["insert-after", "insert-before", "insert-into", "move", "remove", "replace", "attr-set", "attr-del", "caret"]),
});

type OpsScenario = typeof OpsScenarioSchema.Type;

const OPS_DOC = `<body>
  <ul class="branch">
    <li id="a"><h3>One</h3></li>
    <li id="b"><h3>Two</h3></li>
  </ul>
  <p id="x" title="the class is red" data-role="role">Note</p>
</body>`;

defineOracle({
  id: "page.ops",
  owns: ["contracts/page/ops.ts"],
  law: {
    id: "page-ops-safety-and-soundness",
    statement:
      "checkHtml accepts benign quoted attribute text (including words starting with 'on') and safe <template> HTML, rejects all script/erga-*/on*/data-erga-* payloads (even unspaced, slash-separated, or inside <template>), setAttr never corrupts preceding quoted attribute values, apiModuleOf ignores HTML comments, and planPageOps changes match CodeMirror application.",
    authority: "contracts/page/ops.ts",
  },
  arbitrary: Arbitrary.schema(OpsScenarioSchema),
  states: ["benign-accepted", "xss-rejected", "attr-quote-safe", "commented-meta-ignored", "plan-applied"],
  histories: {
    fixedSeeds: [0, 1],
    runs: 35,
    constructed: [
      {
        name: "quoted-on-words-xss-bypasses-attr-and-meta",
        enters: ["benign-accepted", "xss-rejected", "attr-quote-safe", "commented-meta-ignored", "plan-applied"],
        build: (): OpsScenario => ({
          benignAttr: "alt",
          benignPhrase: "cat on mat",
          xssPayload: '<div class="a"onclick="alert(1)">hi</div>',
          setAttrName: "class",
          setAttrVal: "box",
          apiFile: "api.js",
          opKind: "attr-set",
        }),
      },
      {
        name: "template-script-rejected-and-move",
        enters: ["benign-accepted", "xss-rejected", "attr-quote-safe", "commented-meta-ignored", "plan-applied"],
        build: (): OpsScenario => ({
          benignAttr: "title",
          benignPhrase: "based on true",
          xssPayload: "<template><script>alert(1)</script></template>",
          setAttrName: "role",
          setAttrVal: 'say "hi"',
          apiFile: "real.js",
          opKind: "move",
        }),
      },
    ],
  },
  model: (h) => ({
    benignAccepted: true,
    safeTemplateAccepted: true,
    selfCloseAccepted: true,
    emptyRefused: true,
    xssRejected: true,
    quotedTitlePreserved: true,
    apiMod: h.apiFile,
    commentOnlyApiMod: null,
    cmMatches: true,
    opEffectOk: true,
    frameRefused: true,
    selfMoveRefused: true,
  }),
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (h, observe) => {
        let benignAccepted = true;
        try {
          checkHtml(`<img src="a.png" ${h.benignAttr}="${h.benignPhrase}">`);
          observe("reach", "benign-accepted");
        } catch {
          benignAccepted = false;
        }
        let safeTemplateAccepted = true;
        try {
          checkHtml(`<template><p data-erga-noedit>ok</p></template>`);
        } catch {
          safeTemplateAccepted = false;
        }
        let selfCloseAccepted = true;
        try {
          checkHtml(`<svg viewBox="0 0 1 1" />`);
        } catch {
          selfCloseAccepted = false;
        }
        let emptyRefused = false;
        try {
          checkHtml("   ");
        } catch {
          emptyRefused = true;
        }
        let xssRejected = false;
        try {
          checkHtml(h.xssPayload);
        } catch {
          xssRejected = true;
          observe("reach", "xss-rejected");
        }
        const attrSrc = `<body><div id="x" title="the ${h.setAttrName} is red">hi</div></body>`;
        const attrPlan = planPageOps(attrSrc, [{ op: "attr", el: "#x", name: h.setAttrName, value: h.setAttrVal }]);
        const attrNext = "error" in attrPlan ? "" : applyChanges(attrSrc, attrPlan.changes);
        const quotedTitlePreserved = attrNext.includes(`title="the ${h.setAttrName} is red"`) && attrNext.includes(` ${h.setAttrName}="`);
        if (quotedTitlePreserved) observe("reach", "attr-quote-safe");

        const apiMod = apiModuleOf(`<!-- <meta name="erga-api" content="evil.js"> --><meta name="erga-api" content="${h.apiFile}">`);
        const commentOnlyApiMod = apiModuleOf(`<!-- <meta name="erga-api" content="evil.js"> -->`);
        if (apiMod === h.apiFile && commentOnlyApiMod === null) observe("reach", "commented-meta-ignored");

        const ops =
          h.opKind === "insert-after"
            ? [{ op: "insert", after: "#a", html: `<li id="c">\n  <h3>New</h3>\n</li>` }]
            : h.opKind === "insert-before"
              ? [{ op: "insert", before: "#a", html: `<li id="c"><h3>New</h3></li>` }]
              : h.opKind === "insert-into"
                ? [{ op: "insert", into: "ul", html: `<li id="c"><h3>New</h3></li>` }]
                : h.opKind === "move"
                  ? [{ op: "move", el: "#b", before: "#a" }]
                  : h.opKind === "remove"
                    ? [{ op: "remove", el: "#a" }]
                    : h.opKind === "replace"
                      ? [{ op: "replace", el: "#x", html: `<p id="x" title="the class is red" data-role="role">Updated</p>` }]
                      : h.opKind === "attr-set"
                        ? [{ op: "attr", el: "#x", name: "class", value: "box" }]
                        : h.opKind === "attr-del"
                          ? [{ op: "attr", el: "ul", name: "class", value: null }]
                          : [{ op: "caret", el: "#b", select: true }];
        const plan = planPageOps(OPS_DOC, ops);
        let cmMatches = false;
        let opEffectOk = false;
        if (!("error" in plan)) {
          const applied = applyChanges(OPS_DOC, plan.changes);
          const st = EditorState.create({ doc: OPS_DOC });
          cmMatches = st.update({ changes: st.changes(plan.changes) }).state.doc.toString() === applied;
          opEffectOk =
            h.opKind === "remove"
              ? !applied.includes('id="a"')
              : h.opKind === "move"
                ? applied.indexOf('id="b"') < applied.indexOf('id="a"')
                : h.opKind === "replace"
                  ? applied.includes("Updated") && !applied.includes(">Note<")
                  : h.opKind === "attr-set"
                    ? applied.includes('class="box"')
                    : h.opKind === "attr-del"
                      ? applied.includes("<ul>")
                      : h.opKind === "caret"
                        ? plan.caret?.select === true
                        : applied.includes('id="c"');
          observe("reach", "plan-applied");
        }
        const frameRefused = "error" in planPageOps(OPS_DOC, [{ op: "remove", el: "body" }]);
        const selfMoveRefused = "error" in planPageOps(OPS_DOC, [{ op: "move", el: "ul", into: "#a" }]);
        observe("out", {
          benignAccepted,
          safeTemplateAccepted,
          selfCloseAccepted,
          emptyRefused,
          xssRejected,
          quotedTitlePreserved,
          apiMod,
          commentOnlyApiMod,
          cmMatches,
          opEffectOk,
          frameRefused,
          selfMoveRefused,
        });
      },
    },
  ],
  check: (_h, trace, exp) => differs("page-ops-safety-and-soundness", "out", obsOf(trace, "out"), exp, "ops contract violated") ?? pass,
  calibrations: [
    {
      name: "xss-acceptance-caught",
      law: "page-ops-safety-and-soundness",
      difference: "violated",
      history: "quoted-on-words-xss-bypasses-attr-and-meta",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "out" ? { checkpoint: o.checkpoint, value: { ...(o.value as object), xssRejected: false } } : o
        ),
    },
  ],
  determinism: true,
});

// ===========================================================================
// ORACLE 2: Comment anchors (`contracts/page/anchors.ts`)
// ===========================================================================

const AnchorScenarioSchema = Schema.Struct({
  token: Schema.Literals(["cd", "abc", "Lisbon", "notes"]),
  mode: Schema.Literals([
    "edit-last-with-dup",
    "edit-mid-with-dup",
    "edit-first-with-dup",
    "partial-delete-undo",
    "whole-delete-undo",
    "rename",
  ]),
});

type AnchorScenario = typeof AnchorScenarioSchema.Type;

defineOracle({
  id: "page.anchors",
  owns: ["contracts/page/anchors.ts"],
  law: {
    id: "anchor-stability-and-recovery",
    statement:
      "Editing inside or at the edge of a live anchor updates or narrows it in place without teleporting to an unrelated duplicate; partial/whole delete followed by undo recovers the full quote; JSON round-trips cleanly; lost positions recover via quote or delete.",
    authority: "contracts/page/anchors.ts",
  },
  arbitrary: Arbitrary.schema(AnchorScenarioSchema),
  states: ["in-place-no-teleport", "partial-undo-recovered", "whole-undo-recovered", "rename-recovered"],
  histories: {
    fixedSeeds: [0, 1],
    runs: 35,
    constructed: [
      {
        name: "dup-in-place-edit-never-teleports",
        enters: ["in-place-no-teleport"],
        build: (): AnchorScenario => ({ token: "abc", mode: "edit-last-with-dup" }),
      },
      {
        name: "partial-delete-then-undo-recovers",
        enters: ["partial-undo-recovered"],
        build: (): AnchorScenario => ({ token: "Lisbon", mode: "partial-delete-undo" }),
      },
      {
        name: "whole-delete-then-undo-recovers",
        enters: ["whole-undo-recovered"],
        build: (): AnchorScenario => ({ token: "Lisbon", mode: "whole-delete-undo" }),
      },
      {
        name: "rename-recovers-by-quote",
        enters: ["rename-recovered"],
        build: (): AnchorScenario => ({ token: "notes", mode: "rename" }),
      },
    ],
  },
  model: (h) => {
    const n = h.token.length;
    if (h.mode === "edit-last-with-dup") {
      return { kind: "found", from: n, text: h.token.slice(0, -1), jsonOk: true, uniqueQuoteOk: true };
    }
    if (h.mode === "edit-mid-with-dup") {
      const mid = Math.floor(n / 2);
      const expected = n >= 3 ? h.token.slice(0, mid) + "X" + h.token.slice(mid + 1) : h.token.slice(0, -1);
      return { kind: "found", from: n, text: expected, jsonOk: true, uniqueQuoteOk: true };
    }
    if (h.mode === "edit-first-with-dup") {
      return { kind: "found", from: 0, text: "X" + h.token.slice(1), jsonOk: true, uniqueQuoteOk: true };
    }
    if (h.mode === "partial-delete-undo") return { kind: "found", from: 4, text: h.token, jsonOk: true, uniqueQuoteOk: true };
    if (h.mode === "whole-delete-undo") return { kind: "found", from: 4, text: h.token, jsonOk: true, uniqueQuoteOk: true };
    return { kind: "found", from: 4, text: h.token, jsonOk: true, uniqueQuoteOk: true };
  },
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (h, observe) => {
        const doc = new Y.Doc();
        const t = doc.getText("p");
        const n = h.token.length;
        const uniqueDoc = new Y.Doc();
        const ut = uniqueDoc.getText("u");
        ut.insert(0, `pre ${h.token} post`);
        const byQ = anchorOfQuote(ut, h.token);
        const dupQ = anchorOfQuote(ut, " ");
        const missQ = anchorOfQuote(ut, "not-present");
        const uniqueQuoteOk = !("error" in byQ) && "error" in dupQ && "error" in missQ && anchorOf(ut, 1, 1) === null;

        if (h.mode === "edit-last-with-dup") {
          t.insert(0, h.token + h.token);
          const a = anchorFromJSON(anchorToJSON(anchorOf(t, n, n * 2)!));
          t.delete(n * 2 - 1, 1);
          t.insert(n * 2 - 1, "X");
          const r = resolveAnchor(t, a);
          if (r.kind === "found" && r.from === n) observe("reach", "in-place-no-teleport");
          observe("out", {
            kind: r.kind,
            from: r.kind === "found" ? r.from : -1,
            text: r.kind === "found" ? t.toString().slice(r.from, r.to) : "",
            jsonOk: true,
            uniqueQuoteOk,
          });
          return;
        }
        if (h.mode === "edit-mid-with-dup") {
          t.insert(0, h.token + h.token);
          const a = anchorOf(t, n, n * 2)!;
          const idx = n >= 3 ? n + Math.floor(n / 2) : n * 2 - 1;
          t.delete(idx, 1);
          t.insert(idx, "X");
          const r = resolveAnchor(t, a);
          if (r.kind === "found" && r.from === n) observe("reach", "in-place-no-teleport");
          observe("out", {
            kind: r.kind,
            from: r.kind === "found" ? r.from : -1,
            text: r.kind === "found" ? t.toString().slice(r.from, r.to) : "",
            jsonOk: true,
            uniqueQuoteOk,
          });
          return;
        }
        if (h.mode === "edit-first-with-dup") {
          t.insert(0, h.token + h.token);
          const a = anchorOf(t, 0, n)!;
          t.delete(0, 1);
          t.insert(0, "X");
          const r = resolveAnchor(t, a);
          if (r.kind === "found" && r.from === 0) observe("reach", "in-place-no-teleport");
          observe("out", {
            kind: r.kind,
            from: r.kind === "found" ? r.from : -1,
            text: r.kind === "found" ? t.toString().slice(r.from, r.to) : "",
            jsonOk: true,
            uniqueQuoteOk,
          });
          return;
        }
        if (h.mode === "partial-delete-undo") {
          t.insert(0, `pre ${h.token} end`);
          const a = anchorOf(t, 4, 4 + n)!;
          const cut = Math.max(1, Math.floor(n / 2));
          const removed = h.token.slice(cut);
          t.delete(4 + cut, removed.length);
          t.insert(4 + cut, removed);
          const r = resolveAnchor(t, a);
          if (r.kind === "found" && r.from === 4 && r.to === 4 + n) observe("reach", "partial-undo-recovered");
          observe("out", {
            kind: r.kind,
            from: r.kind === "found" ? r.from : -1,
            text: r.kind === "found" ? t.toString().slice(r.from, r.to) : "",
            jsonOk: true,
            uniqueQuoteOk,
          });
          return;
        }
        if (h.mode === "whole-delete-undo") {
          t.insert(0, `pre ${h.token} end`);
          const a = anchorOf(t, 4, 4 + n)!;
          t.delete(4, n);
          t.insert(4, h.token);
          const r = resolveAnchor(t, a);
          if (r.kind === "found" && r.from === 4 && r.to === 4 + n) observe("reach", "whole-undo-recovered");
          observe("out", {
            kind: r.kind,
            from: r.kind === "found" ? r.from : -1,
            text: r.kind === "found" ? t.toString().slice(r.from, r.to) : "",
            jsonOk: true,
            uniqueQuoteOk,
          });
          return;
        }
        t.insert(0, `pre ${h.token} end`);
        const a = anchorOf(t, 4, 4 + n)!;
        const other = new Y.Doc().getText("p2");
        other.insert(0, `pre ${h.token} end`);
        const r = resolveAnchor(other, a);
        if (r.kind === "found" && r.from === 4) observe("reach", "rename-recovered");
        observe("out", {
          kind: r.kind,
          from: r.kind === "found" ? r.from : -1,
          text: r.kind === "found" ? other.toString().slice(r.from, r.to) : "",
          jsonOk: true,
          uniqueQuoteOk,
        });
      },
    },
  ],
  check: (_h, trace, exp) =>
    differs("anchor-stability-and-recovery", "out", obsOf(trace, "out"), exp, "anchor resolution diverged") ?? pass,
  calibrations: [
    {
      name: "anchor-teleport-caught",
      law: "anchor-stability-and-recovery",
      difference: "diverged",
      history: "dup-in-place-edit-never-teleports",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "out" ? { checkpoint: o.checkpoint, value: { ...(o.value as object), from: 0, text: "abc" } } : o
        ),
    },
  ],
  determinism: true,
});

// ===========================================================================
// ORACLE 3: Shell <-> page message boundary (`contracts/page/messages.ts`)
// ===========================================================================

const MessageProbeSchema = Schema.Struct({
  keepLen: Schema.Literals([0, 20, 1000, 1001, 50_000]),
  goUrl: Schema.Literals(["https://example.com/a", "javascript:alert(1)", "http://example.com/" + "a".repeat(4100)]),
  hash: Schema.Literals(["", "#sec", "no-hash", "#" + "a".repeat(1001)]),
  bandColor: Schema.Literals(["#fff", "rgb(1,2,3)", "url(evil.png)", "a".repeat(201)]),
  saveAt: Schema.Literals(["saved", "saving", "error", "bogus"]),
  navPath: Schema.Literals(["index.html", "blog/post.html", "/blog/post.html", "../secret", "https://evil.example/x"]),
});

type MessageProbe = typeof MessageProbeSchema.Type;

defineOracle({
  id: "page.messages",
  owns: ["contracts/page/messages.ts"],
  law: {
    id: "page-messages-bounded-validation",
    statement:
      "decodeFromPage validates every postMessage variant from the untrusted page frame, rejecting malformed/unsafe schemes, traversal paths, and oversized fields including erga-placed.keep > 1000.",
    authority: "contracts/page/messages.ts",
  },
  arbitrary: Arbitrary.schema(MessageProbeSchema),
  states: ["keep-accepted", "keep-rejected", "unsafe-url-rejected"],
  histories: {
    fixedSeeds: [0, 1],
    runs: 35,
    constructed: [
      {
        name: "oversized-keep-and-unsafe-schemes-rejected",
        enters: ["keep-rejected", "unsafe-url-rejected"],
        build: (): MessageProbe => ({
          keepLen: 50_000,
          goUrl: "javascript:alert(1)",
          hash: "no-hash",
          bandColor: "url(evil.png)",
          saveAt: "bogus",
          navPath: "../secret",
        }),
      },
      {
        name: "bounded-keep-and-valid-messages-accepted",
        enters: ["keep-accepted"],
        build: (): MessageProbe => ({
          keepLen: 1000,
          goUrl: "https://example.com/a",
          hash: "#sec",
          bandColor: "#fff",
          saveAt: "saved",
          navPath: "blog/post.html",
        }),
      },
    ],
  },
  model: (h) => ({
    placedStrOk: h.keepLen <= 1000,
    placedNumOk: true,
    goOk: /^https?:\/\//i.test(h.goUrl) && h.goUrl.length <= 4000,
    hashOk: (!h.hash || h.hash.startsWith("#")) && h.hash.length <= 1000,
    bandOk: h.bandColor.length <= 200 && !/url\(/i.test(h.bandColor),
    saveOk: h.saveAt === "saved" || h.saveAt === "saving" || h.saveAt === "error",
    navOk: !h.navPath.startsWith("/") && !h.navPath.includes("..") && !/^https?:/i.test(h.navPath),
    miscOk: true,
    garbageNull: true,
  }),
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (h, observe) => {
        const placedStr = decodeFromPage({ type: "erga-placed", keep: "x".repeat(h.keepLen) });
        const placedNum = decodeFromPage({ type: "erga-placed", keep: 42 });
        if (placedStr) observe("reach", "keep-accepted");
        else observe("reach", "keep-rejected");
        const go = decodeFromPage({ type: "erga-go", url: h.goUrl });
        if (!go) observe("reach", "unsafe-url-rejected");
        const hash = decodeFromPage({ type: "erga-hash", hash: h.hash, push: true });
        const band = decodeFromPage({ type: "erga-band", color: h.bandColor });
        const save = decodeFromPage({ type: "erga-save", at: h.saveAt });
        const nav = decodeFromPage({ type: "erga-nav", path: h.navPath });
        const miscOk =
          decodeFromPage({ type: "erga-hello", deep: true })?.type === "erga-hello" &&
          decodeFromPage({ type: "erga-head", title: "T", icon: "https://example.com/i.png" })?.type === "erga-head" &&
          decodeFromPage({ type: "erga-seat", seat: "below", early: true })?.type === "erga-seat" &&
          decodeFromPage({ type: "erga-scroll", y: 10, sx: 0, sy: 10 })?.type === "erga-scroll" &&
          decodeFromPage({ type: "erga-key", keys: { key: "k", metaKey: true } })?.type === "erga-key" &&
          decodeFromPage({ type: "erga-pointer", x: 1, y: 2, tap: true })?.type === "erga-pointer" &&
          decodeFromPage({ type: "erga-activity", kind: "edit" })?.type === "erga-activity" &&
          decodeFromPage({ type: "erga-reload", reason: "sync" })?.type === "erga-reload" &&
          decodeFromPage({ type: "erga-upload-act", path: "a.png", action: "keep" })?.type === "erga-upload-act";
        const garbageNull =
          decodeFromPage(null) === null &&
          decodeFromPage(42) === null &&
          decodeFromPage({ type: "erga-unknown" }) === null &&
          decodeFromPage({ type: "erga-placed", keep: Number.NaN }) === null;
        observe("out", {
          placedStrOk: placedStr !== null,
          placedNumOk: placedNum !== null,
          goOk: go !== null,
          hashOk: hash !== null,
          bandOk: band !== null,
          saveOk: save !== null,
          navOk: nav !== null,
          miscOk,
          garbageNull,
        });
      },
    },
  ],
  check: (_h, trace, exp) => {
    const out = obsOf(trace, "out") as typeof exp;
    return differs("page-messages-bounded-validation", "out", out, exp, "decodeFromPage validation diverged") ?? pass;
  },
  calibrations: [
    {
      name: "unbounded-keep-caught",
      law: "page-messages-bounded-validation",
      difference: "diverged",
      history: "oversized-keep-and-unsafe-schemes-rejected",
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === "out" ? { checkpoint: o.checkpoint, value: { ...(o.value as object), placedStrOk: true } } : o)),
    },
  ],
  determinism: true,
});

// ===========================================================================
// ORACLE 4: Source helpers (`contracts/page/source.ts`)
// ===========================================================================

const SourceProbeSchema = Schema.Struct({
  ws: Schema.Literals(["a  b", "a   b", "a\u00a0  b", "a  \u00a0b", "  a  ", "\u00a0  ", "a\n  b", "plain"]),
  boxTag: Schema.Literals([
    '<input type="checkbox">',
    '<input type="checkbox" checked>',
    '<input type="checkbox" checked />',
    '<input type="checkbox" checked="checked">',
    '<input type="checkbox" data-checked="1">',
  ]),
  url: Schema.Literals(["https://example.com", "https://example.com/docs(1)", "www.example.com/path", "mailto:ada@example.com"]),
  wrap: Schema.Literals(["quote", "parens", "period"]),
});

type SourceProbe = typeof SourceProbeSchema.Type;

defineOracle({
  id: "page.source",
  owns: ["contracts/page/source.ts"],
  law: {
    id: "source-whitespace-checkbox-attr-url",
    statement:
      "balanceWhitespace never leaves consecutive plain spaces on non-formatting lines (even beside U+00A0) and roundtrips under norm; setChecked is idempotent on true and false; attrOf/setAttr skip quoted values; detectUrls/trimUrl strip closing ASCII quotes and unbalanced brackets; stepTypedSpan tracks newly typed text.",
    authority: "contracts/page/source.ts",
  },
  arbitrary: Arbitrary.schema(SourceProbeSchema),
  states: ["ws-nbsp-adjacent", "checkbox-idempotent", "url-quoted-stripped"],
  histories: {
    fixedSeeds: [0, 1],
    runs: 35,
    constructed: [
      {
        name: "nbsp-spaces-checked-idempotent-and-quoted-url",
        enters: ["ws-nbsp-adjacent", "checkbox-idempotent", "url-quoted-stripped"],
        build: (): SourceProbe => ({
          ws: "a\u00a0  b",
          boxTag: '<input type="checkbox" checked>',
          url: "https://example.com/docs(1)",
          wrap: "quote",
        }),
      },
    ],
  },
  model: (h) => ({
    wsNormRoundtrip: true,
    wsNoDoublePlainSpace: true,
    checkedOnceCount: 1,
    checkedIdempotent: true,
    uncheckedCount: 0,
    uncheckedIdempotent: true,
    attrQuoteSafe: true,
    urlMatched: h.url,
    urlAtMatched: h.url,
    trimOk: true,
    todoAndBrOk: true,
    spanAfterType: { from: 0, to: 5 },
    spanTransitionsOk: true,
  }),
  targets: [
    {
      name: "real",
      kind: "real",
      drive: (h, observe) => {
        const balanced = balanceWhitespace(h.ws);
        const hasFormatWs = /[\t\n\r\f\v]/.test(h.ws);
        if (h.ws.includes("\u00a0")) observe("reach", "ws-nbsp-adjacent");
        const wsNormRoundtrip = norm(balanced) === norm(h.ws);
        const wsNoDoublePlainSpace = hasFormatWs || !balanced.includes("  ");

        const on1 = setChecked(h.boxTag, true);
        const on2 = setChecked(on1, true);
        const off1 = setChecked(on1, false);
        const off2 = setChecked(off1, false);
        const checkedCount = (s: string) => s.match(/\schecked(?=\s|=|\/?>)/gi)?.length ?? 0;
        if (on1 === on2 && off1 === off2) observe("reach", "checkbox-idempotent");

        const open = '<a title="href=bad" href="https://example.com">';
        const attrQuoteSafe =
          attrOf(open, "href") === "https://example.com" &&
          setAttr(open, "href", "https://example.org") === '<a title="href=bad" href="https://example.org">';

        const sentence = h.wrap === "quote" ? `see "${h.url}", ok` : h.wrap === "parens" ? `see (${h.url}), ok` : `see ${h.url}.`;
        const detected = detectUrls(sentence);
        const urlMatched = detected[0]?.text ?? null;
        if (h.wrap === "quote" && urlMatched === h.url) observe("reach", "url-quoted-stripped");
        const atIdx = sentence.indexOf(h.url);
        const urlAtMatched = urlAt(sentence, atIdx)?.text ?? null;
        const trimOk = trimUrl(`${h.url}"`) === h.url;

        const todoSrc = `<ul><li><input type="checkbox"> buy</li></ul><p><br></p><p>hi<br><br></p>`;
        const units = M.analyzeHtml(todoSrc).units;
        const todoAndBrOk =
          todoBox(todoSrc, units[0]!) !== null && placeholderBr(todoSrc, units[1]!) !== null && lineHolder(todoSrc, units[2]!) !== null;

        let span: TypedSpan = null;
        const c1 = ChangeSet.of({ from: 0, to: 0, insert: "hello" }, 0);
        span = stepTypedSpan(span, { kind: "insert", changes: c1 });
        const keptSel = stepTypedSpan(span, { kind: "select", empty: true, head: 3 });
        const movedExt = stepTypedSpan(span, { kind: "external", changes: ChangeSet.of({ from: 0, to: 0, insert: ">>" }, 5) });
        const afterDel = stepTypedSpan(span, { kind: "delete", changes: ChangeSet.of({ from: 4, to: 5, insert: "" }, 5) });
        const afterReset = stepTypedSpan(span, { kind: "reset" });
        const spanTransitionsOk =
          keptSel?.from === 0 &&
          keptSel?.to === 5 &&
          movedExt?.from === 2 &&
          movedExt?.to === 7 &&
          afterDel?.to === 4 &&
          afterReset === null;

        observe("out", {
          wsNormRoundtrip,
          wsNoDoublePlainSpace,
          checkedOnceCount: checkedCount(on1),
          checkedIdempotent: on1 === on2,
          uncheckedCount: checkedCount(off1),
          uncheckedIdempotent: off1 === off2,
          attrQuoteSafe,
          urlMatched,
          urlAtMatched,
          trimOk,
          todoAndBrOk,
          spanAfterType: span,
          spanTransitionsOk,
        });
      },
    },
  ],
  check: (_h, trace, exp) => {
    const out = obsOf(trace, "out") as typeof exp;
    if (!out.wsNoDoublePlainSpace) {
      return violation("source-whitespace-checkbox-attr-url", "ws", "balanceWhitespace left consecutive plain spaces", {
        actual: out,
        expected: "no '  '",
      });
    }
    return differs("source-whitespace-checkbox-attr-url", "out", out, exp, "source contract diverged") ?? pass;
  },
  calibrations: [
    {
      name: "double-space-leak-caught",
      law: "source-whitespace-checkbox-attr-url",
      difference: "consecutive plain spaces",
      history: "nbsp-spaces-checked-idempotent-and-quoted-url",
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === "out" ? { checkpoint: o.checkpoint, value: { ...(o.value as object), wsNoDoublePlainSpace: false } } : o
        ),
    },
  ],
  determinism: true,
});
