import { neverSentError } from './abort-error.js';
import { createWriteQueue, writeQueueOf, type QueuedCall, type WriteQueue } from './mutation-queue.js';
import type { MutationOptions } from './mutation.types.js';

/** What a gate knows of a call: the queue key comes from its input. */
interface GateCall<TInput> extends QueuedCall {
  readonly input: TInput;
  /** Aborts this call alone, before it runs. */
  abort(reason: unknown): void;
}

/** A concurrency mode: it frees what it holds by itself, when the call settles or aborts. */
export interface ConcurrencyGate<TInput> {
  admit(): boolean;
  run<T>(task: () => Promise<T>, call: GateCall<TInput>): Promise<T>;
}

export function createConcurrencyGate<TInput>(
  concurrency: MutationOptions<TInput, unknown>['concurrency'],
): ConcurrencyGate<TInput> {
  switch (concurrency) {
    case 'queue':
      return createQueueGate(createWriteQueue(), noKey);
    case 'queue-latest':
      return createQueueLatestGate();
    case 'drop':
      return createDropGate();
    case 'parallel':
    case undefined:
      return { admit: () => true, run: (task) => task() };
    default:
      if ('mode' in concurrency) {
        return createQueueLatestGate(concurrency.debounce, concurrency.key);
      }
      return 'key' in concurrency
        ? createQueueGate(writeQueueOf(concurrency.queue), concurrency.key)
        : createQueueGate(writeQueueOf(concurrency), noKey);
  }
}

function noKey(): undefined {
  return undefined;
}

function createQueueGate<TInput>(queue: WriteQueue, key: (input: TInput) => unknown): ConcurrencyGate<TInput> {
  return {
    admit: () => true,
    run: (task, call) => queue.run(key(call.input), task, call),
  };
}

/** The longest delay `setTimeout()` takes, about 24.8 days: it runs at once past it. */
const MAX_TIMER_DELAY = 2 ** 31 - 1;

/** `'queue-latest'` and its settings: a queue of its own with a single waiting slot per key. */
function createQueueLatestGate<TInput>(debounce = 0, key: (input: TInput) => unknown = noKey): ConcurrencyGate<TInput> {
  // A NaN, negative or too long delay would silently mean no debounce: fail where the mutation is created.
  if (!(debounce >= 0 && debounce <= MAX_TIMER_DELAY)) {
    throw new RangeError(`debounce must be between 0 and ${MAX_TIMER_DELAY} milliseconds, got ${debounce}`);
  }
  return singleWaitingSlot(createWriteQueue(), debounce, key);
}

interface WaitingCall<TInput> {
  readonly call: GateCall<TInput>;
  readonly sendIfReady: () => void;
}

/**
 * Only the head enters the write queue. Replacing a waiting call must leave no link in the
 * promise chain for the next save to drain, even when the head takes a long time to settle.
 */
function singleWaitingSlot<TInput>(
  queue: WriteQueue,
  debounce: number,
  key: (input: TInput) => unknown,
): ConcurrencyGate<TInput> {
  const running = new Set<unknown>();
  const waiting = new Map<unknown, WaitingCall<TInput>>();

  function send<T>(id: unknown, task: () => Promise<T>, call: GateCall<TInput>): Promise<T> {
    running.add(id);
    const turn = queue.run(id, task, call);
    const release = () => {
      running.delete(id);
      waiting.get(id)?.sendIfReady();
    };
    // A callback can still replace a waiting save. With no waiter, reserve the next head
    // immediately, even when two calls follow an awaited save. The queue orders the callbacks.
    const settled = () => {
      if (waiting.has(id)) void call.finished.then(release);
      else running.delete(id);
    };
    turn.then(settled, settled);
    return turn;
  }

  return {
    admit: () => true,
    run<T>(task: () => Promise<T>, call: GateCall<TInput>): Promise<T> {
      const id = key(call.input);
      // The key selector may have reset the mutation before we could listen for abort.
      if (call.abortSignal.aborted) return Promise.reject(call.abortSignal.reason);
      if (!debounce && !running.has(id)) {
        return send(id, task, call);
      }

      waiting.get(id)?.call.abort(neverSentError('Replaced'));
      return new Promise<T>((resolve, reject) => {
        let ready = !debounce;
        const sendIfReady = () => {
          if (!ready || running.has(id) || call.abortSignal.aborted) return;
          waiting.delete(id);
          call.abortSignal.removeEventListener('abort', cancel);
          resolve(send(id, task, call));
        };
        // Start the delay at mutate(), overlapping the write in flight. A replacement in
        // the same task as the timer still wins.
        const elapsed = () => {
          ready = true;
          queueMicrotask(sendIfReady);
        };
        const timer = debounce ? setTimeout(elapsed, debounce) : undefined;
        function cancel() {
          clearTimeout(timer);
          waiting.delete(id);
          reject(call.abortSignal.reason);
        }
        waiting.set(id, { call, sendIfReady });
        call.abortSignal.addEventListener('abort', cancel, { once: true });
      });
    },
  };
}

function createDropGate<TInput>(): ConcurrencyGate<TInput> {
  let holder: AbortSignal | undefined;
  return {
    admit: () => holder === undefined,
    run(task, { abortSignal }) {
      holder = abortSignal;
      // An aborted call that settles later must not unlock a newer call: only the holder can.
      const unlock = () => {
        if (holder === abortSignal) {
          holder = undefined;
        }
      };
      abortSignal.addEventListener('abort', unlock);
      return callAsPromise(task).finally(unlock);
    },
  };
}

function callAsPromise<T>(task: () => Promise<T>): Promise<T> {
  try {
    return task();
  } catch (error) {
    return Promise.reject(error);
  }
}
