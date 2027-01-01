import {
  EnvironmentInjector,
  createEnvironmentInjector,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import * as fc from 'fast-check';
import { expectTypeOf } from 'vitest';
import { spyOnPendingTasks, createDeferred, createMutation, nextTask, sequencedMutationFn } from '../testing/mutation';
import { describeOutcome } from '../testing/queue-run';
import { wasNeverSent } from './abort-error';
import { mutation } from './mutation';
import type { MutationOptions, QueueLatestConcurrency } from './mutation.types';

describe('concurrent mutate() calls', () => {
  it('rejects a superseded call with its own real error, even though the signals ignore it', async () => {
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    const conflict = new Error('409 Conflict');
    const onError = vi.fn();

    const m = createMutation<void, string>({
      mutationFn: sequencedMutationFn(first, second),
      onError,
    });

    const firstCall = m.mutate();
    const secondCall = m.mutate();

    first.reject(conflict);
    await expect(firstCall).rejects.toBe(conflict);

    second.resolve('second');
    await secondCall;

    expect(m.status()).toBe('success');
    expect(m.value()).toBe('second');
    expect(onError).toHaveBeenCalledExactlyOnceWith(conflict, undefined, { isLatest: false });
  });

  it('reflects the most recently submitted input as soon as mutate() is called', () => {
    const first = createDeferred<string>();
    const second = createDeferred<string>();

    const m = createMutation<string, string>({ mutationFn: sequencedMutationFn(first, second) });

    void m.mutate('first');
    expect(m.input()).toBe('first');

    void m.mutate('second');
    expect(m.input()).toBe('second');
  });

  it('still calls the callbacks of a stale call, with isLatest: false, without touching the signals', async () => {
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    const onSuccess = vi.fn();
    const onSettled = vi.fn();

    const m = createMutation<string, string>({
      mutationFn: sequencedMutationFn(first, second),
      onSuccess,
      onSettled,
    });

    const firstCall = m.mutate('a');
    const secondCall = m.mutate('b');

    second.resolve('second');
    await secondCall;
    expect(onSuccess).toHaveBeenCalledExactlyOnceWith('second', 'b', { isLatest: true });
    expect(onSettled).toHaveBeenCalledExactlyOnceWith('second', undefined, 'b', { isLatest: true });

    first.resolve('first');
    await firstCall;
    expect(onSuccess).toHaveBeenLastCalledWith('first', 'a', { isLatest: false });
    expect(onSettled).toHaveBeenLastCalledWith('first', undefined, 'a', { isLatest: false });
    expect(onSettled).toHaveBeenCalledTimes(2);
    expect(m.value()).toBe('second');
    expect(m.input()).toBe('b');
  });

  it('does not abort a previous mutation when a new one starts', () => {
    const abortSignals: AbortSignal[] = [];
    const m = createMutation<void, void>({
      mutationFn: (_input, signal) => {
        abortSignals.push(signal);
        return new Promise<void>(() => {});
      },
    });

    void m.mutate();
    expect(abortSignals[0].aborted).toBe(false);

    void m.mutate();
    expect(abortSignals[0].aborted).toBe(false);
    expect(abortSignals[1].aborted).toBe(false);
  });

});

describe("concurrency: 'parallel'", () => {
  it('runs every call at once, like the default, and the latest one wins', async () => {
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    const mutationFn = vi.fn(sequencedMutationFn(first, second));
    const m = createMutation<void, string>({ mutationFn, concurrency: 'parallel' });

    const firstCall = m.mutate();
    const secondCall = m.mutate();
    expect(mutationFn).toHaveBeenCalledTimes(2);

    second.resolve('second');
    first.resolve('first');
    await Promise.all([firstCall, secondCall]);
    expect(m.value()).toBe('second');
  });
});

describe("concurrency: 'queue'", () => {
  it('releases the pending task of a still-queued call immediately when reset() runs, without calling its mutationFn', async () => {
    const removeFns = spyOnPendingTasks();
    const first = createDeferred<string>();
    const started: string[] = [];

    const m = createMutation<string, string>({
      concurrency: 'queue',
      mutationFn: (input) => {
        started.push(input);
        return input === 'first' ? first.promise : Promise.resolve('unused');
      },
    });

    const firstCall = m.mutate('first');
    const secondCall = m.mutate('second').catch(() => undefined);

    await nextTask();
    expect(started).toEqual(['first']);
    expect(removeFns[1]).not.toHaveBeenCalled();

    m.reset();
    expect(removeFns[1]).toHaveBeenCalledTimes(1);

    first.resolve('first-done');
    await expect(firstCall).rejects.toMatchObject({ name: 'AbortError', message: 'Aborted' });
    await nextTask();
    await secondCall;

    expect(started).toEqual(['first']);
  });

  it('does not call mutationFn for a call still queued when the injector is destroyed', async () => {
    const first = createDeferred<string>();
    const started: string[] = [];
    const parentInjector = TestBed.inject(EnvironmentInjector);
    const childInjector = createEnvironmentInjector([], parentInjector);

    const m = mutation<string, string>({
      concurrency: 'queue',
      mutationFn: (input) => {
        started.push(input);
        return input === 'first' ? first.promise : Promise.resolve('unused');
      },
      injector: childInjector,
    });

    void m.mutate('first');
    const secondCall = m.mutate('second').catch(() => undefined);

    await nextTask();
    expect(started).toEqual(['first']);

    childInjector.destroy();

    first.resolve('first-done');
    await secondCall;

    expect(started).toEqual(['first']);
  });

  it('rejects a call still queued as soon as reset() runs, even if the call ahead ignores its AbortSignal', async () => {
    const m = createMutation<string, string>({
      concurrency: 'queue',
      mutationFn: () => new Promise<string>(() => undefined),
    });

    void m.mutate('first');
    const secondCall = m.mutate('second');

    await nextTask();
    m.reset();

    await expect(secondCall).rejects.toMatchObject({ name: 'AbortError', message: 'NotStarted' });
  });

  it('rejects a call still queued as soon as the injector is destroyed, even if the call ahead ignores its AbortSignal', async () => {
    const parentInjector = TestBed.inject(EnvironmentInjector);
    const childInjector = createEnvironmentInjector([], parentInjector);
    const m = mutation<string, string>({
      concurrency: 'queue',
      mutationFn: () => new Promise<string>(() => undefined),
      injector: childInjector,
    });

    void m.mutate('first');
    const secondCall = m.mutate('second');

    await nextTask();
    childInjector.destroy();

    await expect(secondCall).rejects.toMatchObject({ name: 'AbortError', message: 'NotStarted' });
  });

  it('keeps a call made after reset() behind an in-flight call that ignores its AbortSignal', async () => {
    const first = createDeferred<string>();
    const started: string[] = [];

    const m = createMutation<string, string>({
      concurrency: 'queue',
      mutationFn: (input) => {
        started.push(input);
        return input === 'first' ? first.promise : Promise.resolve('after-reset-done');
      },
    });

    void m.mutate('first');
    await nextTask();
    m.reset();

    const afterResetCall = m.mutate('after-reset');
    await nextTask();
    expect(started).toEqual(['first']);

    first.resolve('first-done');
    await expect(afterResetCall).resolves.toBe('after-reset-done');
    expect(started).toEqual(['first', 'after-reset']);
  });
});

describe("concurrency: 'drop'", () => {
  it('does not report an unhandled rejection for a dropped call the caller ignores', async () => {
    const first = createDeferred<string>();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const m = createMutation<void, string>({
        concurrency: 'drop',
        mutationFn: () => first.promise,
      });

      void m.mutate();
      void m.mutate();
      await nextTask();

      expect(unhandled).not.toHaveBeenCalled();
      first.resolve('done');
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('does not register a pending task for a dropped call', async () => {
    const removeFns = spyOnPendingTasks();
    const first = createDeferred<string>();

    const m = createMutation<void, string>({
      concurrency: 'drop',
      mutationFn: () => first.promise,
    });

    const firstCall = m.mutate();
    await m.mutate().catch(() => undefined);
    expect(removeFns).toHaveLength(1);

    first.resolve('done');
    await firstCall;
    expect(removeFns[0]).toHaveBeenCalledTimes(1);
  });

  it('unlocks after a mutationFn that throws synchronously', async () => {
    const m = createMutation<string, string>({
      concurrency: 'drop',
      mutationFn: (input) => {
        if (input === 'bad') throw new Error('sync');
        return Promise.resolve(input);
      },
    });

    await expect(m.mutate('bad')).rejects.toThrow('sync');
    expect(m.status()).toBe('error');
    await expect(m.mutate('good')).resolves.toBe('good');
  });

  it('accepts a new call from onSuccess, once the previous one has committed', async () => {
    const started: string[] = [];
    let chained: Promise<string> | undefined;

    const m = createMutation<string, string>({
      concurrency: 'drop',
      mutationFn: (input) => {
        started.push(input);
        return Promise.resolve(`${input}-done`);
      },
      onSuccess: (_output, input) => {
        if (input === 'first') {
          chained = m.mutate('second');
        }
      },
    });

    await m.mutate('first');
    await chained;

    expect(started).toEqual(['first', 'second']);
    expect(m.value()).toBe('second-done');
  });

  it('accepts a new call right after reset() aborts the in-flight one', async () => {
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    const started: string[] = [];

    const m = createMutation<string, string>({
      concurrency: 'drop',
      mutationFn: (input) => {
        started.push(input);
        return input === 'first' ? first.promise : second.promise;
      },
    });

    const firstCall = m.mutate('first');
    m.reset();
    const secondCall = m.mutate('second');

    expect(started).toEqual(['first', 'second']);

    first.resolve('first-done');
    await expect(firstCall).rejects.toMatchObject({ name: 'AbortError', message: 'Aborted' });
    await nextTask();
    expect(m.status()).toBe('pending');

    // 'first' settling must not release the lock now held by 'second'.
    await expect(m.mutate('third')).rejects.toMatchObject({ name: 'AbortError', message: 'Dropped' });

    second.resolve('second-done');
    await secondCall;
    expect(m.value()).toBe('second-done');
    expect(started).toEqual(['first', 'second']);
  });
});

/** A server whose saves settle when the test says so. */
function controlledServer() {
  const started: string[] = [];
  const saves = new Map<string, ReturnType<typeof createDeferred<string>>>();
  return {
    started,
    mutationFn: (doc: string) => {
      started.push(doc);
      const save = createDeferred<string>();
      saves.set(doc, save);
      return save.promise;
    },
    succeed: (doc: string) => saves.get(doc)?.resolve(`saved ${doc}`),
    fail: (doc: string) => saves.get(doc)?.reject(new Error(`failed ${doc}`)),
  };
}

function createAutosave(options: Partial<MutationOptions<string, string>> = {}) {
  const server = controlledServer();
  const save = createMutation<string, string>({ concurrency: 'queue-latest', mutationFn: server.mutationFn, ...options });
  return { server, save };
}

describe("concurrency: 'queue-latest'", () => {
  it('sends the call in flight, then only the latest call made meanwhile', async () => {
    const { server, save } = createAutosave();

    const a = save.mutate('a');
    void save.mutate('b');
    void save.mutate('c');
    const d = save.mutate('d');
    await nextTask();
    expect(server.started).toEqual(['a']);

    server.succeed('a');
    await a;
    await nextTask();
    server.succeed('d');

    await expect(d).resolves.toBe('saved d');
    expect(server.started).toEqual(['a', 'd']);
    expect(save.value()).toBe('saved d');
  });

  it('rejects a replaced call at once, never sent, out of pendingInputs() and without callbacks', async () => {
    const removeFns = spyOnPendingTasks();
    const onError = vi.fn();
    const onSettled = vi.fn();
    const { server, save } = createAutosave({ onError, onSettled });

    const a = save.mutate('a');
    const b = save.mutate('b');
    void save.mutate('c');
    expect(save.pendingInputs()).toEqual(['a', 'c']);
    expect(save.input()).toBe('c');
    expect(removeFns[1]).toHaveBeenCalledTimes(1);

    const error = await b.catch((reason: unknown) => reason);
    expect(error).toMatchObject({ name: 'AbortError', message: 'Replaced' });
    expect(wasNeverSent(error)).toBe(true);

    server.succeed('a');
    await a;
    await nextTask();
    server.succeed('c');
    await nextTask();

    expect(onError).not.toHaveBeenCalled();
    expect(onSettled.mock.calls.map(([, , doc]) => doc)).toEqual(['a', 'c']);
  });

  it('sends the latest call even when the call in flight fails', async () => {
    const { server, save } = createAutosave();

    const a = save.mutate('a');
    void save.mutate('b');
    const c = save.mutate('c');
    await nextTask();

    server.fail('a');
    await expect(a).rejects.toThrow('failed a');
    await nextTask();
    server.succeed('c');

    await expect(c).resolves.toBe('saved c');
    expect(server.started).toEqual(['a', 'c']);
    expect(save.status()).toBe('success');
  });

  it('never replaces the head of the line, even right after the previous call settles', async () => {
    const save = createMutation<string, string>({ concurrency: 'queue-latest', mutationFn: (doc) => Promise.resolve(doc) });

    await save.mutate('a');
    const b = save.mutate('b');
    const c = save.mutate('c');

    await expect(b).resolves.toBe('b');
    await expect(c).resolves.toBe('c');
  });

  it("rejects the waiting call with 'NotStarted' on reset(), and keeps later calls behind a call that ignores its AbortSignal", async () => {
    const { server, save } = createAutosave();

    const a = save.mutate('a');
    const b = save.mutate('b');
    await nextTask();
    save.reset();

    await expect(a).rejects.toMatchObject({ message: 'Aborted' });
    await expect(b).rejects.toMatchObject({ message: 'NotStarted' });

    const c = save.mutate('c');
    const d = save.mutate('d');
    await expect(c).rejects.toMatchObject({ message: 'Replaced' });

    server.succeed('a');
    await nextTask();
    server.succeed('d');

    await expect(d).resolves.toBe('saved d');
    expect(server.started).toEqual(['a', 'd']);
  });

  it('does not report an unhandled rejection for a replaced call the caller ignores', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const { server, save } = createAutosave();

      void save.mutate('a');
      void save.mutate('b');
      void save.mutate('c');
      await nextTask();

      expect(unhandled).not.toHaveBeenCalled();
      server.succeed('a');
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe("concurrency: { mode: 'queue-latest', debounce }", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function createDebouncedAutosave(options: Partial<MutationOptions<string, string>> = {}) {
    const { server, save } = createAutosave({ concurrency: { mode: 'queue-latest', debounce: 300 }, ...options });
    return { save, started: server.started, succeed: server.succeed, fail: server.fail };
  }

  it('counts maxWait per key', async () => {
    const { save, started } = createDebouncedAutosave({
      concurrency: { mode: 'queue-latest', debounce: 300, maxWait: 500, key: (doc) => doc[0] },
    });
    void save.mutate('A1');
    await vi.advanceTimersByTimeAsync(200);
    void save.mutate('A2');
    void save.mutate('B1');
    await vi.advanceTimersByTimeAsync(200);
    void save.mutate('A3');
    void save.mutate('B2');

    await vi.advanceTimersByTimeAsync(100);
    expect(started).toEqual(['A3']);
    await vi.advanceTimersByTimeAsync(200);
    expect(started).toEqual(['A3', 'B2']);
  });

  it('keeps an expired deadline behind a slow save, even after another replacement', async () => {
    const { save, started, succeed } = createDebouncedAutosave({
      concurrency: { mode: 'queue-latest', debounce: 300, maxWait: 500 },
    });
    void save.mutate('a');
    await vi.advanceTimersByTimeAsync(300);
    void save.mutate('b');
    await vi.advanceTimersByTimeAsync(600);
    const c = save.mutate('c');
    expect(started).toEqual(['a']);
    succeed('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(['a', 'c']);
    succeed('c');
    await expect(c).resolves.toBe('saved c');
  });

  it('forgets the deadline on reset', async () => {
    const { save, started, succeed } = createDebouncedAutosave({
      concurrency: { mode: 'queue-latest', debounce: 300, maxWait: 300 },
    });
    void save.mutate('a');
    await vi.advanceTimersByTimeAsync(250);
    save.reset();
    const b = save.mutate('b');
    await vi.advanceTimersByTimeAsync(299);
    expect(started).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    succeed('b');
    await expect(b).resolves.toBe('saved b');
  });

  it.each([299, Number.NaN])('rejects a maxWait of %s for a 300 ms debounce', (maxWait) => {
    expect(() => createDebouncedAutosave({ concurrency: { mode: 'queue-latest', debounce: 300, maxWait } })).toThrow(RangeError);
  });

  it('sends the call debounce ms after its mutate(), pending from the start', async () => {
    const { save, started, succeed } = createDebouncedAutosave();

    const a = save.mutate('a');
    expect(save.isPending()).toBe(true);
    expect(save.pendingInputs()).toEqual(['a']);
    await vi.advanceTimersByTimeAsync(299);
    expect(started).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(started).toEqual(['a']);
    succeed('a');
    await expect(a).resolves.toBe('saved a');
  });

  it('replaces the call waiting for its delay: only the last call of a burst is sent', async () => {
    const onSettled = vi.fn();
    const { save, started, succeed } = createDebouncedAutosave({ onSettled });

    const a = save.mutate('a');
    await vi.advanceTimersByTimeAsync(200);
    const b = save.mutate('b');
    expect(save.pendingInputs()).toEqual(['b']);

    const error = await a.catch((reason: unknown) => reason);
    expect(error).toMatchObject({ name: 'AbortError', message: 'Replaced' });
    expect(wasNeverSent(error)).toBe(true);

    await vi.advanceTimersByTimeAsync(200);
    expect(started).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(started).toEqual(['b']);

    succeed('b');
    await expect(b).resolves.toBe('saved b');
    expect(onSettled.mock.calls.map(([, , doc]) => doc)).toEqual(['b']);
  });

  it('waits for the call in flight and for its own delay, whichever ends last', async () => {
    const { save, started, succeed } = createDebouncedAutosave();

    const a = save.mutate('a');
    await vi.advanceTimersByTimeAsync(300);
    const b = save.mutate('b');
    await vi.advanceTimersByTimeAsync(1000);
    expect(started).toEqual(['a']);

    succeed('a');
    await a;
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(['a', 'b']);

    const c = save.mutate('c');
    succeed('b');
    await b;
    await vi.advanceTimersByTimeAsync(299);
    expect(started).toEqual(['a', 'b']);
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toEqual(['a', 'b', 'c']);
    succeed('c');
    await expect(c).resolves.toBe('saved c');
  });

  it('never sends a call replaced right after its delay elapsed', async () => {
    const { save, started, succeed } = createDebouncedAutosave();

    const a = save.mutate('a');
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(300);
    const b = save.mutate('b');

    await expect(a).rejects.toMatchObject({ message: 'Replaced' });
    await vi.advanceTimersByTimeAsync(300);
    expect(started).toEqual(['b']);
    succeed('b');
    await expect(b).resolves.toBe('saved b');
  });

  it("rejects with 'NotStarted' on reset() during the delay, releases the task and never sends", async () => {
    const removeFns = spyOnPendingTasks();
    const { save, started } = createDebouncedAutosave();

    const a = save.mutate('a');
    await vi.advanceTimersByTimeAsync(100);
    save.reset();
    expect(removeFns[0]).toHaveBeenCalled();

    await expect(a).rejects.toMatchObject({ message: 'NotStarted' });
    await vi.advanceTimersByTimeAsync(300);
    expect(started).toEqual([]);
  });

  it('starts no timer for a call whose key() resets the mutation', async () => {
    const { save, started } = createDebouncedAutosave({
      concurrency: {
        mode: 'queue-latest',
        debounce: 300,
        key: (doc) => {
          save.reset();
          return doc;
        },
      },
    });

    await expect(save.mutate('a')).rejects.toMatchObject({ message: 'NotStarted' });
    await vi.advanceTimersByTimeAsync(300);
    expect(started).toEqual([]);
  });

  it('leaves no timer behind for a call reset during its delay', async () => {
    const { save } = createDebouncedAutosave();

    save.mutate('a').catch(() => undefined);
    await vi.advanceTimersByTimeAsync(100);
    save.reset();
    // Long enough for Angular's own timers to fire, not for the delay to end.
    await vi.advanceTimersByTimeAsync(100);

    expect(vi.getTimerCount()).toBe(0);
  });

  it('releases the pending task of a call replaced during its delay at once, not when its timer ends', async () => {
    const removeFns = spyOnPendingTasks();
    const { save } = createDebouncedAutosave();

    void save.mutate('a');
    await vi.advanceTimersByTimeAsync(100);
    void save.mutate('b');

    expect(removeFns[0]).toHaveBeenCalled();
    expect(removeFns[1]).not.toHaveBeenCalled();
  });

  it('still sends the waiting call when the call in flight fails, and follows it', async () => {
    const { save, started, succeed, fail } = createDebouncedAutosave();

    const a = save.mutate('a');
    await vi.advanceTimersByTimeAsync(300);
    const b = save.mutate('b');
    fail('a');
    await expect(a).rejects.toThrow('failed a');

    await vi.advanceTimersByTimeAsync(300);
    succeed('b');
    await expect(b).resolves.toBe('saved b');
    expect(started).toEqual(['a', 'b']);
    expect(save.status()).toBe('success');
  });

  it('gives a call made after reset() its own full delay, and never sends the call reset', async () => {
    const { save, started, succeed } = createDebouncedAutosave();

    const a = save.mutate('a');
    await vi.advanceTimersByTimeAsync(200);
    save.reset();
    const b = save.mutate('b');
    await expect(a).rejects.toMatchObject({ message: 'NotStarted' });

    await vi.advanceTimersByTimeAsync(299);
    expect(started).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toEqual(['b']);
    succeed('b');
    await expect(b).resolves.toBe('saved b');
  });

  it('never holds an edit back longer than maxWait, whatever the timing', async () => {
    const debounce = 300;
    const gapsArb = fc.array(fc.integer({ min: 1, max: debounce + 50 }), { minLength: 1, maxLength: 20 });

    await fc.assert(
      fc.asyncProperty(gapsArb, fc.integer({ min: debounce, max: 4 * debounce }), async (gaps, maxWait) => {
        let firstUnsent: number | undefined;
        const waits: number[] = [];
        const started: number[] = [];
        const save = createMutation<number, number>({
          concurrency: { mode: 'queue-latest', debounce, maxWait },
          mutationFn: (id) => {
            started.push(id);
            waits.push(performance.now() - (firstUnsent ?? Number.NaN));
            firstUnsent = undefined;
            return Promise.resolve(id);
          },
        });

        for (const [id, gap] of gaps.entries()) {
          firstUnsent ??= performance.now();
          void save.mutate(id);
          await vi.advanceTimersByTimeAsync(gap);
        }
        await vi.advanceTimersByTimeAsync(debounce);

        expect(Math.max(...waits)).toBeLessThanOrEqual(maxWait);
        expect(Math.min(...waits)).toBeGreaterThanOrEqual(debounce);
        expect(started.at(-1)).toBe(gaps.length - 1);
      }),
    );
  });

  it('sends exactly the calls followed by debounce ms without a newer call, whatever the timing', async () => {
    const debounce = 300;
    const gapsArb = fc.array(fc.integer({ min: 0, max: 2 * debounce }), { minLength: 1, maxLength: 10 });

    await fc.assert(
      fc.asyncProperty(gapsArb, async (gaps) => {
        const started: number[] = [];
        const save = createMutation<number, number>({
          concurrency: { mode: 'queue-latest', debounce },
          mutationFn: (id) => {
            started.push(id);
            return Promise.resolve(id);
          },
        });

        const outcomes: Promise<number>[] = [];
        for (const [id, gap] of gaps.entries()) {
          outcomes.push(save.mutate(id));
          await vi.advanceTimersByTimeAsync(gap);
        }
        await vi.advanceTimersByTimeAsync(debounce);
        const results = await Promise.allSettled(outcomes);

        const lastId = gaps.length - 1;
        const expected = gaps.flatMap((gap, id) => (id === lastId || gap >= debounce ? [id] : []));
        expect(started).toEqual(expected);
        for (const [id, result] of results.entries()) {
          expect(result.status).toBe(expected.includes(id) ? 'fulfilled' : 'rejected');
        }
        expect(save.isPending()).toBe(false);
        expect(save.value()).toBe(lastId);
      }),
    );
  });

  it("rejects with 'NotStarted' when the injector is destroyed during the delay, and never sends", async () => {
    const removeFns = spyOnPendingTasks();
    const started: string[] = [];
    const childInjector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const save = mutation<string, string>({
      concurrency: { mode: 'queue-latest', debounce: 300 },
      mutationFn: (doc) => {
        started.push(doc);
        return Promise.resolve(doc);
      },
      injector: childInjector,
    });

    const a = save.mutate('a');
    await vi.advanceTimersByTimeAsync(100);
    childInjector.destroy();
    expect(removeFns[0]).toHaveBeenCalled();

    await expect(a).rejects.toMatchObject({ message: 'NotStarted' });
    await vi.advanceTimersByTimeAsync(300);
    expect(started).toEqual([]);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31])('throws a RangeError on creation for a debounce of %s', (debounce) => {
    expect(() =>
      createMutation<string, string>({
        concurrency: { mode: 'queue-latest', debounce },
        mutationFn: (doc) => Promise.resolve(doc),
      }),
    ).toThrow(RangeError);
  });

  it.each([{ debounce: 0 }, {}])('is plain queue-latest with %o', async (settings) => {
    const save = createMutation<string, string>({
      concurrency: { mode: 'queue-latest', ...settings },
      mutationFn: (doc) => Promise.resolve(doc),
    });

    const a = save.mutate('a');
    void save.mutate('b');
    const c = save.mutate('c');

    await expect(a).resolves.toBe('a');
    await expect(c).resolves.toBe('c');
  });
});

describe("concurrency: { mode: 'queue-latest', key }", () => {
  interface Draft {
    docId: string;
    content: string;
  }

  /** An autosave shared by several documents, whose saves settle when the test says so. */
  function createSharedAutosave(debounce?: number) {
    const started: string[] = [];
    const saves = new Map<string, ReturnType<typeof createDeferred<string>>>();
    const save = createMutation<Draft, string>({
      concurrency: { mode: 'queue-latest', debounce, key: (draft) => draft.docId },
      mutationFn: ({ docId, content }) => {
        const label = `${docId}:${content}`;
        started.push(label);
        const deferred = createDeferred<string>();
        saves.set(label, deferred);
        return deferred.promise;
      },
    });
    return {
      save,
      started,
      edit: (docId: string, content: string) => save.mutate({ docId, content }),
      succeed: (label: string) => saves.get(label)?.resolve(`saved ${label}`),
    };
  }

  it('preserves sends and outcomes when document keys are renamed or independent edits are removed', async () => {
    async function run(ids: number[], key: (id: number) => string | number) {
      const sent: number[] = [];
      const save = createMutation<number, number>({
        concurrency: { mode: 'queue-latest', key },
        mutationFn: async (id) => {
          sent.push(id);
          return id;
        },
      });
      const results = await Promise.allSettled(ids.map((id) => save.mutate(id)));
      return { sent, outcomes: results.map(describeOutcome) };
    }

    const edits = fc.array(fc.constantFrom('A', 'B', 'C', 'D'), { minLength: 1, maxLength: 20 });
    await fc.assert(
      fc.asyncProperty(edits, async (docs) => {
        const ids = docs.map((_, id) => id);
        const original = await run(ids, (id) => docs[id]);
        // Either sign of zero names B. The number 1 and the string '1' name different documents.
        const renamed = await run(ids, (id) => ({ A: NaN, B: id % 2 ? -0 : 0, C: 1, D: '1' })[docs[id]]);
        expect(renamed).toEqual(original);

        const isA = (id: number) => docs[id] === 'A';
        const alone = await run(ids.filter(isA), () => 'A');
        expect(original.sent.filter(isA)).toEqual(alone.sent);
        expect(original.outcomes.filter((_, id) => isA(id))).toEqual(alone.outcomes);
      }),
      { examples: [[['A', 'A', 'A']], [['B', 'B', 'B', 'C', 'D', 'C', 'D']]] },
    );
  });

  it('replaces a waiting call by one with the same key only, and sends other keys at once', async () => {
    const { save, started, edit, succeed } = createSharedAutosave();

    void edit('A', '1');
    const replaced = edit('A', '2');
    void edit('B', '1');
    void edit('B', '2');
    void edit('A', '3');
    await expect(replaced).rejects.toMatchObject({ name: 'AbortError', message: 'Replaced' });
    await nextTask();
    expect(started).toEqual(['A:1', 'B:1']);
    expect(save.pendingInputs().map(({ docId, content }) => `${docId}:${content}`)).toEqual(['A:1', 'B:1', 'B:2', 'A:3']);

    succeed('A:1');
    await nextTask();
    expect(started).toEqual(['A:1', 'B:1', 'A:3']);
    succeed('B:1');
    await nextTask();
    expect(started).toEqual(['A:1', 'B:1', 'A:3', 'B:2']);
  });

  it("debounces each key on its own: editing B doesn't lose nor delay the edit of A", async () => {
    vi.useFakeTimers();
    try {
      const { started, edit, succeed } = createSharedAutosave(300);

      const firstEdit = edit('A', '1');
      await vi.advanceTimersByTimeAsync(200);
      void edit('B', '1');
      await vi.advanceTimersByTimeAsync(100);
      expect(started).toEqual(['A:1']);
      await vi.advanceTimersByTimeAsync(200);
      expect(started).toEqual(['A:1', 'B:1']);

      succeed('A:1');
      await expect(firstEdit).resolves.toBe('saved A:1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects the calls waiting under every key on reset(), and keeps each key behind its aborted call', async () => {
    const { save, started, edit, succeed } = createSharedAutosave();
    void edit('A', '1');
    void edit('B', '1');
    const waiting = [edit('A', '2'), edit('B', '2')];
    await nextTask();

    save.reset();
    for (const call of waiting) {
      await expect(call).rejects.toMatchObject({ message: 'NotStarted' });
    }
    void edit('A', '3');
    void edit('C', '1');
    await nextTask();
    expect(started).toEqual(['A:1', 'B:1', 'C:1']);

    succeed('A:1');
    await nextTask();
    expect(started).toEqual(['A:1', 'B:1', 'C:1', 'A:3']);
  });

  it('still replaces a waiting call once the call ahead has been sent', async () => {
    const { started, edit, succeed } = createSharedAutosave();
    void edit('A', '1');
    const replaced = edit('A', '2');
    await nextTask();
    expect(started).toEqual(['A:1']);

    void edit('A', '3');
    await expect(replaced).rejects.toMatchObject({ message: 'Replaced' });
    succeed('A:1');
    await nextTask();

    expect(started).toEqual(['A:1', 'A:3']);
  });

  it('reads the key once per call', async () => {
    const key = vi.fn((draft: Draft) => draft.docId);
    const save = createMutation<Draft, string>({
      mutationFn: () => Promise.resolve('ok'),
      concurrency: { mode: 'queue-latest', key },
    });

    await save.mutate({ docId: 'A', content: '1' });

    expect(key).toHaveBeenCalledOnce();
  });

  it("types the key's argument as the mutation's input", () => {
    createMutation<Draft, string>({
      mutationFn: () => Promise.resolve('ok'),
      concurrency: {
        mode: 'queue-latest',
        key: (draft) => {
          expectTypeOf(draft).toEqualTypeOf<Draft>();
          return draft.docId;
        },
      },
    });
    createMutation<Draft, string>({
      mutationFn: () => Promise.resolve('ok'),
      // @ts-expect-error a key is a string or a number
      concurrency: { mode: 'queue-latest', key: (draft) => draft },
    });
    // Without a type argument, as before keys: settings to share between mutations.
    const settings: QueueLatestConcurrency = { mode: 'queue-latest', debounce: 500 };
    createMutation<Draft, string>({ mutationFn: () => Promise.resolve('ok'), concurrency: settings });
  });
});

describe('properties', () => {
  interface Call {
    id: number;
    succeeds: boolean;
  }

  const callsArb = fc
    .array(fc.boolean(), { minLength: 1, maxLength: 8 })
    .map((outcomes): Call[] => outcomes.map((succeeds, id) => ({ id, succeeds })));

  /** A mutationFn whose calls settle in the order fast-check's scheduler picks. */
  function scheduledMutationFn(scheduler: fc.Scheduler) {
    const started: number[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    async function mutationFn(call: Call): Promise<number> {
      started.push(call.id);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await scheduler.schedule(Promise.resolve());
      } finally {
        inFlight--;
      }
      if (!call.succeeds) {
        throw new Error(`failed ${call.id}`);
      }
      return call.id;
    }

    return { mutationFn, started, maxInFlight: () => maxInFlight };
  }

  it('commits only the latest call, whatever order the calls settle in', async () => {
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), callsArb, async (scheduler, calls) => {
        const { mutationFn } = scheduledMutationFn(scheduler);
        const onSettled = vi.fn();
        const m = createMutation<Call, number>({ mutationFn, onSettled });

        const promises = calls.map((call) => m.mutate(call));
        await scheduler.waitFor(Promise.allSettled(promises));

        const latest = calls[calls.length - 1];
        expect(m.input()).toBe(latest);
        expect(m.status()).toBe(latest.succeeds ? 'success' : 'error');
        expect(m.value()).toBe(latest.succeeds ? latest.id : undefined);
        expect(onSettled).toHaveBeenCalledTimes(calls.length);
        for (const [, , input, context] of onSettled.mock.calls) {
          expect(context.isLatest).toBe(input === latest);
        }
      }),
    );
  });

  it("'queue' runs calls one at a time, in call order", async () => {
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), callsArb, async (scheduler, calls) => {
        const { mutationFn, started, maxInFlight } = scheduledMutationFn(scheduler);
        const m = createMutation<Call, number>({ mutationFn, concurrency: 'queue' });

        const promises = calls.map((call) => m.mutate(call));
        await scheduler.waitFor(Promise.allSettled(promises));

        expect(started).toEqual(calls.map((call) => call.id));
        expect(maxInFlight()).toBe(1);
        expect(m.status()).toBe(calls[calls.length - 1].succeeds ? 'success' : 'error');
      }),
    );
  });

  it("'drop' rejects every call made while one is pending and never overlaps calls", async () => {
    const stepsArb = fc.array(fc.record({ succeeds: fc.boolean(), settleFirst: fc.boolean() }), {
      minLength: 1,
      maxLength: 8,
    });

    await fc.assert(
      fc.asyncProperty(fc.scheduler(), stepsArb, async (scheduler, steps) => {
        const { mutationFn, started, maxInFlight } = scheduledMutationFn(scheduler);
        const m = createMutation<Call, number>({ mutationFn, concurrency: 'drop' });
        const promises: Promise<number>[] = [];
        const droppedIds: number[] = [];

        for (const [id, step] of steps.entries()) {
          if (step.settleFirst) {
            await scheduler.waitFor(Promise.allSettled(promises));
          }
          if (m.isPending()) {
            droppedIds.push(id);
          }
          promises.push(m.mutate({ id, succeeds: step.succeeds }));
        }
        const results = await scheduler.waitFor(Promise.allSettled(promises));

        expect(maxInFlight()).toBe(1);
        expect(started).toEqual(steps.map((_, id) => id).filter((id) => !droppedIds.includes(id)));
        for (const id of droppedIds) {
          expect(results[id]).toMatchObject({
            status: 'rejected',
            reason: { name: 'AbortError', message: 'Dropped' },
          });
        }
      }),
    );
  });
  it("'queue-latest' keeps one call waiting at most, never replaces the first call, always sends the last one", async () => {
    const stepsArb = fc.array(fc.record({ succeeds: fc.boolean(), settleFirst: fc.boolean(), resetFirst: fc.boolean() }), {
      minLength: 1,
      maxLength: 8,
    });

    await fc.assert(
      fc.asyncProperty(fc.scheduler(), stepsArb, async (scheduler, steps) => {
        const { mutationFn, started, maxInFlight } = scheduledMutationFn(scheduler);
        const onSettled = vi.fn();
        const m = createMutation<Call, number>({ mutationFn, onSettled, concurrency: 'queue-latest' });
        const promises: Promise<number>[] = [];

        for (const [id, step] of steps.entries()) {
          if (step.settleFirst) {
            await scheduler.waitFor(Promise.allSettled(promises));
          }
          if (step.resetFirst) {
            m.reset();
          }
          promises.push(m.mutate({ id, succeeds: step.succeeds }));
          expect(m.pendingInputs().length).toBeLessThanOrEqual(2);
        }
        const results = await scheduler.waitFor(Promise.allSettled(promises));

        const lastId = steps.length - 1;
        expect(maxInFlight()).toBe(1);
        expect(started).toEqual([...started].sort((x, y) => x - y));
        expect(results[0]).not.toMatchObject({ reason: { message: 'Replaced' } });
        expect(started.at(-1)).toBe(lastId);
        const neverSent = results.filter((_, id) => !started.includes(id));
        for (const result of neverSent) {
          expect(result).toMatchObject({ status: 'rejected', reason: { name: 'AbortError' } });
          expect(['Replaced', 'NotStarted']).toContain((result as PromiseRejectedResult).reason.message);
          expect(wasNeverSent((result as PromiseRejectedResult).reason)).toBe(true);
        }
        const settledIds = onSettled.mock.calls.map(([, , call]) => (call as Call).id);
        expect(started).toEqual(expect.arrayContaining(settledIds));
        expect(m.status()).toBe(steps[lastId].succeeds ? 'success' : 'error');
      }),
    );
  });

  it("'queue-latest' with a key treats each key as a mutation of its own", async () => {
    const stepsArb = fc.array(fc.record({ key: fc.constantFrom('A', 'B', 'C'), succeeds: fc.boolean(), land: fc.boolean() }), {
      minLength: 1,
      maxLength: 12,
    });

    await fc.assert(
      fc.asyncProperty(stepsArb, async (steps) => {
        interface Save {
          readonly key: string;
          readonly id: number;
          readonly succeeds: boolean;
        }
        /** What reaches the server, each save landing when `land()` says so. */
        const server = () => {
          const started: Save[] = [];
          const inFlight = new Map<string, () => void>();
          const overlapping: Save[] = [];
          const mutationFn = (save: Save) => {
            if (inFlight.has(save.key)) overlapping.push(save);
            started.push(save);
            const { promise, resolve, reject } = createDeferred<number>();
            inFlight.set(save.key, () => {
              inFlight.delete(save.key);
              if (save.succeeds) resolve(save.id);
              else reject(new Error(`failed ${save.id}`));
            });
            return promise;
          };
          return { mutationFn, sent: (key: string) => started.filter((save) => save.key === key), land: (key: string) => inFlight.get(key)?.(), inFlight, overlapping };
        };
        const shared = server();
        const separate = server();
        const save = createMutation<Save, number>({
          mutationFn: shared.mutationFn,
          concurrency: { mode: 'queue-latest', key: ({ key }) => key },
        });
        const saveOf = new Map(
          ['A', 'B', 'C'].map((key) => [key, createMutation<Save, number>({ mutationFn: separate.mutationFn, concurrency: 'queue-latest' })]),
        );

        const calls: [Promise<number>, Promise<number>][] = [];
        for (const [id, { key, succeeds, land }] of steps.entries()) {
          calls.push([save.mutate({ key, id, succeeds }), saveOf.get(key)!.mutate({ key, id, succeeds })]);
          await nextTask();
          if (land) {
            shared.land(key);
            separate.land(key);
            await nextTask();
          }
        }
        while (shared.inFlight.size > 0 || separate.inFlight.size > 0) {
          for (const key of ['A', 'B', 'C']) {
            shared.land(key);
            separate.land(key);
          }
          await nextTask();
        }

        expect(shared.overlapping).toEqual([]);
        for (const key of ['A', 'B', 'C']) {
          expect(shared.sent(key)).toEqual(separate.sent(key));
        }
        for (const [sharedCall, separateCall] of calls) {
          const [actual, expected] = await Promise.allSettled([sharedCall, separateCall]);
          expect(actual).toEqual(expected);
        }
        expect(save.isPending()).toBe(false);
      }),
      { numRuns: 60 },
    );
  });
});

it('keeps the first and last of each burst per key, even when reusing an idle queue', async () => {
  const keys = fc.array(fc.constantFrom(NaN, -0, 0, '0', 1, '1'), { minLength: 1, maxLength: 40 });
  await fc.assert(
    fc.asyncProperty(keys, async (burst) => {
      const sent: number[] = [];
      const save = createMutation<number, void>({
        concurrency: { mode: 'queue-latest', key: (i) => burst[i] },
        mutationFn: async (i) => { sent.push(i); },
      });
      const first = new Map<string | number, number>();
      const last = new Map<string | number, number>();
      burst.forEach((key, i) => {
        if (!first.has(key)) first.set(key, i);
        last.set(key, i);
      });
      const expected = [...new Set([...first.values(), ...last.values()])].sort((a, b) => a - b);
      for (let round = 0; round < 2; round++) {
        sent.length = 0;
        const outcomes = await Promise.allSettled(burst.map((_, i) => save.mutate(i)));
        expect(sent.sort((a, b) => a - b)).toEqual(expected);
        expect(outcomes.map((o) => o.status)).toEqual(burst.map((_, i) => expected.includes(i) ? 'fulfilled' : 'rejected'));
        expect(save.pendingInputs()).toEqual([]);
      }
    }),
  );
});

describe('drop per key', () => {
  it('drops a call with the key of one in flight, until that one settles', async () => {
    const remove = createMutation<string, string>({
      concurrency: { mode: 'drop', key: (id) => id },
      mutationFn: async (id) => id,
    });
    const first = remove.mutate('a');
    const duplicate = remove.mutate('a');
    const other = remove.mutate('b');
    await expect(duplicate).rejects.toMatchObject({ message: 'Dropped' });
    expect(await duplicate.catch(wasNeverSent)).toBe(true);
    await expect(Promise.all([first, other])).resolves.toEqual(['a', 'b']);
    await expect(remove.mutate('a')).resolves.toBe('a');
  });

  it('leaves the signals, the callbacks and the pending tasks alone when it drops a call', async () => {
    const tasks = spyOnPendingTasks();
    const onSettled = vi.fn();
    const remove = createMutation<string, string>({
      concurrency: { mode: 'drop', key: (id) => id },
      mutationFn: async (id) => id,
      onSettled,
    });
    const calls = [remove.mutate('a'), remove.mutate('b')];
    void remove.mutate('a');
    expect(remove.input()).toBe('b');
    expect(remove.pendingInputs()).toEqual(['a', 'b']);
    expect(tasks).toHaveLength(2);
    await Promise.all(calls);
    expect(onSettled).toHaveBeenCalledTimes(2);
  });

  it.each([
    [NaN, NaN],
    [0, -0],
  ])('compares keys like a Map: %s and %s are the same', async (key, sameKey) => {
    const remove = createMutation<number, number>({
      concurrency: { mode: 'drop', key: (id) => id },
      mutationFn: async (id) => id,
    });
    void remove.mutate(key);
    await expect(remove.mutate(sameKey)).rejects.toMatchObject({ message: 'Dropped' });
  });

  it('reads the key once per call', async () => {
    const key = vi.fn((id: string) => id);
    const remove = createMutation<string, string>({ concurrency: { mode: 'drop', key }, mutationFn: async (id) => id });
    await remove.mutate('a');
    expect(key).toHaveBeenCalledOnce();
  });

  it('keeps the new holder after a reset and a late response for the same key', async () => {
    const old = createDeferred<void>();
    const current = createDeferred<void>();
    const save = createMutation<string, void>({
      concurrency: { mode: 'drop', key: (id) => id },
      mutationFn: sequencedMutationFn(old, current),
    });
    void save.mutate('a');
    save.reset();
    const latest = save.mutate('a');
    old.resolve();
    await nextTask();
    await expect(save.mutate('a')).rejects.toMatchObject({ message: 'Dropped' });
    current.resolve();
    await latest;
  });

  it('fails the call when its key throws, without sending it or blocking the next one', async () => {
    const mutationFn = vi.fn(async (id: string) => id);
    const onError = vi.fn();
    const remove = createMutation<string, string>({
      concurrency: {
        mode: 'drop',
        key: (id) => {
          if (!id) throw new Error('invalid key');
          return id;
        },
      },
      mutationFn,
      onError,
    });
    await expect(remove.mutate('')).rejects.toThrow('invalid key');
    expect(remove.error()).toEqual(new Error('invalid key'));
    expect(onError).toHaveBeenCalledOnce();
    expect(remove.isPending()).toBe(false);
    expect(mutationFn).not.toHaveBeenCalled();
    await expect(remove.mutate('a')).resolves.toBe('a');
  });
});

describe('coalescing pending patches', () => {
  type Patch = { id: string; name?: string; city?: string };
  const merge = (previous: Patch, next: Patch) => ({ ...previous, ...next });

  it('sends one patch per key and exposes the combined input to readers and callbacks', async () => {
    const sent: Patch[] = [];
    const onSettled = vi.fn();
    const save = createMutation<Patch, Patch>({
      concurrency: { mode: 'coalesce', key: (p) => p.id, merge },
      mutationFn: async (p) => { sent.push(p); return p; },
      onSettled,
    });
    const first = save.mutate({ id: 'A', name: 'Ada' });
    const independent = save.mutate({ id: 'B', name: 'Bob' });
    const second = save.mutate({ id: 'A', city: 'Paris' });
    const last = save.mutate({ id: 'A', city: 'Lyon' });
    const combined = { id: 'A', name: 'Ada', city: 'Lyon' };
    expect(save.input()).toEqual(combined);
    expect(save.pendingInputs()).toEqual([{ id: 'B', name: 'Bob' }, combined]);
    await expect(first).rejects.toMatchObject({ message: 'Replaced' });
    expect(await second.catch(wasNeverSent)).toBe(true);
    await expect(last).resolves.toEqual(combined);
    await independent;
    expect(sent).toEqual([{ id: 'B', name: 'Bob' }, combined]);
    expect(onSettled).toHaveBeenCalledTimes(2);
    expect(onSettled).toHaveBeenLastCalledWith(combined, undefined, combined, { isLatest: true });
  });

  it('never folds a sent patch into a later request, even on failure', async () => {
    const first = createDeferred<void>();
    const sent: number[] = [];
    const save = createMutation<number, void>({
      concurrency: { mode: 'coalesce', merge: (a, b) => a + b },
      mutationFn: async (n) => { sent.push(n); if (n === 1) await first.promise; },
    });
    const active = save.mutate(1);
    await nextTask();
    void save.mutate(2);
    const last = save.mutate(4);
    expect(save.pendingInputs()).toEqual([1, 6]);
    first.reject(new Error('failed'));
    await expect(active).rejects.toThrow('failed');
    await last;
    expect(sent).toEqual([1, 6]);
  });

  it('fails the new call if `merge` throws, and still sends the waiting one as it was', async () => {
    const save = createMutation<number, number>({
      concurrency: { mode: 'coalesce', merge: () => { throw new Error('incompatible'); } },
      mutationFn: async (n) => n,
    });
    const first = save.mutate(1);
    const second = save.mutate(2);
    expect(save.pendingInputs()).toEqual([1]);
    await expect(second).rejects.toThrow('incompatible');
    expect(save.error()).toEqual(new Error('incompatible'));
    await expect(first).resolves.toBe(1);
  });

  it('starts fresh after reset and restarts the delay on merge', async () => {
    vi.useFakeTimers();
    try {
      const save = createMutation<number, number>({
        concurrency: { mode: 'coalesce', debounce: 100, merge: (a, b) => a + b },
        mutationFn: async (n) => n,
      });
      const old = save.mutate(1);
      save.reset();
      await expect(old).rejects.toMatchObject({ message: 'NotStarted' });
      void save.mutate(2);
      await vi.advanceTimersByTimeAsync(60);
      const last = save.mutate(4);
      await vi.advanceTimersByTimeAsync(99);
      expect(save.isPending()).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      await expect(last).resolves.toBe(6);
    } finally {
      vi.useRealTimers();
    }
  });
});
