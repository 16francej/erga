// The nine tables over the same situations: where they give different answers, and how many say what.
//
//   bun dev/machines/gate/synthesis/compare.ts            the numbers, and the clusters of disagreement
//   bun dev/machines/gate/synthesis/compare.ts --json     the same as JSON (.build/compare.json)
//
// Each table answers through its view (inputs/<name>/view.ts) in the shared vocabulary. Two tables disagree on a
// situation when both answer it and their decisions differ (`decision`: who goes on, or how the gate answers). Where
// the decisions are one, they may still differ in the status and in the cookies (`whole`); that is counted apart.
//
// A cluster is every situation of one host and route where the tables split the same way. Its region is what all its
// situations share.

import { view as fable } from "./inputs/fable/view.ts";
import { view as neon1 } from "./inputs/neon-1/view.ts";
import { view as neon2 } from "./inputs/neon-2/view.ts";
import { view as neon3 } from "./inputs/neon-3/view.ts";
import { view as neon4 } from "./inputs/neon-4/view.ts";
import { view as opus1 } from "./inputs/opus-1/view.ts";
import { view as opus2 } from "./inputs/opus-2/view.ts";
import { view as opus3 } from "./inputs/opus-3/view.ts";
import { view as opus4 } from "./inputs/opus-4/view.ts";
import type { View } from "./inputs/view.ts";
import { older as inOlderWords, today } from "./inputs/vocabulary.ts";
import { ask, MODES, modeKey, situations } from "./situations.ts";
import { decision, type Gives, type Situation, whole } from "./vocabulary.ts";

/** A view reads the vocabulary of its time (inputs/vocabulary.ts), and its answer is said in today's. */
type Asks = (s: Situation) => { row: string; gives: Gives } | Exclude<ReturnType<View>, { row: string }>;
const older =
  (view: View): Asks =>
  (s) => {
    const a = view(inOlderWords(s));
    return "none" in a ? a : { row: a.row, gives: today(a.gives) };
  };
export const INPUTS: Record<string, Asks> = {
  "opus-1": older(opus1),
  "opus-2": older(opus2),
  "opus-3": older(opus3),
  "opus-4": older(opus4),
  "neon-1": older(neon1),
  "neon-2": older(neon2),
  "neon-3": older(neon3),
  "neon-4": older(neon4),
  fable: older(fable),
};
export const NAMES = Object.keys(INPUTS);

/** What a cluster's situations have: for each field, the values seen. */
type Region = Record<string, string[]>;

export interface Cluster {
  /** "decision": the tables decide differently. "whole": one decision, another status or other cookies. */
  level: "decision" | "whole";
  phase: Situation["phase"];
  host: string;
  route: string;
  /** Each answer, and the inputs that give it. */
  votes: Record<string, string[]>;
  /** What the gate on main does there, with the count of situations of each. */
  real: Record<string, number>;
  count: number;
  region: Region;
  /** The rows that answer, by input. */
  rows: Record<string, string[]>;
  example: Situation;
}

export interface Comparison {
  situations: number;
  /** By input: situations answered, with no row, and outside its words; and where it differs from main. */
  inputs: Record<
    string,
    { answered: number; gap: number; outside: number; why: Record<string, number>; offDecision: number; offWhole: number }
  >;
  /** Situations by how many inputs answer them. */
  answering: Record<number, number>;
  /** Situations where the answering inputs give one decision, and one whole answer. */
  oneDecision: number;
  oneWhole: number;
  disagreeDecision: number;
  disagreeWhole: number;
  clusters: Cluster[];
}

const fieldsOf = (s: Situation): Record<string, string> =>
  Object.fromEntries(
    Object.entries(s)
      .filter(([k]) => k != "phase")
      .map(([k, v]) => [k, String(v)])
  );

