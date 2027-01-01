import type { Injector, Signal } from '@angular/core';

/** Status of the latest call: `'idle'` before the first call and after `reset()`. */
export type MutationStatus = 'idle' | 'pending' | 'success' | 'error';

declare const mutationQueueBrand: unique symbol;

/**
 * A write queue for several mutations, created by `mutationQueue()`: pass it as their
 * `concurrency`. Use `drain()` to wait for the writes already submitted.
 */
export interface MutationQueue {
  readonly [mutationQueueBrand]: true;
  /**
   * Resolves once the calls already in the queue have left it, whatever their outcome. Calls made later
   * don't extend the wait. Never await it in a `mutationFn` of the same queue: it would wait forever.
   */
  drain(): Promise<void>;
}

/** `concurrency` option that queues the calls per key: calls with different keys run at once. */
export interface KeyedMutationQueue<TInput> {
  readonly queue: MutationQueue;
  readonly keys?: never;
  /** The key of a call, e.g. the id of the entity it writes. */
  readonly key: (input: TInput) => string | number;
}

/** `concurrency` option for `'queue-latest'` with settings: `{ mode: 'queue-latest' }` alone is `'queue-latest'`. */
export interface QueueLatestConcurrency<TInput = unknown> {
  readonly mode: 'queue-latest';
  /**
   * Orders the saves with the other writes of a `mutationQueue()`, e.g. a delete. A save made after one
   * of them never replaces a save made before it.
   */
  readonly queue?: MutationQueue;
  /**
   * Milliseconds a call waits after its `mutate()` before it is sent, e.g. to save once typing
   * pauses. A newer call made meanwhile replaces it. The wait overlaps the call in flight: a call
   * leaves once both are over. The call counts as pending from `mutate()`. From 0 to 2^31 - 1, the
   * most `setTimeout()` takes: anything else throws a `RangeError` when the mutation is created.
   */
  readonly debounce?: number;
  /**
   * The most milliseconds the `debounce` can hold a save back, from the first edit not sent yet: without
   * it, someone who never pauses never saves. The call in flight still goes first. Per `key`. Less
   * than the `debounce` throws a `RangeError` when the mutation is created.
   */
  readonly maxWait?: number;
  /**
   * The key of a call, e.g. the id of the document it saves: a call only replaces, and only waits
   * for, the calls of its own key. Without it, a call replaces the waiting one whatever it saves.
   */
  readonly key?: (input: TInput) => string | number;
}

/** Last argument of `onSuccess`, `onError` and `onSettled`. */
export interface MutationCallbackContext {
  /** False when a more recent `mutate()` superseded this call: its outcome never reached the signals. */
  readonly isLatest: boolean;
}

/**
 * Options of `mutation()`.
 *
 * Callbacks run once for every call that settles, superseded or not, except calls aborted by
 * `reset()` or destroy, or replaced by `'queue-latest'` or `'coalesce'`. Only the latest call writes the signals. A callback that throws is
 * reported to `ErrorHandler` and never changes the call's outcome.
 *
 * `TError` is an assertion, not a check: `error()` and `onError` receive whatever `mutationFn`
 * rejects with, an `AbortError` included.
 *
 * `TContext` is the callbacks' last argument, extended by adapters (`httpMutation()` adds `response`).
 */
export interface MutationOptions<
  TInput,
  TOutput,
  TError = unknown,
  TContext extends MutationCallbackContext = MutationCallbackContext,
