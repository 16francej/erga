// Erga Oracle Kit: lean, zero-extra-dependency oracle harness on Effect 4.1 (`effect/Arbitrary`) + `bun:test`.
//
// Boundary with `dev/machines/`:
//   - `dev/machines/` checks finite discrete transition tables and exhaustive row coverage.
//   - `dev/oracles/` checks unbounded behavioral laws, concrete wire/boundary formats, multi-step histories,
//     calibrations, determinism, executable toy models, and on-demand mutation gaps (`bun dev/oracles/gaps.ts`).

export {
  type Calibration,
  clearRegisteredOracles,
  type ConstructedHistory,
  type DifferentialSpec,
  differs,
  type DriveResult,
  type EnumeratedHistory,
  type EvalOutcome,
  evaluateOnce,
  type FailureDetail,
  type FixedHistory,
  getRegisteredOracles,
  type Law,
  type Observation,
  type OracleSpec,
  type OracleTarget,
  OracleViolationError,
  pass,
  type ProgrammaticResult,
  type RegisteredOracle,
  type RouteKind,
  type Verdict,
  violation,
} from "./core.ts";
export { assertObservationData, encodeData, OracleDataError, sameData } from "./data.ts";
export { defineOracle } from "./dual.ts";
export { type DataScheduler, scheduleFrom } from "./schedule.ts";
