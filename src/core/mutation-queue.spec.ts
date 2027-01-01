import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import * as fc from 'fast-check';
import { Subject } from 'rxjs';
import { expectTypeOf } from 'vitest';
import { httpMutation } from '../http/http-mutation';
import { rxMutation } from '../rxjs-interop/rx-mutation';
import { createDeferred, createMutation, nextTask, spyOnPendingTasks } from '../testing/mutation';
import { describeOutcome, expectedOutcome, overlappingConflicts, startQueueRun, stepsArb, wronglyStarted } from '../testing/queue-run';
import { isObserved } from '../testing/rxjs';
import { wasNeverSent } from './abort-error';
import { mutation } from './mutation';
import { mutationQueue, sendableTurns, writeQueueOf, type Turn } from './mutation-queue';

let httpTesting: HttpTestingController;

beforeEach(() => {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  httpTesting = TestBed.inject(HttpTestingController);
});

/** A mutationFn that records the inputs it starts, each one settled by hand. */
function manualWrites() {
  const started: string[] = [];
  const deferreds = new Map<string, ReturnType<typeof createDeferred<string>>>();
  const deferredOf = (input: string) => {
    const deferred = deferreds.get(input);
    if (!deferred) throw new Error(`${input} has not started`);
    return deferred;
  };
  return {
    started,
    mutationFn: (input: string) => {
      started.push(input);
      const deferred = createDeferred<string>();
      deferreds.set(input, deferred);
      return deferred.promise;
    },
    resolve: (input: string) => deferredOf(input).resolve(`${input}-done`),
    reject: (input: string) => deferredOf(input).reject(new Error(`${input} failed`)),
  };
}

