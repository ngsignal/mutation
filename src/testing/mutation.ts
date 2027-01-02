import { DestroyRef, PendingTasks, type EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Mock } from 'vitest';
import { mutation } from '../core/mutation';

/** Spies on PendingTasks.add() so each returned cleanup fn can be asserted on individually. */
export function spyOnPendingTasks(): Mock<() => void>[] {
  const pendingTasks = TestBed.inject(PendingTasks);
  const originalAdd = pendingTasks.add.bind(pendingTasks);
  const removeFns: Mock<() => void>[] = [];

  vi.spyOn(pendingTasks, 'add').mockImplementation(() => {
    const spy = vi.fn(originalAdd());
    removeFns.push(spy);
    return spy;
  });
  return removeFns;
}

/** Counts the destroy listeners `injector` holds from now on: a leaked one shows nowhere else. */
export function countDestroyListeners(injector: EnvironmentInjector): () => number {
  const destroyRef = injector.get(DestroyRef);
  const onDestroy = destroyRef.onDestroy.bind(destroyRef);
  const registered = new Set<() => void>();
  vi.spyOn(destroyRef, 'onDestroy').mockImplementation((callback) => {
    const unregister = onDestroy(callback);
    const remove = () => {
      registered.delete(remove);
      unregister();
    };
    registered.add(remove);
    return remove;
  });
  return () => registered.size;
}

export function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function createMutation<TInput, TOutput, TError = unknown>(
  options: Parameters<typeof mutation<TInput, TOutput, TError>>[0],
) {
  return TestBed.runInInjectionContext(() => mutation<TInput, TOutput, TError>(options));
}

/**
 * A mutationFn that resolves/rejects like `deferredCalls[0]` on the first mutate() call,
 * then `deferredCalls[1]`, and so on.
 */
export function sequencedMutationFn<T>(
  ...deferredCalls: Array<{ promise: Promise<T> }>
): () => Promise<T> {
  let callIndex = 0;
  return () => deferredCalls[callIndex++].promise;
}

/**
 * Waits for the next macrotask, whatever number of microtasks the library takes in between: a queue
 * has then started the call at its head, and an aborted `mutationFn` has settled.
 */
export function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** What `promise` settled with by the next macrotask, or `'pending'`: checks that a call settles at once. */
export function outcomeAfterATask(promise: Promise<unknown>): Promise<{ resolved: unknown } | { rejected: unknown } | 'pending'> {
  return Promise.race([
    promise.then((resolved) => ({ resolved }), (rejected: unknown) => ({ rejected })),
    nextTask().then(() => 'pending' as const),
  ]);
}

/** How a call settled: its value, or its error as `Name: message`. */
export function describeOutcome(result: PromiseSettledResult<number>): number | string {
  if (result.status === 'fulfilled') return result.value;
  const error = result.reason as Error;
  return `${error.name}: ${error.message}`;
}
