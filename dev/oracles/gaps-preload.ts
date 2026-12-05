// Bun preload hook for `dev/oracles/gaps.ts`: swaps only the exact instrumented target file path(s)
// in memory via `Bun.plugin` `onLoad`, with zero working-tree modifications.

import { readFileSync } from "node:fs";

interface PlanFile {
  targets: Record<string, string>;
}

declare global {
  var __ergaMutantId: number | undefined;
  var __ergaMutantHits: Set<number> | undefined;
}

const planPath = process.env.ERGA_GAPS_PLAN;
if (planPath) {
  const plan = JSON.parse(readFileSync(planPath, "utf8")) as PlanFile;
  const targets = plan.targets;
  const escaped = Object.keys(targets).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

  globalThis.__ergaGapsSilent = true;
  globalThis.__ergaMutantId = -1;
  globalThis.__ergaMutantHits = new Set<number>();

  if (escaped.length > 0) {
    const filter = new RegExp(`^(?:${escaped.join("|")})$`);
    Bun.plugin({
      name: "erga-oracle-gaps",
      setup(build) {
        build.onLoad({ filter }, (args) => {
          const contents = targets[args.path];
          if (contents === undefined) return;
          return { contents, loader: "js" };
        });
      },
    });
  }
}