describe('mutationQueue() shared by several mutations', () => {
  it('runs the calls of every mutation sharing it one at a time, in call order', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const rename = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });
    const remove = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });

    const renameCall = rename.mutate('rename');
    const removeCall = remove.mutate('remove');
    await nextTask();
    expect(writes.started).toEqual(['rename']);

    writes.resolve('rename');
    await renameCall;
    await nextTask();
    expect(writes.started).toEqual(['rename', 'remove']);

    writes.resolve('remove');
    await expect(removeCall).resolves.toBe('remove-done');
  });

  // The only spec that counts microtasks: the queue adds one and no more, see allSettled().
  it('starts a call with nothing ahead one microtask after mutate()', async () => {
    const writes = manualWrites();
    const save = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: mutationQueue() });

    void save.mutate('a');
    expect(writes.started).toEqual([]);
    await Promise.resolve();

    expect(writes.started).toEqual(['a']);
  });

  it("sends an httpMutation()'s request only once the call ahead, from a mutation(), has settled", async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const create = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });
    const update = TestBed.runInInjectionContext(() =>
      httpMutation<number, unknown>({
        request: (quantity) => ({ method: 'PATCH', url: '/api/lines/1', body: { quantity } }),
        concurrency: queue,
      }),
    );

    const createCall = create.mutate('create');
    const updateCall = update.mutate(3);
    await nextTask();
    httpTesting.expectNone('/api/lines/1');

    writes.resolve('create');
    await createCall;
    await nextTask();
    httpTesting.expectOne('/api/lines/1').flush({ quantity: 3 });

    await expect(updateCall).resolves.toEqual({ quantity: 3 });
  });

  it("subscribes to an rxMutation()'s Observable only once the call ahead, from an httpMutation(), has settled", async () => {
    const queue = mutationQueue();
    const notification = new Subject<string>();
    const create = TestBed.runInInjectionContext(() =>
      httpMutation<void, unknown>({ request: () => ({ method: 'POST', url: '/api/lines' }), concurrency: queue }),
    );
    const notify = TestBed.runInInjectionContext(() =>
      rxMutation<void, string>({ mutationFn: () => notification, concurrency: queue }),
    );

    const createCall = create.mutate();
    const notifyCall = notify.mutate();
    await nextTask();
    expect(isObserved(notification)).toBe(false);

    httpTesting.expectOne('/api/lines').flush({ id: 1 });
    await createCall;
    await nextTask();
    expect(isObserved(notification)).toBe(true);

    notification.next('sent');
    notification.complete();
    await expect(notifyCall).resolves.toBe('sent');
  });

  it('runs the next call once the call ahead, from another mutation, has failed', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const rename = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });
    const remove = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });

    const renameCall = rename.mutate('rename');
    const removeCall = remove.mutate('remove');
    await nextTask();
    writes.reject('rename');
    await expect(renameCall).rejects.toThrow('rename failed');
    await nextTask();

    expect(writes.started).toEqual(['rename', 'remove']);
    writes.resolve('remove');
    await expect(removeCall).resolves.toBe('remove-done');
  });

  it.each(['resolve', 'reject'] as const)("runs the next call after the callbacks of the call ahead, when it settles with %s", async (settle) => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const log: string[] = [];
    const create = createMutation<string, string>({
      mutationFn: writes.mutationFn,
      concurrency: queue,
      onSuccess: () => log.push('onSuccess'),
      onError: () => log.push('onError'),
      onSettled: () => log.push('onSettled'),
    });
    const update = createMutation<void, void>({
      mutationFn: async () => void log.push('update starts'),
      concurrency: { queue, key: () => 'todo' },
    });

    const createCall = create.mutate('create').catch(() => undefined);
    const updateCall = update.mutate();
    await nextTask();
    writes[settle]('create');
    await createCall;
    await updateCall;

    expect(log).toEqual([settle === 'resolve' ? 'onSuccess' : 'onError', 'onSettled', 'update starts']);
  });

  it("keeps each mutation's signals on its own calls", async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const rename = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });
    const remove = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });

    const renameCall = rename.mutate('rename');
    void remove.mutate('remove');
    await nextTask();
    writes.resolve('rename');
    await renameCall;

    expect(rename.status()).toBe('success');
    expect(rename.pendingInputs()).toEqual([]);
    expect(remove.status()).toBe('pending');
    expect(remove.pendingInputs()).toEqual(['remove']);
  });

  it("rejects only the mutation's own queued calls on its reset(), with 'NotStarted'", async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const rename = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });
    const remove = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });

    const firstRename = rename.mutate('rename-1');
    const secondRename = rename.mutate('rename-2');
    const removeCall = remove.mutate('remove');
    await nextTask();
    remove.reset();

    await expect(removeCall).rejects.toMatchObject({ name: 'AbortError', message: 'NotStarted' });
    writes.resolve('rename-1');
    await firstRename;
    await nextTask();
    expect(writes.started).toEqual(['rename-1', 'rename-2']);
    writes.resolve('rename-2');
    await expect(secondRename).resolves.toBe('rename-2-done');
  });

  it("rejects only the mutation's own queued calls when its injector is destroyed", async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const childInjector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const rename = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });
    const remove = mutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue, injector: childInjector });

    const renameCall = rename.mutate('rename-1');
    const removeCall = remove.mutate('remove');
    const nextRename = rename.mutate('rename-2');
    await nextTask();
    childInjector.destroy();

    await expect(removeCall).rejects.toMatchObject({ name: 'AbortError', message: 'NotStarted' });
    writes.resolve('rename-1');
    await renameCall;
    await nextTask();
    expect(writes.started).toEqual(['rename-1', 'rename-2']);
    writes.resolve('rename-2');
    await expect(nextRename).resolves.toBe('rename-2-done');
  });

  it("keeps another mutation's call behind an aborted call whose mutationFn ignores its AbortSignal", async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const rename = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });
    const remove = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });

    void rename.mutate('rename');
    const removeCall = remove.mutate('remove');
    await nextTask();
    rename.reset();
    await nextTask();
    expect(writes.started).toEqual(['rename']);

    writes.resolve('rename');
    await nextTask();
    expect(writes.started).toEqual(['rename', 'remove']);
    writes.resolve('remove');
    await expect(removeCall).resolves.toBe('remove-done');
  });

  it("doesn't link two mutations that each use concurrency: 'queue'", async () => {
    const writes = manualWrites();
    const rename = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: 'queue' });
    const remove = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: 'queue' });

    void rename.mutate('rename');
    void remove.mutate('remove');
    await nextTask();

    expect(writes.started).toEqual(['rename', 'remove']);
  });
});

