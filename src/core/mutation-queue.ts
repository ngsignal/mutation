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
  /** How long a call waits after `mutate()`, even with nothing ahead. */
  readonly debounce: number;
  /** A call that has to wait replaces the one of its key already waiting, which rejects with `'Replaced'`. */
  readonly keepsLatest: boolean;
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
  /** The `sharedOwner` whose next call replaces this one, if nothing came in between. */
  readonly replaceableBy: symbol | undefined;
  /** Told when the turn leaves, for each `drain()` waiting for it. */
  readonly leaveListeners: Array<() => void>;
  send(): void;
}

/** The calls of one key that have not settled, and the one a newer call would replace. */
interface Lane {
  unsettled: number;
  replaceable: QueuedCall | undefined;
}

/** What a call holds in its lane. */
interface LanePlace {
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
    replaceable: (key: unknown) => lanes.get(key)?.replaceable,
    /**
     * Takes a place for `call`. Replaceable if `canBeReplaced`, or if it has to wait for another one: it
     * then replaces the call of its key that already was.
     */
    enter(key: unknown, call: QueuedCall, canBeReplaced: boolean): LanePlace {
      const lane = laneOf(key);
      const isReplaceable = canBeReplaced || lane.unsettled > 0;
      lane.unsettled++;
      if (isReplaceable) {
        const replaced = lane.replaceable;
        lane.replaceable = call;
        replaced?.abort(neverSentError('Replaced'));
      }
      const markSent = () => {
        if (lane.replaceable === call) {
          lane.replaceable = undefined;
        }
      };
      return {
        markSent,
        leave() {
          markSent();
          lane.unsettled--;
          if (lane.unsettled === 0) {
            lanes.delete(key);
          }
        },
      };
    },
  };
}

/** The last call not settled that a call of `key` would wait for. */
function lastTurnAhead(turns: Iterable<QueuedTurn>, key: unknown): QueuedTurn | undefined {
  const isAhead = (turn: QueuedTurn) =>
    turn.phase !== 'settled' && (key === undefined || turn.key === undefined || keysOf(turn).includes(key));
  return Array.from(turns).filter(isAhead).at(-1);
}

const IN_ORDER: QueueSettings = { debounce: 0, keepsLatest: false };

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
   * place, ahead of the write in between, e.g. a delete. Returns `owner` if the new call is replaceable.
   */
  function replaceOwnTurn(key: unknown, owner: symbol, debounce: number): symbol | undefined {
    const ahead = lastTurnAhead(turns, key);
    if (ahead?.replaceableBy === owner && ahead.phase !== 'sent') {
      ahead.call.abort(neverSentError('Replaced'));
    }
    return ahead || debounce > 0 ? owner : undefined;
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
    run<T>(key: unknown, task: () => Promise<T>, call: QueuedCall, { debounce, keepsLatest, replacesHead = false, sharedOwner }: QueueSettings = IN_ORDER): Promise<T> {
      const { abortSignal, finished } = call;
      // `key()` may have reset the mutation.
      if (abortSignal.aborted) {
        return Promise.reject(abortSignal.reason);
      }
      const place = keepsLatest ? lanes.enter(key, call, debounce > 0 || replacesHead) : undefined;
      const replaceableBy = sharedOwner && replaceOwnTurn(key, sharedOwner, debounce);
      return new Promise<T>((resolve, reject) => {
        const turn: QueuedTurn = {
          key,
          call,
          replaceableBy,
          leaveListeners: [],
          phase: debounce > 0 ? 'delayed' : 'waiting',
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
        const timer = debounce > 0 ? setTimeout(elapsed, debounce) : undefined;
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
