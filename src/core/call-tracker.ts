import { computed, signal, untracked, type DestroyRef, type PendingTasks } from '@angular/core';
import { abortedError } from './abort-error.js';
import { callClock, type CallRef } from './call-listeners.js';
import type { ScopeMembership } from './mutation-scope.js';

/** A `mutate()` admitted by the concurrency gate. */
export interface Call<TInput> extends CallRef {
  readonly input: TInput;
  /** Dates the call as it leaves: from then on, its write may reach the server. */
  markSent(): void;
  markLanded(): void;
  readonly abortSignal: AbortSignal;
  /**
   * Takes the settled call out of `pendingInputs()` and out of `abortAll()`'s reach, runs `commit`,
   * then releases its pending task: a call that `commit` starts keeps the app unstable.
   */
  finish(commit: () => void): void;
  /** Resolves once `finish()` has run `commit`, callbacks included: a queue then lets the next call leave. */
  readonly finished: Promise<void>;
  /** Aborts this call alone: it leaves `pendingInputs()` and releases its task at once. Never the latest call. */
  abort(reason: unknown): void;
}

interface ActiveCall {
  readonly controller: AbortController;
  readonly removeTask: () => void;
  /** Leaves the `MutationScope` the call joined. Called once, when the call leaves `activeCalls`. */
  readonly leaveScope: () => void;
}

const noop = () => undefined;

/**
 * A newer call, `reset()` or destroy makes a call no longer the latest; only `reset()` and destroy
 * abort it, or `Call.abort()`. `onDestroy` runs only if calls are in flight: an idle mutation leaves
 * nothing behind in a long-lived injector. It must call `abortAll()`.
 */
export function createCallTracker<TInput>(
  pendingTasks: PendingTasks,
  destroyRef: DestroyRef,
  onDestroy: () => void,
  signalOptions?: { debugName: string },
  scope?: Pick<ScopeMembership, 'joinCalls'>,
) {
  const activeCalls = new Map<Call<TInput>, ActiveCall>();
  let latest: Call<TInput> | undefined;
  let started = 0;
  let stopListeningToDestroy: (() => void) | undefined;
  // Every insertion, deletion and non-empty clear changes the size. Reading isPending()
  // never needs to copy the active inputs.
  const pendingCount = signal(0);
  const pendingInputs = computed<readonly TInput[]>(() => {
    pendingCount();
    return Array.from(activeCalls.keys(), (call) => call.input);
  }, signalOptions);

  function onActiveCallsChanged(): void {
    pendingCount.set(activeCalls.size);
    if (activeCalls.size === 0) {
      // Drop the last cached snapshot even if the caller stops reading the list.
      untracked(pendingInputs);
      stopListeningToDestroy?.();
      stopListeningToDestroy = undefined;
    } else {
      stopListeningToDestroy ??= destroyRef.onDestroy(onDestroy);
    }
  }

  function abortAll(): void {
    latest = undefined;
    if (activeCalls.size === 0) {
      return;
    }
    // Forgotten before aborting: a call an abort listener starts is a new call, not one to abort.
    const aborted = Array.from(activeCalls.values());
    activeCalls.clear();
    onActiveCallsChanged();
    for (const entry of aborted) {
      abortEntry(entry, abortedError());
    }
  }

  function abortEntry({ controller, removeTask, leaveScope }: ActiveCall, reason: unknown): void {
    leaveScope();
    controller.abort(reason);
    removeTask();
  }

  return {
    pendingInputs,
    pendingCount: pendingCount.asReadonly(),
    start(input: TInput): Call<TInput> {
      const controller = new AbortController();
      const removeTask = pendingTasks.add();
      let markFinished!: () => void;
      const finished = new Promise<void>((resolve) => {
        markFinished = resolve;
      });
      const entry: ActiveCall = { controller, removeTask, leaveScope: scope?.joinCalls() ?? noop };
      const call: Call<TInput> & { sentAt?: number; landedAt?: number } = {
        input,
        order: started++,
        markSent(): void {
          call.sentAt = callClock.tick();
        },
        markLanded(): void {
          call.landedAt = callClock.tick();
        },
        abortSignal: controller.signal,
        finished,
        finish(commit): void {
          if (activeCalls.delete(call)) {
            entry.leaveScope();
            onActiveCallsChanged();
          }
          try {
            commit();
          } finally {
            markFinished();
            removeTask();
          }
        },
        abort(reason): void {
          // Forgotten before aborting, like abortAll().
          activeCalls.delete(call);
          onActiveCallsChanged();
          abortEntry(entry, reason);
        },
      };
      activeCalls.set(call, entry);
      latest = call;
      onActiveCallsChanged();
      return call;
    },
    isLatest: (call: Call<TInput>) => call === latest,
    /** The calls behind `pendingInputs()`, in the same order. */
    pendingCalls: (): readonly Call<TInput>[] => Array.from(activeCalls.keys()),
    abortAll,
  };
}
