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

interface QueueSettings {
  /** How long a call waits after `mutate()`, even with nothing ahead. */
  readonly debounce?: number | undefined;
  /** The most the `debounce` can hold a call back, counted from the first of those it replaced. */
  readonly maxWait?: number | undefined;
  /** A call that has to wait replaces the one of its key already waiting, which rejects with `'Replaced'`. */
  readonly keepsLatest?: boolean;
}

/** What a `MutationQueue` is at runtime. Not exported from any entry point. */
export interface WriteQueue {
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
export function mutationQueue(): MutationQueue {
  return createWriteQueue() as unknown as MutationQueue;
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
  /** When the `debounce` ends at the latest, on `performance.now()`. A call that replaces this one keeps it. */
  readonly deadline: number;
  readonly call: QueuedCall;
  send(): void;
}

// SameValueZero, like the Set in sendableTurns(): NaN matches itself and both signs of zero match.
function sameKey(a: unknown, b: unknown): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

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

  /** The call of `key` a newer one replaces, if any: there is at most one. */
  function findReplaceable(key: unknown): QueuedTurn | undefined {
    return Array.from(turns).find(
      (turn) => sameKey(turn.key, key) && turn.isReplaceable && (turn.phase === 'delayed' || turn.phase === 'waiting'),
    );
  }

  /** Runs `task` when its turn comes, once `delay` ms have passed. */
  function takeTurn<T>(task: () => Promise<T>, delay: number, place: Omit<QueuedTurn, 'phase' | 'send'>): Promise<T> {
    const { abortSignal, finished } = place.call;
    return new Promise<T>((resolve, reject) => {
      const turn: QueuedTurn = {
        ...place,
        phase: delay > 0 ? 'delayed' : 'waiting',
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
      const timer = delay > 0 ? setTimeout(elapsed, delay) : undefined;
      function cancel(): void {
        clearTimeout(timer);
        leave(turn);
        reject(abortSignal.reason);
      }
      abortSignal.addEventListener('abort', cancel, { once: true });
      turns.add(turn);
      scheduleSend();
    });
  }

  return {
    turns,
    run(key, task, call, { debounce = 0, maxWait = Infinity, keepsLatest = false } = {}) {
      // `key()` may have reset the mutation.
      if (call.abortSignal.aborted) {
        return Promise.reject(call.abortSignal.reason);
      }
      const isReplaceable = keepsLatest && (debounce > 0 || isKeyBusy(key));
      const replaced = isReplaceable ? findReplaceable(key) : undefined;
      replaced?.call.abort(neverSentError('Replaced'));

      const now = performance.now();
      const deadline = replaced?.deadline ?? now + maxWait;
      return takeTurn(task, Math.min(debounce, deadline - now), { key, call, isReplaceable, deadline });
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
