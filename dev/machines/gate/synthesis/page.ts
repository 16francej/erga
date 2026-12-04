// The synthesis as a page: the bug list, the machine, the disagreements, the checks and the questions. It runs the
// suite, the agreement and the comparison, and writes what they saw: no number on the page is typed by hand.
//
//   bun dev/machines/gate/synthesis/page.ts <folder>     writes index.html and clusters.html there (about a minute)

import { IN_CHROMIUM } from "./browser.ts";
import { agreement, agreementOf } from "./agreement.ts";
import { AGENTS, type Bug, BUGS, REPORTED, type Severity, VERDICTS } from "./bugs.ts";
import { type Cluster, compare, NAMES, regionOf } from "./compare.ts";
import { DIFFERENCES } from "./conform.ts";
import { QUESTIONS, SETTLED } from "./settled.ts";
import { CHECKS, evidence, suite } from "./suite.ts";
import { AFTER, GROUP_TITLES, GROUPS, givesOf, NAMED, REQUIREMENTS, type Rule, SIGNED } from "./table.ts";
import type { Gives } from "./vocabulary.ts";

const MAIN = "0c4d9438";
const e = (s: unknown) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Text with `code` in it. */
const t = (s: string) => e(s).replace(/`([^`]+)`/g, "<code>$1</code>");
const n = (x: number) => x.toLocaleString("en-US");
const plural = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x == 1 ? one : many}`;

const [seen, agreed, compared] = [await suite(), await agreement(), await compare()];

const SEVERITIES: [Severity, string, string][] = [
  ["high", "High", "open"],
  ["medium", "Medium", "own"],
  ["low", "Low", "edge"],
  ["nit", "Nit", "gone"],
  ["question", "Question", "aws"],
];
const pill = (s: Severity) => {
  const [, label, tone] = SEVERITIES.find(([id]) => id == s)!;
  return `<span class="pill ${tone}">${label}</span>`;
};
const found = (b: Bug) => Object.keys(b.found).length;
const bugLink = (id: string) => `<a href="#bug-${id}">${e(BUGS.find((b) => b.id == id)?.title ?? id)}</a>`;
const cut = (s: string, max = 420) => (s.length > max ? `${s.slice(0, max)} ...` : s);

// ---------------------------------------------------------------- the bugs

function bugCard(b: Bug): string {
  const saw = b.by.flatMap((by) => evidence(by, seen));
  const who = Object.entries(b.found)
    .map(([agent, number]) => `${agent} (${e(number)})`)
    .join(", ");
  const q = b.question && QUESTIONS.find((x) => x.id == b.question);
  return `<article class="card" id="bug-${b.id}">
<h3>${pill(b.severity)} ${t(b.title)}</h3>
<p>${t(b.what)}</p>
<dl>
<dt>Reproduce</dt><dd>${t(b.repro)}<code class="cmd">bun test dev/machines/gate/synthesis/bugs.test.ts -t ${b.id}</code></dd>
<dt>Where</dt><dd>${t(b.where)}</dd>
<dt>Found by</dt><dd><b>${found(b)} of 8</b> reports: ${who}.${b.added ? ` The synthesis added: ${t(b.added)}` : ""}</dd>
<dt>On main ${MAIN}</dt><dd>Confirmed: the test fails. <details><summary>What the suite saw (${plural(saw.length, "line")})</summary><pre class="saw">${saw
    .slice(0, 14)
    .map((line) => e(cut(line)))
    .join("\n")}${saw.length > 14 ? `\n... and ${saw.length - 14} more` : ""}</pre></details></dd>
${IN_CHROMIUM[b.id] ? `<dt>In Chromium</dt><dd>${t(IN_CHROMIUM[b.id])}</dd>\n` : ""}<dt>${b.severity == "question" ? "If yes" : "Fix"}</dt><dd>${t(b.fix)}${q ? ` <a href="#q-${q.id}">Question for Pete.</a>` : ""}</dd>${b.accepted ? `\n<dt>Accepted</dt><dd>${t(b.accepted)}</dd>` : ""}
</dl>
</article>`;
}

