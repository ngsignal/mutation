import type { MutationQueue } from './mutation.types.js';

/** What a queue knows of a call. */
export interface QueuedCall {
  readonly abortSignal: AbortSignal;
  /** Resolves once the call has settled and run its callbacks. */
  readonly finished: Promise<void>;
}

/** What a `MutationQueue` is at runtime. Not exported from any entry point. */
export interface WriteQueue {
  /** The last call queued under each key, removed once it settles: a key never outlives its calls. */
  readonly tails: ReadonlyMap<unknown, Promise<unknown>>;
  /**
   * Runs `task` once every call queued before it under `key` has settled and run its callbacks, so it
   * can read what they stored, e.g. an id or an `ETag`. A call without a key
   * (`undefined`) is a barrier: it waits for the calls of every key, and every call queued after
   * it waits for it. Aborting a waiting call rejects only at its turn: `mutate()` rejects at once.
   */
  run<T>(key: unknown, task: () => Promise<T>, call: QueuedCall): Promise<T>;
}

/**
 * Creates a write queue to share between mutations: pass it as their `concurrency`, and their calls
 * run one at a time, in call order, whichever mutation makes them. Each mutation keeps its own
 * signals. Use `{ queue, key }` to queue per key instead, e.g. per entity id: a call made without a
 * key then waits for every key, and the calls made after it wait for it.
 * Set `limit` to a positive safe integer to cap simultaneous writes across keys. By default
 * there is no cap. Only a call at the head of its key can take a slot.
 *
 * Create it in a service: a queue at module level would be shared by every SSR request. A
 * `mutationFn` must not wait for a call on its own queue: that call would wait for it, forever.
 *
 * @example
 * ```ts
 * @Injectable({ providedIn: 'root' })
 * export class TodoWrites {
 *   readonly queue = mutationQueue();
 * }
 *
 * readonly rename = httpMutation<Todo, Todo>({ request: …, concurrency: inject(TodoWrites).queue });
 * readonly remove = httpMutation<string, void>({ request: …, concurrency: inject(TodoWrites).queue });
 * ```
 *
 * @see https://github.com/ngsignal/mutation/blob/main/docs/RECIPES.md#ordering-writes-across-mutations
 */
export function mutationQueue(options?: { readonly limit?: number }): MutationQueue {
  return createWriteQueue(options?.limit) as unknown as MutationQueue;
}

/** The runtime object behind a `MutationQueue`, which is opaque to callers. */
export function writeQueueOf(queue: MutationQueue): WriteQueue {
  return queue as unknown as WriteQueue;
}

/** Settles once every tail has: the tails never reject. One tail or none takes no extra microtask. */
function allSettled(tails: readonly (Promise<unknown> | undefined)[]): Promise<unknown> {
  const pending = tails.filter((tail) => tail !== undefined);
  return pending.length > 1 ? Promise.all(pending) : (pending[0] ?? Promise.resolve());
}

/** FIFO among ready writes. Transfer a slot directly so a new arrival cannot jump the line. */
function createLimiter(limit: number) {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError(`limit must be a positive safe integer, got ${limit}`);
  }
  let available = limit;
  const waiting = new Set<() => void>();

  function wait(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const wake = () => {
        signal.removeEventListener('abort', cancel);
        waiting.delete(wake);
        resolve();
      };
      function cancel() {
        waiting.delete(wake);
        reject(signal.reason);
      }
      waiting.add(wake);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  return async function run<T>(task: () => Promise<T>, signal: AbortSignal): Promise<T> {
    if (available > 0) available--;
    else await wait(signal);
    try {
      // A reset can arrive between waking up and resuming here.
      signal.throwIfAborted();
      return await task();
    } finally {
      const next = waiting.values().next().value;
      if (next) next();
      else available++;
    }
  };
}

export function createWriteQueue(limit?: number): WriteQueue {
  const runLimited = limit === undefined ? undefined : createLimiter(limit);
  const tails = new Map<unknown, Promise<unknown>>();
  return {
    tails,
    run<T>(key: unknown, task: () => Promise<T>, { abortSignal, finished }: QueuedCall): Promise<T> {
      const ahead = key === undefined ? Array.from(tails.values()) : [tails.get(undefined), tails.get(key)];
      // A call aborted while waiting never runs, but keeps its turn: writes stay in order.
      const call = allSettled(ahead).then(() => {
        if (abortSignal.aborted) return Promise.reject(abortSignal.reason);
        return runLimited ? runLimited(task, abortSignal) : task();
      });
      // An aborted call finishes at once, but its write may still be on its way: wait for both.
      const tail = call.catch(() => undefined).then(() => finished);
      tails.set(key, tail);
      void tail.then(() => {
        if (tails.get(key) === tail) {
          tails.delete(key);
        }
      });
      return call;
    },
  };
}
