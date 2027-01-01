import { callAsPromise, createWriteQueue, writeQueueOf, type QueuedCall, type WriteQueue } from './mutation-queue.js';
import type { MutationOptions, QueueLatestConcurrency } from './mutation.types.js';

/** What a gate knows of a call: the queue key comes from its input. */
interface GateCall<TInput> extends QueuedCall {
  readonly input: TInput;
}

/** A call let in, with the key its gate gets back in `run()`. */
export interface Admission<TInput> {
  readonly input: TInput;
  readonly key?: unknown;
}

/** A concurrency mode: it frees what it holds by itself, when the call settles or aborts. */
export interface ConcurrencyGate<TInput> {
  /** False drops the call. Throws what the caller's `key` or `merge` throws: the call then starts, and fails with it. */
  admit(input: TInput): Admission<TInput> | false;
  run<T>(task: () => Promise<T>, call: GateCall<TInput>, key?: unknown): Promise<T>;
}

export function createConcurrencyGate<TInput>(
  concurrency: MutationOptions<TInput, unknown>['concurrency'],
): ConcurrencyGate<TInput> {
  switch (concurrency) {
    case 'queue':
      return createQueueGate(createWriteQueue(), noKey);
    case 'queue-latest':
      return createQueueLatestGate({});
    case 'drop':
      return createDropGate(noKey);
    case 'parallel':
    case undefined:
      return { admit: (input) => ({ input }), run: (task) => task() };
    default:
      if ('mode' in concurrency) {
        if (concurrency.mode === 'drop') return createDropGate(concurrency.key);
        if (concurrency.mode === 'coalesce') return createCoalesceGate(concurrency);
        return createQueueLatestGate(concurrency);
      }
      if ('keys' in concurrency && concurrency.keys) {
        return createQueueGate(writeQueueOf(concurrency.queue), copyKeys(concurrency.keys));
      }
      return 'key' in concurrency
        ? createQueueGate(writeQueueOf(concurrency.queue), concurrency.key)
        : createQueueGate(writeQueueOf(concurrency), noKey);
  }
}

function noKey(): undefined {
  return undefined;
}

/** Copies the keys, which the caller may change while the call waits. */
function copyKeys<TInput>(keysOf: (input: TInput) => readonly unknown[]): (input: TInput) => readonly unknown[] {
  return (input) => {
    const keys = [...keysOf(input)];
    // No key at all would order the call with nothing, silently.
    if (keys.length === 0) {
      throw new RangeError('`keys` must return at least one key');
    }
    return keys;
  };
}

function createQueueGate<TInput>(queue: WriteQueue, key: (input: TInput) => unknown): ConcurrencyGate<TInput> {
  return {
    admit: (input) => ({ input }),
    run: (task, call) => queue.run(key(call.input), task, call),
  };
}

/** The longest delay `setTimeout()` takes, about 24.8 days: it runs at once past it. */
const MAX_TIMER_DELAY = 2 ** 31 - 1;

/** A NaN, negative or too long delay would silently mean no debounce: fail where the mutation is created. */
function assertDebounce(debounce: number): void {
  if (!(debounce >= 0 && debounce <= MAX_TIMER_DELAY)) {
    throw new RangeError(`debounce must be between 0 and ${MAX_TIMER_DELAY} milliseconds, got ${debounce}`);
  }
}

/** `'queue-latest'` and its settings: a queue of its own with a single waiting slot per key, unless it shares one. */
function createQueueLatestGate<TInput>({
  debounce = 0,
  maxWait = Infinity,
  key = noKey,
  queue: shared,
}: Pick<QueueLatestConcurrency, 'debounce' | 'maxWait' | 'queue'> & { readonly key?: (input: TInput) => unknown }): ConcurrencyGate<TInput> {
  assertDebounce(debounce);
  // Below `debounce`, it would silently shorten every pause.
  if (!(maxWait >= debounce)) {
    throw new RangeError(`maxWait must be at least the debounce (${debounce}), got ${maxWait}`);
  }
  const queue = shared ? writeQueueOf(shared) : createWriteQueue();
  const settings = { debounce, maxWait, keepsLatest: !shared, sharedOwner: shared ? Symbol() : undefined };
  return {
    admit: (input) => ({ input }),
    run: (task, call) => queue.run(key(call.input), task, call, settings),
  };
}

/** `'coalesce'`: `'queue-latest'` whose new call carries the merged input of the one it replaces. */
function createCoalesceGate<TInput>({
  merge,
  debounce = 0,
  key: keyOf = noKey,
}: {
  readonly merge: (waiting: TInput, next: TInput) => TInput;
  readonly debounce?: number;
  readonly key?: (input: TInput) => unknown;
}): ConcurrencyGate<TInput> {
  assertDebounce(debounce);
  const queue = createWriteQueue();
  const settings = { debounce, keepsLatest: true, replacesHead: true };
  return {
    admit(next) {
      const key = keyOf(next);
      // The queue is this gate's own: it only holds its calls.
      const waiting = queue.replaceable(key) as GateCall<TInput> | undefined;
      return { key, input: waiting ? merge(waiting.input, next) : next };
    },
    run: (task, call, key) => queue.run(key, task, call, settings),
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