export async function compare(inputs: Record<string, Asks> = INPUTS): Promise<Comparison> {
  const names = Object.keys(inputs);
  const out: Comparison = {
    situations: 0,
    inputs: Object.fromEntries(names.map((n) => [n, { answered: 0, gap: 0, outside: 0, why: {}, offDecision: 0, offWhole: 0 }])),
    answering: {},
    oneDecision: 0,
    oneWhole: 0,
    disagreeDecision: 0,
    disagreeWhole: 0,
    clusters: [],
  };
  const clusters = new Map<string, Cluster & { seen: Record<string, Set<string>>; rowSets: Record<string, Set<string>> }>();

  for (const m of MODES) {
    let n = 0;
    for (const s of situations(m)) {
      const real = await ask(s, n++);
      out.situations++;
      const answers: [string, string, Gives][] = [];
      for (const name of names) {
        const a = inputs[name](s);
        const tally = out.inputs[name];
        if ("none" in a) {
          tally[a.none]++;
          tally.why[a.why] = (tally.why[a.why] ?? 0) + 1;
          continue;
        }
        tally.answered++;
        if (decision(a.gives) != decision(real)) tally.offDecision++;
        if (whole(a.gives) != whole(real)) tally.offWhole++;
        answers.push([name, a.row, a.gives]);
      }
      out.answering[answers.length] = (out.answering[answers.length] ?? 0) + 1;
      if (answers.length == 0) continue;

      const decisions = new Set(answers.map(([, , g]) => decision(g)));
      const wholes = new Set(answers.map(([, , g]) => whole(g)));
      if (decisions.size == 1) out.oneDecision++;
      else out.disagreeDecision++;
      if (wholes.size == 1) out.oneWhole++;
      else if (decisions.size == 1) out.disagreeWhole++;
      if (wholes.size == 1) continue;

      const level = decisions.size > 1 ? "decision" : "whole";
      const say = level == "decision" ? decision : whole;
      const votes: Record<string, string[]> = {};
      for (const [name, , g] of answers) (votes[say(g)] ??= []).push(name);
      const host = "host" in s ? s.host : "-";
      const route = s.phase == "request" ? s.route : s.phase == "after" ? s.ask : "signed";
      const voteKey = Object.keys(votes)
        .sort()
        .map((k) => `${k}=${votes[k].join(",")}`)
        .join(" | ");
      const key = [level, s.phase, host, route, voteKey].join(" # ");
      let c = clusters.get(key);
      if (!c) {
        c = { level, phase: s.phase, host, route, votes, real: {}, count: 0, region: {}, rows: {}, example: s, seen: {}, rowSets: {} };
        clusters.set(key, c);
      }
      c.count++;
      const r = say(real);
      c.real[r] = (c.real[r] ?? 0) + 1;
      for (const [k, v] of Object.entries(fieldsOf(s))) (c.seen[k] ??= new Set()).add(v);
      for (const [name, row] of answers) (c.rowSets[name] ??= new Set()).add(row);
    }
  }

  for (const c of clusters.values()) {
    const { seen, rowSets, ...rest } = c;
    rest.region = Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, [...v].sort()]));
    rest.rows = Object.fromEntries(Object.entries(rowSets).map(([k, v]) => [k, [...v].sort()]));
    out.clusters.push(rest);
  }
  out.clusters.sort((a, b) => (a.level == b.level ? b.count - a.count : a.level == "decision" ? -1 : 1));
  return out;
}

/** A cluster's region in a line: the fields with one value, and those with few. */
export const regionOf = (c: Cluster): string =>
  Object.entries(c.region)
    .filter(([k]) => k != "host" && k != "route")
    .filter(([, v]) => v.length == 1 || v.length <= 2)
    .map(([k, v]) => `${k}=${v.join("|")}`)
    .join(" ");

if (import.meta.main) {
  const t0 = Date.now();
  const c = await compare();
  if (process.argv.includes("--json")) {
    await Bun.write(".build/compare.json", JSON.stringify(c, null, 1));
    console.log(`.build/compare.json: ${c.clusters.length} clusters`);
  }
  console.log(`${c.situations} situations, ${MODES.length} deployments (${MODES.map(modeKey).join(", ")}), ${Date.now() - t0} ms`);
  console.log("\ninput      answered      gap  outside  off main: decision    whole");
  for (const [name, t] of Object.entries(c.inputs))
    console.log(
      `${name.padEnd(8)} ${String(t.answered).padStart(10)} ${String(t.gap).padStart(8)} ${String(t.outside).padStart(8)} ${String(t.offDecision).padStart(19)} ${String(t.offWhole).padStart(8)}`
    );
  console.log("\ninputs answering -> situations:", JSON.stringify(c.answering));
  console.log(
    `one decision: ${c.oneDecision}; decisions differ: ${c.disagreeDecision}; one decision but status or cookies differ: ${c.disagreeWhole}`
  );
  for (const level of ["decision", "whole"] as const) {
    const list = c.clusters.filter((x) => x.level == level);
    console.log(`\n== ${list.length} clusters at the ${level} level`);
    for (const x of list.slice(0, Number(process.env.TOP ?? 60))) {
      console.log(`\n${x.count}  ${x.phase} ${x.host} ${x.route}   [${regionOf(x)}]`);
      for (const [v, who] of Object.entries(x.votes).sort((a, b) => b[1].length - a[1].length))
        console.log(`    ${who.length}  ${v.padEnd(34)} ${who.join(" ")}`);
      console.log(
        `    main: ${Object.entries(x.real)
          .map(([k, v]) => `${k} (${v})`)
          .join("; ")}`
      );
    }
  }
}