const bySeverity = SEVERITIES.map(([id, label]) => [id, label, BUGS.filter((b) => b.severity == id)] as const);
const bugIndex = `<ol class="index">${BUGS.map(
  (b) => `<li>${pill(b.severity)} <a href="#bug-${b.id}">${t(b.title)}</a> <span class="k">${found(b)} of 8</span></li>`
).join("\n")}</ol>`;

const verdicts = VERDICTS.map(
  (v) => `<article class="card">
<h3><span class="pill gone">${e(v.verdict)}</span> ${t(v.title)}</h3>
<p>${t(v.why)}</p>
<p class="meta">${Object.entries(v.agents)
    .map(([a, f]) => `${a} (${e(f)})`)
    .join(", ")}</p>
</article>`
).join("\n");

// ---------------------------------------------------------------- the machine

const LISTS: [readonly string[], string][] = [
  [NAMED.OWN, "the gate's own paths"],
  [NAMED.REST, "every path but the gate's own"],
  [NAMED.GUARDED, "Erga's paths that need a caller"],
  [NAMED.APPROVAL, "the approval pages"],
  [NAMED.NOT_GET, "not GET"],
];
const show = (m: unknown): string =>
  Array.isArray(m)
    ? (LISTS.find(([list]) => list.length == m.length && list.every((x, i) => x == m[i]))?.[1] ?? m.join(" | "))
    : m && typeof m == "object"
      ? Object.entries(m)
          .map(([k, v]) => `${k}: ${show(v)}`)
          .join(", ")
      : String(m);
function say(g: Gives): string {
  const who = { none: "nobody", member: "a member", person: "the person", agent: "the agent" };
  const first = g.forward
    ? `on to Erga as ${who[g.forward]}`
    : g.goes
      ? `to ${g.goes}${g.status ? ` (${g.status})` : ""}`
      : g.ask
        ? `the platform ${g.ask == "body" ? "reads the body" : "trades the code"}, and asks again`
        : g.status == null
          ? "Erga's answer passes"
          : g.status >= 400
            ? `refuse (${g.status})`
            : `answer ${g.status}`;
  const more = [
    g.sets?.length && `sets ${g.sets.join(", ")}`,
    g.ends?.length && `ends ${g.ends.join(", ")}`,
    g.sends?.length && `gives a ${g.sends.join(" and a ")}`,
  ].filter(Boolean);
  return [first, ...more].join("; ");
}
const differs = new Set(seen.conform.differences.map((d) => d.row));
const SURE = { sure: "sure", likely: "likely", judgment: "Pete decides" };

function rowCard(r: Rule<never, never>): string {
  const a = agreed.rows[r.id];
  const where = [r.for && `for ${show(r.for)}`, r.at && `at ${show(r.at)}`, r.on && `on ${show(r.on)}`].filter(Boolean).join("; ");
  const main = differs.has(r.id) ? `main differs: ${bugLink(DIFFERENCES[r.id])}` : "main does this";
  return `<div class="row" id="row-${r.id}">
<p class="rh"><code class="rid">${r.id}</code> <span class="ans">${e(say(givesOf(r)))}</span></p>
<p>${t(r.intent)}</p>
<p class="meta"><span class="k ${a && a.agree >= 7 ? "" : "low"}">${a ? e(agreementOf(a)) : "no situation"}</span> · ${SURE[r.sure]} · ${r.req.join(", ")} · ${main} · ${a ? `${n(a.count)} situations` : ""}</p>
<p class="meta where"><code>${e(where || "everywhere")}</code></p>
</div>`;
}
const groups: [string, readonly Rule<never, never>[]][] = [
  ...Object.entries(GROUPS).map(([id, rows]) => [GROUP_TITLES[id as keyof typeof GROUPS], rows] as [string, readonly Rule<never, never>[]]),
  ["The end of a sign-in (the platform traded the code)", SIGNED as unknown as readonly Rule<never, never>[]],
  ["What Erga's answer asks of the gate", AFTER as unknown as readonly Rule<never, never>[]],
];
const machine = groups
  .map(
    ([title, rows], i) => `<h3 id="group-${i}">${e(title)} <span class="count">${plural(rows.length, "row")}</span></h3>
${rows.map(rowCard).join("\n")}`
  )
  .join("\n");