describe('mutationQueue({ capacity })', () => {
  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects capacity %s at creation', (capacity) => {
    expect(() => mutationQueue({ capacity })).toThrow(RangeError);
  });

  it('counts waiting and running calls across keys without tracking a refused write', async () => {
    const queue = mutationQueue({ capacity: 2 });
    const writes = manualWrites();
    const key = vi.fn((id: string) => id[0]);
    const onSettled = vi.fn();
    const save = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: { queue, key }, onSettled });
    const remove = createMutation<void, string>({ mutationFn: () => writes.mutationFn('clear'), concurrency: queue, onSettled });
    const tasks = spyOnPendingTasks();

    const first = save.mutate('A1');
    const second = save.mutate('A2');
    const snapshot = save.snapshot();
    const rejected = save.mutate('B1');
    expect(save.snapshot()).toBe(snapshot);
    expect(save.input()).toBe('A2');
    expect(save.pendingInputs()).toEqual(['A1', 'A2']);
    const error: unknown = await rejected.catch((reason: unknown) => reason);
    expect(error).toMatchObject({ name: 'AbortError', message: 'QueueFull' });
    expect(wasNeverSent(error)).toBe(true);
    await expect(remove.mutate()).rejects.toMatchObject({ message: 'QueueFull' });
    expect(remove.isIdle()).toBe(true);
    expect(remove.isPending()).toBe(false);
    expect(key).toHaveBeenCalledTimes(2);
    expect(tasks).toHaveLength(2);
    expect(onSettled).not.toHaveBeenCalled();
    expect(writes.started).toEqual(['A1']);

    writes.resolve('A1');
    await first;
    const retry = save.mutate('B1');
    await nextTask();
    expect(writes.started).toEqual(['A1', 'A2', 'B1']);
    writes.resolve('A2');
    writes.resolve('B1');
    await Promise.all([second, retry]);
    expect(onSettled).toHaveBeenCalledTimes(3);
  });

  it('frees a waiting slot on reset but keeps a sent write until the server answers', async () => {
    const queue = mutationQueue({ capacity: 2 });
    const writes = manualWrites();
    const save = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });
    const clear = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });
    const sent = save.mutate('sent');
    const waiting = clear.mutate('waiting');
    await nextTask();
    clear.reset();
    const next = clear.mutate('next');
    save.reset();
    await expect(waiting).rejects.toMatchObject({ message: 'NotStarted' });
    await expect(sent).rejects.toMatchObject({ message: 'Aborted' });
    await expect(clear.mutate('extra')).rejects.toMatchObject({ message: 'QueueFull' });
    writes.resolve('sent');
    await nextTask();
    expect(writes.started).toEqual(['sent', 'next']);
    writes.resolve('next');
    await next;
  });

  it('reserves the slot during key selection and releases it if the selector throws', async () => {
    const queue = mutationQueue({ capacity: 1 });
    const other = createMutation<string, string>({ mutationFn: async (id) => id, concurrency: queue });
    let nested: Promise<string> | undefined;
    const save = createMutation<string, string>({
      mutationFn: async (id) => id,
      concurrency: {
        queue,
        key: () => {
          nested = other.mutate('nested');
          throw new Error('invalid key');
        },
      },
    });

    await expect(save.mutate('outer')).rejects.toThrow('invalid key');
    await expect(nested).rejects.toMatchObject({ message: 'QueueFull' });
    await expect(other.mutate('retry')).resolves.toBe('retry');
  });

  it('holds a slot through error callbacks and releases it before the caller resumes', async () => {
    const queue = mutationQueue({ capacity: 1 });
    const next = createMutation<void, string>({ concurrency: queue, mutationFn: async () => 'ok' });
    let nested: Promise<string> | undefined;
    const save = createMutation<void, string>({
      concurrency: queue,
      mutationFn: () => Promise.reject(new Error('refused')),
      onError: () => { nested = next.mutate(); },
    });

    await expect(save.mutate()).rejects.toThrow('refused');
    await expect(nested).rejects.toMatchObject({ message: 'QueueFull' });
    await expect(next.mutate()).resolves.toBe('ok');
  });
});

