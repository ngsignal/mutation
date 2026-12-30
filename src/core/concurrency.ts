import { neverSentError } from './abort-error.js';
import { createWriteQueue, writeQueueOf, type WriteQueue } from './mutation-queue.js';
import type { MutationOptions } from './mutation.types.js';

/** What a gate knows of a call: the queue key comes from its input. */
interface GateCall<TInput> {
  readonly input: TInput;
  readonly abortSignal: AbortSignal;
  /** Resolves once the call has settled and run its callbacks. */
  readonly finished: Promise<void>;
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
  return singleWaitingSlot(createQueueGate(createWriteQueue(), key), debounce, key);
}

/** The calls of one key that haven't settled yet, and the one that waits its turn. */
interface Line<TInput> {
  length: number;
  waiting: GateCall<TInput> | undefined;
}

/**
 * Decorates a gate with a single waiting slot per key. A call that would wait takes the slot and replaces
 * the call holding it, which rejects with `'Replaced'` and never runs; a call leaves the slot once
 * sent, so the head of the line is never replaced.
 *
 * With a `debounce`, every call also waits that long after `mutate()`, the first one too: it holds
 * the slot during its delay even when nothing is in flight, so a newer call can replace it. The
 * delay and the slot can't be split into two decorators: the delay decides how long a call waits.
 */
function singleWaitingSlot<TInput>(
  gate: ConcurrencyGate<TInput>,
  debounce: number,
  key: (input: TInput) => unknown,
): ConcurrencyGate<TInput> {
  // A line is forgotten once empty: a key never outlives its calls.
  const lines = new Map<unknown, Line<TInput>>();
  return {
    admit: gate.admit,
    run(task, call) {
      const lineKey = key(call.input);
      const line = lines.get(lineKey) ?? { length: 0, waiting: undefined };
      lines.set(lineKey, line);
      const stopWaiting = () => {
        if (line.waiting === call) {
          line.waiting = undefined;
        }
      };
      if (line.length > 0 || debounce > 0) {
        line.waiting?.abort(neverSentError('Replaced'));
        line.waiting = call;
        // A call aborted by reset() or destroy stops waiting: don't keep its input.
        call.abortSignal.addEventListener('abort', stopWaiting, { once: true });
      }
      line.length++;
      const send = () => {
        stopWaiting();
        return task();
      };
      // Started here, at mutate(), so the delay overlaps the call in flight.
      const turn = gate.run(debounce > 0 ? startDelay(debounce, call.abortSignal, send) : send, call);
      // Registered before mutation() awaits `turn`, so the line is shorter when its caller resumes.
      const leaveLine = () => {
        line.length--;
        if (line.length === 0) {
          lines.delete(lineKey);
        }
      };
      turn.then(leaveLine, leaveLine);
      return turn;
    },
  };
}

/**
 * Starts a `ms` timer now, not when the returned task runs; the task waits for it, then runs `task`.
 * An abort clears the timer, so a queue never waits for an aborted call's delay.
 */
function startDelay<T>(ms: number, abortSignal: AbortSignal, task: () => Promise<T>): () => Promise<T> {
  const elapsed = new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    abortSignal.addEventListener('abort', done, { once: true });
    function done() {
      clearTimeout(timer);
      abortSignal.removeEventListener('abort', done);
      resolve();
    }
  });
  // Checked after the timer: a call aborted during its delay, or replaced right after it, is never sent.
  return () => elapsed.then(() => (abortSignal.aborted ? Promise.reject(abortSignal.reason) : task()));
}

function createDropGate<TInput>(): ConcurrencyGate<TInput> {
  let locked = false;
  let holder: AbortSignal | undefined;
  return {
    admit() {
      if (locked) {
        return false;
      }
      locked = true;
      return true;
    },
    run(task, { abortSignal }) {
      holder = abortSignal;
      // An aborted call that settles later must not unlock a newer call: only the holder can.
      const unlock = () => {
        if (holder === abortSignal) {
          holder = undefined;
          locked = false;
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