> {
  /**
   * Performs the write for one call. `abortSignal` aborts on `reset()` or destroy only, never when a
   * newer call supersedes this one: pass it on to `fetch()` or your HTTP client to cancel the request.
   */
  mutationFn: (input: TInput, abortSignal: AbortSignal) => Promise<TOutput>;
  /** Runs when a call resolves, after `value()` is set if it is the latest call. */
  onSuccess?: (output: TOutput, input: TInput, context: TContext) => void;
  /** Runs when a call rejects, after `error()` is set if it is the latest call. */
  onError?: (error: TError, input: TInput, context: TContext) => void;
  /** Runs after `onSuccess` or `onError`, whatever the outcome. */
  onSettled?: (
    output: TOutput | undefined,
    error: TError | undefined,
    input: TInput,
    context: TContext,
  ) => void;
  /**
   * `'parallel'` (the default): calls run at once. `'queue'`: one at a time, in call order. `'drop'`:
   * a call made while one is in flight rejects at once (`'Dropped'`). `{ mode: 'drop', key }`: the
   * same, per key, e.g. one delete at a time for each row of a list. `'queue-latest'`: `'queue'`
   * with one waiting call at most; a newer call replaces it (`'Replaced'`, never sent). Only for
   * writes carrying the whole state (autosave with `PUT`). `{ mode: 'queue-latest', debounce }`: the
   * same, each call waiting `debounce` ms after its `mutate()` before it is sent, and `maxWait` ms at
   * most if edits never pause. Add a `key` when the mutation saves several documents: each one then
   * has its own waiting call. `{ mode: 'coalesce', merge }`: the same for partial writes (`PATCH`), merged
   * instead of replaced.
   *
   * A `mutationQueue()`: one at a time, in call order, with the calls of every mutation given the
   * same queue. `{ queue, key }`: the same, per key, e.g. one queue per entity id; a call given the
   * queue without a key waits for every key, and the calls after it wait for it. `{ queue, keys }`: the
   * same for a write that touches several entities, e.g. a move between two lists. At least one key.
   */
  concurrency?:
    | 'parallel'
    | 'queue'
    | 'queue-latest'
    | 'drop'
    | { readonly mode: 'drop'; readonly key: (input: TInput) => string | number }
    | QueueLatestConcurrency<TInput>
    | {
        readonly mode: 'coalesce';
        /** Merges a new input into the one still waiting. Returns a new input, with the same key. */
        readonly merge: (waiting: TInput, next: TInput) => TInput;
        /** As for `'queue-latest'`. */
        readonly key?: (input: TInput) => string | number;
        /** As for `'queue-latest'`. */
        readonly debounce?: number;
      }
    | MutationQueue
    | KeyedMutationQueue<TInput>
    | { readonly queue: MutationQueue; readonly keys: (input: TInput) => readonly (string | number)[]; readonly key?: never };
  /** Needed outside an injection context. Destroying it resets a mutation with calls in flight. */
  injector?: Injector;
  /** Names the state signals in Angular DevTools: `'save'` gives `save.status`, `save.value`, … */
  debugName?: string;
}

/** `status`, `value` and `error` read together, narrowed by `status`. Like `ResourceSnapshot`, it has no input: read `input()`. */
export type MutationSnapshot<TOutput, TError = unknown> =
  | Readonly<{ status: 'idle'; value: undefined; error: undefined }>
  | Readonly<{ status: 'pending'; value: TOutput | undefined; error: undefined }>
  | Readonly<{ status: 'success'; value: TOutput; error: undefined }>
  | Readonly<{ status: 'error'; value: TOutput | undefined; error: TError }>;

/** Returned by `mutation()` and `rxMutation()`. Not meant to be implemented by hand: a minor version may add members. */
export interface MutationRef<TInput, TOutput, TError = unknown, TValue = TOutput | undefined> {
  /** Status of the latest call: a superseded call never writes it. */
  readonly status: Signal<MutationStatus>;
  /** Result of the latest successful call. Kept while a newer call is pending or after it fails: only a new success or `reset()` replaces it. */
  readonly value: Signal<TValue>;
  /** Error of the latest call, cleared when a new call starts. */
  readonly error: Signal<TError | undefined>;
  /** Input of the latest call, set when `mutate()` is called. */
  readonly input: Signal<TInput | undefined>;
  /** True while any call is in flight, superseded and queued ones included, unlike `status()`, which follows the latest call. */
  readonly isPending: Signal<boolean>;
  readonly isIdle: Signal<boolean>;
  readonly isSuccess: Signal<boolean>;
  readonly isError: Signal<boolean>;
  /** Inputs of the calls still in flight, in call order, superseded and queued ones included: `input()` only tracks the latest call. */
  readonly pendingInputs: Signal<readonly TInput[]>;
  readonly snapshot: Signal<MutationSnapshot<TOutput, TError>>;
  /** Checks `value() !== undefined`. Always false for a `void` mutation: check `isSuccess()` instead. */
  hasValue(): this is MutationRef<TInput, TOutput, TError, TOutput>;
  /**
   * Starts a call, settled with its own outcome even once superseded. Cancellations reject with an
   * `AbortError`, `reset()` and destroy at once, even if `mutationFn` ignores its signal. Safe to
   * ignore: a failure never reports an unhandled rejection.
   */
  mutate(input: TInput): Promise<TOutput>;
  /** Aborts the calls in flight and returns to `'idle'`. Never undoes a write the server already received. */
  reset(): void;
}