describe('mutationQueue() with a key', () => {
  interface Draft {
    docId: string;
    content: string;
  }
  const byDoc = (draft: Draft) => draft.docId;
  const label = (draft: Draft) => `${draft.docId}:${draft.content}`;

  it('runs calls with different keys at once', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const save = createMutation<Draft, string>({
      mutationFn: (draft) => writes.mutationFn(label(draft)),
      concurrency: { queue, key: byDoc },
    });

    void save.mutate({ docId: 'A', content: '1' });
    void save.mutate({ docId: 'B', content: '1' });
    await nextTask();

    expect(writes.started).toEqual(['A:1', 'B:1']);
  });

  it('runs calls with the same key one at a time, in call order, across mutations', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const save = createMutation<Draft, string>({
      mutationFn: (draft) => writes.mutationFn(label(draft)),
      concurrency: { queue, key: byDoc },
    });
    const archive = createMutation<Draft, string>({
      mutationFn: (draft) => writes.mutationFn(`archive ${label(draft)}`),
      concurrency: { queue, key: byDoc },
    });

    const firstSave = save.mutate({ docId: 'A', content: '1' });
    void archive.mutate({ docId: 'A', content: '1' });
    void save.mutate({ docId: 'B', content: '1' });
    await nextTask();
    expect(writes.started).toEqual(['A:1', 'B:1']);

    writes.resolve('A:1');
    await firstSave;
    await nextTask();
    expect(writes.started).toEqual(['A:1', 'B:1', 'archive A:1']);
  });

  it('never sends a call that the one leaving with it resets', async () => {
    const concurrency = { queue: mutationQueue(), key: (id: string) => id };
    const writes = manualWrites();
    const save = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency });
    const remove = createMutation<string, string>({
      mutationFn: (id) => {
        save.reset();
        return Promise.resolve(id);
      },
      concurrency,
    });

    const removal = remove.mutate('A');
    const cancelled = save.mutate('B');

    await expect(cancelled).rejects.toMatchObject({ message: 'NotStarted' });
    await expect(removal).resolves.toBe('A');
    expect(writes.started).toEqual([]);
  });

  it('waits no longer for a call without a key once that call is reset', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const save = createMutation<Draft, string>({
      mutationFn: (draft) => writes.mutationFn(label(draft)),
      concurrency: { queue, key: byDoc },
    });
    const clear = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });

    void save.mutate({ docId: 'A', content: '1' });
    void clear.mutate('clear');
    void save.mutate({ docId: 'B', content: '1' });
    await nextTask();
    clear.reset();
    await nextTask();

    expect(writes.started).toEqual(['A:1', 'B:1']);
  });

  it('forgets a key once its calls have settled', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const save = createMutation<Draft, string>({
      mutationFn: (draft) => writes.mutationFn(label(draft)),
      concurrency: { queue, key: byDoc },
    });

    const firstSave = save.mutate({ docId: 'A', content: '1' });
    const secondSave = save.mutate({ docId: 'A', content: '2' });
    await nextTask();
    expect(writeQueueOf(queue).turns.size).toBe(2);

    writes.resolve('A:1');
    await firstSave;
    await nextTask();
    writes.resolve('A:2');
    await secondSave;
    await nextTask();

    expect(writeQueueOf(queue).turns.size).toBe(0);
  });

  it('runs a call without a key once the calls of every key ahead of it have settled', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const save = createMutation<Draft, string>({
      mutationFn: (draft) => writes.mutationFn(label(draft)),
      concurrency: { queue, key: byDoc },
    });
    const removeAll = createMutation<void, string>({ mutationFn: () => writes.mutationFn('remove all'), concurrency: queue });

    const saveA = save.mutate({ docId: 'A', content: '1' });
    const saveB = save.mutate({ docId: 'B', content: '1' });
    const removeAllCall = removeAll.mutate();
    await nextTask();
    expect(writes.started).toEqual(['A:1', 'B:1']);

    writes.resolve('A:1');
    await saveA;
    await nextTask();
    expect(writes.started).toEqual(['A:1', 'B:1']);

    writes.resolve('B:1');
    await saveB;
    await nextTask();
    expect(writes.started).toEqual(['A:1', 'B:1', 'remove all']);
    writes.resolve('remove all');
    await expect(removeAllCall).resolves.toBe('remove all-done');
  });

  it('runs the keyed calls made after a call without a key once it has settled, other keys still at once', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const save = createMutation<Draft, string>({
      mutationFn: (draft) => writes.mutationFn(label(draft)),
      concurrency: { queue, key: byDoc },
    });
    const removeAll = createMutation<void, string>({ mutationFn: () => writes.mutationFn('remove all'), concurrency: queue });

    const removeAllCall = removeAll.mutate();
    void save.mutate({ docId: 'A', content: '2' });
    void save.mutate({ docId: 'B', content: '2' });
    await nextTask();
    expect(writes.started).toEqual(['remove all']);

    writes.resolve('remove all');
    await removeAllCall;
    await nextTask();
    expect(writes.started).toEqual(['remove all', 'A:2', 'B:2']);
  });

  it('forgets a call without a key once it has settled', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const save = createMutation<Draft, string>({
      mutationFn: (draft) => writes.mutationFn(label(draft)),
      concurrency: { queue, key: byDoc },
    });
    const removeAll = createMutation<void, string>({ mutationFn: () => writes.mutationFn('remove all'), concurrency: queue });

    const saveA = save.mutate({ docId: 'A', content: '1' });
    const removeAllCall = removeAll.mutate();
    await nextTask();
    writes.resolve('A:1');
    await saveA;
    await nextTask();
    writes.resolve('remove all');
    await removeAllCall;
    await nextTask();

    expect(writeQueueOf(queue).turns.size).toBe(0);
  });

  it("types the key's argument as the mutation's input", () => {
    const queue = mutationQueue();

    createMutation<Draft, string>({
      mutationFn: () => Promise.resolve('ok'),
      concurrency: {
        queue,
        key: (draft) => {
          expectTypeOf(draft).toEqualTypeOf<Draft>();
          return draft.docId;
        },
      },
    });
    createMutation<Draft, string>({
      mutationFn: () => Promise.resolve('ok'),
      // @ts-expect-error a key is a string or a number
      concurrency: { queue, key: (draft) => draft },
    });
  });
});