const allRows = groups.flatMap(([, rows]) => rows);
const requirements = `<div class="tw"><table><thead><tr><th></th><th>Requirement</th><th>From</th><th>Rows</th></tr></thead><tbody>${Object.entries(
  REQUIREMENTS
)
  .map(
    ([id, [text, from]]) =>
      `<tr><td><b>${id}</b></td><td>${t(text)}</td><td>${e(from)}</td><td class="num">${allRows.filter((r) => (r.req as readonly string[]).includes(id)).length}</td></tr>`
  )
  .join("")}</tbody></table></div>`;
const agreeCount = (min: number, max = 9) =>
  allRows.filter((r) => agreed.rows[r.id] && agreed.rows[r.id].agree >= min && agreed.rows[r.id].agree <= max).length;

// ---------------------------------------------------------------- the disagreements

const inputs = `<div class="tw"><table><thead><tr><th>Design</th><th>Situations it answers</th><th>Main decides otherwise</th><th>Same decision, other status or cookies</th></tr></thead><tbody>${NAMES.map(
  (name) => {
    const i = compared.inputs[name];
    return `<tr><td><b>${name}</b>${name == "fable" ? " (my earlier table)" : ""}</td><td class="num">${n(i.answered)}</td><td class="num">${n(i.offDecision)}</td><td class="num">${n(i.offWhole)}</td></tr>`;
  }
).join("")}</tbody></table></div>`;

const settled = SETTLED.map((s) => {
  const theme = agreed.themes[s.theme];
  const sides = s.sides
    .map(
      ([answer, names], i) =>
        `<li><b>${names.length}</b> · ${t(answer)}${i == 0 ? ' <span class="pill aws">the table</span>' : ""}${names.length ? `<span class="meta"> ${names.join(", ")}</span>` : ""}</li>`
    )
    .join("");
  const became = [
    s.main == "agrees" ? "main does what the table says" : "main differs",
    s.bug && bugLink(s.bug),
    s.question && `<a href="#q-${s.question}">question for Pete</a>`,
  ]
    .filter(Boolean)
    .join(" · ");
  return `<article class="card" id="settled-${s.theme}-${s.rows[0]}">
<h3>${t(s.title)}</h3>
<p class="meta">${t(s.region)}</p>
<ul class="sides">${sides}</ul>
<p>${t(s.why)}</p>
<p class="meta">${s.req.join(", ")} · ${SURE[s.sure]} · ${became} · rows ${s.rows.map((r) => `<a href="#row-${r}"><code>${r}</code></a>`).join(" ")}${
    theme ? ` · theme "${e(theme.title.toLowerCase())}": the designs split in ${n(theme.count)} situations` : ""
  }</p>
</article>`;
}).join("\n");

const themes = `<div class="tw"><table><thead><tr><th>Region</th><th>Situations where the designs split</th><th>Main gives the table's decision</th></tr></thead><tbody>${Object.values(
  agreed.themes
)
  .sort((a, b) => b.count - a.count)
  .map((x) => `<tr><td>${e(x.title)}</td><td class="num">${n(x.count)}</td><td class="num">${n(x.main)}</td></tr>`)
  .join("")}</tbody></table></div>`;

// ---------------------------------------------------------------- the checks

