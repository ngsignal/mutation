import { neverSentError } from './abort-error.js';
import { callAsPromise, createWriteQueue, writeQueueOf, type QueuedCall, type WriteQueue } from './mutation-queue.js';
import type { MutationOptions } from './mutation.types.js';

/** What a gate knows of a call: the queue key comes from its input. */
interface GateCall<TInput> extends QueuedCall {
  readonly input: TInput;
}

/** A concurrency mode: it frees what it holds by itself, when the call settles or aborts. */
export interface ConcurrencyGate<TInput> {
  admit?: WriteQueue['admit'];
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
      return { run: (task) => task() };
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
    admit: queue.admit,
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
  const queue = createWriteQueue();
  return {
    run: (task, call) => queue.run(key(call.input), task, call, { debounce, keepsLatest: true }),
  };
}

function createDropGate<TInput>(): ConcurrencyGate<TInput> {
  let holder: AbortSignal | undefined;
  return {
    admit: (start) => holder === undefined ? start() : Promise.reject(neverSentError('Dropped')),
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
