// Deterministic plain-data promise interleaving scheduler for non-Effect async code (`bridge/`, `client/`).
// Choices are a plain `number[]` array in the history so Effect 4 `Arbitrary` can shrink and replay async races.

export interface DataScheduler {
  /** Returns a promise that settles like `promise` once the schedule releases it. */
  schedule<T>(promise: Promise<T> | T, label?: string, queue?: string): Promise<T>;
  /** Releases one pending task selected by the next choice and waits one macrotask turn for continuations. */
  waitOne(): Promise<void>;
  /** Releases pending tasks (including newly scheduled ones) until idle. */
  waitIdle(): Promise<void>;
  /** Labels of released tasks in exact release order. */
  released(): readonly string[];
}

const nextTurn = () =>
  new Promise<void>((resolve) => (typeof setImmediate === "function" ? setImmediate(resolve) : setTimeout(resolve, 0)));

/**
 * Orders async tasks by `choices`. Each task joins a FIFO `queue` (defaulting to the first word of `label`).
 * At step `i`, releases the oldest task from `queues[choices[i] % queues.length]` (or oldest overall once choices run out).
 */
export function scheduleFrom(choices: readonly number[]): DataScheduler {
  for (const c of choices) {
    if (!Number.isInteger(c) || c < 0) {
      throw new Error(`scheduleFrom: choice ${String(c)} must be a non-negative integer`);
    }
  }
  const pending: { label: string; queue: string; release: () => void }[] = [];
  const released: string[] = [];
  let step = 0;

  const waitOne = async () => {
    if (pending.length === 0) return;
    const queues = [...new Set(pending.map((t) => t.queue))];
    const choice = choices[step++];
    const idx = choice === undefined ? 0 : pending.findIndex((t) => t.queue === queues[choice % queues.length]);
    const [task] = pending.splice(idx, 1);
    released.push(task!.label);
    task!.release();
    await nextTurn();
  };

  return {
    schedule<T>(promise: Promise<T> | T, label = `task ${pending.length}`, queue = label.split(" ")[0]!) {
      return new Promise<T>((resolve, reject) => {
        const held = Promise.resolve(promise);
        // Prevent unhandledRejection while the task waits for release.
        held.catch(() => {});
        pending.push({
          label,
          queue,
          release: () => void held.then(resolve, reject),
        });
      });
    },
    waitOne,
    waitIdle: async () => {
      await nextTurn();
      while (pending.length > 0) await waitOne();
    },
    released: () => [...released],
  };
}