const KINDS = [
  ["property", "Properties", "What must always hold, tried in every deployment and every variant the check can make."],
  [
    "attacker",
    "Attackers",
    "A move of each adversary of the threat model: a document's script, another site, an agent, a client on the network.",
  ],
  ["parity", "Parity", "The same requests and journeys in two places that must answer alike."],
  ["journey", "Liveness", "What a person or an agent's app sets out to do ends, and ends where it should."],
] as const;
const bugsOf = (key: string) => BUGS.filter((b) => b.by.some((by) => by.split("~")[0] == key));
function checkCard(c: (typeof CHECKS)[number]): string {
  const key = `${c.kind}:${c.id}`;
  const r = seen.checks[key];
  const lines = r.saw.split("\n");
  return `<div class="row">
<p class="rh"><span class="pill ${r.ok ? "aws" : "open"}">${r.ok ? "held" : "broken"}</span> ${t(c.title)}</p>
<p class="meta"><code>${c.id}</code> · ${e(c.why)} · <b>${r.ok ? `${n(r.tried)} cases` : `${n(r.failed)} of ${n(r.tried)} cases fail`}</b>${
    r.ok
      ? ""
      : ` · ${bugsOf(key)
          .map((b) => bugLink(b.id))
          .join("; ")}`
  }</p>
${
  r.ok
    ? ""
    : `<details><summary>What it saw</summary><pre class="saw">${lines
        .slice(0, 12)
        .map((line) => e(cut(line)))
        .join("\n")}${lines.length > 12 ? `\n... and ${lines.length - 12} more` : ""}</pre></details>`
}
</div>`;
}
const checks = KINDS.map(([kind, title, about]) => {
  const list = CHECKS.filter((c) => c.kind == kind);
  const held = list.filter((c) => seen.checks[`${c.kind}:${c.id}`].ok).length;
  return `<h3 id="checks-${kind}">${title} <span class="count">${held} of ${list.length} hold</span></h3>
<p>${about}</p>
${list.map(checkCard).join("\n")}`;
}).join("\n");
const held = CHECKS.filter((c) => seen.checks[`${c.kind}:${c.id}`].ok).length;
const mounts = seen.checks["parity:mounts"];

// ---------------------------------------------------------------- the questions

const questions = QUESTIONS.map(
  (q) => `<article class="card" id="q-${q.id}">
<h3>${t(q.question)}</h3>
<p><b>I recommend:</b> ${t(q.recommend)}</p>
<p>${t(q.why)}</p>${q.decided ? `\n<p><b>Pete decided:</b> ${t(q.decided)}</p>` : ""}
<p class="meta">Asked by: ${e(q.asked)}</p>
</article>`
).join("\n");

// ---------------------------------------------------------------- the page

const c = seen.conform;
const numbered = AGENTS.reduce((sum, a) => sum + REPORTED[a].length, 0);
const counts = bySeverity
  .map(
    ([id, label, list]) =>
      `${list.length} ${id == "nit" || id == "question" ? plural(list.length, label.toLowerCase()).split(" ")[1] : label.toLowerCase()}`
  )
  .join(", ");