describe('sendableTurns()', () => {
  // One word per call, in call order: its key ('*' for none), then '!' once sent, '?' during its debounce.
  const turn = (word: string): Turn & { word: string } => ({
    word,
    key: word.startsWith('*') ? undefined : word[0],
    phase: word.endsWith('!') ? 'sent' : word.endsWith('?') ? 'delayed' : 'waiting',
  });

  it.each([
    ['', ''],
    ['A', 'A'],
    ['A A B', 'A B'],
    ['A! A B', 'B'],
    ['A! *', ''],
    ['* A', '*'],
    ['A! * A B', ''],
    ['*! A *', ''],
    ['A? B', 'B'],
  ])("of '%s' are '%s'", (queue, sendable) => {
    const turns = queue.split(' ').filter(Boolean).map(turn);

    expect(sendableTurns(turns).map(({ word }) => word).join(' ')).toBe(sendable);
  });
});

describe('mutationQueue() properties', () => {
  it('keeps conflicting calls in call order, starts every call not reset while queued, and settles each as expected', async () => {
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), stepsArb, async (scheduler, steps) => {
        const run = startQueueRun(scheduler);
        await run.play(steps);
        const results = await run.settleAll();

        expect(overlappingConflicts(run.calls)).toEqual([]);
        expect(wronglyStarted(run.calls)).toEqual([]);
        expect(results.map(describeOutcome)).toEqual(run.calls.map(expectedOutcome));
      }),
    );
  });
});
