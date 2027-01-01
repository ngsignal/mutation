import { callAsPromise, createWriteQueue, writeQueueOf, type QueuedCall, type WriteQueue } from './mutation-queue.js';
import type { MutationOptions, QueueLatestConcurrency } from './mutation.types.js';

/** What a gate knows of a call: the queue key comes from its input. */
interface GateCall<TInput> extends QueuedCall {
  readonly input: TInput;
}

/** A concurrency mode: it frees what it holds by itself, when the call settles or aborts. */
export interface ConcurrencyGate<TInput> {
  admit(input: TInput): boolean;
  run<T>(task: () => Promise<T>, call: GateCall<TInput>): Promise<T>;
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
      return { admit: () => true, run: (task) => task() };
    default:
      if ('mode' in concurrency && concurrency.mode) {
        return concurrency.mode === 'drop' ? createDropGate(concurrency.key) : createQueueLatestGate(concurrency);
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

/** `'queue-latest'` and its settings: a single waiting slot per key, in a queue of its own or a shared one. */
function createQueueLatestGate<TInput>({
  debounce = 0,
  maxWait = Infinity,
  key = noKey,
  queue: shared,
}: Pick<QueueLatestConcurrency, 'debounce' | 'maxWait' | 'queue'> & { readonly key?: (input: TInput) => unknown }): ConcurrencyGate<TInput> {
  // A NaN, negative or too long delay would silently mean no debounce: fail where the mutation is created.
  if (!(debounce >= 0 && debounce <= MAX_TIMER_DELAY)) {
    throw new RangeError(`debounce must be between 0 and ${MAX_TIMER_DELAY} milliseconds, got ${debounce}`);
  }
  // Below `debounce`, it would silently shorten every pause.
  if (!(maxWait >= debounce)) {
    throw new RangeError(`maxWait must be at least the debounce (${debounce}), got ${maxWait}`);
  }
  const queue = shared ? writeQueueOf(shared) : createWriteQueue();
  const gate: ConcurrencyGate<TInput> = {
    admit: () => true,
    run: (task, call) => queue.run(key(call.input), task, call, { debounce, maxWait, latestOnly: gate }),
  };
  return gate;
}

function createDropGate<TInput>(key: (input: TInput) => unknown): ConcurrencyGate<TInput> {
  const holders = new Map<unknown, AbortSignal>();
  return {
    admit(input) {
      try {
        return !holders.has(key(input));
      } catch {
        // `run()` calls it again, where a failure reaches `error()` and `onError`.
        return true;
      }
    },
    run(task, { input, abortSignal }) {
      const callKey = key(input);
      holders.set(callKey, abortSignal);
      // An aborted call that settles later must not unlock a newer call: only the holder can.
      const unlock = () => {
        if (holders.get(callKey) === abortSignal) {
          holders.delete(callKey);
        }
      };
      abortSignal.addEventListener('abort', unlock);
      return callAsPromise(task).finally(unlock);
    },
  };
}
