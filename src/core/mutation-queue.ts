import { neverSentError } from './abort-error.js';
import type { MutationQueue } from './mutation.types.js';

/** What a queue knows of a call. */
export interface QueuedCall {
  readonly abortSignal: AbortSignal;
  /** Resolves once the call has settled and run its callbacks. */
  readonly finished: Promise<void>;
  /** Aborts this call alone, before it runs. */
  abort(reason: unknown): void;
}

/** A call's place in a queue. It leaves once settled, callbacks included, or aborted while waiting. */
export interface Turn {
  readonly key: unknown;
  readonly phase: 'delayed' | 'waiting' | 'sent' | 'settled';
}

export interface QueueSettings {
  /** How long a call waits after `mutate()`, even with nothing ahead. */
  readonly debounce: number;
  /** A call that has to wait replaces the one of its key already waiting, which rejects with `'Replaced'`. */
  readonly keepsLatest: boolean;
}

/** What a `MutationQueue` is at runtime. Not exported from any entry point. */
export interface WriteQueue {
  /** Reserves a place before the mutation touches its signals or calls the key selector. */
  admit?<T>(start: () => Promise<T>): Promise<T>;
  /** In call order. */
  readonly turns: ReadonlySet<Turn>;
  /**
   * Runs `task` once `sendableTurns()` lets it leave: the calls ahead have settled and run their
   * callbacks, so it can read what they stored, e.g. an id or an `ETag`.
   */
  run<T>(key: unknown, task: () => Promise<T>, call: QueuedCall, settings?: QueueSettings): Promise<T>;
}

/**
 * Creates a write queue to share between mutations: pass it as their `concurrency`, and their calls
 * run one at a time, in call order, whichever mutation makes them. Each mutation keeps its own
 * signals. Use `{ queue, key }` to queue per key instead, e.g. per entity id: a call made without a
 * key then waits for every key, and the calls made after it wait for it.
 *
 * Optional `capacity` counts waiting and running calls across all keys. A full queue rejects the
 * next call with `AbortError` (`'QueueFull'`) without changing signals or running callbacks.
 * Omit it for an unbounded queue.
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
export function mutationQueue({ capacity }: { readonly capacity?: number } = {}): MutationQueue {
  const queue = createWriteQueue();
  if (capacity !== undefined) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new RangeError('capacity must be a positive safe integer');
    }
    // A key selector can call mutate() again before the outer call joins the queue.
    // Once start() returns, the turn itself holds the place (unless setup failed).
    let starting = 0;
    queue.admit = (start) => {
      if (queue.turns.size + starting >= capacity) return Promise.reject(neverSentError('QueueFull'));
      starting++;
      try {
        return start();
      } finally {
        starting--;
      }
    };
  }
  return queue as unknown as MutationQueue;
}

/** The runtime object behind a `MutationQueue`, which is opaque to callers. */
export function writeQueueOf(queue: MutationQueue): WriteQueue {
  return queue as unknown as WriteQueue;
}

/**
 * The rule of a queue: a call waits for those ahead with its key. A call without a key (`undefined`)
 * is a barrier: it waits for every call ahead, and every call behind waits for it.
 */
export function sendableTurns<T extends Turn>(turns: Iterable<T>): T[] {
  const sendable: T[] = [];
  const keysAhead = new Set<unknown>();
  for (const turn of turns) {
    const isBarrier = turn.key === undefined;
    const isBlocked = isBarrier ? keysAhead.size > 0 : keysAhead.has(turn.key);
    if (turn.phase === 'waiting' && !isBlocked) {
      sendable.push(turn);
    }
    if (isBarrier) {
      break;
    }
    keysAhead.add(turn.key);
  }
  return sendable;
}

interface QueuedTurn extends Turn {
  phase: Turn['phase'];
  readonly isReplaceable: boolean;
  readonly call: QueuedCall;
  send(): void;
}

// SameValueZero, like the Set in sendableTurns(): NaN matches itself and both signs of zero match.
function sameKey(a: unknown, b: unknown): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

const IN_ORDER: QueueSettings = { debounce: 0, keepsLatest: false };

export function createWriteQueue(): WriteQueue {
  const turns = new Set<QueuedTurn>();
  let isSendScheduled = false;

  function scheduleSend(): void {
    if (isSendScheduled) {
      return;
    }
    isSendScheduled = true;
    queueMicrotask(() => {
      isSendScheduled = false;
      for (const turn of sendableTurns(turns)) {
        // A call sent just before may have aborted this one.
        if (turns.has(turn)) {
          turn.send();
        }
      }
    });
  }

  function leave(turn: QueuedTurn): void {
    turns.delete(turn);
    scheduleSend();
  }

  /** Whether a call of `key` is still waiting or in flight: once settled, a callback's call is the next head. */
  function isKeyBusy(key: unknown): boolean {
    return Array.from(turns).some((turn) => sameKey(turn.key, key) && turn.phase !== 'settled');
  }

  function replaceWaiting(key: unknown): void {
    for (const turn of turns) {
      if (sameKey(turn.key, key) && turn.isReplaceable && (turn.phase === 'delayed' || turn.phase === 'waiting')) {
        turn.call.abort(neverSentError('Replaced'));
      }
    }
  }

  return {
    turns,
    run<T>(key: unknown, task: () => Promise<T>, call: QueuedCall, { debounce, keepsLatest }: QueueSettings = IN_ORDER): Promise<T> {
      const { abortSignal, finished } = call;
      // `key()` may have reset the mutation.
      if (abortSignal.aborted) {
        return Promise.reject(abortSignal.reason);
      }
      const isReplaceable = keepsLatest && (debounce > 0 || isKeyBusy(key));
      if (isReplaceable) {
        replaceWaiting(key);
      }
      return new Promise<T>((resolve, reject) => {
        const turn: QueuedTurn = {
          key,
          call,
          isReplaceable,
          phase: debounce > 0 ? 'delayed' : 'waiting',
          send() {
            turn.phase = 'sent';
            abortSignal.removeEventListener('abort', cancel);
            const response = callAsPromise(task);
            const onSettled = () => {
              turn.phase = 'settled';
              // An aborted call finishes at once, but its write may still be on its way: wait for both.
              void finished.then(() => leave(turn));
            };
            response.then(onSettled, onSettled);
            resolve(response);
          },
        };
        const elapsed = () => {
          turn.phase = 'waiting';
          scheduleSend();
        };
        const timer = debounce > 0 ? setTimeout(elapsed, debounce) : undefined;
        function cancel(): void {
          clearTimeout(timer);
          leave(turn);
          reject(abortSignal.reason);
        }
        abortSignal.addEventListener('abort', cancel, { once: true });
        turns.add(turn);
        scheduleSend();
      });
    },
  };
}

export function callAsPromise<T>(task: () => Promise<T>): Promise<T> {
  try {
    return task();
  } catch (error) {
    return Promise.reject(error);
  }
}
