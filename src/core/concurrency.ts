import { callAsPromise, createWriteQueue, writeQueueOf, type QueuedCall, type WriteQueue } from './mutation-queue.js';
import type { MutationOptions, MutationQueue } from './mutation.types.js';

/** What a gate knows of a call: the queue key comes from its input. */
interface GateCall<TInput> extends QueuedCall {
  readonly input: TInput;
}

/** A concurrency mode: it frees what it holds by itself, when the call settles or aborts. */
export interface ConcurrencyGate<TInput> {
  admit(input: TInput): false | { input: TInput; key?: unknown };
  run<T>(task: () => Promise<T>, call: GateCall<TInput>, key?: unknown): Promise<T>;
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
      return createDropGate(noKey);
    case 'parallel':
    case undefined:
      return { admit: (input) => ({ input }), run: (task) => task() };
    default:
      if ('mode' in concurrency) {
        if (concurrency.mode === 'drop') return createDropGate(concurrency.key);
        if (concurrency.mode === 'coalesce') {
          return createCoalescingGate(concurrency.merge, concurrency.debounce, concurrency.key);
        }
        return createQueueLatestGate(concurrency.debounce, concurrency.key, concurrency.queue);
      }
      if ('keys' in concurrency && concurrency.keys) {
        const { queue, keys } = concurrency;
        return createQueueGate(writeQueueOf(queue), (input) => {
          const selected = [...keys(input)];
          if (!selected.length) throw new RangeError('A queued write needs at least one key');
          return selected;
        });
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
    admit: (input) => ({ input }),
    run: (task, call) => queue.run(key(call.input), task, call),
  };
}

/** The longest delay `setTimeout()` takes, about 24.8 days: it runs at once past it. */
const MAX_TIMER_DELAY = 2 ** 31 - 1;

/** `'queue-latest'` and its settings: a private queue by default, or a shared queue with replacement boundaries. */
function createQueueLatestGate<TInput>(
  debounce = 0,
  key: (input: TInput) => unknown = noKey,
  shared?: MutationQueue,
): ConcurrencyGate<TInput> {
  checkDebounce(debounce);
  const queue = shared ? writeQueueOf(shared) : createWriteQueue();
  const settings = { debounce, keepsLatest: !shared, sharedOwner: shared ? Symbol() : undefined };
  return {
    admit: (input) => ({ input }),
    run: (task, call) => queue.run(key(call.input), task, call, settings),
  };
}

function createDropGate<TInput>(keyOf: (input: TInput) => unknown): ConcurrencyGate<TInput> {
  const holders = new Map<unknown, AbortSignal>();
  return {
    admit(input) {
      const key = keyOf(input);
      return holders.has(key) ? false : { input, key };
    },
    run(task, { abortSignal }, key) {
      holders.set(key, abortSignal);
      // A late settlement after reset must not release the next holder of this key.
      const unlock = () => {
        abortSignal.removeEventListener('abort', unlock);
        if (holders.get(key) === abortSignal) holders.delete(key);
      };
      abortSignal.addEventListener('abort', unlock);
      return callAsPromise(task).finally(unlock);
    },
  };
}

function checkDebounce(debounce: number): void {
  // A NaN, negative or too long delay would silently mean no debounce: fail where the mutation is created.
  if (!(debounce >= 0 && debounce <= MAX_TIMER_DELAY)) {
    throw new RangeError(`debounce must be between 0 and ${MAX_TIMER_DELAY} milliseconds, got ${debounce}`);
  }
}

/** Merge before the new call becomes visible. A failed merge leaves the waiting call intact. */
function createCoalescingGate<TInput>(
  merge: (waiting: TInput, next: TInput) => TInput,
  debounce = 0,
  keyOf: (input: TInput) => unknown = noKey,
): ConcurrencyGate<TInput> {
  checkDebounce(debounce);
  const queue = createWriteQueue();
  const settings = { debounce, keepsLatest: true, coalesce: true };
  return {
    admit(next) {
      const key = keyOf(next);
      // This private queue only ever sees this gate's calls.
      const waiting = queue.waiting(key) as GateCall<TInput> | undefined;
      return { key, input: waiting ? merge(waiting.input, next) : next };
    },
    run: (task, call, key) => queue.run(key, task, call, settings),
  };
}