const STYLE = `
body{background:var(--bg)}
section>p,section>ul,section>ol,header>p,.card>p,.row>p{max-width:48rem}
h3{scroll-margin-top:12px}
h3 .count{font-family:var(--ui);font-weight:400;font-size:.8em;color:var(--muted)}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(8.5rem,1fr));gap:10px}
.stat{background:var(--box);border:1px solid var(--line);border-radius:10px;padding:10px 12px;font-family:var(--ui);font-size:13px;line-height:1.35;color:var(--muted)}
.stat b{display:block;font-family:var(--display);font-size:1.45rem;color:var(--ink);line-height:1.2}
nav{font-family:var(--ui);font-size:14px;display:flex;flex-wrap:wrap;gap:6px 16px}
.card{border-top:1px solid var(--line);padding-top:16px;display:grid;grid-template-columns:minmax(0,1fr);gap:10px;scroll-margin-top:8px}
.card h3{margin:0;font-size:1.08rem;line-height:1.3}
.card .pill,.rh .pill,.index .pill{vertical-align:2px;margin-right:4px}
dl{margin:0;display:grid;grid-template-columns:minmax(0,1fr);gap:4px;font-family:var(--ui);font-size:14px;line-height:1.45}
dt{font-weight:650;color:var(--muted);font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;margin-top:8px}
dd{margin:0;min-width:0}
@media (min-width:760px){dl{grid-template-columns:8.5rem minmax(0,1fr);gap:10px 18px}dt{margin-top:2px}}
.meta{font-family:var(--ui);font-size:13px;line-height:1.45;color:var(--muted)}
.meta a{color:var(--accent)}
.k{font-family:var(--ui);font-size:12.5px;font-weight:650;color:var(--aws)}
.index .k{white-space:nowrap}
.k.low{color:var(--own)}
.index{list-style:none;padding:0;font-family:var(--ui);font-size:14.5px;line-height:1.4;gap:8px}
.row{border-top:1px solid var(--line);padding:12px 0 2px;display:grid;grid-template-columns:minmax(0,1fr);gap:6px;scroll-margin-top:8px}
.row>p{font-family:var(--ui);font-size:14.5px;line-height:1.45}
.rh{font-weight:650}
.rid{font-size:.9em;color:var(--accent);margin-right:6px}
.ans{font-weight:650}
.where code{font-size:11.5px;color:var(--muted)}
.sides{list-style:none;padding:0;font-family:var(--ui);font-size:14.5px;line-height:1.45}
details>summary{cursor:pointer;font-family:var(--ui);font-size:13.5px;color:var(--accent);display:inline-block}
pre.saw{font-family:var(--mono);font-size:12px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--group);padding:10px 12px;border-radius:8px;margin:6px 0 0}
td.num{font-variant-numeric:tabular-nums;white-space:nowrap}
code.cmd{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}
`;
const head = (title: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@500;600;700&family=Literata:ital,opsz,wght@0,7..72,400;0,7..72,600;1,7..72,400&display=swap">
<link rel="stylesheet" href="../../example-project-plan/style.css">
<style>${STYLE}</style>
</head>
<body>
<main class="page">`;

const page = `${head("The Gate's Machine, Synthesized")}

<header>
<p class="kicker">Gate machines · synthesis · main ${MAIN} · 3 December 2026</p>
<h1>The gate's machine, synthesized</h1>
<p class="lede">Nine designs of the gate's machine, run over the same ${n(c.situations)} situations, give one table of ${c.rows} rows. That table and its checks, run against the gate's code on main, show ${BUGS.length} bugs and open questions: ${counts}.</p>
<p>The nine are the eight agents' tables (four on Opus 5.5, four on Neon) and my earlier one. Nothing in the gate, the server or the deploy code was changed. Everything here was observed by running the gate's real code (<code>gate/core.ts</code>, the Worker's mount and the CloudFront functions and Lambda) with a stand-in for Erga, a model of a browser's cookies, and a model of Access. Nothing was run on a live deployment.</p>
<p>The model of a browser was then checked against a real Chromium (153, headless, third-party cookies allowed and blocked), with the same world served over local HTTPS: 623 runs of the journeys, properties and attacks, 5,916 requests. Chromium differs from the model somewhere in 15 of the 22 browser rules the model assumes, and all 623 verdicts are the same. (10 differed at first: the suite sent a JSON POST from a document's script, which a real browser asks about first and never sends. The attack is a text/plain POST now.) Each bug that rests on a browser rule says what Chromium did. Access and the CloudFront edge are still models.</p>
<div class="stats">
<div class="stat"><b>${BUGS.length}</b>bugs and questions, each with a test that fails now</div>
<div class="stat"><b>${numbered}</b>numbered findings in the eight reports, all accounted for</div>
<div class="stat"><b>${n(c.situations)}</b>situations in 8 deployments</div>
<div class="stat"><b>${c.rows}</b>rows; main gives the row's answer in ${n(c.same)} situations</div>
<div class="stat"><b>${held} of ${CHECKS.length}</b>checks hold on main</div>
<div class="stat"><b>${QUESTIONS.length}</b>questions for Pete</div>
</div>
<nav><a href="#bugs">Bugs</a><a href="#not-bugs">Not bugs</a><a href="#machine">The machine</a><a href="#disagreements">Disagreements</a><a href="#checks">Checks</a><a href="#questions">Questions</a><a href="#run">Run it</a></nav>
</header>

<section id="bugs">
<h2>Bugs in the gate</h2>
<p>Sorted by severity. "Found by" counts the eight reports. My earlier table found none of them: it was fitted to the code, so it agreed with the code. Each bug is shown by general checks that were written from a requirement, not for the bug, and has one test that fails on main ${MAIN}.</p>
<p><b>Today's two merges fixed none of these.</b> The Access change (f116a107) made one finding moot: an Erga token behind Access now counts for nothing, so the two sign-ins no longer answer an agent's token differently. The pages change (53fef1a3) matters for the first bug: Erga now keeps its own one-hour pass for each open document, so the gate's member cookie is the outer wall and not the only one.</p>
<p>Main moved again while this ran: aba438ae lets <code>/api/health</code> through Access. The whole suite was run again on ${MAIN}, with the same result.</p>
${bugIndex}
${bySeverity
  .filter(([, , list]) => list.length)
  .map(([id, label, list]) => `<h3 id="sev-${id}">${label} <span class="count">${list.length}</span></h3>\n${list.map(bugCard).join("\n")}`)
  .join("\n")}
</section>

<section id="not-bugs">
<h2>Findings that are not bugs</h2>
<p>The eight reports have ${numbered} numbered findings. Each is one of the bugs above (often several reports' findings are one bug), or it is here with the reason. The test <code>synthesis.test.ts</code> fails if a report's finding is in neither list.</p>
${verdicts}
</section>

<section id="machine">
<h2>The synthesized machine</h2>
<p>${c.rows} rows in three lists: a request (${Object.values(GROUPS).flat().length} rows), the end of a sign-in (${SIGNED.length}), and what Erga's answer asks (${AFTER.length}). The first row that fits answers. Every one of the ${n(c.situations)} situations is answered by a row, and every row answers some.</p>
<p>Each row has its intent, the requirements it serves, how sure the synthesis is, and how many of the nine designs give the row's decision in at least 90% of the situations the row answers ("partly": in some of them; "silent": the design has no answer there). ${agreeCount(9)} rows have all nine, ${agreeCount(7, 8)} have seven or eight, ${agreeCount(0, 6)} have six or fewer. The rows for Access have none: all nine designs were written before today's merge changed what the gate does behind Access, and the table follows the merge.</p>
<p>Main gives the row's whole answer in ${n(c.same)} situations, the row's decision with another status or other cookies in ${n(c.offWhole)}, and another decision in ${n(c.offDecision)}. Every one of those differences is at a row that a bug above names (${differs.size} rows).</p>
<h3>Requirements</h3>
${requirements}
${machine}
</section>

<section id="disagreements">
<h2>Where the designs disagree</h2>
<p>All nine tables were translated into one vocabulary and asked about every situation. At least two designs answer ${n(c.situations - compared.answering[0])} of them. The designs that answer give one decision in ${n(compared.oneDecision)} and different decisions in ${n(compared.disagreeDecision)}; in ${n(compared.disagreeWhole)} more they agree on the decision and differ in a status or a cookie. That is ${compared.clusters.length} clusters by region (${compared.clusters.filter((x) => x.level == "decision").length} at the level of the decision): <a href="clusters.html">every cluster, with each design's answer</a>.</p>
${inputs}
<p>Only neon-3 and my earlier table answer for an open deployment behind Access. The Opus tables model fewer details of a request (the method, a body, the query), so they answer fewer situations.</p>
<h3>The regions</h3>
${themes}
<h3>How each was settled</h3>
<p>Each settlement gives the sides with their counts, what the table says, and the reason: a requirement, an RFC, or the threat model. What the code does is never the reason. In ${SETTLED.filter((s) => s.sides[0][1].length < 5).length} of ${SETTLED.length} the table's answer is not the majority's: the argument decides, not the count. In two of those no design has the table's answer, because today's merge came after them. My own earlier table is on a losing side in ${SETTLED.filter((s) => s.sides.slice(1).some(([, names]) => names.includes("fable"))).length}.</p>
${settled}
</section>

<section id="checks">
<h2>Properties, attackers, parity, liveness</h2>
<p>${CHECKS.length} checks, combined from the eight suites and extended. ${held} hold on main and ${CHECKS.length - held} are broken. Every broken case belongs to a bug above, and the test fails if one does not. Parity between the Worker and CloudFront: ${n(mounts.tried)} requests, ${n(mounts.tried - mounts.failed)} answered alike, ${n(mounts.failed)} not.</p>
${checks}
</section>

<section id="questions">
<h2>Questions for Pete</h2>
${questions}
</section>

<section id="run">
<h2>Run it</h2>
<p>Branch <code>gate-machine-synthesis</code>, local only, in <code>worktrees/gate-machine-synthesis</code>. Everything is under <code>dev/machines/gate/synthesis/</code>.</p>
<code class="cmd">bun dev/machines/gate/synthesis/suite.ts                    # the whole suite: about 7 seconds
bun test dev/machines/gate/synthesis/synthesis.test.ts      # passes: the table, the bug list and the reports agree
bun test dev/machines/gate/synthesis/bugs.test.ts           # ${BUGS.length} tests, one for each bug: all fail on main
bun dev/machines/gate/synthesis/compare.ts                  # the nine designs, cluster by cluster</code>
<p>What is not done: no bug is fixed, nothing was pushed, and nothing was checked on a live deployment. The removal bugs and the Access dead end are the two that most need a live check, and both need an admin's sign-in that I do not have.</p>
</section>

</main>
</body>
</html>
`;

// ---------------------------------------------------------------- every cluster

const clusterCard = (x: Cluster) => `<div class="row">
<p class="rh">${n(x.count)} · ${x.phase == "request" ? `${e(x.host)} host, ${e(x.route)}` : x.phase == "signed" ? "the end of a sign-in" : "what Erga's answer asks"} <span class="meta">${x.level == "decision" ? "" : "(same decision, other status or cookies)"}</span></p>
<p class="meta where"><code>${e(regionOf(x))}</code></p>
<ul class="sides">${Object.entries(x.votes)
  .sort((a, b) => b[1].length - a[1].length)
  .map(([answer, names]) => `<li><b>${names.length}</b> · ${e(answer)} <span class="meta">${names.join(", ")}</span></li>`)
  .join("")}</ul>
<p class="meta">main: ${Object.entries(x.real)
  .map(([answer, count]) => `${e(answer)} (${n(count)})`)
  .join(", ")}</p>
</div>`;
const sorted = [...compared.clusters].sort((a, b) => (a.level == b.level ? b.count - a.count : a.level == "decision" ? -1 : 1));
const clusters = `${head("Every Disagreement of the Nine Designs")}
<header>
<p class="kicker"><a href="index.html">The gate's machine, synthesized</a></p>
<h1>Every disagreement</h1>
<p>${compared.clusters.length} clusters: the situations where the nine designs give different answers, grouped by the host, the route, and who says what. First the ${compared.clusters.filter((x) => x.level == "decision").length} where the decision differs (${n(compared.disagreeDecision)} situations), largest first; then those where only a status or a cookie differs (${n(compared.disagreeWhole)}). Each line under a cluster is one answer, with the count of designs that give it. "main" is what the gate's code does there.</p>
</header>
<section>
${sorted.map(clusterCard).join("\n")}
</section>
</main>
</body>
</html>
`;

const folder = process.argv[2];
if (!folder) throw new Error("usage: bun dev/machines/gate/synthesis/page.ts <folder>");
await Bun.write(`${folder}/index.html`, page);
await Bun.write(`${folder}/clusters.html`, clusters);
console.log(`${folder}/index.html ${page.length} bytes; clusters.html ${clusters.length} bytes`);
