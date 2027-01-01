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
  /** A coalesced patch may absorb the first unsent call, even before the dispatch microtask. */
  readonly coalesce?: boolean;
  /** A shared autosave can only replace its own calls, even if another mutation uses the same key. */
  readonly sharedOwner?: symbol;
}

/** What a `MutationQueue` is at runtime. Not exported from any entry point. */
export interface WriteQueue {
  drain(): Promise<void>;
  /** In call order. */
  readonly turns: ReadonlySet<Turn>;
  waiting(key: unknown): QueuedCall | undefined;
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
 * The rule of a queue: a call waits for every earlier call sharing any of its keys. A call without a key (`undefined`)
 * is a barrier: it waits for every call ahead, and every call behind waits for it.
 */
export function sendableTurns<T extends Turn>(turns: Iterable<T>): T[] {
  const sendable: T[] = [];
  const keysAhead = new Set<unknown>();
  for (const turn of turns) {
    const isBarrier = turn.key === undefined;
    if (Array.isArray(turn.key)) {
      // Check before reserving so duplicate keys never make a call wait for itself.
      // Even a blocked call reserves all its keys against later calls. Every edge points backwards.
      if (turn.phase === 'waiting' && !turn.key.some((key: unknown) => keysAhead.has(key))) {
        sendable.push(turn);
      }
      for (const key of turn.key) keysAhead.add(key);
      continue;
    }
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
  readonly call: QueuedCall;
  readonly replaceableBy?: symbol;
  onLeave?: Array<() => void>;
  send(): void;
}

interface Lane {
  active: number;
  waiting?: QueuedCall;
}

// Only the last conflicting turn can be superseded. Looking past a delete would move
// an earlier save across it. Private queues keep their indexed fast path.
function sharedSlot(turns: Iterable<QueuedTurn>, key: unknown, owner: symbol, debounce: number): symbol | undefined {
  let previous: QueuedTurn | undefined;
  for (const turn of turns) {
    if (turn.phase === 'settled') continue;
    const ahead = turn.key;
    if (key === undefined || ahead === undefined || (Array.isArray(ahead) ? ahead : [ahead]).includes(key)) {
      previous = turn;
    }
  }
  if (previous?.replaceableBy === owner && previous.phase !== 'sent') {
    previous.call.abort(neverSentError('Replaced'));
  }
  return previous || debounce > 0 ? owner : undefined;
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
    turn.onLeave?.forEach((notify) => notify());
    scheduleSend();
  }

  // Only latest-only queues need this index. A settled call no longer counts, even during
  // its callbacks, while the FIFO still keeps its turn until those callbacks have run.
  const lanes = new Map<unknown, Lane>();

  function track(key: unknown, call: QueuedCall, replaceHead: boolean): void {
    const lane = lanes.get(key) ?? { active: 0 };
    const replaceable = replaceHead || lane.active > 0;
    lane.active++;
    lanes.set(key, lane);
    if (replaceable) {
      const previous = lane.waiting;
      lane.waiting = call;
      previous?.abort(neverSentError('Replaced'));
    }
  }

  function release(key: unknown, call: QueuedCall): void {
    const lane = lanes.get(key)!;
    if (lane.waiting === call) delete lane.waiting;
    if (--lane.active === 0) lanes.delete(key);
  }

  return {
    turns,
    waiting: (key) => lanes.get(key)?.waiting,
    drain() {
      if (!turns.size) return Promise.resolve();
      // Subscribe only to current turns. Keep a counter so one slow write never retains its peers.
      return new Promise<void>((resolve) => {
        let remaining = turns.size;
        const left = () => {
          if (--remaining === 0) resolve();
        };
        for (const turn of turns) (turn.onLeave ??= []).push(left);
      });
    },
    run<T>(key: unknown, task: () => Promise<T>, call: QueuedCall, { debounce, keepsLatest, sharedOwner, coalesce }: QueueSettings = IN_ORDER): Promise<T> {
      const { abortSignal, finished } = call;
      // `key()` may have reset the mutation.
      if (abortSignal.aborted) {
        return Promise.reject(abortSignal.reason);
      }
      if (keepsLatest) track(key, call, debounce > 0 || !!coalesce);
      return new Promise<T>((resolve, reject) => {
        const turn: QueuedTurn = {
          key,
          call,
          replaceableBy: sharedOwner && sharedSlot(turns, key, sharedOwner, debounce),
          phase: debounce > 0 ? 'delayed' : 'waiting',
          send() {
            turn.phase = 'sent';
            if (keepsLatest && lanes.get(key)!.waiting === call) delete lanes.get(key)!.waiting;
            abortSignal.removeEventListener('abort', cancel);
            const response = callAsPromise(task);
            const onSettled = () => {
              turn.phase = 'settled';
              if (keepsLatest) release(key, call);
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
          if (keepsLatest) release(key, call);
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
