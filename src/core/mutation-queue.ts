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
  /** An array for a call with several keys, `undefined` for a call without a key. */
  readonly key: unknown;
  readonly phase: 'delayed' | 'waiting' | 'sent' | 'settled';
}

interface QueueSettings {
  /** How long a replaceable call waits after `mutate()`, even with nothing ahead. */
  readonly debounce?: number | undefined;
  /** The most the `debounce` can hold a call back, counted from the first of those it replaced. */
  readonly maxWait?: number | undefined;
  /** A call that has to wait replaces the one of its key already waiting, which rejects with `'Replaced'`. */
  readonly keepsLatest?: boolean;
  /** With `keepsLatest`: even a call with nothing ahead is replaceable until it is sent. */
  readonly replacesHead?: boolean;
  /** Instead of `keepsLatest` on a shared queue: the mutation, which only replaces its own calls. */
  readonly sharedOwner?: symbol | undefined;
}

/** What a `MutationQueue` is at runtime. Not exported from any entry point. */
export interface WriteQueue {
  drain(): Promise<void>;
  /** In call order. */
  readonly turns: ReadonlySet<Turn>;
  /** The call that the next one of `key` replaces, with `keepsLatest`. */
  replaceable(key: unknown): QueuedCall | undefined;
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

function keysOf({ key }: Turn): readonly unknown[] {
  return Array.isArray(key) ? key : [key];
}

/**
 * The rule of a queue: a call waits for those ahead with one of its keys. A call without a key
 * (`undefined`) is a barrier: it waits for every call ahead, and every call behind waits for it.
 */
export function sendableTurns<T extends Turn>(turns: Iterable<T>): T[] {
  const sendable: T[] = [];
  const keysAhead = new Set<unknown>();
  for (const turn of turns) {
    const isBarrier = turn.key === undefined;
    const keys = keysOf(turn);
    const isBlocked = isBarrier ? keysAhead.size > 0 : keys.some((key) => keysAhead.has(key));
    if (turn.phase === 'waiting' && !isBlocked) {
      sendable.push(turn);
    }
    if (isBarrier) {
      break;
    }
    // A blocked call too: the calls behind wait for it in turn.
    keys.forEach((key) => keysAhead.add(key));
  }
  return sendable;
}

interface QueuedTurn extends Turn {
  phase: Turn['phase'];
  readonly call: QueuedCall;
  /** For a `'queue-latest'` call on a shared queue. */
  readonly sharedSave: SharedSave | undefined;
  /** Told when the turn leaves, for each `drain()` waiting for it. */
  readonly leaveListeners: Array<() => void>;
  send(): void;
}

interface SharedSave extends Timing {
  /** The mutation whose next call replaces this one, if nothing came in between. */
  readonly replaceableBy: symbol | undefined;
}

interface Delays {
  readonly debounce: number;
  readonly maxWait: number;
}

interface Timing {
  /** When the `debounce` ends at the latest, on `performance.now()`. A call that replaces this one keeps it. */
  readonly deadline: number;
  /** How long the call waits before it can take its turn. */
  readonly delay: number;
}

function timingOf({ debounce, maxWait }: Delays, replaced: Timing | undefined): Timing {
  const now = performance.now();
  const deadline = replaced?.deadline ?? now + maxWait;
  return { deadline, delay: Math.min(debounce, deadline - now) };
}

/** The calls of one key that have not settled, and the one a newer call would replace. */
interface Lane {
  unsettled: number;
  replaceable: LanePlace | undefined;
}

/** What a call holds in its lane. */
interface LanePlace extends Timing {
  readonly call: QueuedCall;
  /** The write left: nothing can replace the call any more. */
  markSent(): void;
  /** The write settled, or the call was aborted before it left. */
  leave(): void;
}

/**
 * The calls of a latest-only queue, by key, so that replacing one never scans the others. A settled
 * call no longer counts, even while its callbacks run: the first call they make is the next head.
 */
function createLanes() {
  const lanes = new Map<unknown, Lane>();

  function laneOf(key: unknown): Lane {
    const lane = lanes.get(key) ?? { unsettled: 0, replaceable: undefined };
    lanes.set(key, lane);
    return lane;
  }

  return {
    replaceable: (key: unknown) => lanes.get(key)?.replaceable?.call,
    /**
     * Takes a place for `call`. If it has to wait, or with `replacesHead`, it replaces the call of its
     * key already replaceable, and the next one will replace it.
     */
    enter(key: unknown, call: QueuedCall, { replacesHead, ...delays }: Delays & { readonly replacesHead: boolean }): LanePlace {
      const lane = laneOf(key);
      const isReplaceable = replacesHead || delays.debounce > 0 || lane.unsettled > 0;
      const replaced = isReplaceable ? lane.replaceable : undefined;
      const place: LanePlace = {
        call,
        ...timingOf(delays, replaced),
        markSent() {
          if (lane.replaceable === place) {
            lane.replaceable = undefined;
          }
        },
        leave() {
          place.markSent();
          lane.unsettled--;
          if (lane.unsettled === 0) {
            lanes.delete(key);
          }
        },
      };
      lane.unsettled++;
      if (isReplaceable) {
        lane.replaceable = place;
      }
      replaced?.call.abort(neverSentError('Replaced'));
      return place;
    },
  };
}

/** The last call not settled that a call of `key` would wait for. */
function lastTurnAhead(turns: Iterable<QueuedTurn>, key: unknown): QueuedTurn | undefined {
  const isAhead = (turn: QueuedTurn) =>
    turn.phase !== 'settled' && (key === undefined || turn.key === undefined || keysOf(turn).includes(key));
  return Array.from(turns).filter(isAhead).at(-1);
}

export function createWriteQueue(): WriteQueue {
  const turns = new Set<QueuedTurn>();
  const lanes = createLanes();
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
    turn.leaveListeners.forEach((listener) => listener());
    scheduleSend();
  }

