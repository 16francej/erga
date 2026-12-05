// One deployment's part of the agreement, in a thread of its own (agreement.ts, `agreement`): `workerData` is the
// deployment's place in MODES.

import { parentPort, workerData } from "node:worker_threads";
import { part } from "./agreement.ts";
import { MODES } from "./situations.ts";

parentPort!.postMessage(await part(MODES[workerData as number]));
