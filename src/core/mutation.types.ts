import type { Injector, Signal } from '@angular/core';

/** Status of the latest call: `'idle'` before the first call and after `reset()`. */
export type MutationStatus = 'idle' | 'pending' | 'success' | 'error';

declare const mutationQueueBrand: unique symbol;

/**
 * A write queue for several mutations, created by `mutationQueue()`: pass it as their
 * `concurrency`. Opaque: it has no members of its own.
 */
export interface MutationQueue {
  readonly [mutationQueueBrand]: true;
}

/** `concurrency` option for `'queue'` with settings: `{ mode: 'queue' }` alone is `'queue'`. */
export interface QueueConcurrency<TInput = unknown> {
  /** One call at a time, in call order. */
  readonly mode: 'queue';
  /** A `mutationQueue()`, to order the calls with those of the other mutations given the same one. */
  readonly queue?: MutationQueue;
  /**
   * The key of a call, e.g. the id of the entity it writes: calls with different keys run at once.
   * Without it, a call waits for every key, and the calls after it wait for it.
   */
  readonly key?: (input: TInput) => string | number;
}

interface DropConcurrency<TInput> {
  /** A call made while one is in flight rejects at once. */
  readonly mode: 'drop';
  /** The key of a call, e.g. the id of the row it deletes: only a call with the same key drops it. */
  readonly key: (input: TInput) => string | number;
}

interface QueueLatestSettings<TInput> {
  /** One waiting call at most: a newer call replaces it. */
  readonly mode: 'queue-latest';
  /**
   * A `mutationQueue()`, to order the saves with the other writes given the same one, e.g. a delete: it
   * waits for the saves ahead, their `debounce` included. A save made after one of these writes never
   * replaces a save made before it. Without it, the saves are only ordered with each other.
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
   * The key of a call, e.g. the id of the document it saves: a call only replaces, and only waits
   * for, the calls of its own key. Without it, a call replaces the waiting one whatever it saves.
   */
  readonly key?: (input: TInput) => string | number;
}

interface BoundedDebounce {
  readonly debounce: number;
  /**
   * The most milliseconds the `debounce` can hold a save back, from the first edit not sent yet: without
   * it, someone who never pauses never saves. The call in flight still goes first. Per `key`. Less
   * than the `debounce` throws a `RangeError` when the mutation is created.
   */
  readonly maxWait?: number;
}

interface UnboundedDebounce {
  /** Needs a `debounce`, which it bounds. */
  readonly maxWait?: undefined;
}

/** `concurrency` option for `'queue-latest'` with settings: `{ mode: 'queue-latest' }` alone is `'queue-latest'`. */
export type QueueLatestConcurrency<TInput = unknown> = QueueLatestSettings<TInput> & (BoundedDebounce | UnboundedDebounce);

/** The `concurrency` option of a mutation, e.g. to type settings shared by several mutations. */
export type MutationConcurrency<TInput = unknown> =
  | 'parallel'
  | 'queue'
  | 'queue-latest'
  | 'drop'
  | QueueConcurrency<TInput>
  | QueueLatestConcurrency<TInput>
  | DropConcurrency<TInput>
  | MutationQueue;

/** Last argument of `onSuccess`, `onError` and `onSettled`. */
export interface MutationCallbackContext {
  /** False when a more recent `mutate()` superseded this call: its outcome never reached the signals. */
  readonly isLatest: boolean;
}

/**
 * Options of `mutation()`.
 *
 * Callbacks run once for every call that settles, superseded or not, except calls aborted by
 * `reset()` or destroy, or replaced by `'queue-latest'`. Only the latest call writes the signals. A callback that throws is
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
   * What a call does while others are in flight:
   * - `'parallel'` (the default): runs at once.
   * - `'queue'`: one at a time, in call order.
   * - `'queue-latest'`: `'queue'` with one waiting call at most; a newer call replaces it
   *   (`'Replaced'`, never sent). Only for writes carrying the whole state (autosave with `PUT`).
   * - `'drop'`: a call made while one is in flight rejects at once (`'Dropped'`).
   * - a `mutationQueue()`: one at a time, in call order, with the calls of every mutation given the
   *   same queue.
   *
   * An object adds settings to a mode, e.g. `{ mode: 'queue', queue, key }` for one queue per entity id,
   * `{ mode: 'drop', key }` for one delete at a time for each row of a list, or
   * `{ mode: 'queue-latest', debounce }` to save once typing pauses.
   */
  concurrency?: MutationConcurrency<TInput>;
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
  /** True before the first call and after `reset()`. */
  readonly isIdle: Signal<boolean>;
  /** True once the latest call succeeded, whatever it returned. */
  readonly isSuccess: Signal<boolean>;
  /** True once the latest call failed, until a new one starts. */
  readonly isError: Signal<boolean>;
  /** Inputs of the calls still in flight, in call order, superseded and queued ones included: `input()` only tracks the latest call. */
  readonly pendingInputs: Signal<readonly TInput[]>;
  /** `status()`, `value()` and `error()` read together: checking its `status` narrows the other two. */
  readonly snapshot: Signal<MutationSnapshot<TOutput, TError>>;
  /** Checks `value() !== undefined`. Always false for a `void` mutation: check `isSuccess()` instead. */
  hasValue(): this is MutationRef<TInput, TOutput, TError, Exclude<TOutput, undefined>> & { hasValue(): true };
  /**
   * Starts a call, settled with its own outcome even once superseded. Cancellations reject with an
   * `AbortError`, `reset()` and destroy at once, even if `mutationFn` ignores its signal. Safe to
   * ignore: a failure never reports an unhandled rejection.
   */
  mutate(input: TInput): Promise<TOutput>;
  /** Aborts the calls in flight and returns to `'idle'`. Never undoes a write the server already received. */
  reset(): void;
}
