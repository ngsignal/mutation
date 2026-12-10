import {
  signal,
  computed,
  untracked,
  inject,
  Injector,
  DestroyRef,
  ErrorHandler,
  assertInInjectionContext,
  PendingTasks,
} from '@angular/core';
import { markMaybeSent, neverSentError, wasNeverSent } from './abort-error.js';
import {
  exposePendingCalls,
  notifyMutationAborted,
  notifyMutationLanded,
  notifyMutationSent,
  notifyMutationSettled,
} from './call-listeners.js';
import { createCallTracker, type Call } from './call-tracker.js';
import { createConcurrencyGate } from './concurrency.js';
import {
  noExtraContext,
  type MutationAdapter,
  type MutationAdapterOptions,
  type NoExtraContext,
} from './mutation-adapter.js';
import { membershipOf, MutationScope, trackScopeError } from './mutation-scope.js';
import { IDLE, failed, started, succeeded, type MutationState } from './mutation-state.js';
import type { MutationCallbackContext, MutationOptions, MutationRef, MutationStatus } from './mutation.types.js';

/**
 * Creates a mutation: a write (POST, PUT, PATCH, DELETE) whose state is exposed as signals, the
 * write-side counterpart of `resource()`, which only covers reads. Calls never abort each other:
 * the signals follow the latest one.
 *
 * Takes the write alone, `mutation(fn, options?)`, the way `computed()` does, or the options with
 * `mutationFn`. Must run in an injection context, or receive `options.injector`.
 *
 * @example
 * ```ts
 * readonly createTodo = mutation((title: string, abortSignal) => this.api.createTodo(title, abortSignal));
 *
 * readonly saveTodo = mutation((todo: Todo, abortSignal) => this.api.saveTodo(todo, abortSignal), {
 *   concurrency: 'queue',
 * });
 * ```
 *
 * @see https://github.com/ngsignal/mutation#readme
 */
export function mutation<TInput = void, TOutput = unknown, TError = unknown>(
  mutationFn: MutationOptions<TInput, TOutput, TError>['mutationFn'],
  options?: Omit<MutationOptions<TInput, TOutput, TError>, 'mutationFn'>,
): MutationRef<TInput, TOutput, TError>;
export function mutation<TInput = void, TOutput = unknown, TError = unknown>(
  options: MutationOptions<TInput, TOutput, TError>,
): MutationRef<TInput, TOutput, TError>;
export function mutation<TInput, TOutput, TError>(
  fnOrOptions: MutationOptions<TInput, TOutput, TError>['mutationFn'] | MutationOptions<TInput, TOutput, TError>,
  shorthandOptions?: Omit<MutationOptions<TInput, TOutput, TError>, 'mutationFn'>,
): MutationRef<TInput, TOutput, TError> {
  const options: MutationOptions<TInput, TOutput, TError> =
    typeof fnOrOptions === 'function' ? { ...shorthandOptions, mutationFn: fnOrOptions } : fnOrOptions;
  assertInjectionContextUnlessInjector(options, mutation);
  return createMutation<TInput, TOutput, TError, NoExtraContext>(options, {
    createContext: noExtraContext,
    run: (input, call) => options.mutationFn(input, call.abortSignal),
  });
}

/** Lets `options.injector` stand in for an injection context, the way `resource()` does. */
export function assertInjectionContextUnlessInjector(
  options: { injector?: Injector },
  debugFn: Parameters<typeof assertInInjectionContext>[0],
): void {
  if (!options.injector) {
    assertInInjectionContext(debugFn);
  }
}