  /**
   * Replaces the last call ahead if `owner` made it. Never an earlier one: the new save would take its
   * place, ahead of the write in between, e.g. a delete.
   */
  function enterShared(key: unknown, owner: symbol, delays: Delays): SharedSave {
    const ahead = lastTurnAhead(turns, key);
    const replaced = ahead?.sharedSave?.replaceableBy === owner && ahead.phase !== 'sent' ? ahead : undefined;
    replaced?.call.abort(neverSentError('Replaced'));
    const hasToWait = delays.debounce > 0 || ahead !== undefined;
    return { ...timingOf(delays, replaced?.sharedSave), replaceableBy: hasToWait ? owner : undefined };
  }

  /** Runs `task` when its turn comes, once its delay has passed. */
  function takeTurn<T>(
    task: () => Promise<T>,
    { key, call, place, sharedSave }: Pick<QueuedTurn, 'key' | 'call' | 'sharedSave'> & { readonly place: LanePlace | undefined },
  ): Promise<T> {
    const { abortSignal, finished } = call;
    const delay = (place ?? sharedSave)?.delay ?? 0;
    return new Promise<T>((resolve, reject) => {
      const turn: QueuedTurn = {
        key,
        call,
        sharedSave,
        leaveListeners: [],
        phase: delay > 0 ? 'delayed' : 'waiting',
        send() {
          turn.phase = 'sent';
          place?.markSent();
          abortSignal.removeEventListener('abort', cancel);
          const response = callAsPromise(task);
          const onSettled = () => {
            turn.phase = 'settled';
            place?.leave();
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
        place?.leave();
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
    replaceable: lanes.replaceable,
    drain() {
      if (turns.size === 0) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        // A count rather than the turns: a slow write would keep the inputs of the others in memory.
        let remaining = turns.size;
        const onLeave = () => {
          remaining--;
          if (remaining === 0) {
            resolve();
          }
        };
        turns.forEach((turn) => turn.leaveListeners.push(onLeave));
      });
    },
    run(key, task, call, { debounce = 0, maxWait = Infinity, keepsLatest = false, replacesHead = false, sharedOwner } = {}) {
      // `key()` may have reset the mutation.
      if (call.abortSignal.aborted) {
        return Promise.reject(call.abortSignal.reason);
      }
      const delays = { debounce, maxWait };
      const place = keepsLatest ? lanes.enter(key, call, { ...delays, replacesHead }) : undefined;
      const sharedSave = sharedOwner && enterShared(key, sharedOwner, delays);
      return takeTurn(task, { key, call, place, sharedSave });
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
