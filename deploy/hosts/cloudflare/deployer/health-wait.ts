// The deployer's wait for a new upload (or rollback) to answer healthy (worker.ts, settledHealth).
// Pure state machine (AGENTS.md, rule 6): no IO, no Effect (bundled into the small deployer Worker).
//
// Cloudflare gives a new deployment to its edge locations asynchronously: usually in 5-15 s, sometimes 40-100+ s.
// While the version before still answers ("stale"), the old release is still serving safely, so the wait backs off
// and allows up to PROPAGATE_MS (3 minutes) within the Worker's 50-subrequest limit. Once the new release answers
// unhealthy ("bad") or fails to answer a report, the wait polls every 5 s and rolls back after HEALTH_MS (30 s).

/** How long a deploy waits once the new release answers unhealthy or errors before rolling back. */
export const HEALTH_MS = 30_000;
/** How long a deploy waits while the previous release/upload still answers (Cloudflare edge propagation). */
export const PROPAGATE_MS = 180_000;
/** The short interval between polls (initial checks, confirmation check, and unhealthy checks). */
export const HEALTH_EACH_MS = 5000;

export type HealthKind = "ok" | "stale" | "bad";
export interface Health {
  at: HealthKind;
  why: string;
  version?: string;
}

/** Where the wait is: sleeping `sleep` ms before the next poll, or done with `health` after `waited` ms. */
export type WaitState =
  | { at: "wait"; waited: number; bad: number; stale: number; good: number; sleep: number }
  | { at: "done"; health: Health; waited: number };

export const startWait = (): WaitState => ({ at: "wait", waited: 0, bad: 0, stale: 0, good: 0, sleep: HEALTH_EACH_MS });

/** Advances the wait by one health answer received after sleeping `state.sleep` ms. `more`: room left for another poll. */
export function stepWait(state: Extract<WaitState, { at: "wait" }>, health: Health, more = true): WaitState {
  const waited = state.waited + state.sleep;
  const done = (h: Health): WaitState => ({ at: "done", health: h, waited });
  const next = { ...state, waited, good: 0, sleep: HEALTH_EACH_MS };
  if (health.at == "ok") {
    if (state.good) return done(health);
    return more
      ? { ...next, good: 1 }
      : done({ at: "bad", why: "it answered healthy one time only, at the end of the wait", version: health.version });
  }
  if (!more) return done(health);
  if (health.at == "stale") {
    if (waited >= PROPAGATE_MS) return done(health);
    const stale = state.stale + 1;
    const step = stale < 4 ? HEALTH_EACH_MS : stale == 4 ? 10_000 : 30_000;
    return { ...next, stale, sleep: Math.min(step, PROPAGATE_MS - waited) };
  }
  const bad = state.bad + HEALTH_EACH_MS;
  return bad >= HEALTH_MS ? done(health) : { ...next, bad };
}