/** Shared by `mutation()` and its adapters, which check the injection context first. */
export function createMutation<TInput, TOutput, TError, TExtra extends object>(
  options: MutationAdapterOptions<TInput, TOutput, TError, TExtra>,
  adapter: MutationAdapter<TInput, TOutput, TExtra>,
): MutationRef<TInput, TOutput, TError> {
  const injector = options.injector ?? inject(Injector);
  const destroyRef = injector.get(DestroyRef);
  const pendingTasks = injector.get(PendingTasks);
  const errorHandler = injector.get(ErrorHandler, null);
  const scope = membershipOf(injector.get(MutationScope, null));

  const named = (member: string) =>
    options.debugName === undefined ? undefined : { debugName: `${options.debugName}.${member}` };
  type State = MutationState<TInput, TOutput, TError>;
  const state = signal<State>(IDLE, named('state'));
  const snapshot = computed(() => state().snapshot, named('snapshot'));
  const status = computed(() => snapshot().status, named('status'));
  const value = computed(() => snapshot().value, named('value'));
  const error = computed(() => snapshot().error, named('error'));
  const currentInput = computed(() => state().input, named('input'));
  const statusIs = (expected: MutationStatus, name: string) => computed(() => status() === expected, named(name));
  const isIdle = statusIs('idle', 'isIdle');
  const isSuccess = statusIs('success', 'isSuccess');
  const isError = statusIs('error', 'isError');
  const syncScopeError = scope ? trackScopeError(scope, destroyRef) : undefined;

  /** Every state write goes through it, so the scope follows `isError()`. */
  function updateState(update: (current: State) => State): void {
    state.update(update);
    syncScopeError?.(untracked(isError));
  }

  const gate = createConcurrencyGate(options.concurrency);
  const calls = createCallTracker<TInput>(pendingTasks, destroyRef, named('pendingInputs'), scope);
  exposePendingCalls(calls.pendingInputs, calls.pendingCalls);
  const isPending = computed(() => calls.pendingInputs().length > 0, named('isPending'));

  // Back to idle before aborting, so a call that an abort listener starts keeps its state.
  function reset(): void {
    updateState(() => IDLE);
    adapter.onReset?.();
    calls.abortAll();
  }

  /**
   * Settles `call`: its state, if it is the latest, then its callbacks. A call aborted by `reset()`
   * or destroy commits nothing: the caller asked to forget it. If it was sent, a view still hears
   * of it, since the server may have applied it.
   */
  function commit(
    call: Call<TInput>,
    { extra, wasSent }: { extra: TExtra; wasSent: boolean },
    settle: (current: State) => State,
    notify: (context: MutationCallbackContext & TExtra) => void,
  ): void {
    call.finish(() => {
      if (call.abortSignal.aborted) {
        if (wasSent) {
          runCallback(() => notifyMutationAborted(calls.pendingInputs, call));
        }
        return;
      }
      const isLatest = calls.isLatest(call);
      if (isLatest) {
        updateState(settle);
      }
      notify({ ...extra, isLatest });
    });
  }

  // Like OutputEmitterRef.emit(): a throwing callback is reported, it never rewrites the call's outcome.
  function runCallback(callback: () => void): void {
    try {
      callback();
    } catch (callbackError) {
      errorHandler?.handleError(callbackError);
    }
  }

  function mutate(input: TInput): Promise<TOutput> {
    const outcome = admitCall(input);
    // Marks the call as handled so a caller that ignores it does not get an unhandled rejection.
    outcome.catch(() => undefined);
    return outcome;
  }

  function admitCall(input: TInput): Promise<TOutput> {
    if (destroyRef.destroyed) {
      return Promise.reject(neverSentError('Destroyed'));
    }
    if (!gate.admit()) {
      return Promise.reject(neverSentError('Dropped'));
    }
    return runCall(input);
  }

  async function runCall(input: TInput): Promise<TOutput> {
    // Before the call is tracked: nothing between `calls.start()` and the `try` can throw.
    const extra = adapter.createContext();
    const call = untracked(() => {
      updateState((current) => started(current, input));
      return calls.start(input);
    });

    let mutationFnStarted = false;
    let result: TOutput;
    try {
      // Untracked: the gate may write `pendingInputs()` ('queue-latest'), then runs `mutationFn`.
      const task = untracked(() =>
        gate.run(() => {
          mutationFnStarted = true;
          runCallback(() => notifyMutationSent(calls.pendingInputs, call));
          const response = adapter.run(input, { abortSignal: call.abortSignal, context: extra });
          // A side branch, subscribed before the gate: told before a queue lets the next call leave,
          // with no extra tick on the call itself.
          const landed = () => runCallback(() => notifyMutationLanded(calls.pendingInputs, call));
          void Promise.resolve(response).then(landed, landed);
          return response;
        }, call),
      );
      // Aborted before it ran: never sent, with the gate's reason if it gave one ('Replaced').
      const abortReason = () => {
        const reason: unknown = call.abortSignal.reason;
        return mutationFnStarted || wasNeverSent(reason) ? reason : neverSentError('NotStarted');
      };
      result = await rejectOnAbort(task, call.abortSignal, abortReason);
    } catch (err) {
      if (mutationFnStarted) {
        markMaybeSent(err);
      }
      const error = err as TError;
      commit(call, { extra, wasSent: mutationFnStarted }, (current) => failed(current, error), (context) => {
        runCallback(() => notifyMutationSettled(calls.pendingInputs, { call, ok: false }));
        runCallback(() => options.onError?.(error, call.input, context));
        runCallback(() => options.onSettled?.(undefined, error, call.input, context));
      });
      throw err;
    }
    // Out of the `try`: nothing after a successful write can turn it into an error. Read while the
    // call is still pending: `finish()` takes it out.
    const pending = calls.pendingCalls();
    const olderPending = pending.slice(0, pending.indexOf(call));
    commit(call, { extra, wasSent: true }, (current) => succeeded(current, result), (context) => {
      // Before the callbacks, like the signals: a call they start settles after this one.
      runCallback(() => notifyMutationSettled(calls.pendingInputs, { call, ok: true, output: result, olderPending }));
      runCallback(() => options.onSuccess?.(result, call.input, context));
      runCallback(() => options.onSettled?.(result, undefined, call.input, context));
    });
    return result;
  }

  return {
    status,
    value,
    error,
    input: currentInput,
    isPending,
    isIdle,
    isSuccess,
    isError,
    pendingInputs: calls.pendingInputs,
    snapshot,
    hasValue(): this is MutationRef<TInput, TOutput, TError, TOutput> {
      return value() !== undefined;
    },
    mutate,
    reset,
  };
}

/**
 * Settles like `task`, or rejects with `abortReason()` as soon as `abortSignal` aborts, like
 * `fetch()`: neither a `mutationFn` that ignores the signal nor a queue holding the call can keep
 * `mutate()` pending. `task` keeps running, so a queue still waits for the write.
 */
function rejectOnAbort<T>(task: Promise<T>, abortSignal: AbortSignal, abortReason: () => unknown): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason());
    abortSignal.addEventListener('abort', onAbort, { once: true });
    void task.then(resolve, reject).finally(() => abortSignal.removeEventListener('abort', onAbort));
  });
}
