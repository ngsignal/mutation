import { resourceFromSnapshots, signal, untracked, type Resource, type ResourceSnapshot } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { MutationOptions } from '../core/mutation.types';
import { predictedResource } from '../core/predicted';
import type { PredictedMutation, PredictedResource } from '../core/predicted.types';
import { createDeferred, createMutation, nextTask } from './mutation';

export interface User {
  id: string;
  name: string;
}

export const ada: User = { id: 'a', name: 'Ada' };
export const bob: User = { id: 'b', name: 'Bob' };

export function resolved<T>(value: T): ResourceSnapshot<T> {
  return { status: 'resolved', value };
}

/**
 * A source whose snapshot the test sets by hand. Its `reload()` behaves like Angular's: ignored when
 * idle, loading or reloading, else the source is reloading until the test sets the server's answer.
 * `predicted.spec.ts`, next to this file, checks it against a real `resource()`.
 */
export function fakeSource<T>(initial: ResourceSnapshot<T>) {
  const snapshot = signal(initial);
  const reload = vi.fn(() => {
    const current = untracked(snapshot);
    if (current.status === 'idle' || current.status === 'loading' || current.status === 'reloading') {
      return false;
    }
    snapshot.set({ status: 'reloading', value: current.status === 'error' ? (undefined as T) : current.value });
    return true;
  });
  const update = vi.fn((updater: (value: T) => T) => {
    const current = untracked(snapshot);
    snapshot.set({ status: 'local', value: updater((current as { value: T }).value) });
  });
  return { source: Object.assign(resourceFromSnapshots(snapshot), { reload, update }), snapshot, reload, update };
}

/** A mutation whose calls each wait for the test to settle them, oldest first. By default, the server echoes the input. */
export function controlledMutation<TInput, TOutput = TInput>(
  options: { onSuccess?: () => void; concurrency?: MutationOptions<TInput, TOutput>['concurrency'] } = {},
) {
  const pending: { deferred: ReturnType<typeof createDeferred<TOutput>>; input: TInput }[] = [];
  const ref = createMutation<TInput, TOutput>({
    mutationFn: (input) => {
      const deferred = createDeferred<TOutput>();
      pending.push({ deferred, input });
      return deferred.promise;
    },
    onSuccess: options.onSuccess,
    concurrency: options.concurrency,
  });
  return {
    ref,
    succeed: (output?: TOutput) => {
      const { deferred, input } = pending.shift()!;
      deferred.resolve(output ?? (input as unknown as TOutput));
      return nextTask();
    },
    /** Like `succeed()`, with an answer given as is, `null` included. */
    succeedWith: (output: TOutput) => {
      pending.shift()!.deferred.resolve(output);
      return nextTask();
    },
    /** Settles the latest call still waiting, as a response that lands before older ones. */
    succeedLatest: () => {
      const { deferred, input } = pending.pop()!;
      deferred.resolve(input as unknown as TOutput);
      return nextTask();
    },
    /** Both: the latest call, with an answer given as is. */
    succeedLatestWith: (output: TOutput) => {
      pending.pop()!.deferred.resolve(output);
      return nextTask();
    },
    fail: () => {
      pending.shift()!.deferred.reject(new Error('refused'));
      return nextTask();
    },
  };
}

/** Settles the calls, then lets the view's effect run. */
export async function settled(step: Promise<void>): Promise<void> {
  await step;
  TestBed.tick();
}

export type FakeSource<T> = Resource<T> & { reload(): boolean; update(updater: (value: T) => T): void };

export function view<T extends readonly User[] | undefined>(
  source: FakeSource<T>,
  mutations: readonly PredictedMutation<readonly User[], string, Partial<User>>[],
) {
  // Cast: a conditional type on a generic `T` stays unresolved, the type tests of `predicted.spec.ts` check the real calls.
  const users = TestBed.runInInjectionContext(() => predictedResource(source as unknown as FakeSource<User[]>, { key: 'id', mutations }));
  return users as unknown as PredictedResource<T>;
}
